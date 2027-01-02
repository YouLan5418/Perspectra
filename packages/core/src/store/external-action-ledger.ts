import { DatabaseSync } from 'node:sqlite'
import {
  worldAddressKey,
  type WorldAddress,
  type WorldEventDraft,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import { sqliteFilePath, parseWorldJson, worldJsonText } from './sqlite.ts'

export const EXTERNAL_ACTION_SCHEMA = `
CREATE TABLE IF NOT EXISTS external_action_intents (
  address_key TEXT NOT NULL REFERENCES branches(address_key),
  action_id TEXT NOT NULL, capability TEXT NOT NULL, version TEXT NOT NULL, method TEXT NOT NULL,
  actor_id TEXT NOT NULL, operation TEXT NOT NULL, activity_id TEXT, activity_revision INTEGER,
  arguments_hash TEXT NOT NULL, base_seq INTEGER NOT NULL, deadline_ms INTEGER NOT NULL,
  async_receipt INTEGER NOT NULL CHECK(async_receipt IN (0, 1)),
  dispatch TEXT NOT NULL CHECK(dispatch IN ('intent', 'queued', 'terminal')),
  terminal_json TEXT, fingerprint TEXT, terminal_source TEXT,
  settlement TEXT NOT NULL CHECK(settlement IN ('none', 'pending', 'settled', 'failed')),
  attempt INTEGER NOT NULL DEFAULT 0, error_code TEXT, conflicts INTEGER NOT NULL DEFAULT 0,
  conflict_resources_json TEXT,
  PRIMARY KEY(address_key, action_id)
) STRICT;
CREATE INDEX IF NOT EXISTS external_action_circuit
  ON external_action_intents(address_key, capability, dispatch, deadline_ms);
`

export interface ExternalActionIntent {
  readonly actionId: string
  readonly capability: string
  readonly version: string
  readonly method: string
  readonly actorId: string
  readonly operation: string
  readonly activityId?: string
  readonly activityRevision?: number
  readonly argumentsHash: string
  readonly baseSeq: number
  readonly deadlineMs: number
  readonly asyncReceipt: boolean
  /** 可选冲突资源集（例如 locomotion / inventory / speech）；省略时回退为按整个能力粒度互斥。 */
  readonly conflictResources?: readonly string[]
}
export interface ExternalActionEntry extends ExternalActionIntent {
  readonly dispatch: 'intent' | 'queued' | 'terminal'
  readonly terminal?: WorldJsonObject
  readonly fingerprint?: string
  readonly terminalSource?: 'invoke' | 'provider' | 'operator'
  readonly settlement: 'none' | 'pending' | 'settled' | 'failed'
  readonly attempt: number
  readonly errorCode?: string
  readonly conflicts: number
}
export interface ExternalSettlementCommit {
  readonly actionId: string
  readonly attempt: number
  readonly fingerprint: string
}

export const EXTERNAL_CAPABILITY_WILDCARD = '*'

function normalizeConflictResources(resources: readonly string[]): string[] {
  if (!Array.isArray(resources) || resources.length < 1 || resources.length > 8)
    throw new TypeError('invalid conflictResources length')
  const unique = new Set<string>()
  for (const resource of resources) {
    if (typeof resource !== 'string' || !/^[a-z][a-z0-9:_-]{0,40}$/u.test(resource))
      throw new TypeError('invalid conflictResources name')
    unique.add(resource)
  }
  return [...unique].sort()
}

function readResources(json: string): string[] {
  return normalizeConflictResources(parseWorldJson(json) as string[])
}

interface Row {
  action_id: string
  capability: string
  version: string
  method: string
  actor_id: string
  operation: string
  activity_id: string | null
  activity_revision: number | null
  arguments_hash: string
  base_seq: number
  deadline_ms: number
  async_receipt: number
  conflict_resources_json: string | null
  dispatch: ExternalActionEntry['dispatch']
  terminal_json: string | null
  fingerprint: string | null
  terminal_source: NonNullable<ExternalActionEntry['terminalSource']> | null
  settlement: ExternalActionEntry['settlement']
  attempt: number
  error_code: string | null
  conflicts: number
}
const decode = (r: Row): ExternalActionEntry => ({
  actionId: r.action_id,
  capability: r.capability,
  version: r.version,
  method: r.method,
  actorId: r.actor_id,
  operation: r.operation,
  ...(r.activity_id === null ? {} : { activityId: r.activity_id }),
  ...(r.activity_revision === null ? {} : { activityRevision: r.activity_revision }),
  argumentsHash: r.arguments_hash,
  baseSeq: r.base_seq,
  deadlineMs: r.deadline_ms,
  asyncReceipt: r.async_receipt === 1,
  ...(r.conflict_resources_json == null ? {} : { conflictResources: readResources(r.conflict_resources_json) }),
  dispatch: r.dispatch,
  ...(r.terminal_json === null ? {} : { terminal: parseWorldJson(r.terminal_json) as WorldJsonObject }),
  ...(r.fingerprint === null ? {} : { fingerprint: r.fingerprint }),
  ...(r.terminal_source === null ? {} : { terminalSource: r.terminal_source }),
  settlement: r.settlement,
  attempt: r.attempt,
  ...(r.error_code === null ? {} : { errorCode: r.error_code }),
  conflicts: r.conflicts,
})

export function readExternalAction(db: DatabaseSync, key: string, actionId: string): ExternalActionEntry | undefined {
  const row = db
    .prepare('SELECT * FROM external_action_intents WHERE address_key=? AND action_id=?')
    .get(key, actionId) as Row | undefined
  return row && decode(row)
}
export function listExternalActions(db: DatabaseSync, key: string): ExternalActionEntry[] {
  return (
    db.prepare('SELECT * FROM external_action_intents WHERE address_key=? ORDER BY rowid').all(key) as unknown as Row[]
  ).map(decode)
}
// This superset is time-independent, so SQLite can maintain it as rows are
// queued or settled. Only the final predicate decides whether an action blocks.
const activePredicate = "(dispatch IN ('intent','queued') OR settlement='pending')"
export const EXTERNAL_ACTION_INDEXES = `
CREATE INDEX IF NOT EXISTS external_action_active
  ON external_action_intents(address_key,capability,dispatch,deadline_ms,terminal_source,settlement)
  WHERE ${activePredicate};
CREATE INDEX IF NOT EXISTS external_action_history ON external_action_intents(address_key);
`
const quarantinePredicate = `${activePredicate} AND (dispatch='intent' OR (dispatch='queued' AND deadline_ms<=?)
  OR (terminal_source='invoke' AND settlement='pending'))`

export function quarantinedExternalCapabilities(db: DatabaseSync, key: string, now: number): string[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT capability FROM external_action_intents
    WHERE address_key=? AND ${quarantinePredicate} ORDER BY capability`,
      )
      .all(key, now) as { capability: string }[]
  ).map(row => row.capability)
}

export function quarantinedExternalResources(db: DatabaseSync, key: string, now: number): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>()
  // 无统计信息时 SQLite 可能为按能力排序选择 external_action_circuit，遍历已结算的历史动作。
  const rows = db
    .prepare(
      `SELECT capability, conflict_resources_json FROM external_action_intents INDEXED BY external_action_active
       WHERE address_key=? AND ${quarantinePredicate} ORDER BY capability`,
    )
    .all(key, now) as Pick<Row, 'capability' | 'conflict_resources_json'>[]
  for (const { capability, conflict_resources_json: json } of rows) {
    const resources = result.get(capability) ?? new Set<string>()
    if (json === null) resources.add(EXTERNAL_CAPABILITY_WILDCARD)
    else for (const resource of readResources(json)) resources.add(resource)
    result.set(capability, resources)
  }
  return result
}

/** 排空还要等待正常排队的动作和失败待处置的结算，范围比隔离更广。 */
export function hasUnsettledExternalActions(db: DatabaseSync, key: string): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM external_action_intents
       WHERE address_key=? AND (dispatch <> 'terminal' OR settlement IN ('pending','failed')) LIMIT 1`,
    )
    .get(key)
}

