import { readOutboxPayload } from './outbox-payload.ts'
import { isRuntimeEvent, PACK_UPGRADED_EVENT } from './runtime-events.ts'
import { classifyManifestUpgrade, upgradeData } from './manifest-revisions.ts'
import type {
  BranchManifestRevision,
  UpgradeBranchManifestRequest,
  UpgradeBranchManifestResult,
} from './revision-types.ts'
import { initialAttentionEvents } from './initial-attention.ts'
import { extendSources } from './projection.ts'
import { packRecord, sqliteFilePath, unpackRecord } from './sqlite.ts'
import { DatabaseSync } from 'node:sqlite'
import { AsyncLocalStorage } from 'node:async_hooks'
import { realpathSync } from 'node:fs'
import {
  COGNITION_PROJECTION_KINDS,
  brandId,
  compareWorldText,
  deterministicId,
  failWorld,
  hashWorldJson,
  worldAddressKey,
  type CommitRoundRequest,
  type CompiledWorldManifestV10,
  type CommitRoundResult,
  type CognitiveJobDraft,
  type FaultInjector,
  type StoredOutboxItem,
  type StoredCognitiveJob,
  type StoredRoundAuthority,
  type StoredWorldEvent,
  type TransactionId,
  type WorldAddress,
  type WorldEventDraft,
  type WorldHash,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { readPragmaInteger, parseWorldJson, rollbackAndThrow, worldJsonText } from './sqlite.ts'
import { jsonColumn, jsonText } from './sqlite-json.ts'
import { assertUnusedPlayerKey, verifyPlayerInputs } from './player-input-jobs.ts'
import { OperationalAuditLog } from './operational-audit.ts'
import { extendCommitted, eventReadScope, type EventReadPrefix, type EventReadScope } from './event-read-scope.ts'
import {
  NOTICE_SCHEMA_VERSION,
  POSTING_ONLY_VERSION,
  assertNoticeForkBoundary,
  noticeReceipts,
  resolveForkNoticeCursor,
  type NoticeCursor,
  type NoticeReceipt,
} from './notice-prefix.ts'
import { openWorldDatabase } from './world-schema.ts'
import {
  acceptExternalTerminal,
  failExternalSettlement,
  hasUnsettledExternalActions,
  listExternalActions,
  readExternalAction,
  reserveExternalAction,
  quarantinedExternalCapabilities,
  quarantinedExternalResources,
  retryExternalSettlement,
  settleExternalAction,
  closeUnsettledInlineAction,
  recordCommittedExternalActions,
  type ExternalActionEntry,
  type ExternalActionIntent,
  type ExternalSettlementCommit,
} from './external-action-ledger.ts'

export interface ActivateBranchRequest {
  readonly address: WorldAddress
  readonly manifest: WorldJsonValue
  readonly manifestHash: WorldHash
  readonly genesisEvents: readonly WorldEventDraft[]
  readonly genesisHash: WorldHash
  readonly transactionId: TransactionId
  readonly roundId: CommitRoundRequest['roundId']
  readonly cognitiveJobs?: readonly CognitiveJobDraft[]
  readonly correlationId: string
}

export interface BranchIntegrityReport extends WorldJsonObject {
  readonly headSeq: number
  readonly tick: number
  readonly eventCount: number
  readonly roundCount: number
  readonly verificationHash: WorldHash
}

export interface ActivateBranchResult {
  readonly status: 'activated' | 'already_active'
  readonly headSeq: number
  readonly tick: 0
  readonly bundleHash: WorldHash
}

export interface CommittedRoundRecord {
  readonly transactionId: TransactionId
  readonly roundId: CommitRoundRequest['roundId']
  readonly baseHeadSeq: number
  readonly baseTick: number
  readonly headSeq: number
  readonly tick: number
  readonly bundleHash: WorldHash
  readonly events: readonly StoredWorldEvent[]
}

interface RoundDelivery {
  readonly world_seq: number
  readonly payload_hash: WorldHash
}

interface HeadRow {
  readonly head_seq: number
  readonly tick: number
  readonly event_hash: WorldHash | 'genesis'
}

interface BranchRow {
  readonly tenant_id: string
  readonly world_id: string
  readonly branch_id: string
  readonly parent_address_key: string | null
  readonly fork_seq: number | null
}

interface EventRow<Data = string> {
  readonly seq: number
  readonly tick: number
  readonly event_type: string
  readonly event_version: number
  readonly data_json: Data
  readonly previous_hash: WorldHash | 'genesis'
  readonly event_hash: WorldHash
  readonly transaction_id: string
  readonly event_ordinal: number
}

type RawEvent = EventRow<string | Uint8Array>

const externalActionScope = new AsyncLocalStorage<{
  active: boolean
  store: WorldStore
  addressKey: string
  fencingToken: number
}>()

export function freezeEventValue(value: unknown): void {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return
  for (const child of Object.values(value)) freezeEventValue(child)
  Object.freeze(value)
}

function assertManifestEvents(manifest: WorldJsonValue, events: readonly WorldEventDraft[]): void {
  if (
    typeof manifest !== 'object' ||
    manifest === null ||
    Array.isArray(manifest) ||
    (manifest as WorldJsonObject).schemaVersion !== 10
  ) {
    throw new TypeError('new worlds require Manifest v10')
  }
  const root = manifest as WorldJsonObject
  const registries = root.registries
  if (typeof registries !== 'object' || registries === null || Array.isArray(registries))
    throw new TypeError('compiled manifest registries are malformed')
  const eventRegistry = (registries as WorldJsonObject).events
  if (typeof eventRegistry !== 'object' || eventRegistry === null || Array.isArray(eventRegistry)) {
    throw new TypeError('compiled manifest Event Registry is malformed')
  }
  const eventRegistryObject = eventRegistry as WorldJsonObject
  if (!Array.isArray(eventRegistryObject.definitions))
    throw new TypeError('compiled manifest Event Registry is malformed')
  const allowed = new Set(
    (eventRegistryObject.definitions as readonly WorldJsonValue[]).map(entry => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        throw new TypeError('compiled manifest Event Registry definition is malformed')
      }
      const definition = entry as WorldJsonObject
      if (
        typeof definition.name !== 'string' ||
        !Number.isSafeInteger(definition.version) ||
        (definition.version as number) <= 0
      ) {
        throw new TypeError('compiled manifest Event Registry definition is malformed')
      }
      return `${definition.name}\u001f${definition.version}`
    }),
  )
  for (const event of events) {
    if (!isRuntimeEvent(event) && !allowed.has(`${event.eventType}\u001f${event.eventVersion}`)) {
      throw new TypeError(`event ${event.eventType}@${event.eventVersion} is not locked by the Compiled Manifest`)
    }
  }
}

// Transient coordination is shared only by live handles to the same file in this runtime.
interface LiveDatabase {
  handles: number
  branches: Map<string, object>
  previousRead?: { key: string; prefix: EventReadPrefix }
}
const databases = new Map<string | DatabaseSync, LiveDatabase>()
export class SettlementClosedError extends Error {}
const anchored = new WeakSet<object>()
const withdrawals = new WeakMap<object, { headSeq: number; hash: string; index: ReturnType<typeof extendSources> }>()
export const mindPolicyEvent = 'character.mind-policy'
export const mindPolicyCommit = Symbol('mindPolicyCommit')
const sourceEvents = [
  mindPolicyEvent,
  'observation.upsert',
  'observation.remove',
  'character.reflect',
  ...COGNITION_PROJECTION_KINDS.map(kind => kind + '.upsert'),
]
export const branchScope = Symbol('branchScope')
export const clockCommit = Symbol('clockCommit')
export const clockEvent = 'world.logical-time-advanced'
export const deferredEvent = 'world.deferred-work'
export const deferredCommit = Symbol('deferredCommit')
export const deferredHistory = Symbol('deferredHistory')

/** Internal read provenance, not exported by the store entry point. */
export const matchProjectionRead = Symbol('matchProjectionRead')

/** Authoritative World Event, Head, Tick, and Outbox store. */
export class WorldStore {
  private readonly path: string
  readonly #db: DatabaseSync
  readonly #eventCacheKey: string | DatabaseSync
  readonly #database: LiveDatabase
  #audit: OperationalAuditLog | undefined

