import { commissionSource, NoticeCommissions, type BoardOperation } from './notice-commission.ts'
import { localWitnesses, NoticeBoard } from './notice-board.ts'
import { firstPackTimeCrossings } from './pack-time.ts'
import { createHash, randomUUID } from 'node:crypto'
import {
  activityProgress,
  moveEffects,
  otherMoverObservations,
  SceneDecisionService,
  executeWorldRound,
  validateWorldRoundEffects,
  type WorldRoundEffects,
  type WorldRoundSnapshot,
} from '@perspectra/core'
import { currentCharacterLifecycle, currentEntityState, readRuntimeManifest } from '@perspectra/core/kernel'
import {
  WorldStore,
  CharacterRuntimeAvailabilityService,
  WriterLeaseService,
  type NoticeReceipt,
  type ExternalActionEntry,
  type ExternalSettlementCommit,
} from '@perspectra/core/store'
import type {
  BooleanWrite,
  CapabilityActionReceipt,
  CapabilityObservation,
  CapabilityObservationReceipt,
  CapabilitySubmissionReceipt,
  EventBook,
  EventGrant,
  EventRule,
  WorldEventEnvelope,
} from '@perspectra/sdk'
import type { AsyncReceiptPolicy, BoundReceiptSource, InboundObservationPolicy } from '../host-capabilities.ts'
import {
  checkedActionReceipt,
  currentReceiptActivity,
  externalActionReceiptType,
  externalReceiptFingerprint,
  originCommitted,
  receiptIntent,
  receiptTarget,
} from './external-action-receipts.ts'
import { privateRequestText } from './external-action-reference.ts'
import {
  playerRoundNumber,
  brandId,
  type WorldAddress,
  type WorldEventDraft,
  type WorldJsonObject,
  type StatusEventData,
} from '@perspectra/sdk/contracts'
import type { WorldEventConsumer } from '../world-event-registry.ts'
import type { StatusRuntime } from './status-runtime.ts'
import type { EventRuleCheck, InspectedEventRule } from './creator-inspection.ts'

const source = 'host.world-events/v1'
const externalObservationSource = 'host.external-observation/v1'
const observationHash = (value: readonly unknown[]) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const eventWakeupsPerWindow = 4
type WakeStatus = 'pending' | 'claimed' | 'completed'
export interface EventWake {
  key: string
  recipient: string
  observationSeq: number
  idle?: true
  external?: true
  status: WakeStatus
  claimId?: string
}
interface IndexedOccurrence extends Occurrence {
  seq: number
  witnesses: { id: string; seq: number; notice: string }[]
}
interface Occurrence extends WorldEventEnvelope, WorldJsonObject {
  ruleId: string
  cycle: string
  pacedRound?: number
  wakeRecipients?: string[]
  grants: string[]
}
const grantId = (g: EventGrant) =>
  JSON.stringify([g.plugin, g.type, g.mode, g.effect?.key ?? null, g.effect?.value ?? null])
const receiptId = (g: EventGrant, event: Occurrence) => JSON.stringify([g.plugin, g.mode, event.occurrenceId])
function witnesses(rule: Pick<EventRule, 'witnesses' | 'location'>, snapshot: WorldRoundSnapshot): string[] {
  const { events, manifest } = snapshot
  const sameScene = localWitnesses(snapshot.events, rule.location)
  return manifest.characters
    .filter(
      ({ characterId }) =>
        currentCharacterLifecycle(events, characterId) === 'active' &&
        rule.witnesses.some(
          w =>
            w === 'global' ||
            (w === 'scene'
              ? sameScene.has(characterId)
              : currentEntityState(events, w.holds)?.holderId === characterId),
        ),
    )
    .map(c => c.characterId)
}

// Keep the intersection of the action's committed full-content recipients at A and scene visibility at B.
function sourceReaders(rule: EventRule, rows: WorldRoundSnapshot['events'], operation: string): Set<string> {
  const clock = rule.crossesPackTime!
  const writers = rows
    .filter(row => row.eventType === 'status.updated')
    .map(row => row.data as unknown as StatusEventData)
    .filter(data => data.changes.some(c => c.holderId === null && (c.key === clock.dayKey || c.key === clock.slotKey)))
  const origin = writers[0]?.source
  if (writers.length !== 1 || origin?.kind !== 'operation' || origin.operation !== operation) return new Set()
  const actions = rows
    .filter(row => row.eventType === 'action.resolved')
    .map(row => row.data as WorldJsonObject)
    .filter(a => a.actorId === origin.actorId && a.actionType === 'interact' && a.accepted === true)
  const actionId = actions[0]?.actionId
  if (actions.length !== 1 || typeof actionId !== 'string') return new Set()
  const readers = new Set<string>()
  for (const row of rows) {
    if (row.eventType !== 'observation.upsert') continue
    const value = (row.data as WorldJsonObject).value as WorldJsonObject
    const content = value.content as WorldJsonObject | undefined
    if (
      value.actionId === actionId &&
      typeof value.observerId === 'string' &&
      content?.actorId === origin.actorId &&
      content.actionType === 'interact' &&
      content.status === 'accepted' &&
      content.contentVisibility !== 'occurrence_only'
    )
      readers.add(value.observerId)
  }
  return readers
}
function notices(rule: EventRule, snapshot: WorldRoundSnapshot, crossing?: WorldRoundSnapshot['events']) {
  const result = new Map(witnesses(rule, snapshot).map(id => [id, rule.observation]))
  for (const group of rule.sceneNotices ?? []) {
    const allowed = group.fromOperation ? sourceReaders(rule, crossing ?? [], group.fromOperation) : undefined
    for (const location of group.locations)
      for (const id of localWitnesses(snapshot.events, location))
        if (!result.has(id) && (!allowed || allowed.has(id))) result.set(id, group.text)
  }
  return result
}