type QuarantineReason = 'intent' | 'deadline-expired' | 'inline-pending'
const operatorErrorCodes = new Set([
  'EXTERNAL_INLINE_OPERATOR_ACK',
  'EXTERNAL_RECEIPT_ORIGINAL_ACTION_UNCOMMITTED',
  'EXTERNAL_RECEIPT_HOOK_NOT_BOUND',
  'EXTERNAL_RECEIPT_HOOK_TIMEOUT',
  'EXTERNAL_RECEIPT_HOOK_INVALID',
  'EXTERNAL_RECEIPT_STATUS_SCOPE',
  'EXTERNAL_RECEIPT_ACTIVITY_STALE',
  'EXTERNAL_RECEIPT_INVALID_DRAFT',
  'EXTERNAL_RECEIPT_POINT_NOT_DECLARED',
  'EXTERNAL_RECEIPT_ACTIVITY_POINT_STALE',
  'EXTERNAL_RECEIPT_ACTIVITY_POINT_REJECTED',
])

/** Bounded operator DTO. SQLite extracts the enum, never returning the terminal JSON body. */
export function readExternalActionSummary(path: string, address: WorldAddress) {
  const db = new DatabaseSync(sqliteFilePath(path), { readOnly: true })
  try {
    return externalActionSummary(db, worldAddressKey(address), Date.now())
  } finally {
    db.close()
  }
}
function externalActionSummary(db: DatabaseSync, key: string, now: number) {
  const recent = db
    .prepare(
      `
    SELECT action_id AS actionId, capability, version, method, dispatch, settlement, attempt, conflicts,
      error_code AS errorCode, deadline_ms AS deadlineMs,
      CASE json_extract(terminal_json, '$.outcome') WHEN 'applied' THEN 'applied'
        WHEN 'not-executed' THEN 'not-executed' END AS outcome, terminal_source AS terminalSource,
      CASE WHEN deadline_ms<=? AND dispatch!='terminal' THEN 1 ELSE 0 END AS expired
    FROM external_action_intents WHERE address_key=? ORDER BY rowid DESC LIMIT 50
  `,
    )
    .all(now, key)
    .map(row => ({
      ...row,
      expired: row.expired === 1,
      errorCode:
        typeof row.errorCode === 'string' && operatorErrorCodes.has(row.errorCode)
          ? row.errorCode
          : row.errorCode === null
            ? null
            : 'EXTERNAL_SETTLEMENT_FAILED',
    }))
  const quarantine = db
    .prepare(
      `
    SELECT DISTINCT capability,
      CASE WHEN dispatch='intent' THEN 'intent'
        WHEN dispatch='queued' THEN 'deadline-expired' ELSE 'inline-pending' END AS reason
    FROM external_action_intents WHERE address_key=? AND ${quarantinePredicate} ORDER BY capability, reason
  `,
    )
    .all(key, now) as { capability: string; reason: QuarantineReason }[]
  return { recent, quarantine }
}