  constructor(
    source: string | { readonly readOnly: string },
    private readonly faultInjector?: FaultInjector,
    private readonly operationalNow: () => number = Date.now,
  ) {
    const path = typeof source === 'string' ? source : source.readOnly
    this.path = path
    this.#db =
      typeof source === 'string' ? openWorldDatabase(path) : new DatabaseSync(sqliteFilePath(path), { readOnly: true })
    this.#eventCacheKey = path === ':memory:' ? this.#db : realpathSync.native(path)
    const database = databases.get(this.#eventCacheKey) ?? { handles: 0, branches: new Map() }
    this.#database = database
    database.handles++
    databases.set(this.#eventCacheKey, database)
  }

  // A mount owns one generation. Independent readers never claim it. A closed
  // or superseded handle cannot silently bind its outstanding work to a successor.
  readonly #epochs = new Map<string, number>()
  #retired = false
  #ownerCurrent: (() => boolean) | undefined

  /** Bind a secondary Host handle to the same live writable mount. */
  bindRuntime(current: () => boolean) {
    if (this.#ownerCurrent || !current()) throw new Error('branch runtime expired')
    this.#ownerCurrent = current
  }

  #activeEpoch(key: string) {
    const row = this.#db
      .prepare("SELECT runtime_epoch FROM branch_controls WHERE address_key=? AND runtime_phase='active'")
      .get(key)
    return row?.runtime_epoch as number | undefined
  }

  runtimeEpoch(address: WorldAddress) {
    return this.#activeEpoch(worldAddressKey(address))
  }

  get isInTransaction(): boolean {
    return this.#db.isTransaction
  }

  /** Capture this mount only. A retired Host cannot unlock its successor or a candidate copy. */
  settlementBoundary(address: WorldAddress) {
    const scope = this[branchScope](address)
    return (sealed: boolean) => {
      if (sealed) anchored.add(scope)
      else anchored.delete(scope)
    }
  }

  revokedSources(address: WorldAddress, through = this.head(address).headSeq): ReadonlySet<number> {
    const head = this.head(address)
    const scope = this.#db.isTransaction ? undefined : this[branchScope](address)
    const cached = scope && withdrawals.get(scope)
    if (head.headSeq === through && cached?.hash === head.eventHash) return cached.index.revoked
    // Restoring a longer history can replace grants even before the old head.
    const prior =
      cached && cached.headSeq < through && this.eventHashAt(address, cached.headSeq) === cached.hash
        ? cached
        : undefined
    const events = this.readEventsRange(address, prior?.headSeq ?? 0, through, sourceEvents)
    const index = extendSources(events, prior?.index)
    if (scope && head.headSeq === through && !this.#db.isTransaction) {
      const current = this.head(address)
      if (current.headSeq === through && current.eventHash === head.eventHash)
        withdrawals.set(scope, { headSeq: through, hash: head.eventHash, index })
    }
    return index.revoked
  }

  takeControl(address: WorldAddress) {
    const key = worldAddressKey(address)
    if (this.#epochs.has(key)) {
      this.#assertRuntime(key)
      return
    }
    const row = this.#db
      .prepare(
        "UPDATE branch_controls SET runtime_epoch=runtime_epoch+1 WHERE address_key=? AND runtime_phase='active' RETURNING runtime_epoch",
      )
      .get(key)
    if (!row) throw new Error('branch runtime inactive')
    this.#epochs.set(key, row.runtime_epoch as number)
    // Retire pending Phase 1A ordering slots and due proposals with their owner.
    this.#database.branches.delete(key)
  }

  retireRuntime() {
    this.#retired = true
  }

  #assertRuntime(key: string) {
    const epoch = this.#epochs.get(key)
    if (this.#retired || this.#ownerCurrent?.() === false || (epoch !== undefined && epoch !== this.#activeEpoch(key)))
      throw new Error('branch runtime expired')
  }

  runtimeGuard(address: WorldAddress, signal?: AbortSignal) {
    const key = worldAddressKey(address)
    const epoch = this.#epochs.get(key) ?? this.#activeEpoch(key)
    return (prefix?: ReturnType<WorldStore['head']>) => {
      if (
        signal?.aborted ||
        this.#retired ||
        this.#ownerCurrent?.() === false ||
        !this.#db.isOpen ||
        worldAddressKey(address) !== key ||
        epoch === undefined ||
        epoch !== this.#activeEpoch(key)
      )
        return false
      if (!prefix) return true
      const current = this.head(address)
      if (current.headSeq === prefix.headSeq) return current.eventHash === prefix.eventHash
      return (
        current.headSeq > prefix.headSeq &&
        (prefix.headSeq === 0 ||
          this.readEventsRange(address, prefix.headSeq - 1, prefix.headSeq)[0]?.eventHash === prefix.eventHash)
      )
    }
  }

  [branchScope](address: WorldAddress): object {
    if (!this.#db.isOpen) throw new Error('world store is closed')
    const branches = this.#database.branches
    const key = worldAddressKey(address)
    let scope = branches.get(key)
    if (!scope) branches.set(key, (scope = {}))
    return scope
  }

  // Use events_type_range even in a cold request scope. Checking an empty schedule
  // before observation must not populate the full event-prefix cache.
  [deferredHistory](address: WorldAddress, through: number) {
    return this.#readEventsByKey(worldAddressKey(address), 0, through, [deferredEvent])
  }

  /** One reverse events_type_range seek per lineage segment, including historical fork cutoffs. */
  logicalTime(address: WorldAddress, throughSeq = Number.MAX_SAFE_INTEGER): number {
    if (!Number.isSafeInteger(throughSeq) || throughSeq < 0) throw new RangeError('invalid logical time prefix')
    const ranges = this.#eventRangesByKey(worldAddressKey(address), 0, throughSeq)
    const latest = this.#db.prepare(
      `SELECT ${jsonColumn(this.#db, 'data_json')} FROM events ${this.#singleTypeIndex()}
       WHERE address_key = ? AND event_type = ? AND seq > ? AND seq <= ? ORDER BY seq DESC LIMIT 1`,
    )
    for (const range of ranges.reverse()) {
      const row = latest.get(range.addressKey, clockEvent, range.afterSeq, range.asOfSeq) as
        | Pick<RawEvent, 'data_json'>
        | undefined
      if (row) {
        const time = (parseWorldJson(jsonText(row.data_json)) as WorldJsonObject).time
        if (typeof time !== 'number' || !Number.isSafeInteger(time) || time < 0)
          throw new Error('invalid logical time checkpoint')
        return time
      }
    }
    return 0
  }

  /** A short-lived writer may be the next reader. Publish one successful prefix per live database. */
  static async withEventReadCache<T>(operation: () => Promise<T>): Promise<T> {
    if (eventReadScope.getStore()?.active) return operation()
    const scope: EventReadScope = {
      active: true,
      pendingRows: new Map(),
      prefixes: new Map(),
    }
    return eventReadScope.run(scope, async () => {
      try {
        const result = await operation()
        for (const [store, { key, address, prefix }] of scope.pendingRows) {
          if (!store.#db.isOpen || store.#db.isTransaction || !prefix.throughSeq) continue
          const previous = store.#database.previousRead
          if (previous?.key === key && previous.prefix.throughSeq >= prefix.throughSeq) {
            const prior = previous.prefix
            if (
              prior.events === prefix.events ||
              store.eventHashAt(address, prior.throughSeq) === prior.events.at(-1)?.eventHash
            )
              continue
          }
          // A suspended operation may finish after a restore or a newer reader.
          if (store.eventHashAt(address, prefix.throughSeq) === prefix.events.at(-1)?.eventHash)
            store.#database.previousRead = { key, prefix: { ...prefix } }
        }
        return result
      } finally {
        scope.active = false
        scope.prefixes.clear()
        scope.pendingRows.clear()
      }
    })
  }

  #auditLog(): OperationalAuditLog {
    const path = this.path === ':memory:' ? this.path : `${this.path}.audit.sqlite`
    return (this.#audit ??= new OperationalAuditLog(path, this.operationalNow))
  }

  /** Recheck even an empty async adjudication, which bypasses commitRound. */
  assertRoundFence(address: WorldAddress, token: number, owner: string): void {
    this.#assertWriterLease(worldAddressKey(address), {
      address,
      writerFencingToken: token,
      correlationId: owner,
      roundId: brandId(owner, 'InteractionRoundId'),
    })
  }

  /** Internal Core execution context. The store rechecks the current fence inside each write. */
  async withExternalActionFence<T>(
    address: WorldAddress,
    fencingToken: number,
    write: () => Promise<T> | T,
    signal?: AbortSignal,
  ): Promise<T> {
    const scope = { active: true, store: this, addressKey: worldAddressKey(address), fencingToken }
    return externalActionScope.run(scope, async () => {
      let stop: (() => void) | undefined
      let drain: NodeJS.Immediate | undefined
      try {
        if (!signal) return await write()
        signal.throwIfAborted()
        return await new Promise<T>((resolve, reject) => {
          stop = () => {
            // A late callback inherits this scope but can no longer write to the ledger.
            scope.active = false
            // Drain this turn's cancellation callbacks first. An external dispatch may
            // already have failed with an unknown outcome, which must reach the caller.
            drain = setImmediate(() => reject(signal.reason))
          }
          signal.addEventListener('abort', stop, { once: true })
          Promise.resolve(write()).then(resolve, reject)
        })
      } finally {
        if (drain) clearImmediate(drain)
        if (stop) signal?.removeEventListener('abort', stop)
        scope.active = false
      }
    })
  }

  /** Allows only the trusted host resolver running in the same existing commit preparation. */
  static externalActionWriter(address: WorldAddress): WorldStore {
    const scope = externalActionScope.getStore()
    if (!scope?.active || scope.addressKey !== worldAddressKey(address))
      throw new TypeError('EXTERNAL_ACTION_REQUIRES_FENCED_ROUND')
    return scope.store
  }

  #externalWrite<T>(address: WorldAddress, operation: (key: string) => T): T {
    const scope = externalActionScope.getStore()
    const key = worldAddressKey(address)
    if (!scope?.active || scope.store !== this || scope.addressKey !== key)
      throw new TypeError('EXTERNAL_ACTION_REQUIRES_FENCED_ROUND')
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.#assertRuntime(key)
      const lease = this.#db
        .prepare('SELECT fencing_token,expires_at_ms FROM writer_leases WHERE address_key=?')
        .get(key) as { fencing_token: number; expires_at_ms: number } | undefined
      if (!lease || lease.fencing_token !== scope.fencingToken || lease.expires_at_ms <= this.operationalNow())
        throw new TypeError('EXTERNAL_ACTION_WRITER_LEASE_LOST')
      const result = operation(key)
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      return rollbackAndThrow(this.#db, error)
    }
  }