/** One mounted branch. The local index can be rebuilt entirely from its effective committed prefix. */
export class WorldEventRuntime {
  /** Trusted Host composition, not an operation exposed to Cordis providers. */
  receiptHooks?: {
    policy(entry: ExternalActionEntry): AsyncReceiptPolicy | undefined
    effects(
      snapshot: WorldRoundSnapshot,
      path: string,
      entry: ExternalActionEntry,
      receipt: WorldJsonObject,
      policy: AsyncReceiptPolicy,
    ): Pick<WorldRoundEffects, 'events' | 'allowedMovers' | 'writeAuthority'>
  }
  private board = new NoticeBoard(() => this.store.revokedSources(this.address))
  private commissions = new NoticeCommissions(this.board)
  private readonly occurrences = new Map<string, IndexedOccurrence>()
  private readonly checks = new Map<string, EventRuleCheck>()
  private readonly wakes = new Map<string, EventWake>()
  private readonly configuredWakes: boolean
  get hasWakeRules(): boolean {
    return this.active && (this.configuredWakes || [...this.wakes.values()].some(wake => wake.status === 'pending'))
  }
  private readonly receipts = new Set<string>()
  private readonly handlers = new Map<WorldEventConsumer, ReturnType<WorldEventConsumer['subscription']['open']>>()
  private readonly lifetime = new AbortController()
  private readonly warnedClocks = new Set<string>()
  private indexed = 0
  private active = false
  private liveThrough = 0
  constructor(
    private readonly store: WorldStore,
    private readonly address: WorldAddress,
    private readonly packId: string,
    private readonly book: EventBook,
    private readonly consumers: readonly WorldEventConsumer[],
    private readonly status: StatusRuntime | undefined,
    forbiddenKeys: ReadonlySet<string>,
    private readonly captureCognition = false,
  ) {
    this.configuredWakes = book.rules.some(rule => rule.wakeCharacters?.length)
    for (const { crossesPackTime: clock, sceneNotices } of book.rules) {
      for (const group of sceneNotices ?? []) {
        if (group.fromOperation && !status?.operations.some(op => op.id === group.fromOperation))
          throw new TypeError('world-events: unknown notice source operation: ' + group.fromOperation)
      }
      if (!clock) continue
      for (const [key, type] of [
        [clock.dayKey, 'number'],
        [clock.slotKey, 'string'],
      ] as const) {
        const def = status?.statuses.find(row => row.key === key)
        if (!def || def.type !== type || def.owner !== 'public' || def.activities || forbiddenKeys.has(key))
          throw new TypeError('world-events: expected pack-owned public calendar ' + type + ': ' + key)
      }
    }
    for (const write of [...book.rules.map(r => r.set), ...book.grants.flatMap(g => (g.effect ? [g.effect] : []))]) {
      const definition = status?.statuses.find(s => s.key === write.key)
      if (
        !definition ||
        definition.owner !== 'public' ||
        definition.type !== 'boolean' ||
        definition.activities ||
        forbiddenKeys.has(write.key)
      )
        throw new TypeError('world-events: expected pack-owned public boolean state: ' + write.key)
    }
  }
  select(): void {
    if (this.active) return
    const through = this.store.head(this.address).headSeq
    try {
      this.index(through)
    } catch (error) {
      // No callbacks run before selection. Rebuild partially applied wake and
      // notice transitions from the authoritative prefix on the next attempt.
      this.indexed = 0
      this.occurrences.clear()
      this.wakes.clear()
      this.receipts.clear()
      this.checks.clear()
      this.board = new NoticeBoard(() => this.store.revokedSources(this.address))
      this.commissions = new NoticeCommissions(this.board)
      throw error
    }
    this.liveThrough = through
    this.active = true
    if ([...this.wakes.values()].some(w => w.status === 'claimed'))
      console.warn('[worldEvents] unconfirmed character decision; automatic retry withheld')
  }
  close(): void {
    this.active = false
    this.lifetime.abort()
    this.handlers.clear()
    this.store.close()
  }
  private index(through: number): void {
    if (through === this.indexed) return
    if (through < this.indexed) throw new Error('world event instance requires remount after rewind')
    let registrations: readonly NoticeReceipt[] | undefined
    for (const event of this.store.readEventsRange(this.address, this.indexed, through, ['world.tick-advanced'])) {
      const row = this.store.readRoundAuthority(this.address, event.transactionId)?.authority
      if (row?.packId !== this.packId) continue
      if (row.source === commissionSource) {
        this.commissions.index(row, event.seq)
        continue
      }
      if (row.source === externalObservationSource) {
        this.indexExternalWake(row, event.seq - event.eventOrdinal - 1, event.seq)
        continue
      }
      if (row.source !== source) continue
      const occurrences = (row.occurrences ?? []) as Occurrence[]
      const observations =
        occurrences.length || row.noticePostings || row.noticeRead
          ? this.store.readEventsRange(this.address, event.seq - event.eventOrdinal - 1, event.seq, [
              'observation.upsert',
            ])
          : []
      if (row.noticePostings) registrations ??= this.store.pendingNoticeDefinitions(this.address)
      if (row.noticePostings || row.noticeRead) this.board.index(row, observations, event.seq, registrations)
      for (const raw of occurrences) {
        const witnesses = observations.flatMap(observation => {
          const data = observation.data as WorldJsonObject
          const value = data.value as WorldJsonObject
          const id = value.observerId
          const notice = (value.content as WorldJsonObject | undefined)?.eventNotice
          return observation.transactionId === event.transactionId &&
            typeof id === 'string' &&
            data.id === raw.occurrenceId + ':witness:' + id &&
            typeof notice === 'string'
            ? [{ id, notice, seq: observation.seq }]
            : []
        })
        this.occurrences.set(raw.ruleId, { ...raw, seq: event.seq, witnesses })
        for (const recipient of raw.wakeRecipients ?? []) {
          const key = raw.occurrenceId + ':witness:' + recipient
          const witness = witnesses.find(w => w.id === recipient)
          if (!witness) throw new Error('world-events: wake lacks its committed personal observation')
          this.wakes.set(key, { key, recipient, observationSeq: witness.seq, status: 'pending' })
        }
      }
      if (row.wakeKey !== undefined) {
        const wake = this.wakes.get(String(row.wakeKey))
        if (!wake || wake.status !== row.from || !['pending', 'claimed', 'completed'].includes(String(row.to)))
          throw new Error('world-events: inconsistent wake receipt')
        wake.status = row.to as WakeStatus
        if (wake.status === 'claimed') wake.claimId = event.transactionId
        else delete wake.claimId
      }
      for (const id of (row.receipts ?? []) as string[]) this.receipts.add(id)
    }
    this.indexed = through
  }
  private indexExternalWake(row: WorldJsonObject, afterSeq: number, through: number): void {
    const stamp = row.externalObservation as WorldJsonObject
    const recipients = (stamp.wakeRecipients ?? []) as string[]
    if (!recipients.length) return
    const observations = this.store.readEventsRange(this.address, afterSeq, through, ['observation.upsert'])
    for (const recipient of recipients) {
      const key = stamp.occurrenceId + ':witness:' + recipient
      const witness = observations.find(event => (event.data as WorldJsonObject).id === key)
      if (!witness) throw new Error('external observation wake lacks its committed personal observation')
      this.wakes.set(key, {
        key,
        recipient,
        observationSeq: witness.seq,
        external: true,
        status: 'pending',
        ...(stamp.idleWake === true ? { idle: true } : {}),
      })
    }
  }
  async submitExternalObservation(
    path: string,
    capability: { readonly id: string; readonly version: string; readonly characters?: readonly string[] },
    policy: InboundObservationPolicy,
    observation: CapabilityObservation,
    signal: AbortSignal,
  ): Promise<CapabilityObservationReceipt> {
    if (!this.active) return { admission: 'unavailable' }
    const { id, type, text, stimulateCharacterIds, privateRecipientId } = observation
    if (
      Object.keys(observation).some(
        key => !['id', 'type', 'text', 'stimulateCharacterIds', 'privateRecipientId'].includes(key),
      ) ||
      (privateRecipientId !== undefined &&
        (typeof privateRecipientId !== 'string' || !privateRecipientId.trim() || privateRecipientId.length > 128)) ||
      typeof id !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,96}$/.test(id) ||
      type !== policy.type ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 512 ||
      (stimulateCharacterIds !== undefined &&
        (!Array.isArray(stimulateCharacterIds) ||
          stimulateCharacterIds.length > 8 ||
          [...stimulateCharacterIds].some(
            character => typeof character !== 'string' || !character || character.length > 128,
          )))
    )
      throw new TypeError('Invalid external observation')
    const requested = [...new Set(stimulateCharacterIds ?? [])].sort()
    if (privateRecipientId !== undefined) {
      if (
        !policy.privateRecipients?.includes(privateRecipientId) ||
        (capability.characters && !capability.characters.includes(privateRecipientId)) ||
        requested.some(id => id !== privateRecipientId)
      )
        throw new TypeError('Private observation recipient not authorized')
    } else if (!policy.witnesses.length && policy.privateRecipients?.length) {
      throw new TypeError('Private observation requires privateRecipientId')
    }
    const receiptKey =
      'external-observation:' +
      observationHash([
        this.address.tenantId,
        this.address.worldId,
        this.address.branchId,
        capability.id,
        capability.version,
        id,
      ])
    const fingerprint = observationHash([type, text, requested, ...(privateRecipientId ? [privateRecipientId] : [])])
    const leases = new WriterLeaseService(path)
    try {
      const committed = await executeWorldRound(
        {
          store: this.store,
          leases,
          address: this.address,
          owner: receiptKey,
          signal,
          captureCognition: this.captureCognition,
        },
        snapshot => {
          const prior = snapshot.prior?.authority
          if (prior) {
            if (
              prior.source !== externalObservationSource ||
              prior.packId !== this.packId ||
              (prior.externalObservation as WorldJsonObject | undefined)?.fingerprint !== fingerprint
            )
              throw new TypeError('Conflicting external observation ID')
            return undefined
          }
          if (
            privateRecipientId &&
            (!snapshot.manifest.characters.some(row => row.characterId === privateRecipientId) ||
              currentCharacterLifecycle(snapshot.events, privateRecipientId) !== 'active')
          )
            throw new TypeError('Private observation requires an active character')
          const recipients = privateRecipientId ? [privateRecipientId] : witnesses(policy, snapshot)
          const wakeRecipients = recipients.filter(
            recipient =>
              requested.includes(recipient) &&
              policy.wakeCharacters.includes(recipient) &&
              !snapshot.manifest.playerBindings.some(binding => binding.characterId === recipient),
          )
          const occurrenceId = receiptKey
          return {
            events: recipients.map(
              (recipient): WorldEventDraft => ({
                eventType: 'observation.upsert',
                eventVersion: 1,
                data: {
                  id: occurrenceId + ':witness:' + recipient,
                  value: {
                    observerId: recipient,
                    content: { eventNotice: '收到外部转述：' + text, externalObservationType: type },
                  },
                },
              }),
            ),
            authority: {
              source: externalObservationSource,
              packId: this.packId,
              externalObservation: {
                occurrenceId,
                fingerprint,
                capability: capability.id,
                version: capability.version,
                type,
                wakeRecipients,
                ...(policy.idleWake && wakeRecipients.length ? { idleWake: true } : {}),
              },
            },
          }
        },
      )
      if (committed) this.index(this.store.head(this.address).headSeq)
      return { admission: committed ? 'accepted' : 'duplicate', processing: 'recorded' }
    } finally {
      leases.close()
    }
  }
  /** Narrow read-side authorization for devices which reserve before applying an effect. */
  isCommittedExternalAction(capability: BoundReceiptSource, actionId: string, activityId: string): boolean {
    if (!this.active) return false
    const intent = this.store.externalAction(this.address, actionId)
    if (intent?.dispatch === 'terminal' && intent.terminal?.outcome !== 'applied') return false
    const head = this.store.head(this.address)
    const record = readRuntimeManifest(this.store, this.address)
    if (!record) return false
    const manifest = record.manifest
    const events = this.store.readEventsRange(this.address, 0, head.headSeq, [
      'external-action.recorded',
      'status.updated',
      'action.resolved',
    ])
    return receiptTarget({ manifest, events }, this.address, capability, actionId, activityId) !== undefined
  }
  async submitExternalActionReceipt(
    path: string,
    capability: BoundReceiptSource,
    input: CapabilityActionReceipt,
    signal: AbortSignal,
  ): Promise<CapabilitySubmissionReceipt> {
    if (!this.active) return { admission: 'unavailable' }
    const receipt = checkedActionReceipt(input)
    if (this.store.externalAction(this.address, receipt.actionId))
      return this.#ledgerReceipt(path, receipt.actionId, signal, { receipt, capability })
    externalReceiptFingerprint(receipt) // Legacy committed queue entries did not have a data schema.
    const occurrenceId =
      'external-action-receipt:' +
      observationHash([
        this.address.tenantId,
        this.address.worldId,
        this.address.branchId,
        capability.id,
        capability.version,
        receipt.actionId,
      ])
    const fingerprint = observationHash([receipt.outcome, receipt.text, receipt.wakeCharacter])
    let duplicate = false
    const leases = new WriterLeaseService(path)
    try {
      const committed = await executeWorldRound(
        {
          store: this.store,
          leases,
          address: this.address,
          owner: occurrenceId,
          signal,
          captureCognition: this.captureCognition,
        },
        snapshot => {
          const target = receiptTarget(snapshot, this.address, capability, receipt.actionId)
          if (!target) return
          const prior = snapshot.prior?.authority
          if (prior) {
            if (
              prior.source !== externalObservationSource ||
              prior.packId !== this.packId ||
              (prior.externalObservation as WorldJsonObject | undefined)?.fingerprint !== fingerprint
            )
              throw new TypeError('Conflicting external action receipt')
            duplicate = true
            return
          }
          const wake =
            receipt.wakeCharacter &&
            target.allowWake &&
            (target.activityId === undefined || currentReceiptActivity(snapshot, target) !== undefined) &&
            currentCharacterLifecycle(snapshot.events, target.actorId) === 'active'
          const prefix = privateRequestText(
            snapshot.manifest,
            target.actorId,
            receipt.actionId,
            receipt.outcome === 'applied' ? '外部程序确认完成' : '外部程序明确未执行',
          )
          return {
            events: [
              {
                eventType: 'observation.upsert',
                eventVersion: 1,
                data: {
                  id: occurrenceId + ':witness:' + target.actorId,
                  value: {
                    observerId: target.actorId,
                    content: {
                      eventNotice: receipt.text ? prefix + '：' + receipt.text : prefix + '。',
                      externalObservationType: externalActionReceiptType,
                    },
                  },
                },
              },
            ],
            authority: {
              source: externalObservationSource,
              packId: this.packId,
              externalObservation: {
                occurrenceId,
                fingerprint,
                type: externalActionReceiptType,
                capability: capability.id,
                version: capability.version,
                outcome: receipt.outcome,
                wakeRecipients: wake ? [target.actorId] : [],
                ...(wake && capability.methods.get(target.method)?.idleWake ? { idleWake: true } : {}),
              },
            },
          }
        },
      )
      if (committed) {
        this.index(this.store.head(this.address).headSeq)
        return { admission: 'accepted', processing: 'recorded' }
      }
      return duplicate ? { admission: 'duplicate', processing: 'recorded' } : { admission: 'unavailable' }
    } finally {
      leases.close()
    }
  }
  externalActions(): readonly ExternalActionEntry[] {
    return this.store.externalActions(this.address)
  }
  async reconcileExternalAction(path: string, input: CapabilityActionReceipt, signal: AbortSignal) {
    const receipt = checkedActionReceipt(input)
    return this.#ledgerReceipt(path, receipt.actionId, signal, { receipt })
  }
  async acknowledgeUnsettledInlineAction(
    path: string,
    actionId: string,
    signal: AbortSignal,
  ): Promise<CapabilitySubmissionReceipt> {
    const leases = new WriterLeaseService(path)
    let acknowledged = false
    try {
      await executeWorldRound(
        { store: this.store, leases, address: this.address, owner: 'external-inline-operator:' + randomUUID(), signal },
        () => {
          acknowledged = this.store.closeUnsettledInlineAction(this.address, actionId)
          return undefined
        },
      )
      return acknowledged
        ? { admission: 'accepted', processing: 'recorded', settlement: 'failed' }
        : { admission: 'unavailable' }
    } finally {
      leases.close()
    }
  }
  async retryExternalSettlement(path: string, actionId: string, signal: AbortSignal) {
    return this.#ledgerReceipt(path, actionId, signal)
  }
  // 活动结算点和语义回执共用同一次场景迁移，见证者只接收各自观察到的路段。
  #receiptEvents(path: string, snapshot: WorldRoundSnapshot, occurrenceId: string, drafts: readonly WorldEventDraft[]) {
    const events = [...drafts]
    const lastMove = events.findLastIndex(event => event.eventType === 'character.moved')
    if (lastMove < 0) return events
    const availability = new CharacterRuntimeAvailabilityService(path)
    try {
      const scene = new SceneDecisionService(this.store, availability)
      const { headSeq } = snapshot.head
      const { moved, transitions } = moveEffects({
        scene,
        address: this.address,
        events: snapshot.events,
        headSeq,
        drafts,
      })
      if (new Set(moved.map(row => row.characterId)).size !== moved.length)
        throw new TypeError('EXTERNAL_RECEIPT_DUPLICATE_MOVER')
      events.splice(lastMove + 1, 0, ...transitions)
      const observations = otherMoverObservations({
        scene,
        address: this.address,
        roundId: brandId(occurrenceId, 'InteractionRoundId'),
        actionId: occurrenceId,
        actorId: undefined,
        moved,
        before: { events: snapshot.events, asOfSeq: headSeq },
        after: { events: [...snapshot.events, ...events], asOfSeq: headSeq + events.length },
        playerBindings: [],
        observationId: (mover, observer) => `${occurrenceId}:move:${mover}:${observer}`,
      })
      return [...events, ...observations.events]
    } finally {
      availability.close()
    }
  }
  async #ledgerReceipt(
    path: string,
    actionId: string,
    signal: AbortSignal,
    input?: { receipt: ReturnType<typeof checkedActionReceipt>; capability?: BoundReceiptSource },
  ): Promise<CapabilitySubmissionReceipt> {
    if (!this.active) return { admission: 'unavailable' }
    const initial = this.store.externalAction(this.address, actionId)
    if (!initial) return { admission: 'unavailable' }
    const attempt = input ? Math.max(1, initial.attempt) : initial.attempt + (initial.settlement === 'failed' ? 1 : 0)
    const occurrenceId =
      'external-action-receipt:' +
      observationHash([
        this.address.tenantId,
        this.address.worldId,
        this.address.branchId,
        initial.capability,
        initial.version,
        actionId,
      ])
    const leases = new WriterLeaseService(path)
    let accepted = false
    let known = false
    let status: ExternalActionEntry['settlement'] | undefined
    try {
      const committed = await executeWorldRound(
        {
          store: this.store,
          leases,
          address: this.address,
          owner: occurrenceId + ':local:' + attempt,
          signal,
          captureCognition: this.captureCognition,
        },
        snapshot => {
          let entry = this.store.externalAction(this.address, actionId)
          if (!entry) return
          const originalActor = snapshot.manifest.characters.find(row => row.characterId === entry!.actorId)
          if (!originalActor) return
          const policy = input?.capability
            ? receiptIntent(entry, snapshot, input.capability)
            : this.receiptHooks?.policy(entry)
          if (input?.capability && !policy) return
          if (input) {
            const fingerprint = externalReceiptFingerprint(input.receipt, policy)
            const admission = this.store.acceptExternalTerminal(
              this.address,
              actionId,
              input.receipt,
              fingerprint,
              input.capability ? 'provider' : 'operator',
              entry.asyncReceipt || entry.dispatch !== 'terminal' ? 'pending' : 'none',
            )
            if (admission === 'conflict') throw new TypeError('Conflicting external action receipt')
            if (admission === 'unavailable') return
            known = true
            accepted = admission === 'recorded'
            entry = this.store.externalAction(this.address, actionId)!
            if (!accepted) {
              status = entry.settlement
              return
            }
          } else {
            if (
              !entry.terminal ||
              entry.terminalSource === 'invoke' ||
              (entry.settlement !== 'failed' && entry.settlement !== 'pending')
            )
              return
            if (entry.settlement === 'failed') {
              const retry = this.store.retryExternalSettlement(this.address, actionId)
              if (!retry) return
              entry = retry
            }
            known = true
            accepted = true
          }
          status = entry.settlement
          if (entry.settlement !== 'pending' || entry.attempt !== attempt || !entry.terminal || !entry.fingerprint)
            return
          const receipt = entry.terminal
          const externalSettlement: ExternalSettlementCommit = { actionId, attempt, fingerprint: entry.fingerprint }
          try {
            const hookBound = policy?.onReceipt === true
            const originalCommitted = hookBound && originCommitted(snapshot, entry)
            if (hookBound && receipt.outcome === 'applied' && !originalCommitted)
              throw new TypeError('EXTERNAL_RECEIPT_ORIGINAL_ACTION_UNCOMMITTED')
            // Engines only accept effects returned through authored gates; the sender submits data, not drafts.
            const authored =
              originalCommitted && policy
                ? this.receiptHooks?.effects(snapshot, path, entry, receipt, policy)
                : undefined
            if (originalCommitted && !authored) throw new TypeError('EXTERNAL_RECEIPT_HOOK_NOT_BOUND')
            const wake =
              input?.capability !== undefined || entry.terminalSource === 'provider'
                ? receipt.wakeCharacter === true &&
                  policy?.wakeCharacter === true &&
                  (entry.activityId === undefined || currentReceiptActivity(snapshot, entry) !== undefined) &&
                  currentCharacterLifecycle(snapshot.events, entry.actorId) === 'active' &&
                  !snapshot.manifest.playerBindings.some(binding => binding.characterId === entry.actorId)
                : false
            const prefix = privateRequestText(
              snapshot.manifest,
              entry.actorId,
              actionId,
              receipt.outcome === 'applied' ? '外部权威确认完成' : '外部权威确认未执行',
            )
            const effects: WorldRoundEffects = {
              events: [
                ...this.#receiptEvents(path, snapshot, occurrenceId, authored?.events ?? []),
                {
                  eventType: 'observation.upsert',
                  eventVersion: 1,
                  data: {
                    id: occurrenceId + ':witness:' + entry.actorId,
                    value: {
                      observerId: entry.actorId,
                      content: {
                        eventNotice: receipt.text ? prefix + '：' + String(receipt.text) : prefix + '。',
                        externalObservationType: externalActionReceiptType,
                      },
                    },
                  },
                },
              ],
              ...(authored?.allowedMovers ? { allowedMovers: authored.allowedMovers } : {}),
              ...(authored?.writeAuthority ? { writeAuthority: authored.writeAuthority } : {}),
              authority: {
                actorId: entry.actorId,
                source: externalObservationSource,
                packId: this.packId,
                externalObservation: {
                  occurrenceId,
                  fingerprint: entry.fingerprint,
                  type: externalActionReceiptType,
                  capability: entry.capability,
                  version: entry.version,
                  outcome: receipt.outcome!,
                  wakeRecipients: wake ? [entry.actorId] : [],
                  ...(wake && policy?.idleWake ? { idleWake: true } : {}),
                },
              },
              externalSettlement,
            }
            validateWorldRoundEffects(snapshot, effects, entry.actorId)
            return effects
          } catch (error) {
            const code =
              error instanceof Error && /^EXTERNAL_[A-Z_]+$/.test(error.message)
                ? error.message
                : error instanceof Error && /timed out/i.test(error.message)
                  ? 'EXTERNAL_RECEIPT_HOOK_TIMEOUT'
                  : 'EXTERNAL_RECEIPT_HOOK_INVALID'
            this.store.failExternalSettlement(this.address, externalSettlement, code)
            status = 'failed'
            console.warn('[external receipt] local settlement failed:', code)
            return
          }
        },
      )
      if (committed) {
        status = 'settled'
        this.index(this.store.head(this.address).headSeq)
      }
      if (!known) return { admission: 'unavailable' }
      const policy = this.receiptHooks?.policy(initial)
      return {
        admission: accepted ? 'accepted' : 'duplicate',
        processing: 'recorded',
        ...((!input || !input.capability || policy?.onReceipt || status === 'failed' || status === 'pending') &&
        status !== 'none' &&
        status !== undefined
          ? { settlement: status }
          : {}),
      }
    } finally {
      leases.close()
    }
  }
  pendingWakes(): EventWake[] {
    if (!this.hasWakeRules) return []
    this.index(this.store.head(this.address).headSeq)
    const revoked = this.store.revokedSources(this.address)
    return [...this.wakes.values()].filter(wake => wake.status === 'pending' && !revoked.has(wake.observationSeq))
  }
  eligibleIdleWakes(): EventWake[] {
    const pending = this.pendingWakes().filter(wake => wake.idle)
    if (!pending.length) return []
    const events = this.store.readEvents(this.address)
    return pending.filter(wake => currentCharacterLifecycle(events, wake.recipient) === 'active')
  }
  quarantinedCapabilities(): ReadonlySet<string> {
    return new Set(this.store.quarantinedExternalCapabilities(this.address))
  }
  quarantinedResources(): ReadonlyMap<string, ReadonlySet<string>> {
    return this.store.quarantinedExternalResources(this.address)
  }
  inspect(through: number): InspectedEventRule[] {
    this.index(through)
    return this.book.rules.map(rule => {
      const event = this.occurrences.get(rule.id)
      const check = this.checks.get(rule.id)
      return {
        rule: structuredClone(rule),
        lastCheck: check ? { ...check } : null,
        occurrence: event
          ? {
              id: event.occurrenceId,
              seq: event.seq,
              cycle: event.cycle,
              pacedRound: event.pacedRound ?? null,
              clockTransaction: typeof event.clockTransaction === 'string' ? event.clockTransaction : null,
              witnesses: event.witnesses.map(w => ({
                ...w,
                wake: this.wakes.get(event.occurrenceId + ':witness:' + w.id)?.status ?? null,
              })),
              deliveries: this.book.grants
                .filter(g => event.grants.includes(grantId(g)))
                .map(g => ({
                  plugin: g.plugin,
                  mode: g.mode,
                  receipt: this.receipts.has(receiptId(g, event)),
                })),
            }
          : null,
      }
    })
  }
  witnessedRules(actor: string, through: number): string[] {
    if (through > this.indexed) this.index(through)
    const revoked = this.store.revokedSources(this.address)
    return [...this.occurrences.values()]
      .filter(e => e.seq <= through && e.witnesses.some(w => w.id === actor && !revoked.has(w.seq)))
      .map(e => e.ruleId)
  }
  reflectionOccurrences(through: number) {
    if (through > this.indexed) this.index(through)
    return [...this.occurrences.values()].map(event => ({
      key: event.ruleId,
      seq: event.seq,
      witnesses: event.witnesses.map(({ id, seq }) => ({ id, seq })),
    }))
  }
  boardNotices(actor: string) {
    const head = this.store.head(this.address).headSeq
    this.index(head)
    return this.board.available(actor, this.store.readEvents(this.address, head))
  }
  knownNotices(actor: string, through = this.store.head(this.address).headSeq) {
    if (through > this.indexed) this.index(through)
    return this.board.known(actor, through)
  }
  boardChoices(actor: string, events: WorldRoundSnapshot['events'], through: number) {
    if (!this.store.noticeCommissionsEnabled()) return []
    if (through > this.indexed) this.index(through)
    return this.commissions.choices(actor, events, through)
  }
  async applyBoardAction(
    path: string,
    actorId: string,
    occurrenceId: string,
    operation: BoardOperation,
    owner: string,
    beforeCommit?: () => void,
  ) {
    if (operation !== 'read' && !this.store.noticeCommissionsEnabled())
      throw new TypeError('当前无法办理这项告示操作。')
    const leases = new WriterLeaseService(path)
    try {
      await executeWorldRound(
        {
          store: this.store,
          leases,
          address: this.address,
          owner,
          actorId,
          captureCognition: this.captureCognition,
        },
        snapshot => {
          this.index(snapshot.head.headSeq)
          if (operation !== 'read') {
            const signup = this.commissions.adjudicate(actorId, occurrenceId, operation, snapshot)
            if (!signup) return
            beforeCommit?.()
            return { events: [], authority: { source: commissionSource, packId: this.packId, ...signup } }
          }
          if ([...activityProgress(snapshot.events).values()].some(activity => activity.game.active))
            throw new TypeError('当前无法查看这张告示。')
          const draft = this.board.read(actorId, occurrenceId, snapshot)
          if (!draft) return
          beforeCommit?.()
          return {
            events: [draft],
            authority: { source, packId: this.packId, actorId, noticeRead: { actorId, occurrenceId } },
          }
        },
      )
      this.index(this.store.head(this.address).headSeq)
    } finally {
      leases.close()
    }
  }
  /** 当角色已在正常场景回合观察到该事件序号并完成决策时，将对应 pending wake 原子标为已完成。 */
  async dismissWake(path: string, key: string, signal: AbortSignal, coveredBySeq: number): Promise<boolean> {
    if (!this.active) return false
    const leases = new WriterLeaseService(path)
    try {
      const committed = await executeWorldRound(
        {
          store: this.store,
          leases,
          address: this.address,
          owner: 'event-decision-covered:' + randomUUID(),
          signal,
        },
        snapshot => {
          this.index(snapshot.head.headSeq)
          const wake = this.wakes.get(key)
          if (
            !wake ||
            wake.status !== 'pending' ||
            coveredBySeq < wake.observationSeq ||
            this.store.revokedSources(this.address).has(wake.observationSeq)
          )
            return undefined
          return {
            events: [],
            authority: { source, packId: this.packId, wakeKey: key, from: 'pending', to: 'completed', coveredBySeq },
          }
        },
      )
      if (committed) this.index(this.store.head(this.address).headSeq)
      return committed !== undefined
    } finally {
      leases.close()
    }
  }
  async markWake(path: string, key: string, to: WakeStatus, signal: AbortSignal, claimId: string): Promise<boolean> {
    if (!this.active) return false
    const from = to === 'claimed' ? 'pending' : 'claimed'
    const leases = new WriterLeaseService(path)
    try {
      const committed = await executeWorldRound(
        {
          store: this.store,
          leases,
          address: this.address,
          owner: to === 'claimed' ? claimId : 'event-decision:' + randomUUID(),
          signal,
        },
        snapshot => {
          this.index(snapshot.head.headSeq)
          const wake = this.wakes.get(key)
          if (
            !wake ||
            wake.status !== from ||
            (to !== 'claimed' && claimId !== wake.claimId) ||
            (to === 'claimed' && this.store.revokedSources(this.address).has(wake.observationSeq))
          )
            return undefined
          if (
            to === 'claimed' &&
            (currentCharacterLifecycle(snapshot.events, wake.recipient) !== 'active' ||
              [...activityProgress(snapshot.events).values()].some(
                a => a.game.active && a.participants.some(id => id === wake.recipient),
              ))
          )
            return undefined
          return { events: [], authority: { source, packId: this.packId, wakeKey: key, from, to } }
        },
      )
      if (committed) this.index(this.store.head(this.address).headSeq)
      return committed !== undefined
    } finally {
      leases.close()
    }
  }
  private invoke(consumer: WorldEventConsumer, event: Occurrence): unknown {
    consumer.signal.throwIfAborted()
    this.lifetime.signal.throwIfAborted()
    let handler = this.handlers.get(consumer)
    if (!handler) {
      const signal = AbortSignal.any([this.lifetime.signal, consumer.signal])
      handler = consumer.subscription.open({ signal })
      signal.throwIfAborted()
      this.handlers.set(consumer, handler)
      signal.addEventListener('abort', () => this.handlers.delete(consumer), { once: true })
    }
    return handler(Object.freeze({ type: event.type, occurrenceId: event.occurrenceId }))
  }
  private subscribers(event: Occurrence, mode: EventGrant['mode']) {
    return this.book.grants
      .filter(g => g.type === event.type && g.mode === mode && event.grants.includes(grantId(g)))
      .flatMap(grant =>
        this.consumers
          .filter(
            c =>
              c.active() &&
              c.plugin === grant.plugin &&
              c.subscription.type === event.type &&
              c.subscription.mode === mode,
          )
          .map(consumer => ({ grant, consumer })),
      )
  }
  /** Advance before callbacks. A live callback failure never changes a committed result or causes replay. */
  flushLive(): void {
    if (!this.active) return
    const start = this.liveThrough,
      end = this.store.head(this.address).headSeq
    this.index(end)
    this.liveThrough = end
    for (const event of this.occurrences.values()) {
      if (event.seq <= start) continue
      for (const { consumer } of this.subscribers(event, 'live')) {
        try {
          void Promise.resolve(this.invoke(consumer, event)).catch(() =>
            console.warn('[worldEvents] live handler failed'),
          )
        } catch {
          console.warn('[worldEvents] live handler failed')
        }
      }
    }
  }
  private statusEvent(snapshot: WorldRoundSnapshot, cycle: string, write: BooleanWrite): WorldEventDraft {
    const data: StatusEventData = {
      source: { kind: 'cycle', cycleId: cycle },
      changes: [this.status!.propose({ scope: 'world', key: write.key }, write.value)],
      reveals: [],
    }
    this.status!.validate(snapshot.events, data, [])
    return { eventType: 'status.updated', eventVersion: 1, data: data as unknown as WorldJsonObject }
  }
  private eligiblePaced(snapshot: WorldRoundSnapshot, round: number, busy: boolean) {
    this.index(snapshot.head.headSeq)
    return this.book.rules.filter(rule => {
      if (rule.trigger !== 'paced' || rule.round === undefined || this.occurrences.has(rule.id)) return false
      const result = round < rule.round ? 'round' : busy && !rule.duringActivity ? 'activity' : 'ready'
      this.checks.set(rule.id, { seq: snapshot.head.headSeq, round, result })
      return result === 'ready'
    })
  }
  pacedRuleIds(snapshot: WorldRoundSnapshot, round: number, busy: boolean) {
    return this.eligiblePaced(snapshot, round, busy).map(rule => rule.id)
  }
  pacedHistory(through: number) {
    this.index(through)
    return [...this.occurrences.values()].flatMap(event =>
      event.pacedRound === undefined ? [] : [{ key: event.ruleId, round: event.pacedRound, seq: event.seq }],
    )
  }
  private occurrenceEffects(
    snapshot: WorldRoundSnapshot,
    cycle: string,
    rules: EventRule[],
    pacedRound?: number,
    crossings?: ReadonlyMap<string, WorldRoundSnapshot['events']>,
  ) {
    const events: WorldEventDraft[] = [],
      occurrences: Occurrence[] = []
    for (const rule of rules) {
      const occurrenceId = randomUUID()
      const visible = notices(rule, snapshot, crossings?.get(rule.id))
      const wakeRecipients = rule.wakeCharacters?.filter(
        id =>
          visible.has(id) &&
          !snapshot.manifest.playerBindings.some(p => p.characterId === id) &&
          currentCharacterLifecycle(snapshot.events, id) === 'active',
      )
      events.push(
        this.statusEvent(snapshot, cycle, rule.set),
        // A world occurrence is nobody's accepted action. A personal observation remains readable
        // without nominating its observer for a turn in the normal action-reaction scheduler.
        ...[...visible].map(
          ([observerId, text]): WorldEventDraft => ({
            eventType: 'observation.upsert',
            eventVersion: 1,
            data: {
              id: occurrenceId + ':witness:' + observerId,
              value: { observerId, content: { eventNotice: text } },
            },
          }),
        ),
      )
      occurrences.push({
        ruleId: rule.id,
        type: rule.type,
        occurrenceId,
        cycle,
        ...(crossings?.has(rule.id) ? { clockTransaction: crossings.get(rule.id)![0]!.transactionId } : {}),
        ...(pacedRound === undefined ? {} : { pacedRound }),
        ...(wakeRecipients?.length ? { wakeRecipients } : {}),
        grants: this.book.grants.filter(g => g.type === rule.type).map(grantId),
      })
    }
    return { events, occurrences }
  }
  private effects(events: WorldEventDraft[], occurrences: Occurrence[], receipts: string[]) {
    return { events, authority: { source, packId: this.packId, occurrences, receipts } } satisfies WorldRoundEffects
  }
  settlePaced(snapshot: WorldRoundSnapshot, cycle: string, start: number, ruleId: string, busy: boolean) {
    const { round } = playerRoundNumber(snapshot.events, start, false)
    const rule = this.eligiblePaced(snapshot, round, busy).find(rule => rule.id === ruleId)
    if (!rule) throw new TypeError('节奏选择了条件未满足的世界事件')
    const { events, occurrences } = this.occurrenceEffects(snapshot, cycle, [rule], round)
    return this.effects(events, occurrences, [])
  }
  /** A soft stop may only settle a calendar crossing actually committed in this selected branch's window. */
  settleCurrentClock(snapshot: WorldRoundSnapshot, cycle: string, start: number) {
    return this.active ? this.settle(snapshot, cycle, start, true) : undefined
  }
  settle(
    snapshot: WorldRoundSnapshot,
    cycle: string,
    start: number,
    currentClockOnly = false,
  ): WorldRoundEffects | undefined {
    this.index(snapshot.head.headSeq)
    const { round } = playerRoundNumber(snapshot.events, start, false)
    const eligible = this.book.rules.filter(rule => rule.trigger !== 'paced' && !this.occurrences.has(rule.id))
    const invalid = new Set<string>()
    const crossings = firstPackTimeCrossings(
      snapshot.events,
      eligible.flatMap(rule =>
        rule.crossesPackTime
          ? [
              {
                id: rule.id,
                clock: rule.crossesPackTime,
                invalid: () => {
                  invalid.add(rule.id)
                  if (!this.warnedClocks.has(rule.id))
                    console.warn('[worldEvents] invalid calendar day or slot for ' + rule.id)
                  this.warnedClocks.add(rule.id)
                },
              },
            ]
          : [],
      ),
    )
    const hard = eligible.filter(rule => {
      const checked = (result: EventRuleCheck['result']) => {
        this.checks.set(rule.id, { seq: snapshot.head.headSeq, round, result })
        return result === 'ready'
      }
      if (!rule.crossesPackTime) return !currentClockOnly && checked(round >= rule.round ? 'ready' : 'round')
      const crossing = crossings.get(rule.id)
      if (!crossing) return checked(invalid.has(rule.id) ? 'clock-invalid' : 'clock')
      if (currentClockOnly && crossing.at(-1)!.seq <= start) return checked('clock-window')
      return checked('ready')
    })
    const { events, occurrences } = this.occurrenceEffects(snapshot, cycle, hard, undefined, crossings)
    const receipts: string[] = []
    if (this.active && !currentClockOnly)
      for (const event of this.occurrences.values()) {
        if (event.cycle === cycle) continue
        for (const { consumer, grant } of this.subscribers(event, 'durable')) {
          const id = receiptId(grant, event)
          if (this.receipts.has(id)) continue
          try {
            const result = this.invoke(consumer, event)
            if (result === 'apply' && grant.effect) events.push(this.statusEvent(snapshot, cycle, grant.effect))
            else if (result !== 'ack') {
              void Promise.resolve(result).catch(() => {})
              throw new TypeError('unapproved world event effect')
            }
            receipts.push(id)
          } catch {
            console.warn('[worldEvents] durable handler deferred')
          }
        }
      }
    const board = this.board.settle(this.store, this.address, this.book, snapshot, currentClockOnly ? start : undefined)
    if (!occurrences.length && !receipts.length && !board.postings.length) return undefined
    const result = this.effects([...events, ...board.events], occurrences, receipts)
    return board.postings.length
      ? { ...result, authority: { ...result.authority, noticePostings: board.postings } }
      : result
  }
}