export function reserveExternalAction(
  db: DatabaseSync,
  key: string,
  intent: ExternalActionIntent,
  now: number,
): boolean {
  const resources =
    intent.conflictResources === undefined ? undefined : normalizeConflictResources(intent.conflictResources)
  if (readExternalAction(db, key, intent.actionId)) return false
  // 正常排队不占隔离资源。任一方省略声明时，保留旧账本的整能力隔离。
  const isolated = db
    .prepare(
      `SELECT conflict_resources_json FROM external_action_intents
       WHERE address_key=? AND capability=? AND ${quarantinePredicate}`,
    )
    .all(key, intent.capability, now) as Pick<Row, 'conflict_resources_json'>[]
  for (const { conflict_resources_json: json } of isolated) {
    if (!resources || json === null || readResources(json).some(resource => resources.includes(resource))) return false
  }
  db.prepare(
    `
    INSERT INTO external_action_intents(address_key,action_id,capability,version,method,actor_id,operation,
      activity_id,activity_revision,arguments_hash,base_seq,deadline_ms,async_receipt,conflict_resources_json,dispatch,settlement)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'intent','none')
  `,
  ).run(
    key,
    intent.actionId,
    intent.capability,
    intent.version,
    intent.method,
    intent.actorId,
    intent.operation,
    intent.activityId ?? null,
    intent.activityRevision ?? null,
    intent.argumentsHash,
    intent.baseSeq,
    intent.deadlineMs,
    intent.asyncReceipt ? 1 : 0,
    resources ? worldJsonText(resources) : null,
  )
  return true
}
export function acceptExternalTerminal(
  db: DatabaseSync,
  key: string,
  actionId: string,
  terminal: WorldJsonObject,
  fingerprint: string,
  source: NonNullable<ExternalActionEntry['terminalSource']>,
  settlement: 'none' | 'pending',
): 'recorded' | 'duplicate' | 'conflict' | 'unavailable' {
  const row = readExternalAction(db, key, actionId)
  if (!row) return 'unavailable'
  if (row.fingerprint !== undefined) {
    if (row.fingerprint === fingerprint) return 'duplicate'
    db.prepare('UPDATE external_action_intents SET conflicts=conflicts+1 WHERE address_key=? AND action_id=?').run(
      key,
      actionId,
    )
    return 'conflict'
  }
  db.prepare(
    `UPDATE external_action_intents SET dispatch='terminal',terminal_json=?,fingerprint=?,terminal_source=?,
    settlement=?,attempt=? WHERE address_key=? AND action_id=? AND dispatch<>'terminal'`,
  ).run(worldJsonText(terminal), fingerprint, source, settlement, settlement === 'pending' ? 1 : 0, key, actionId)
  return 'recorded'
}
function externalRecord(event: WorldEventDraft): WorldJsonObject | undefined {
  const data = event.data as WorldJsonObject
  if (event.eventType === 'external-action.recorded' && event.eventVersion === 1) return data
  if (event.eventType !== 'status.updated') return undefined
  // 旧档将主体和操作放在状态来源里，印章只记录派发信息。
  const source = data.source as WorldJsonObject
  if (source?.kind !== 'operation' || typeof source.actorId !== 'string' || typeof source.operation !== 'string')
    return undefined
  const queue = data.externalQueue as WorldJsonObject | undefined
  const completion = data.externalCompletion as WorldJsonObject | undefined
  if (queue?.kind === 'host.queued-external-action/v1')
    return { ...queue, kind: 'queued', actorId: source.actorId, operation: source.operation }
  if (completion?.kind === 'host.completed-external-action/v1')
    return { ...completion, kind: 'completed', actorId: source.actorId, operation: source.operation }
  return undefined
}