  reserveExternalAction(address: WorldAddress, intent: ExternalActionIntent): boolean {
    return this.#externalWrite(address, key => {
      if (this.#headRow(key).head_seq !== intent.baseSeq) throw new TypeError('EXTERNAL_ACTION_STALE_PREFIX')
      return reserveExternalAction(this.#db, key, intent, this.operationalNow())
    })
  }
  externalAction(address: WorldAddress, actionId: string): ExternalActionEntry | undefined {
    return readExternalAction(this.#db, worldAddressKey(address), actionId)
  }
  quarantinedExternalCapabilities(address: WorldAddress): string[] {
    return quarantinedExternalCapabilities(this.#db, worldAddressKey(address), this.operationalNow())
  }
  quarantinedExternalResources(address: WorldAddress): Map<string, Set<string>> {
    return quarantinedExternalResources(this.#db, worldAddressKey(address), this.operationalNow())
  }
  hasUnsettledExternalActions(address: WorldAddress): boolean {
    return hasUnsettledExternalActions(this.#db, worldAddressKey(address))
  }
  externalActions(address: WorldAddress): ExternalActionEntry[] {
    return listExternalActions(this.#db, worldAddressKey(address))
  }
  acceptExternalTerminal(
    address: WorldAddress,
    actionId: string,
    terminal: WorldJsonObject,
    fingerprint: string,
    source: NonNullable<ExternalActionEntry['terminalSource']>,
    settlement: 'none' | 'pending',
  ) {
    return this.#externalWrite(address, key =>
      acceptExternalTerminal(this.#db, key, actionId, terminal, fingerprint, source, settlement),
    )
  }
  closeUnsettledInlineAction(address: WorldAddress, actionId: string): boolean {
    return this.#externalWrite(address, key => closeUnsettledInlineAction(this.#db, key, actionId))
  }
  retryExternalSettlement(address: WorldAddress, actionId: string): ExternalActionEntry | undefined {
    return this.#externalWrite(address, key => retryExternalSettlement(this.#db, key, actionId))
  }
  failExternalSettlement(address: WorldAddress, expected: ExternalSettlementCommit, code: string): void {
    this.#externalWrite(address, key => failExternalSettlement(this.#db, key, expected, code))
  }

  /** Create an empty root branch at seq/tick zero. */
  createBranch(address: WorldAddress): void {
    const key = worldAddressKey(address)
    this.#auditLog().record(key, 'world.branch.create.requested', `create:${address.branchId}`, { address })
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.#db
        .prepare(
          `
        INSERT INTO branches(address_key, tenant_id, world_id, branch_id, parent_address_key, fork_seq)
        VALUES (?, ?, ?, ?, NULL, NULL)
      `,
        )
        .run(key, address.tenantId, address.worldId, address.branchId)
      this.#db
        .prepare(`INSERT INTO heads(address_key, head_seq, tick, event_hash) VALUES (?, 0, 0, 'genesis')`)
        .run(key)
      this.#db
        .prepare(
          `INSERT INTO branch_controls(address_key, admission_state, lifecycle_state, reason, revision) VALUES (?, 'open', 'active', NULL, 0)`,
        )
        .run(key)
      this.#db.exec('COMMIT')
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  listBranches(): WorldAddress[] {
    const rows = this.#db
      .prepare(
        `
      SELECT tenant_id, world_id, branch_id FROM branches ORDER BY tenant_id, world_id, branch_id
    `,
      )
      .all() as Array<{ tenant_id: string; world_id: string; branch_id: string }>
    return rows.map(row => ({
      tenantId: brandId(row.tenant_id, 'TenantId'),
      worldId: brandId(row.world_id, 'WorldId'),
      branchId: brandId(row.branch_id, 'BranchId'),
    }))
  }

  /** Atomically install one compiled manifest and its deterministic Tick 0 Genesis events. */
  activateBranch(request: ActivateBranchRequest): ActivateBranchResult {
    if (request.genesisEvents.length === 0) throw new TypeError('Genesis requires at least one event')
    if (hashWorldJson('compiled-world-manifest', request.manifest) !== request.manifestHash) {
      throw new TypeError('manifestHash does not match manifest')
    }
    if (hashWorldJson('world-genesis-plan', request.genesisEvents) !== request.genesisHash) {
      throw new TypeError('genesisHash does not match Genesis events')
    }
    if (request.genesisEvents.some(event => event.eventType === PACK_UPGRADED_EVENT))
      throw new TypeError('pack upgrade is owned by the core')
    assertManifestEvents(request.manifest, request.genesisEvents)
    if (request.genesisEvents.some(event => event.eventType === clockEvent))
      throw new TypeError('Genesis starts at logical time zero')
    // Only the exact defaults reconstructed by Core from the locked pack can enter Genesis.
    const policies = request.genesisEvents.filter(event => event.eventType === mindPolicyEvent)
    const initial = initialAttentionEvents(request.manifest)
    if (
      policies.length !== initial.length ||
      (initial.length && hashWorldJson('initial-attention', policies) !== hashWorldJson('initial-attention', initial))
    )
      throw new TypeError('mind policy is owned by the core')
    if (request.genesisEvents.some(event => event.eventType === deferredEvent))
      throw new TypeError('deferred work is owned by the core')
    const cognitiveJobs = [...(request.cognitiveJobs ?? [])].sort((left, right) =>
      compareWorldText(left.characterId, right.characterId),
    )
    if (new Set(cognitiveJobs.map(job => job.characterId)).size !== cognitiveJobs.length) {
      throw new TypeError('Genesis cognitive job characterId values must be unique')
    }
    const addressKey = worldAddressKey(request.address)
    this.#auditLog().record(addressKey, 'world.activate.requested', request.correlationId, {
      manifestHash: request.manifestHash,
      genesisHash: request.genesisHash,
      transactionId: request.transactionId,
    })
    const activationHash = hashWorldJson('world-activation-request', {
      address: request.address,
      manifestHash: request.manifestHash,
      genesisHash: request.genesisHash,
      transactionId: request.transactionId,
      roundId: request.roundId,
      ...(cognitiveJobs.length === 0 ? {} : { cognitiveJobs }),
    })
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const replay = this.#db
        .prepare(
          `
        SELECT activation_hash, transaction_id FROM branch_activations WHERE address_key = ?
      `,
        )
        .get(addressKey) as { activation_hash: WorldHash; transaction_id: string } | undefined
      if (replay !== undefined) {
        if (replay.activation_hash !== activationHash || replay.transaction_id !== request.transactionId) {
          failWorld({
            errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
            category: 'admission',
            message: 'world branch is already active with another Genesis plan',
            retryable: false,
            correlationId: request.correlationId,
            address: request.address,
          })
        }
        this.#verifyManifest(request.address, request.manifestHash)
        const committed = this.#db
          .prepare(
            `
          SELECT head_seq, bundle_hash FROM round_commits WHERE transaction_id = ?
        `,
          )
          .get(request.transactionId) as { head_seq: number; bundle_hash: WorldHash }
        this.#db.exec('COMMIT')
        return { status: 'already_active', headSeq: committed.head_seq, tick: 0, bundleHash: committed.bundle_hash }
      }
      if (this.#db.prepare(`SELECT 1 AS present FROM branches WHERE address_key = ?`).get(addressKey) !== undefined) {
        failWorld({
          errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
          category: 'admission',
          message: 'an unactivated branch already occupies the WorldAddress',
          retryable: false,
          correlationId: request.correlationId,
          address: request.address,
        })
      }
      this.#storeManifest(request.address, request.manifestHash, request.manifest, request.correlationId)
      this.#db
        .prepare(
          `
        INSERT INTO branches(address_key, tenant_id, world_id, branch_id, parent_address_key, fork_seq)
        VALUES (?, ?, ?, ?, NULL, NULL)
      `,
        )
        .run(addressKey, request.address.tenantId, request.address.worldId, request.address.branchId)

      let previousHash: WorldHash | 'genesis' = 'genesis'
      const eventHashes: WorldHash[] = []
      for (const [eventOrdinal, draft] of request.genesisEvents.entries()) {
        const seq = eventOrdinal + 1
        const eventHash = hashWorldJson('world-event-envelope', {
          address: request.address,
          seq,
          tick: 0,
          eventType: draft.eventType,
          eventVersion: draft.eventVersion,
          data: draft.data,
          previousHash,
          transactionId: request.transactionId,
          eventOrdinal,
        })
        this.#db
          .prepare(
            `
          INSERT INTO events(address_key, seq, tick, event_type, event_version, data_json, previous_hash, event_hash, transaction_id, event_ordinal)
          VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?)
        `,
          )
          .run(
            addressKey,
            seq,
            draft.eventType,
            draft.eventVersion,
            worldJsonText(draft.data),
            previousHash,
            eventHash,
            request.transactionId,
            eventOrdinal,
          )
        previousHash = eventHash
        eventHashes.push(eventHash)
      }
      const bundleHash = hashWorldJson('world-round-bundle', {
        address: request.address,
        roundId: request.roundId,
        tick: 0,
        eventHashes,
        outboxHashes: [],
      })
      this.#db
        .prepare(
          `
        INSERT INTO round_commits(transaction_id, address_key, request_hash, round_id, base_head_seq, base_tick, head_seq, tick, bundle_hash)
        VALUES (?, ?, ?, ?, 0, 0, ?, 0, ?)
      `,
        )
        .run(
          request.transactionId,
          addressKey,
          activationHash,
          request.roundId,
          request.genesisEvents.length,
          bundleHash,
        )
      for (const job of cognitiveJobs) {
        const identity = {
          address: request.address,
          transactionId: request.transactionId,
          characterId: job.characterId,
          asOfWorldSeq: request.genesisEvents.length,
        }
        const jobId = deterministicId('world-cognitive-job-id', identity)
        const jobHash = hashWorldJson('world-cognitive-job', { jobId, ...identity })
        this.#db
          .prepare(
            `
          INSERT INTO world_cognitive_jobs(
            job_id, address_key, transaction_id, character_id, as_of_seq, status, attempt_count, last_error, job_hash
          ) VALUES (?, ?, ?, ?, ?, 'pending', 0, NULL, ?)
        `,
          )
          .run(jobId, addressKey, request.transactionId, job.characterId, request.genesisEvents.length, jobHash)
      }
      this.#db
        .prepare(`INSERT INTO heads(address_key, head_seq, tick, event_hash) VALUES (?, ?, 0, ?)`)
        .run(addressKey, request.genesisEvents.length, previousHash)
      this.#db
        .prepare(
          `INSERT INTO branch_controls(address_key, admission_state, lifecycle_state, reason, revision) VALUES (?, 'open', 'active', NULL, 0)`,
        )
        .run(addressKey)
      this.#db
        .prepare(
          `
        INSERT INTO branch_activations(address_key, activation_hash, manifest_hash, genesis_hash, transaction_id)
        VALUES (?, ?, ?, ?, ?)
      `,
        )
        .run(addressKey, activationHash, request.manifestHash, request.genesisHash, request.transactionId)
      this.#db.exec('COMMIT')
      return { status: 'activated', headSeq: request.genesisEvents.length, tick: 0, bundleHash }
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  /** 按有效事件前缀读取修订。未指定上界时以当前分支头为准。 */
  readManifest(address: WorldAddress, throughSeq?: number) {
    return WorldStore.readFreshManifest(this, address, throughSeq)
  }

  static readFreshManifest(store: WorldStore, address: WorldAddress, throughSeq?: number) {
    return store.#readManifestByKey(worldAddressKey(address), address, throughSeq)
  }

  #through(key: string, throughSeq = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(throughSeq) || throughSeq < 0) throw new RangeError('invalid manifest prefix')
    return Math.min(throughSeq, this.#headRow(key).head_seq)
  }

  #manifestRecord(address: WorldAddress, manifestHash: WorldHash, verify = false) {
    const row = this.#db.prepare('SELECT manifest_json FROM world_manifests WHERE manifest_hash=?').get(manifestHash)
    if (!row || typeof row.manifest_json !== 'string')
      this.#invalidBranchIntegrity(address, 'compiled manifest is missing')
    const manifest = parseWorldJson(row.manifest_json)
    if (
      verify &&
      (hashWorldJson('compiled-world-manifest', manifest) !== manifestHash ||
        worldJsonText(manifest) !== row.manifest_json)
    )
      this.#invalidBranchIntegrity(address, 'compiled manifest hash is divergent')
    return { manifest, manifestHash } as const
  }

  #readManifestByKey(key: string, address: WorldAddress, throughSeq?: number) {
    const genesis = this.#genesisHash(key, address)
    if (!genesis) return undefined
    const ranges = this.#eventRangesByKey(key, 0, this.#through(key, throughSeq))
    const latest = this.#db.prepare(`SELECT event_version,data_json FROM events ${this.#singleTypeIndex()}
      WHERE address_key=? AND event_type=? AND seq>? AND seq<=? ORDER BY seq DESC LIMIT 1`)
    for (const range of ranges.reverse()) {
      if (range.asOfSeq <= range.afterSeq) continue
      const row = latest.get(range.addressKey, PACK_UPGRADED_EVENT, range.afterSeq, range.asOfSeq)
      if (row) {
        const data = upgradeData({
          eventType: PACK_UPGRADED_EVENT,
          eventVersion: Number(row.event_version),
          data: parseWorldJson(String(row.data_json)),
        })
        return this.#manifestRecord(address, data.toManifestHash)
      }
    }
    return this.#manifestRecord(address, genesis)
  }

  manifestRevisions(address: WorldAddress, throughSeq?: number): BranchManifestRevision[] {
    const key = worldAddressKey(address)
    const manifestHash = this.#genesisHash(key, address)
    if (!manifestHash) return []
    const { manifest } = this.#manifestRecord(address, manifestHash)
    const { packHash, composedLayers } = (manifest as CompiledWorldManifestV10).contentPack
    const result: BranchManifestRevision[] = [
      {
        seq: 0,
        tick: 0,
        manifestHash,
        packHash,
        revisionId: 'rev:' + manifestHash.slice(7, 23),
        upgradeKind: 'genesis',
        ...(composedLayers?.length ? { layers: composedLayers } : {}),
      },
    ]
    for (const event of this.#readEventsByKey(key, 0, this.#through(key, throughSeq), [PACK_UPGRADED_EVENT])) {
      const data = upgradeData(event)
      result.push({
        seq: event.seq,
        tick: event.tick,
        manifestHash: data.toManifestHash,
        packHash: data.toPackHash,
        revisionId: data.revisionId,
        upgradeKind: data.upgradeKind,
        ...(data.layers?.length ? { layers: data.layers } : {}),
      })
    }
    return result
  }

  #verifyManifest(address: WorldAddress, expectedHash?: WorldHash, events: readonly StoredWorldEvent[] = []): void {
    let hash = this.#genesisHash(worldAddressKey(address), address)
    if (expectedHash !== undefined && hash !== expectedHash)
      this.#invalidBranchIntegrity(address, 'activation manifest is divergent')
    let record = hash && this.#manifestRecord(address, hash, true)
    for (const event of events) {
      if (event.eventType !== PACK_UPGRADED_EVENT) continue
      const data = upgradeData(event)
      const previous = (record?.manifest as CompiledWorldManifestV10 | undefined)?.contentPack
      if (
        event.eventOrdinal !== 0 ||
        event.tick === 0 ||
        data.fromManifestHash !== hash ||
        previous?.packHash !== data.fromPackHash
      )
        this.#invalidBranchIntegrity(address, 'manifest revision chain is divergent')
      hash = data.toManifestHash
      record = this.#manifestRecord(address, hash, true)
      const pack = (record.manifest as CompiledWorldManifestV10).contentPack
      if (
        pack?.packHash !== data.toPackHash ||
        pack.packId !== previous.packId ||
        data.revisionId !== 'rev:' + hash.slice(7, 23)
      )
        this.#invalidBranchIntegrity(address, 'manifest revision identity is divergent')
    }
  }

  #genesisHash(addressKey: string, validateForksFor: WorldAddress, depth = 0): WorldHash | undefined {
    if (depth > 8) this.#invalidBranchIntegrity(validateForksFor, 'invalid branch ancestry')
    const row = this.#db.prepare('SELECT manifest_hash FROM branch_activations WHERE address_key=?').get(addressKey)
    if (row) return row.manifest_hash as WorldHash
    const branch = this.#db
      .prepare('SELECT parent_address_key, fork_seq FROM branches WHERE address_key = ?')
      .get(addressKey) as Pick<BranchRow, 'parent_address_key' | 'fork_seq'> | undefined
    if (branch === undefined || branch.parent_address_key === null) return undefined
    const inherited = this.#genesisHash(branch.parent_address_key, validateForksFor, depth + 1)
    // 历史分叉可能截断一次原子提交，即使事件哈希链本身连续也不能据此装载清单。
    const seq = branch.fork_seq!
    if (seq === 0) {
      if (inherited) this.#invalidBranchIntegrity(validateForksFor, 'inherited prefix omits activation')
    } else {
      const last = this.#readEventsByKey(branch.parent_address_key, seq - 1, seq)[0]
      if (!last || !this.#isTransactionEnd(last))
        this.#invalidBranchIntegrity(validateForksFor, 'inherited prefix splits a transaction')
    }
    return inherited
  }

  #storeManifest(address: WorldAddress, manifestHash: WorldHash, manifest: WorldJsonValue, correlationId: string) {
    const manifestText = worldJsonText(manifest)
    const existingManifest = this.#db
      .prepare(`SELECT manifest_json FROM world_manifests WHERE manifest_hash = ?`)
      .get(manifestHash) as { manifest_json: string } | undefined
    if (existingManifest !== undefined && existingManifest.manifest_json !== manifestText) {
      failWorld({
        errorCode: 'BUNDLE_HASH_MISMATCH',
        category: 'integrity',
        message: 'manifest hash is bound to different bytes',
        retryable: false,
        correlationId,
        address,
      })
    }
    this.#db
      .prepare(`INSERT OR IGNORE INTO world_manifests(manifest_hash, manifest_json) VALUES (?, ?)`)
      .run(manifestHash, manifestText)
  }

  #appendEvents(
    addressKey: string,
    head: HeadRow,
    request: Pick<CommitRoundRequest, 'address' | 'nextTick' | 'transactionId' | 'events'>,
  ) {
    let previousHash = head.event_hash
    const eventHashes: WorldHash[] = []
    for (const [eventOrdinal, draft] of request.events.entries()) {
      const seq = head.head_seq + eventOrdinal + 1
      const eventHash = hashWorldJson('world-event-envelope', {
        address: request.address,
        seq,
        tick: request.nextTick,
        eventType: draft.eventType,
        eventVersion: draft.eventVersion,
        data: draft.data,
        previousHash,
        transactionId: request.transactionId,
        eventOrdinal,
      })
      this.#db
        .prepare(
          `
          INSERT INTO events(address_key, seq, tick, event_type, event_version, data_json, previous_hash, event_hash, transaction_id, event_ordinal)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        )
        .run(
          addressKey,
          seq,
          request.nextTick,
          draft.eventType,
          draft.eventVersion,
          worldJsonText(draft.data),
          previousHash,
          eventHash,
          request.transactionId,
          eventOrdinal,
        )
      previousHash = eventHash
      eventHashes.push(eventHash)
    }
    this.faultInjector?.hit('store.after-event-insert')
    return { eventHashes, previousHash }
  }

  #insertCommit(
    addressKey: string,
    request: Pick<CommitRoundRequest, 'transactionId' | 'roundId' | 'expectedHeadSeq' | 'expectedTick' | 'nextTick'>,
    requestHash: WorldHash,
    finalHeadSeq: number,
    bundleHash: WorldHash,
    authorityHash: WorldHash | null,
  ) {
    this.#db
      .prepare(
        `
        INSERT INTO round_commits(transaction_id, address_key, request_hash, round_id, base_head_seq, base_tick, head_seq, tick, bundle_hash, authority_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      )
      .run(
        request.transactionId,
        addressKey,
        requestHash,
        request.roundId,
        request.expectedHeadSeq,
        request.expectedTick,
        finalHeadSeq,
        request.nextTick,
        bundleHash,
        authorityHash,
      )
  }

  /** 冷升级独占一个 Tick，修订与全部增量初始化共用同一原子提交。 */
  upgradeBranchManifest(request: UpgradeBranchManifestRequest): UpgradeBranchManifestResult {
    const {
      address,
      transactionId,
      roundId,
      correlationId,
      expectedHeadSeq,
      expectedTick,
      fromManifestHash,
      toManifestHash,
      toManifest,
    } = request
    const key = worldAddressKey(address)
    if (hashWorldJson('compiled-world-manifest', toManifest) !== toManifestHash)
      throw new TypeError('toManifestHash does not match manifest')
    const additional = request.additionalInitialEvents ?? []
    const layers = request.layers ?? (toManifest as CompiledWorldManifestV10).contentPack?.composedLayers ?? []
    const requestHash = hashWorldJson('world-manifest-upgrade-request', {
      address,
      transactionId,
      roundId,
      expectedHeadSeq,
      expectedTick,
      fromManifestHash,
      toManifestHash,
      layers,
      additionalInitialEvents: additional,
    })
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.#assertRuntime(key)
      const replay = this.#db
        .prepare('SELECT request_hash FROM round_commits WHERE transaction_id=?')
        .get(transactionId)
      if (replay) {
        if (replay.request_hash !== requestHash)
          failWorld({
            errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
            category: 'admission',
            message: 'transactionId is already bound to another request',
            retryable: false,
            address,
            roundId,
            correlationId,
          })
        const committed = this.#committedRound(address, transactionId)
        if (!committed) this.#invalidCommittedRound(address, transactionId, 'missing upgrade transaction')
        const { revisionId, upgradeKind } = upgradeData(committed.events[0]!)
        this.#db.exec('COMMIT')
        return {
          status: 'already_upgraded',
          headSeq: committed.headSeq,
          tick: committed.tick,
          bundleHash: committed.bundleHash,
          manifestHash: toManifestHash,
          revisionId,
          upgradeKind,
        }
      }
      this.#assertAdmissionOpen(key, correlationId, address)
      this.#assertWriterLease(key, request)
      if (this.hasAcceptedPlayerWork(address) || this.hasPendingCriticalDelivery(address))
        failWorld({
          errorCode: 'BRANCH_DRAINING',
          category: 'admin',
          message: 'manifest upgrade requires no pending player work or critical delivery',
          retryable: true,
          address,
          roundId,
          correlationId,
        })
      const head = this.#headRow(key)
      if (head.head_seq !== expectedHeadSeq || head.tick !== expectedTick)
        failWorld({
          errorCode: 'WRITER_LEASE_LOST',
          category: 'runtime',
          message: 'branch head changed before manifest upgrade',
          retryable: true,
          address,
          roundId,
          correlationId,
        })
      const current = this.#readManifestByKey(key, address, expectedHeadSeq)
      if (!current || current.manifestHash !== fromManifestHash)
        throw new TypeError('fromManifestHash does not match active manifest')
      const history = this.#readEventsByKey(key, 0, expectedHeadSeq, [
        'entity.upsert',
        'entity.created',
        'entity.reparented',
        'entity.removed',
        'entity.transferred',
        'entity.taken',
        PACK_UPGRADED_EVENT,
      ])
      this.#verifyManifest(address, undefined, history)
      const plan = classifyManifestUpgrade(current.manifest, toManifest, history)
      if (!plan.compatible || plan.kind === 'breaking')
        throw new TypeError(
          'breaking manifest upgrade: ' + plan.issues.map(issue => issue.path + ' ' + issue.message).join(', '),
        )
      if (plan.kind === 'unchanged') throw new TypeError('unchanged manifest upgrade')
      const reserved = new Set([PACK_UPGRADED_EVENT, clockEvent, deferredEvent, mindPolicyEvent, 'world.tick-advanced'])
      if (additional.some(event => reserved.has(event.eventType)))
        throw new TypeError('initial event is owned by the core')
      const {
        revisionId,
        kind: upgradeKind,
        fromPackHash,
        toPackHash,
        addedLocationIds,
        addedEntityIds,
        addedTemplateIds,
        addedCharacterIds,
      } = plan
      const data = {
        fromManifestHash,
        toManifestHash,
        fromPackHash,
        toPackHash,
        revisionId,
        upgradeKind,
        ...(addedLocationIds.length && { addedLocationIds }),
        ...(addedEntityIds.length && { addedEntityIds }),
        ...(addedTemplateIds.length && { addedTemplateIds }),
        ...(addedCharacterIds.length && { addedCharacterIds }),
        ...(layers.length && { layers }),
      }
      const events = [{ eventType: PACK_UPGRADED_EVENT, eventVersion: 1, data }, ...plan.initialEvents, ...additional]
      assertManifestEvents(toManifest, events)
      this.#storeManifest(address, toManifestHash, toManifest, correlationId)
      const tick = expectedTick + 1
      const headSeq = expectedHeadSeq + events.length
      const { eventHashes, previousHash } = this.#appendEvents(key, head, {
        address,
        transactionId,
        nextTick: tick,
        events,
      })
      const bundleHash = hashWorldJson('world-round-bundle', { address, roundId, tick, eventHashes, outboxHashes: [] })
      this.#insertCommit(
        key,
        { transactionId, roundId, expectedHeadSeq, expectedTick, nextTick: tick },
        requestHash,
        headSeq,
        bundleHash,
        null,
      )
      this.#db
        .prepare('UPDATE heads SET head_seq=?,tick=?,event_hash=? WHERE address_key=?')
        .run(headSeq, tick, previousHash, key)
      this.#db
        .prepare(
          `INSERT INTO branch_audit_events(address_key,operation,correlation_id,details_json,operational_time_ms)
        VALUES (?,'branch.manifest-upgraded',?,?,?)`,
        )
        .run(
          key,
          correlationId,
          worldJsonText({ transactionId, roundId, headSeq, tick, bundleHash, ...data }),
          this.operationalNow(),
        )
      this.faultInjector?.hit('store.before-commit')
      this.#db.exec('COMMIT')
      return { status: 'upgraded', headSeq, tick, bundleHash, manifestHash: toManifestHash, revisionId, upgradeKind }
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  /** Admission has already succeeded. Recovery and branch barriers must agree about unfinished work. */
  hasAcceptedPlayerWork(address: WorldAddress): boolean {
    const key = worldAddressKey(address)
    return (
      this.#db
        .prepare(
          `
        SELECT 1 FROM round_inbox WHERE address_key = ? AND status IN ('pending', 'claimed')
        UNION ALL SELECT 1 FROM player_input_jobs WHERE address_key = ?
          AND status IN ('received','prepared','dispatch_started','response_received','validated','round_enqueued') LIMIT 1
      `,
        )
        .get(key, key) !== undefined
    )
  }

  hasPendingCriticalDelivery(address: WorldAddress): boolean {
    return (
      this.#db
        .prepare(
          `SELECT 1 FROM outbox WHERE address_key=? AND critical=1 AND delivery_status IN ('pending','inflight') LIMIT 1`,
        )
        .get(worldAddressKey(address)) !== undefined
    )
  }

  #isTransactionEnd(event: StoredWorldEvent): boolean {
    return (
      this.#db
        .prepare('SELECT 1 FROM round_commits WHERE transaction_id = ? AND address_key = ? AND head_seq = ?')
        .get(event.transactionId, worldAddressKey(event.address), event.seq) !== undefined
    )
  }

  /** A writable child inherits complete transactions. Historical reads can still stop at any event. */
  forkBranch(parent: WorldAddress, child: WorldAddress, forkSeq: number, noticeCursor?: NoticeCursor): void {
    this.#forkBranch(parent, child, forkSeq, 'open', noticeCursor)
  }

  /** Fork an active source while its administrative gate is durably draining. */
  forkDrainedBranch(
    parent: WorldAddress,
    child: WorldAddress,
    forkSeq: number,
    noticeCursor?: NoticeCursor | 'latest',
  ): void {
    this.#forkBranch(parent, child, forkSeq, 'draining', noticeCursor)
  }

  #forkBranch(
    parent: WorldAddress,
    child: WorldAddress,
    forkSeq: number,
    requiredAdmission: 'open' | 'draining',
    requestedCut?: NoticeCursor | 'latest',
  ): void {
    if (parent.tenantId !== child.tenantId || parent.worldId !== child.worldId) {
      throw new TypeError('child branch must remain in the parent tenant and world')
    }
    const parentKey = worldAddressKey(parent)
    const childKey = worldAddressKey(child)
    this.#auditLog().record(childKey, 'world.branch.fork.requested', `fork:${child.branchId}`, {
      parent,
      child,
      forkSeq,
    })
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const control = this.#db
        .prepare(
          `
        SELECT admission_state, lifecycle_state, runtime_phase FROM branch_controls WHERE address_key = ?
      `,
        )
        .get(parentKey) as
        | {
            admission_state: 'open' | 'draining'
            lifecycle_state: 'active' | 'archived'
            runtime_phase: 'active' | 'maintenance' | 'quarantined' | 'archived'
          }
        | undefined
      if (control === undefined) throw new Error(`unknown world branch ${parentKey}`)
      if (
        control.lifecycle_state !== 'active' ||
        control.runtime_phase !== 'active' ||
        control.admission_state !== requiredAdmission
      ) {
        failWorld({
          errorCode: control.runtime_phase === 'quarantined' ? 'BRANCH_QUARANTINED' : 'BRANCH_DRAINING',
          category: 'admin',
          message:
            control.runtime_phase === 'quarantined'
              ? 'branch is quarantined'
              : control.lifecycle_state === 'archived'
                ? 'branch is archived'
                : `branch fork requires admission state ${requiredAdmission}`,
          retryable: control.lifecycle_state !== 'archived',
          correlationId: `fork:${child.branchId}`,
          address: parent,
        })
      }
      if (this.hasAcceptedPlayerWork(parent)) {
        failWorld({
          errorCode: 'BRANCH_DRAINING',
          category: 'admin',
          message: 'branch fork requires no pending or claimed Round',
          retryable: true,
          correlationId: `fork:${child.branchId}`,
          address: parent,
        })
      }
      const parentHead = this.#headRow(parentKey)
      if (!Number.isSafeInteger(forkSeq) || forkSeq < 0 || forkSeq > parentHead.head_seq) {
        throw new RangeError(`forkSeq ${forkSeq} is outside parent head ${parentHead.head_seq}`)
      }
      if (requestedCut === 'latest' && forkSeq !== parentHead.head_seq) throw new Error('分叉时当前游戏头已改变。')
      const noticeCursor = resolveForkNoticeCursor(this.#db, parentKey, forkSeq, requestedCut)
      const forkEvent = forkSeq === 0 ? undefined : this.#readEventsByKey(parentKey, forkSeq - 1, forkSeq)[0]
      if (forkSeq !== 0 && forkEvent === undefined) throw new Error(`fork event ${forkSeq} is missing`)
      if (forkEvent && !this.#isTransactionEnd(forkEvent)) {
        if (noticeCursor) assertNoticeForkBoundary(this.#db, forkEvent.transactionId, forkSeq)
        throw new RangeError('forkSeq must end a complete transaction')
      }
      const inherited = this.#readManifestByKey(parentKey, parent)
      if (forkSeq === 0 && inherited) throw new Error('a fork must include the complete activation')
      if (this.#branchDepth(parentKey) >= 8) {
        failWorld({
          errorCode: 'BRANCH_DEPTH_LIMIT',
          category: 'admin',
          message: 'branch depth limit 8 would be exceeded',
          retryable: false,
          correlationId: `fork:${child.branchId}`,
          address: child,
        })
      }
      this.#db
        .prepare(
          `
        INSERT INTO branches(address_key, tenant_id, world_id, branch_id, parent_address_key, fork_seq)
        VALUES (?, ?, ?, ?, ?, ?)
      `,
        )
        .run(childKey, child.tenantId, child.worldId, child.branchId, parentKey, forkSeq)
      if (noticeCursor) {
        this.#db
          .prepare(
            `INSERT INTO experimental_pending_notices(address_key, metadata_seq, world_seq, request_id, receipt_json)
          SELECT ?, metadata_seq, world_seq, request_id, receipt_json FROM experimental_pending_notices
          WHERE address_key=? AND metadata_seq<=?`,
          )
          .run(childKey, parentKey, noticeCursor.metadataSeq)
      }
      this.#db
        .prepare(`INSERT INTO heads(address_key, head_seq, tick, event_hash) VALUES (?, ?, ?, ?)`)
        .run(childKey, forkSeq, forkEvent?.tick ?? 0, forkEvent?.eventHash ?? 'genesis')
      this.#db
        .prepare(
          `INSERT INTO branch_controls(address_key, admission_state, lifecycle_state, reason, revision) VALUES (?, 'open', 'active', NULL, 0)`,
        )
        .run(childKey)
      this.#db
        .prepare(
          `
        INSERT INTO branch_audit_events(address_key, operation, correlation_id, details_json, operational_time_ms)
        VALUES (?, 'branch.forked', ?, ?, ?)
      `,
        )
        .run(
          childKey,
          `fork:${child.branchId}`,
          worldJsonText({ parent, forkSeq, ...(noticeCursor ? { noticeCursor } : {}) }),
          this.operationalNow(),
        )
      this.#db.exec('COMMIT')
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  /** Atomically commit every authoritative effect of one accepted Round. */
  async commitRound(
    request: CommitRoundRequest,
    externalSettlement?: ExternalSettlementCommit,
    internal?: typeof clockCommit | typeof deferredCommit | typeof mindPolicyCommit,
  ): Promise<CommitRoundResult> {
    if (request.events.some(event => event.eventType === PACK_UPGRADED_EVENT))
      throw new TypeError('pack upgrade is owned by the core')
    if (request.events.length === 0) throw new TypeError('a committed round requires at least one event')
    if (request.nextTick !== request.expectedTick + 1)
      throw new TypeError('a committed round advances exactly one tick')
    const addressKey = worldAddressKey(request.address)
    const cognitiveJobs = [...(request.cognitiveJobs ?? [])].sort((left, right) =>
      compareWorldText(left.characterId, right.characterId),
    )
    if (new Set(cognitiveJobs.map(job => job.characterId)).size !== cognitiveJobs.length) {
      throw new TypeError('cognitive job characterId values must be unique within one Round')
    }
    const activeManifest = this.#readManifestByKey(addressKey, request.address)
    if (activeManifest !== undefined) assertManifestEvents(activeManifest.manifest, request.events)
    if (internal !== mindPolicyCommit && request.events.some(event => event.eventType === mindPolicyEvent))
      throw new TypeError('mind policy is owned by the core')
    const checkpoints = request.events.filter(event => event.eventType === clockEvent)
    if (checkpoints.length && (internal !== clockCommit || checkpoints.length !== 1))
      throw new TypeError('logical time is owned by the core')
    if (
      internal !== clockCommit &&
      internal !== deferredCommit &&
      request.events.some(event => event.eventType === deferredEvent)
    )
      throw new TypeError('deferred work is owned by the core')
    const authorityText =
      request.authority === undefined
        ? null
        : request.authority.source === 'host.world-events/v1'
          ? worldJsonText(request.authority)
          : packRecord(worldJsonText(request.authority))
    const authorityHash =
      request.authority === undefined ? null : hashWorldJson('world-round-authority', request.authority)
    const requestHash = hashWorldJson('world-round-commit-request', {
      address: request.address,
      transactionId: request.transactionId,
      roundId: request.roundId,
      expectedHeadSeq: request.expectedHeadSeq,
      expectedTick: request.expectedTick,
      nextTick: request.nextTick,
      events: request.events,
      outbox: request.outbox,
      ...(cognitiveJobs.length === 0 ? {} : { cognitiveJobs }),
      ...(authorityHash === null ? {} : { authorityHash }),
      ...(externalSettlement === undefined ? {} : { externalSettlement: { ...externalSettlement } }),
    })

    this.#db.exec('BEGIN IMMEDIATE')
    let result: CommitRoundResult
    try {
      this.#assertRuntime(addressKey)
      const replay = this.#db
        .prepare(
          `
        SELECT request_hash, head_seq, tick, bundle_hash FROM round_commits WHERE transaction_id = ?
      `,
        )
        .get(request.transactionId) as
        | { request_hash: WorldHash; head_seq: number; tick: number; bundle_hash: WorldHash }
        | undefined
      if (replay !== undefined) {
        if (replay.request_hash !== requestHash) {
          failWorld({
            errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
            category: 'admission',
            message: 'transactionId is already bound to another Round request',
            retryable: false,
            correlationId: request.correlationId,
            address: request.address,
            roundId: request.roundId,
          })
        }
        this.#db.exec('COMMIT')
        return {
          status: 'already_committed',
          headSeq: replay.head_seq,
          tick: replay.tick,
          bundleHash: replay.bundle_hash,
        }
      }

      // A pending computation may outlive its request, even on another local connection.
      if (
        (internal || request.events.some(event => event.eventType === 'character.reflect')) &&
        anchored.has(this[branchScope](request.address))
      )
        throw new SettlementClosedError('outside the active settlement window')
      this.#assertCommitAdmission(addressKey, request)

      this.#assertWriterLease(addressKey, request)

      const head = this.#headRow(addressKey)
      if (head.head_seq !== request.expectedHeadSeq || head.tick !== request.expectedTick) {
        failWorld({
          errorCode: 'WRITER_LEASE_LOST',
          category: 'runtime',
          message: 'branch head changed before Round commit',
          retryable: true,
          correlationId: request.correlationId,
          address: request.address,
          roundId: request.roundId,
          details: { actualHeadSeq: head.head_seq, actualTick: head.tick },
        })
      }

      if (checkpoints.length) {
        const time = (checkpoints[0]!.data as WorldJsonObject).time
        if (typeof time !== 'number' || !Number.isSafeInteger(time) || time <= this.logicalTime(request.address))
          throw new RangeError('logical time must advance')
      }
      const { eventHashes, previousHash } = this.#appendEvents(addressKey, head, request)

      const finalHeadSeq = head.head_seq + request.events.length
      const outboxHashes = request.outbox.map(item => {
        const payloadHash = hashWorldJson('world-outbox-payload', item.payload)
        this.#db
          .prepare(
            `
          INSERT INTO outbox(delivery_id, address_key, session_id, world_seq, payload_hash, payload_json, critical, transaction_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `,
          )
          .run(
            item.deliveryId,
            addressKey,
            item.sessionId,
            finalHeadSeq,
            payloadHash,
            worldJsonText(item.payload),
            item.critical ? 1 : 0,
            request.transactionId,
          )
        return payloadHash
      })
      const bundleHash = hashWorldJson('world-round-bundle', {
        address: request.address,
        roundId: request.roundId,
        tick: request.nextTick,
        eventHashes,
        outboxHashes,
        ...(authorityHash === null ? {} : { authorityHash }),
      })
      if (authorityHash !== null) {
        this.#db
          .prepare(
            `
          INSERT INTO round_authority(transaction_id, address_key, round_id, authority_hash, authority_json)
          VALUES (?, ?, ?, ?, ?)
        `,
          )
          .run(request.transactionId, addressKey, request.roundId, authorityHash, authorityText)
      }
      this.#insertCommit(addressKey, request, requestHash, finalHeadSeq, bundleHash, authorityHash)
      for (const job of cognitiveJobs) {
        const identity = {
          address: request.address,
          transactionId: request.transactionId,
          characterId: job.characterId,
          asOfWorldSeq: finalHeadSeq,
        }
        const jobId = deterministicId('world-cognitive-job-id', identity)
        const jobHash = hashWorldJson('world-cognitive-job', { jobId, ...identity })
        this.#db
          .prepare(
            `
          INSERT INTO world_cognitive_jobs(
            job_id, address_key, transaction_id, character_id, as_of_seq, status, attempt_count, last_error, job_hash
          ) VALUES (?, ?, ?, ?, ?, 'pending', 0, NULL, ?)
        `,
          )
          .run(jobId, addressKey, request.transactionId, job.characterId, finalHeadSeq, jobHash)
      }
      this.#db
        .prepare(`UPDATE heads SET head_seq = ?, tick = ?, event_hash = ? WHERE address_key = ?`)
        .run(finalHeadSeq, request.nextTick, previousHash, addressKey)
      this.#db
        .prepare(
          `
        INSERT INTO branch_audit_events(address_key, operation, correlation_id, details_json, operational_time_ms)
        VALUES (?, 'round.committed', ?, ?, ?)
      `,
        )
        .run(
          addressKey,
          request.correlationId,
          worldJsonText({
            transactionId: request.transactionId,
            roundId: request.roundId,
            bundleHash,
            authorityHash,
            headSeq: finalHeadSeq,
            tick: request.nextTick,
            ...request.operationalSummary,
          }),
          this.operationalNow(),
        )
      recordCommittedExternalActions(this.#db, request.address, request.events)
      if (externalSettlement !== undefined) settleExternalAction(this.#db, addressKey, externalSettlement)
      this.faultInjector?.hit('store.before-commit')
      this.#db.exec('COMMIT')
      result = { status: 'committed', headSeq: finalHeadSeq, tick: request.nextTick, bundleHash }
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
    this.faultInjector?.hit('store.after-commit')
    return result
  }

  /** Read the branch head or fail closed for an unknown address. */
  head(address: WorldAddress): {
    readonly headSeq: number
    readonly tick: number
    readonly eventHash: WorldHash | 'genesis'
  } {
    const key = worldAddressKey(address)
    const row = this.#headRow(key)
    return { headSeq: row.head_seq, tick: row.tick, eventHash: row.event_hash }
  }

  /** Resolve just the hash that binds a derived cache to its effective prefix, without parsing prior event bodies. */
  eventHashAt(address: WorldAddress, seq: number): WorldHash | 'genesis' | undefined {
    if (!Number.isSafeInteger(seq) || seq < 0) return undefined
    const head = this.head(address)
    if (seq === head.headSeq) return head.eventHash
    if (seq > head.headSeq) return undefined
    if (seq === 0) return 'genesis'
    const [owner] = this.#eventRangesByKey(worldAddressKey(address), seq - 1, seq)
    const row = this.#db
      .prepare('SELECT event_hash FROM events WHERE address_key=? AND seq=?')
      .get(owner!.addressKey, seq)
    if (!row) this.#invalidBranchIntegrity(address, 'effective prefix event is missing')
    return row.event_hash as WorldHash
  }

  /** Read effective inherited history through asOfSeq. */
  readEvents(address: WorldAddress, asOfSeq = Number.MAX_SAFE_INTEGER): StoredWorldEvent[] {
    return this.#readRange(address, 0, asOfSeq)
  }

  /** Immutable exact prefix for internal reducers. Public reads still return owned arrays. */
  readEventPrefix(address: WorldAddress, asOfSeq = Number.MAX_SAFE_INTEGER): readonly StoredWorldEvent[] {
    return this.#readRange(address, 0, asOfSeq, undefined, true)
  }

  #readRange(
    address: WorldAddress,
    afterSeq: number,
    asOfSeq: number,
    types?: readonly string[],
    share = false,
  ): StoredWorldEvent[] {
    const scope = eventReadScope.getStore()
    const key = worldAddressKey(address)
    if (!scope?.active || this.#db.isTransaction) return this.#readEventsByKey(key, afterSeq, asOfSeq, types)
    const head = this.head(address)
    const throughSeq = Math.max(0, Math.min(asOfSeq, head.headSeq))
    let branches = scope.prefixes.get(this.#database)
    if (!branches) scope.prefixes.set(this.#database, (branches = new Map()))
    let prefix = branches.get(key)
    const previous = this.#database.previousRead
    // Each operation owns its cursor. Only the frozen rows and their fold checkpoints are shared.
    if (!prefix && previous?.key === key) prefix = { ...previous.prefix }
    const discard = (stale: EventReadPrefix) => {
      branches.delete(key)
      for (const [reader, pending] of scope.pendingRows) if (pending.prefix === stale) scope.pendingRows.delete(reader)
      if (
        previous?.key === key &&
        previous.prefix.events === stale.events &&
        this.#database.previousRead?.prefix === previous.prefix
      )
        delete this.#database.previousRead
    }
    if (
      prefix &&
      (head.headSeq < prefix.head.headSeq ||
        (head.headSeq === prefix.head.headSeq &&
          (head.eventHash !== prefix.head.eventHash || head.tick !== prefix.head.tick)) ||
        (head.headSeq > prefix.head.headSeq &&
          throughSeq <= prefix.throughSeq &&
          prefix.throughSeq > 0 &&
          this.eventHashAt(address, prefix.throughSeq) !== prefix.events.at(-1)!.eventHash))
    ) {
      discard(prefix)
      prefix = undefined
    }
    // A narrow suffix on a cold connection must not materialize the whole history.
    if (!prefix && afterSeq > 0) {
      const rows = this.#readEventsByKey(key, afterSeq, throughSeq, types)
      rows.forEach(freezeEventValue)
      return rows
    }
    prefix ??= { head, throughSeq: 0, events: [] }
    if (throughSeq > prefix.throughSeq) {
      const added = this.#readEventsByKey(key, prefix.throughSeq, throughSeq)
      if (prefix.throughSeq && added[0]?.previousHash !== prefix.events.at(-1)?.eventHash) {
        // A different lineage has replaced this prefix. Discard all derived hash identities too.
        discard(prefix)
        return this.#readRange(address, afterSeq, asOfSeq, types, share)
      }
      let previousHash = prefix.events.at(-1)?.eventHash ?? 'genesis'
      for (const [index, event] of added.entries()) {
        if (event.seq !== prefix.throughSeq + index + 1 || event.previousHash !== previousHash)
          this.#invalidBranchIntegrity(address, 'appended Event chain is divergent')
        previousHash = event.eventHash
        freezeEventValue(event)
      }
      if (
        prefix.throughSeq + added.length !== throughSeq ||
        (throughSeq === head.headSeq && previousHash !== head.eventHash)
      )
        this.#invalidBranchIntegrity(address, 'Branch Head does not match appended Events')
      prefix.events = extendCommitted(prefix.events, added)
      prefix.throughSeq = throughSeq
    }
    prefix.head = head
    branches.set(key, prefix)
    // Keep publication independent of mutations to a caller-owned address across awaits.
    if (scope.pendingRows.get(this)?.prefix !== prefix)
      scope.pendingRows.set(this, { key, address: { ...address }, prefix })
    if (share && throughSeq === prefix.throughSeq && throughSeq > 0) return prefix.events
    if (!types) return prefix.events.slice(afterSeq, throughSeq)
    const rows: StoredWorldEvent[] = []
    for (let i = afterSeq; i < throughSeq; i++) {
      const event = prefix.events[i]!
      if (types.includes(event.eventType)) rows.push(event)
    }
    return rows
  }

  /** Return only store-owned, WorldJson-validated frozen rows, never a caller's draft or the cache array. */
  [matchProjectionRead](
    address: WorldAddress,
    at: number,
    rows: readonly StoredWorldEvent[],
    types: ReadonlySet<string>,
  ): { prefix: EventReadPrefix; events: StoredWorldEvent[] } | undefined {
    const scope = eventReadScope.getStore()
    if (!scope?.active) return
    const prefix = scope.prefixes.get(this.#database)?.get(worldAddressKey(address))
    if (!prefix || prefix.throughSeq < at || !rows.length) return
    const exact: StoredWorldEvent[] = []
    for (const event of prefix.events) {
      if (event.seq > at) break
      if (!types.has(event.eventType)) continue
      if (event !== rows[exact.length] || !Number.isSafeInteger(event.seq)) return
      exact.push(event)
    }
    return exact.length === rows.length ? { prefix, events: exact } : undefined
  }

  /** Read timestamps in the effective branch prefix without loading event payloads. */
  readEventTicks(address: WorldAddress, asOfSeq: number, afterSeq = 0): Pick<StoredWorldEvent, 'seq' | 'tick'>[] {
    if (!Number.isSafeInteger(asOfSeq) || asOfSeq < 0 || asOfSeq > this.head(address).headSeq) {
      throw new RangeError('invalid event timestamp prefix')
    }
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || afterSeq > asOfSeq)
      throw new RangeError('invalid timestamp range')
    return this.#eventRangesByKey(worldAddressKey(address), afterSeq, asOfSeq).flatMap(
      range =>
        this.#db
          .prepare(
            `
        SELECT seq, tick FROM events WHERE address_key = ? AND seq > ? AND seq <= ? ORDER BY seq
      `,
          )
          .all(range.addressKey, range.afterSeq, range.asOfSeq) as Pick<StoredWorldEvent, 'seq' | 'tick'>[],
    )
  }

  /** Read only one effective Event range; callers may additionally restrict the stable event vocabulary. */
  readEventsRange(
    address: WorldAddress,
    afterSeq: number,
    asOfSeq: number,
    eventTypes?: readonly string[],
  ): StoredWorldEvent[] {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || !Number.isSafeInteger(asOfSeq) || asOfSeq < afterSeq) {
      throw new RangeError('Event range bounds must be ordered non-negative safe integers')
    }
    const normalizedTypes = eventTypes === undefined ? undefined : [...new Set(eventTypes)].sort(compareWorldText)
    if (normalizedTypes?.some(value => value.length === 0 || value.trim() !== value)) {
      throw new TypeError('Event range types must be non-empty, unpadded strings')
    }
    if (normalizedTypes?.length === 0) return []
    return this.#readRange(address, afterSeq, asOfSeq, normalizedTypes)
  }

  /** Read committed Outbox items for one branch. */
  readOutbox(address: WorldAddress): StoredOutboxItem[] {
    const key = worldAddressKey(address)
    const rows = this.#db
      .prepare(
        `
      SELECT delivery_id, session_id, world_seq, payload_hash, payload_json, critical
      FROM outbox WHERE address_key = ? ORDER BY world_seq, delivery_id
    `,
      )
      .all(key) as Array<{
      delivery_id: StoredOutboxItem['deliveryId']
      session_id: StoredOutboxItem['sessionId']
      world_seq: number
      payload_hash: WorldHash
      payload_json: string
      critical: number
    }>
    return rows.map(row => ({
      deliveryId: row.delivery_id,
      sessionId: row.session_id,
      address,
      worldSeq: row.world_seq,
      payloadHash: row.payload_hash,
      payload: parseWorldJson(row.payload_json),
      critical: row.critical === 1,
    }))
  }

  /** Read hash-verified derived-state jobs created by committed local Rounds. */
  readCognitiveJobs(address: WorldAddress, includeCompleted = false): StoredCognitiveJob[] {
    const addressKey = worldAddressKey(address)
    const rows = this.#db
      .prepare(
        `
      SELECT job_id, transaction_id, character_id, as_of_seq, status, attempt_count, last_error, job_hash
      FROM world_cognitive_jobs
      WHERE address_key = ? ${includeCompleted ? '' : "AND status IN ('pending','failed')"}
      ORDER BY as_of_seq, character_id, job_id
    `,
      )
      .all(addressKey) as Array<{
      job_id: string
      transaction_id: TransactionId
      character_id: StoredCognitiveJob['characterId']
      as_of_seq: number
      status: StoredCognitiveJob['status']
      attempt_count: number
      last_error: string | null
      job_hash: WorldHash
    }>
    return rows.map(row => {
      const expected = hashWorldJson('world-cognitive-job', {
        jobId: row.job_id,
        address,
        transactionId: row.transaction_id,
        characterId: row.character_id,
        asOfWorldSeq: row.as_of_seq,
      })
      if (expected !== row.job_hash) {
        failWorld({
          errorCode: 'BUNDLE_HASH_MISMATCH',
          category: 'integrity',
          message: 'World cognitive job hash is divergent',
          retryable: false,
          correlationId: `cognitive-job:${row.job_id}`,
          address,
        })
      }
      return {
        jobId: row.job_id,
        address,
        transactionId: row.transaction_id,
        characterId: row.character_id,
        asOfWorldSeq: row.as_of_seq,
        status: row.status,
        attemptCount: row.attempt_count,
        lastError: row.last_error,
        jobHash: row.job_hash,
      }
    })
  }

  /** Fence and record one idempotent cross-database cognitive worker attempt. */
  recordCognitiveJobResult(
    address: WorldAddress,
    jobId: string,
    ownerId: string,
    fencingToken: number,
    status: 'completed' | 'failed',
    error: string | null,
    correlationId: string,
  ): void {
    const addressKey = worldAddressKey(address)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const lease = this.#db
        .prepare(
          `
        SELECT owner_id, fencing_token, expires_at_ms FROM writer_leases WHERE address_key = ?
      `,
        )
        .get(addressKey) as { owner_id: string; fencing_token: number; expires_at_ms: number } | undefined
      if (
        lease === undefined ||
        lease.owner_id !== ownerId ||
        lease.fencing_token !== fencingToken ||
        lease.expires_at_ms <= this.operationalNow()
      ) {
        failWorld({
          errorCode: 'WRITER_LEASE_LOST',
          category: 'runtime',
          message: 'cognitive worker lost its database writer lease',
          retryable: true,
          correlationId,
          address,
          details: { suppliedFencingToken: fencingToken },
        })
      }
      const current = this.#db
        .prepare(
          `
        SELECT status FROM world_cognitive_jobs WHERE address_key = ? AND job_id = ?
      `,
        )
        .get(addressKey, jobId) as { status: StoredCognitiveJob['status'] } | undefined
      if (current === undefined) throw new Error('World cognitive job is missing')
      if (current.status === 'completed') {
        if (status !== 'completed') throw new Error('completed cognitive job cannot regress')
        this.#db.exec('COMMIT')
        return
      }
      this.#db
        .prepare(
          `
        UPDATE world_cognitive_jobs
        SET status = ?, attempt_count = attempt_count + 1, last_error = ?
        WHERE address_key = ? AND job_id = ?
      `,
        )
        .run(status, error, addressKey, jobId)
      this.#db.exec('COMMIT')
    } catch (caught: unknown) {
      rollbackAndThrow(this.#db, caught)
    }
  }

  /** Persist a no-Round admission clarification and its audit record idempotently. */
  recordClarification(
    address: WorldAddress,
    idempotencyKey: string,
    input: WorldJsonValue,
    result: WorldJsonValue,
    correlationId: string,
  ): WorldJsonValue {
    const addressKey = worldAddressKey(address)
    const inputHash = hashWorldJson('round-clarification-input', input)
    const resultHash = hashWorldJson('round-clarification-result', result)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.#db
        .prepare(
          `
        SELECT input_hash, result_hash, result_json FROM round_clarifications
        WHERE address_key = ? AND idempotency_key = ?
      `,
        )
        .get(addressKey, idempotencyKey) as
        | {
            input_hash: WorldHash
            result_hash: WorldHash
            result_json: string
          }
        | undefined
      if (existing !== undefined) {
        if (existing.input_hash !== inputHash) {
          failWorld({
            errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
            category: 'admission',
            message: 'clarification idempotencyKey is already bound to another input',
            retryable: false,
            correlationId,
            address,
          })
        }
        const stored = parseWorldJson(existing.result_json)
        if (existing.result_hash !== hashWorldJson('round-clarification-result', stored)) {
          failWorld({
            errorCode: 'BUNDLE_HASH_MISMATCH',
            category: 'integrity',
            message: 'durable clarification result hash is divergent',
            retryable: false,
            correlationId,
            address,
          })
        }
        this.#db.exec('COMMIT')
        return stored
      }
      assertUnusedPlayerKey(this.#db, address, idempotencyKey, correlationId)
      this.#assertAdmissionOpen(addressKey, correlationId, address)
      const now = this.operationalNow()
      this.#db
        .prepare(
          `
        INSERT INTO round_clarifications(
          address_key, idempotency_key, input_hash, input_json, result_hash, result_json, correlation_id, operational_time_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          addressKey,
          idempotencyKey,
          inputHash,
          worldJsonText(input),
          resultHash,
          worldJsonText(result),
          correlationId,
          now,
        )
      this.#db
        .prepare(
          `
        INSERT INTO branch_audit_events(address_key, operation, correlation_id, details_json, operational_time_ms)
        VALUES (?, 'round.clarified', ?, ?, ?)
      `,
        )
        .run(addressKey, correlationId, worldJsonText({ idempotencyKey, inputHash, resultHash }), now)
      this.#db.exec('COMMIT')
      return result
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  readClarification(
    address: WorldAddress,
    idempotencyKey: string,
    input?: WorldJsonValue,
    correlationId = `clarification:${idempotencyKey}`,
  ): WorldJsonValue | undefined {
    const row = this.#db
      .prepare(
        `
      SELECT input_hash, result_hash, result_json FROM round_clarifications WHERE address_key = ? AND idempotency_key = ?
    `,
      )
      .get(worldAddressKey(address), idempotencyKey) as
      | {
          input_hash: WorldHash
          result_hash: WorldHash
          result_json: string
        }
      | undefined
    if (row === undefined) return undefined
    if (input !== undefined && row.input_hash !== hashWorldJson('round-clarification-input', input)) {
      failWorld({
        errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
        category: 'admission',
        message: 'clarification idempotencyKey is already bound to another input',
        retryable: false,
        correlationId,
        address,
      })
    }
    const result = parseWorldJson(row.result_json)
    if (row.result_hash !== hashWorldJson('round-clarification-result', result)) {
      failWorld({
        errorCode: 'BUNDLE_HASH_MISMATCH',
        category: 'integrity',
        message: 'durable clarification result hash is divergent',
        retryable: false,
        correlationId,
        address,
      })
    }
    return result
  }

  /** Return the frozen base boundary used by an already committed transaction. */
  roundBase(
    transactionId: CommitRoundRequest['transactionId'],
  ): { readonly headSeq: number; readonly tick: number } | undefined {
    const row = this.#db
      .prepare(
        `
      SELECT base_head_seq, base_tick FROM round_commits WHERE transaction_id = ?
    `,
      )
      .get(transactionId) as { base_head_seq: number; base_tick: number } | undefined
    return row === undefined ? undefined : { headSeq: row.base_head_seq, tick: row.base_tick }
  }

  /** Read same-transaction operational reconciliation intent for one committed Round. */
  committedRoundOperationalSummary(address: WorldAddress, transactionId: TransactionId): WorldJsonObject | undefined {
    const rows = this.#db
      .prepare(
        `
      SELECT details_json FROM branch_audit_events
      WHERE address_key = ? AND operation = 'round.committed' ORDER BY audit_seq
    `,
      )
      .all(worldAddressKey(address)) as Array<{ details_json: string }>
    const matches = rows
      .map(row => parseWorldJson(row.details_json))
      .filter((value): value is WorldJsonObject => {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
        return (value as WorldJsonObject).transactionId === transactionId
      })
    if (matches.length > 1) {
      this.#invalidCommittedRound(address, transactionId, 'committed Round has divergent operational summaries')
    }
    return matches[0]
  }

  /** Read the authoritative outcome of one transaction without recomputing Provider proposals. */
  committedRound(address: WorldAddress, transactionId: TransactionId): CommittedRoundRecord | undefined {
    return this.#committedRound(address, transactionId)
  }

  #committedRound(
    address: WorldAddress,
    transactionId: TransactionId,
    deliveries?: readonly RoundDelivery[],
  ): CommittedRoundRecord | undefined {
    const addressKey = worldAddressKey(address)
    const row = this.#db
      .prepare(
        `
      SELECT round_id, base_head_seq, base_tick, head_seq, tick, bundle_hash, authority_hash
      FROM round_commits WHERE transaction_id = ? AND address_key = ?
    `,
      )
      .get(transactionId, addressKey) as
      | {
          round_id: CommitRoundRequest['roundId']
          base_head_seq: number
          base_tick: number
          head_seq: number
          tick: number
          bundle_hash: WorldHash
          authority_hash: WorldHash | null
        }
      | undefined
    if (row === undefined) return undefined
    const events = this.#db
      .prepare(
        `
      SELECT seq, tick, event_type, event_version, data_json, previous_hash, event_hash, transaction_id, event_ordinal
      FROM events WHERE address_key = ? AND transaction_id = ? ORDER BY event_ordinal
    `,
      )
      .all(addressKey, transactionId) as unknown as EventRow[]
    const outbox =
      deliveries ??
      (this.#db
        .prepare(
          'SELECT world_seq, payload_hash FROM outbox WHERE address_key = ? AND transaction_id = ? ORDER BY rowid',
        )
        .all(addressKey, transactionId) as unknown as RoundDelivery[])
    if (
      events.length === 0 ||
      events.length !== row.head_seq - row.base_head_seq ||
      events.some(
        (event, index) =>
          event.seq !== row.base_head_seq + index + 1 || event.tick !== row.tick || event.event_ordinal !== index,
      ) ||
      outbox.some(item => item.world_seq !== row.head_seq)
    ) {
      this.#invalidCommittedRound(address, transactionId, 'committed Round boundaries are inconsistent')
    }
    let previousHash = events[0]!.previous_hash
    const eventHashes: WorldHash[] = []
    for (const event of events) {
      if (event.previous_hash !== previousHash) {
        this.#invalidCommittedRound(address, transactionId, 'committed Round event chain is discontinuous')
      }
      const data = parseWorldJson(event.data_json)
      const eventHash = hashWorldJson('world-event-envelope', {
        address,
        seq: event.seq,
        tick: event.tick,
        eventType: event.event_type,
        eventVersion: event.event_version,
        data,
        previousHash: event.previous_hash,
        transactionId,
        eventOrdinal: event.event_ordinal,
      })
      if (event.event_hash !== eventHash) {
        this.#invalidCommittedRound(address, transactionId, 'committed Round event hash is divergent')
      }
      eventHashes.push(eventHash)
      previousHash = eventHash
    }
    const authority = this.#authorityRow(transactionId, address)
    if (
      (row.authority_hash === null) !== (authority === undefined) ||
      (authority !== undefined &&
        (authority.authorityHash !== row.authority_hash || authority.roundId !== row.round_id))
    ) {
      this.#invalidCommittedRound(address, transactionId, 'committed Round authority binding is divergent')
    }
    const bundleHash = hashWorldJson('world-round-bundle', {
      address,
      roundId: row.round_id,
      tick: row.tick,
      eventHashes,
      outboxHashes: outbox.map(item => item.payload_hash),
      ...(row.authority_hash === null ? {} : { authorityHash: row.authority_hash }),
    })
    if (bundleHash !== row.bundle_hash) {
      this.#invalidCommittedRound(address, transactionId, 'committed Round bundle hash is divergent')
    }
    return {
      transactionId,
      roundId: row.round_id,
      baseHeadSeq: row.base_head_seq,
      baseTick: row.base_tick,
      headSeq: row.head_seq,
      tick: row.tick,
      bundleHash: row.bundle_hash,
      events: events.map(event => ({
        address,
        seq: event.seq,
        tick: event.tick,
        eventType: event.event_type,
        eventVersion: event.event_version,
        data: parseWorldJson(event.data_json),
        previousHash: event.previous_hash,
        eventHash: event.event_hash,
        transactionId: event.transaction_id as TransactionId,
        eventOrdinal: event.event_ordinal,
      })),
    }
  }

  /** Read a hash-verified authority record only when its transaction is effective on this Branch. */
  readRoundAuthority(address: WorldAddress, transactionId: TransactionId): StoredRoundAuthority | undefined {
    if (!this.#transactionIsEffective(worldAddressKey(address), transactionId)) return undefined
    return this.#authorityRow(transactionId, address)
  }

  noticeCommissionsEnabled(): boolean {
    return readPragmaInteger(this.#db, 'user_version') === NOTICE_SCHEMA_VERSION
  }

  /** Only the posting-capable experiment can feed schedules into game settlement. */
  pendingNoticeDefinitions(address: WorldAddress): readonly NoticeReceipt[] {
    if (![POSTING_ONLY_VERSION, NOTICE_SCHEMA_VERSION].includes(readPragmaInteger(this.#db, 'user_version'))) return []
    const key = worldAddressKey(address)
    return noticeReceipts(this.#db, key, this.#headRow(key).head_seq)
  }

  /** Verify the effective Event chain, Head, local player inputs and every local committed Round without mutating authority. */
  verifyBranchIntegrity(address: WorldAddress): BranchIntegrityReport {
    const addressKey = worldAddressKey(address)
    const head = this.head(address)
    const events = this.#readEventsByKey(addressKey, 0, head.headSeq)
    let previousHash: WorldHash | 'genesis' = 'genesis'
    let tick = 0
    for (const [index, event] of events.entries()) {
      const expectedHash = hashWorldJson('world-event-envelope', {
        address: event.address,
        seq: event.seq,
        tick: event.tick,
        eventType: event.eventType,
        eventVersion: event.eventVersion,
        data: event.data,
        previousHash: event.previousHash,
        transactionId: event.transactionId,
        eventOrdinal: event.eventOrdinal,
      })
      if (
        event.seq !== index + 1 ||
        event.previousHash !== previousHash ||
        event.tick < tick ||
        event.eventHash !== expectedHash
      ) {
        this.#invalidBranchIntegrity(address, 'effective Event chain is divergent')
      }
      previousHash = event.eventHash
      tick = event.tick
    }
    if (events.length !== head.headSeq || previousHash !== head.eventHash || tick !== head.tick) {
      this.#invalidBranchIntegrity(address, 'Branch Head does not match the effective Event chain')
    }
    this.#verifyManifest(address, undefined, events)
    verifyPlayerInputs(this.#db, addressKey)
    const transactions = this.#db
      .prepare(
        `
      SELECT transaction_id FROM round_commits WHERE address_key = ? ORDER BY base_head_seq, transaction_id
    `,
      )
      .all(addressKey) as Array<{ transaction_id: TransactionId }>
    // Stream payloads once. Keep only the small audit columns, in the order used in each bundle.
    const deliveries = this.#db
      .prepare(
        'SELECT transaction_id, world_seq, payload_hash, payload_json FROM outbox WHERE address_key = ? ORDER BY rowid',
      )
      .iterate(addressKey) as unknown as Iterable<
      RoundDelivery & { transaction_id: TransactionId; payload_json: string }
    >
    const byTransaction = new Map<TransactionId, RoundDelivery[]>()
    for (const row of deliveries) {
      readOutboxPayload(
        row,
        address,
        'branch-integrity:' + addressKey,
        'World Outbox payload differs from the digest bound into the Round bundle hash',
      )
      const item = { world_seq: row.world_seq, payload_hash: row.payload_hash }
      const group = byTransaction.get(row.transaction_id)
      if (group) group.push(item)
      else byTransaction.set(row.transaction_id, [item])
    }
    for (const { transaction_id } of transactions) {
      this.#committedRound(address, transaction_id, byTransaction.get(transaction_id) ?? [])
    }
    const verified = {
      address,
      headSeq: head.headSeq,
      tick: head.tick,
      eventCount: events.length,
      roundCount: transactions.length,
      headEventHash: head.eventHash,
    }
    return {
      headSeq: head.headSeq,
      tick: head.tick,
      eventCount: events.length,
      roundCount: transactions.length,
      verificationHash: hashWorldJson('branch-integrity-verification', verified),
    }
  }

  /** Fail closed before admitting new work to a draining or archived branch. */
  assertAdmissionOpen(address: WorldAddress, correlationId: string): void {
    this.#assertAdmissionOpen(worldAddressKey(address), correlationId, address)
  }

  close(): void {
    eventReadScope.getStore()?.pendingRows.delete(this)
    this.#audit?.close()
    this.#db.close()
    if (--this.#database.handles === 0) {
      this.#database.branches.clear()
      delete this.#database.previousRead
      databases.delete(this.#eventCacheKey)
    }
  }

  #headRow(addressKey: string): HeadRow {
    const row = this.#db
      .prepare(`SELECT head_seq, tick, event_hash FROM heads WHERE address_key = ?`)
      .get(addressKey) as HeadRow | undefined
    if (row === undefined) throw new Error(`unknown world branch ${addressKey}`)
    return row
  }

  #invalidCommittedRound(address: WorldAddress, transactionId: TransactionId, message: string): never {
    failWorld({
      errorCode: 'BUNDLE_HASH_MISMATCH',
      category: 'integrity',
      message,
      retryable: false,
      correlationId: `committed-round:${transactionId}`,
      address,
    })
  }

  #invalidBranchIntegrity(address: WorldAddress, message: string): never {
    failWorld({
      errorCode: 'BUNDLE_HASH_MISMATCH',
      category: 'integrity',
      message,
      retryable: false,
      correlationId: `branch-integrity:${worldAddressKey(address)}`,
      address,
    })
  }

  #authorityRow(transactionId: TransactionId, address: WorldAddress): StoredRoundAuthority | undefined {
    const row = this.#db
      .prepare(
        `
      SELECT round_id, authority_hash, authority_json FROM round_authority WHERE transaction_id = ?
    `,
      )
      .get(transactionId) as
      | { round_id: CommitRoundRequest['roundId']; authority_hash: WorldHash; authority_json: string }
      | undefined
    if (row === undefined) return undefined
    const text = unpackRecord(row.authority_json)
    const authority = parseWorldJson(text)
    if (
      typeof authority !== 'object' ||
      authority === null ||
      Array.isArray(authority) ||
      worldJsonText(authority) !== text ||
      hashWorldJson('world-round-authority', authority) !== row.authority_hash
    ) {
      this.#invalidCommittedRound(address, transactionId, 'committed Round authority content is divergent')
    }
    return {
      transactionId,
      roundId: row.round_id,
      authorityHash: row.authority_hash,
      authority: authority as WorldJsonObject,
    }
  }

  #branchDepth(addressKey: string): number {
    let depth = 0
    let current: string | null = addressKey
    while (current !== null) {
      const row = this.#db.prepare(`SELECT parent_address_key FROM branches WHERE address_key = ?`).get(current) as
        | {
            parent_address_key: string | null
          }
        | undefined
      if (row === undefined) throw new Error(`unknown world branch ${current}`)
      current = row.parent_address_key
      if (current !== null) depth += 1
    }
    return depth
  }

  #assertWriterLease(
    addressKey: string,
    request: Pick<CommitRoundRequest, 'address' | 'writerFencingToken' | 'correlationId' | 'roundId'>,
  ): void {
    const counter = this.#db
      .prepare(`SELECT 1 AS present FROM writer_lease_counters WHERE address_key = ?`)
      .get(addressKey)
    if (counter === undefined) return
    const lease = this.#db
      .prepare(
        `
      SELECT fencing_token, expires_at_ms FROM writer_leases WHERE address_key = ?
    `,
      )
      .get(addressKey) as { fencing_token: number; expires_at_ms: number } | undefined
    const now = this.operationalNow()
    if (lease === undefined || lease.expires_at_ms <= now || request.writerFencingToken !== lease.fencing_token) {
      failWorld({
        errorCode: 'WRITER_LEASE_LOST',
        category: 'runtime',
        message: 'database writer lease is missing, expired, or fenced',
        retryable: true,
        correlationId: request.correlationId,
        address: request.address,
        roundId: request.roundId,
        details: { suppliedFencingToken: request.writerFencingToken ?? 0 },
      })
    }
  }

  #assertAdmissionOpen(addressKey: string, correlationId: string, address: WorldAddress): void {
    const row = this.#db
      .prepare(
        `
      SELECT admission_state, lifecycle_state, runtime_phase FROM branch_controls WHERE address_key = ?
    `,
      )
      .get(addressKey) as
      | {
          admission_state: 'open' | 'draining'
          lifecycle_state: 'active' | 'archived'
          runtime_phase: 'active' | 'maintenance' | 'quarantined' | 'archived'
        }
      | undefined
    if (row === undefined) throw new Error(`unknown world branch ${addressKey}`)
    if (row.admission_state !== 'open' || row.lifecycle_state !== 'active' || row.runtime_phase !== 'active') {
      failWorld({
        errorCode: row.runtime_phase === 'quarantined' ? 'BRANCH_QUARANTINED' : 'BRANCH_DRAINING',
        category: 'admin',
        message:
          row.runtime_phase === 'quarantined'
            ? 'branch is quarantined'
            : row.lifecycle_state === 'archived'
              ? 'branch is archived'
              : 'branch admission is draining',
        retryable: row.lifecycle_state !== 'archived' && row.runtime_phase !== 'quarantined',
        correlationId,
        address,
      })
    }
  }

  #assertCommitAdmission(addressKey: string, request: CommitRoundRequest): void {
    const row = this.#db
      .prepare(
        `
      SELECT admission_state, lifecycle_state, runtime_phase FROM branch_controls WHERE address_key = ?
    `,
      )
      .get(addressKey) as
      | {
          admission_state: 'open' | 'draining'
          lifecycle_state: 'active' | 'archived'
          runtime_phase: 'active' | 'maintenance' | 'quarantined' | 'archived'
        }
      | undefined
    if (row === undefined) throw new Error(`unknown world branch ${addressKey}`)
    if (row.runtime_phase !== 'active') {
      failWorld({
        errorCode: row.runtime_phase === 'quarantined' ? 'BRANCH_QUARANTINED' : 'BRANCH_DRAINING',
        category: 'admin',
        message: `branch runtime phase is ${row.runtime_phase}`,
        retryable: false,
        correlationId: request.correlationId,
        address: request.address,
        roundId: request.roundId,
      })
    }
    const proof = request.admissionProof
    const admitted =
      proof === undefined
        ? undefined
        : (this.#db
            .prepare(
              `
      SELECT input_hash, commit_transaction_id FROM round_inbox
      WHERE address_key = ? AND inbox_seq = ? AND status IN ('pending', 'claimed')
    `,
            )
            .get(addressKey, proof.inboxSeq) as
            | {
                input_hash: WorldHash
                commit_transaction_id: string | null
              }
            | undefined)
    if (proof !== undefined && admitted?.input_hash === proof.inputHash) {
      if (admitted.commit_transaction_id !== null && admitted.commit_transaction_id !== request.transactionId) {
        failWorld({
          errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
          category: 'admission',
          message: 'durable Round admission is already bound to another transaction',
          retryable: false,
          correlationId: request.correlationId,
          address: request.address,
          roundId: request.roundId,
        })
      }
      const bound = this.#db
        .prepare(
          `
        UPDATE round_inbox SET commit_transaction_id = ?
        WHERE address_key = ? AND inbox_seq = ? AND input_hash = ?
          AND status IN ('pending', 'claimed')
          AND (commit_transaction_id IS NULL OR commit_transaction_id = ?)
      `,
        )
        .run(request.transactionId, addressKey, proof.inboxSeq, proof.inputHash, request.transactionId)
      if (bound.changes !== 1) {
        failWorld({
          errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
          category: 'admission',
          message: 'durable Round admission could not be bound to this transaction',
          retryable: false,
          correlationId: request.correlationId,
          address: request.address,
          roundId: request.roundId,
        })
      }
    }
    if (row.lifecycle_state === 'active' && row.admission_state === 'open') {
      if (proof === undefined || admitted?.input_hash === proof.inputHash) return
      failWorld({
        errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
        category: 'admission',
        message: 'Round commit has no matching durable admission proof',
        retryable: false,
        correlationId: request.correlationId,
        address: request.address,
        roundId: request.roundId,
      })
    }
    if (row.lifecycle_state !== 'active' || proof === undefined || admitted?.input_hash !== proof.inputHash) {
      failWorld({
        errorCode: 'BRANCH_DRAINING',
        category: 'admin',
        message:
          row.lifecycle_state === 'archived'
            ? 'branch is archived'
            : 'branch admission is draining and the Round has no matching durable admission proof',
        retryable: row.lifecycle_state !== 'archived',
        correlationId: request.correlationId,
        address: request.address,
        roundId: request.roundId,
      })
    }
  }

  #transactionIsEffective(addressKey: string, transactionId: TransactionId): boolean {
    const event = this.#db
      .prepare(
        `
      SELECT address_key, seq FROM events WHERE transaction_id = ? ORDER BY event_ordinal LIMIT 1
    `,
      )
      .get(transactionId) as { address_key: string; seq: number } | undefined
    if (event === undefined) return false
    const head = this.#headRow(addressKey)
    let currentKey = addressKey
    let effectiveThrough = head.head_seq
    while (true) {
      const branch = this.#db
        .prepare(
          `
        SELECT parent_address_key, fork_seq FROM branches WHERE address_key = ?
      `,
        )
        .get(currentKey) as { parent_address_key: string | null; fork_seq: number | null } | undefined
      if (branch === undefined) throw new Error(`unknown world branch ${currentKey}`)
      if (currentKey === event.address_key) {
        return event.seq > (branch.fork_seq ?? 0) && event.seq <= effectiveThrough
      }
      if (branch.parent_address_key === null) return false
      effectiveThrough = Math.min(effectiveThrough, branch.fork_seq as number)
      currentKey = branch.parent_address_key
    }
  }

  #eventRangesByKey(
    addressKey: string,
    afterSeq: number,
    asOfSeq: number,
  ): { address: WorldAddress; addressKey: string; afterSeq: number; asOfSeq: number }[] {
    const branch = this.#db
      .prepare(
        `
      SELECT tenant_id, world_id, branch_id, parent_address_key, fork_seq FROM branches WHERE address_key = ?
    `,
      )
      .get(addressKey) as BranchRow | undefined
    if (branch === undefined) throw new Error(`unknown world branch ${addressKey}`)
    const address = {
      tenantId: branch.tenant_id,
      worldId: branch.world_id,
      branchId: branch.branch_id,
    } as WorldAddress
    const parentAsOf = branch.parent_address_key === null ? 0 : Math.min(asOfSeq, branch.fork_seq as number)
    const inherited =
      branch.parent_address_key === null || parentAsOf <= afterSeq
        ? []
        : this.#eventRangesByKey(branch.parent_address_key, afterSeq, parentAsOf)
    return [...inherited, { address, addressKey, afterSeq: Math.max(branch.fork_seq ?? 0, afterSeq), asOfSeq }]
  }