/** Only the original Core round can commit an async reservation or inline completion. */
export function recordCommittedExternalActions(
  db: DatabaseSync,
  address: WorldAddress,
  events: readonly WorldEventDraft[],
): void {
  // 本地操作可能重用未提交的请求号。仅同批获准的交互可入账，同一行动以正式记录为准。
  const accepted = new Map<string, string>()
  const recorded = new Set<string>()
  for (const event of events) {
    const row = event.data as WorldJsonObject
    if (event.eventType === 'external-action.recorded' && typeof row.actionId === 'string') recorded.add(row.actionId)
    if (event.eventType !== 'action.resolved') continue
    if (
      row.actionType === 'interact' &&
      row.accepted === true &&
      typeof row.actionId === 'string' &&
      typeof row.actorId === 'string'
    )
      accepted.set(row.actionId, row.actorId)
  }
  if (!accepted.size) return
  for (const event of events) {
    const stamp = externalRecord(event)
    if (
      !stamp ||
      typeof stamp.actionId !== 'string' ||
      (event.eventType === 'status.updated' && recorded.has(stamp.actionId)) ||
      stamp.branchId !== address.branchId ||
      typeof stamp.operation !== 'string' ||
      typeof stamp.actorId !== 'string' ||
      accepted.get(stamp.actionId) !== stamp.actorId ||
      typeof stamp.method !== 'string' ||
      typeof stamp.capability !== 'string' ||
      typeof stamp.version !== 'string' ||
      (stamp.activityId !== undefined && typeof stamp.activityId !== 'string')
    )
      continue
    const match =
      ' WHERE address_key=? AND action_id=? AND actor_id=? AND operation=? AND capability=? AND method=? AND version=? AND activity_id IS ?'
    const params = [
      worldAddressKey(address),
      stamp.actionId,
      stamp.actorId,
      stamp.operation,
      stamp.capability,
      stamp.method,
      stamp.version,
      stamp.activityId ?? null,
    ]
    if (stamp.kind === 'queued')
      db.prepare("UPDATE external_action_intents SET dispatch='queued'" + match + " AND dispatch='intent'").run(
        ...params,
      )
    else if (stamp.kind === 'completed')
      db.prepare(
        "UPDATE external_action_intents SET settlement='settled',error_code=NULL" +
          match +
          " AND terminal_source='invoke' AND settlement='pending'",
      ).run(...params)
  }
}

export function closeUnsettledInlineAction(db: DatabaseSync, key: string, actionId: string): boolean {
  return (
    db
      .prepare(
        `UPDATE external_action_intents SET settlement='failed',error_code='EXTERNAL_INLINE_OPERATOR_ACK'
    WHERE address_key=? AND action_id=? AND terminal_source='invoke' AND settlement='pending'`,
      )
      .run(key, actionId).changes === 1
  )
}

export function retryExternalSettlement(
  db: DatabaseSync,
  key: string,
  actionId: string,
): ExternalActionEntry | undefined {
  const updated = db
    .prepare(
      `UPDATE external_action_intents SET settlement='pending',attempt=attempt+1,error_code=NULL
    WHERE address_key=? AND action_id=? AND settlement='failed' AND terminal_source<>'invoke'`,
    )
    .run(key, actionId)
  if (updated.changes !== 1) return undefined
  return readExternalAction(db, key, actionId)
}
export function failExternalSettlement(
  db: DatabaseSync,
  key: string,
  expected: ExternalSettlementCommit,
  code: string,
): void {
  db.prepare(
    `UPDATE external_action_intents SET settlement='failed',error_code=?
    WHERE address_key=? AND action_id=? AND settlement='pending' AND attempt=? AND fingerprint=?`,
  ).run(code, key, expected.actionId, expected.attempt, expected.fingerprint)
}
export function settleExternalAction(db: DatabaseSync, key: string, expected: ExternalSettlementCommit): void {
  const result = db
    .prepare(
      `UPDATE external_action_intents SET settlement='settled',error_code=NULL
    WHERE address_key=? AND action_id=? AND settlement='pending' AND attempt=? AND fingerprint=?`,
    )
    .run(key, expected.actionId, expected.attempt, expected.fingerprint)
  if (result.changes !== 1) throw new TypeError('EXTERNAL_SETTLEMENT_NO_LONGER_PENDING')
}