  // Read-only archives do not migrate on open. Versions before v16 have
  // complete event rows but no type index. Inspect the schema once per handle.
  #typeRangeIndex?: string
  #singleTypeIndex() {
    return (this.#typeRangeIndex ??= this.#db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND tbl_name='events' AND name='events_type_range'")
      .get()
      ? 'INDEXED BY events_type_range'
      : '')
  }

  #readEventsByKey(
    addressKey: string,
    afterSeq: number,
    asOfSeq: number,
    eventTypes?: readonly string[],
  ): StoredWorldEvent[] {
    // With one type this index also satisfies ORDER BY seq. Without the hint SQLite
    // may scan the entire address/seq range for the full (non-covering) row, even
    // when there are no deferred events. Leave multi-type merges to the planner.
    const index = eventTypes?.length === 1 ? this.#singleTypeIndex() : ''
    const typeFilter = eventTypes === undefined ? '' : `AND event_type IN (${eventTypes.map(() => '?').join(', ')})`
    const dataColumn = jsonColumn(this.#db, 'data_json')
    const ranges = this.#eventRangesByKey(addressKey, afterSeq, asOfSeq)
    return ranges.flatMap(range => {
      const rows = this.#db
        .prepare(
          `
        SELECT seq, tick, event_type, event_version, ${dataColumn}, previous_hash, event_hash, transaction_id, event_ordinal
        FROM events ${index} WHERE address_key = ? AND seq > ? AND seq <= ? ${typeFilter} ORDER BY seq
      `,
        )
        .all(range.addressKey, range.afterSeq, range.asOfSeq, ...(eventTypes ?? [])) as unknown as RawEvent[]
      return rows.map(row => ({
        address: range.address,
        seq: row.seq,
        tick: row.tick,
        eventType: row.event_type,
        eventVersion: row.event_version,
        data: parseWorldJson(jsonText(row.data_json)),
        previousHash: row.previous_hash,
        eventHash: row.event_hash,
        transactionId: row.transaction_id as StoredWorldEvent['transactionId'],
        eventOrdinal: row.event_ordinal,
      }))
    })
  }
}
