import type { ToolProtocolMode } from '@perspectra/providers/chat'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import type {
  CaseBoundary,
  CaseDeterminism,
  CaseLegacyStart,
  CasePack,
  CaseReply,
  CaseWritableInput,
  DebugHandle,
  DebugPending,
  DebugState,
  DebugStop,
  DebugUnit,
  RunCandidate,
  RunDelivery,
  RunDiagnostic,
  RunEngine,
  RunEvent,
  RunFrame,
  RunRef,
  RunStateChange,
  RunTool,
} from '@perspectra/sdk/debug'
import type { BoardOperation } from '../../runtime/notice-commission.ts'

export const MAX_REQUEST_BYTES = 8 * 1024 * 1024
export const DEFAULT_PAGE_MAX_BYTES = 4 * 1024 * 1024
export const MAX_PAGE_LIMIT = 500
export const MAX_RAW_ARGUMENTS_LENGTH = 1024 * 1024
export const ENVIRONMENT_SNAPSHOT_FORMAT = 'perspectra/env-snapshot/v1'
export const publicationIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
export const environmentProtocols = [
  'native_multi',
  'batch_single',
  'legacy_single',
] as const satisfies readonly ToolProtocolMode[]

export type EnvironmentHandle = DebugHandle
export type EnvironmentPending = DebugPending
export type EnvironmentTarget = Pick<EnvironmentHandle, 'instance' | 'generation'>
export type EnvironmentDiagnostic = Pick<
  RunDiagnostic,
  'layer' | 'code' | 'pointer' | 'message' | 'retryable' | 'committedThroughSeq'
> & {
  nextCreateSeq?: number
  releasedThrough?: number
}
export class EnvironmentFault extends TypeError {
  readonly diagnostic: EnvironmentDiagnostic
  constructor(
    layer: EnvironmentDiagnostic['layer'],
    code: string,
    pointer: string,
    message: string,
    extra: Partial<
      Pick<EnvironmentDiagnostic, 'retryable' | 'committedThroughSeq' | 'nextCreateSeq' | 'releasedThrough'>
    > = {},
  ) {
    super((pointer || '/') + ' · ' + message)
    this.diagnostic = { layer, code, pointer, message, retryable: false, ...extra }
  }
}
export type EnvironmentStatus = {
  handle: EnvironmentHandle
  state: DebugState
  frozen: boolean
  drained: boolean
  queued: boolean
  pending: readonly EnvironmentPending[]
  playerId: string
  nextStops: readonly DebugUnit[]
  virtualMs: number
  lastEntry: number
  lastFrame: number
  sealedThrough: number
  releasedThrough: number
  nextStepId?: string
  canSubmitPlayer: boolean
  canAdvance: boolean
  canSnapshot: boolean
  canFork: boolean
}

export type EnvironmentUsage = {
  playerInputs: number
  cycles: number
  frames: number
  decisions: number
  externalRequests: number
  responsesConsumed: number
  formatRepairs: number
  scriptedResponses: number
  toolCalls: number
  operations: number
  virtualMs: number
  traceBytes: number
  branches: number
}

export type EnvironmentPack = Omit<CasePack, 'plugins'> & {
  engineDigest: string
  plugins: Array<CasePack['plugins'][number] & { configDigest: string }>
}
export type EnvironmentSnapshotRef = {
  id: string
  publicationId: string
  format: typeof ENVIRONMENT_SNAPSHOT_FORMAT
  digest: string
  prefixDigest: string
  producerEngineDigest: string
}
export type EnvironmentSnapshotOrigin = {
  sourceProjectId: string
  sourceCreateSeq?: number
  sourceRequestId: string
}
export type EnvironmentSnapshotInfo = {
  snapshot: EnvironmentSnapshotRef
  title: string
  origin: EnvironmentSnapshotOrigin
  savedAt: string
  head: { headSeq: number; headHash: string; tick: number }
  nextStepCount: number
}
export type EnvironmentOrigin = { projectId: string; createSeq: number; requestId: string }
export type EnvironmentProtocols = { default?: ToolProtocolMode; characters?: Record<string, ToolProtocolMode> }
export function normalizeProtocols({ default: mode = 'native_multi', characters }: EnvironmentProtocols = {}) {
  return {
    default: mode,
    ...(characters && Object.keys(characters).length ? { characters: { ...characters } } : {}),
  }
}
export type EnvironmentDeterminism = CaseDeterminism & { profile: 'recorded' }
export type EnvironmentCreate = {
  createSeq: number
  pack: EnvironmentPack
  start: CaseLegacyStart | { snapshot: EnvironmentSnapshotRef }
  determinism: EnvironmentDeterminism
  title?: string
  mind?: 'reflect' | 'move-habits'
  protocols?: EnvironmentProtocols
}

// Both activity continuation and retry select the offered host:activity-retry operation.
export type EnvironmentBoard = { board: string; operation: BoardOperation }
export type EnvironmentInput = CaseWritableInput | EnvironmentBoard
export type EnvironmentToolCall = { callId?: string; name: string } & (
  | { arguments?: WorldJsonObject; rawArguments?: never }
  | { rawArguments: string; arguments?: never }
)
export type EnvironmentReply =
  | ({ mode: 'structured' } & CaseReply)
  | {
      mode: 'model'
      protocol: ToolProtocolMode
      content?: string
      toolCalls?: readonly EnvironmentToolCall[]
      abstain?: boolean
    }
  | { mode: 'model'; protocol: 'reflection'; output: WorldJsonValue }
export type EnvironmentProposal =
  | { kind: 'player'; id: string; input: EnvironmentInput }
  | { kind: 'stub'; pending: EnvironmentPending; reply: EnvironmentReply }

export type EnvironmentPage = { after?: 0 | string; limit?: number; maxBytes?: number }
type PageInfo = { cursor: string; more: boolean }
type Read = { handle: EnvironmentHandle }
type Write = { expected: EnvironmentHandle }
type Params = {
  describe: Record<string, never>
  list: EnvironmentPage
  create: EnvironmentCreate
  read: Read
  freeze: { target: EnvironmentTarget & { advanceRequestId: string } }
  stop: { target: EnvironmentTarget }
  observe: Read & Required<Pick<EnvironmentPage, 'after' | 'limit'>> & { perspective: string; maxBytes?: number }
  options: Read & { actorId: string }
  tools: Read & { actorId: string; pointRef: string }
  submit: Write & { proposal: EnvironmentProposal }
  advance: Write & { to: DebugStop; includePrepared?: boolean }
  result: Read & EnvironmentPage
  diff: Read & EnvironmentPage & { afterFrame: number; throughFrame: number }
  ack: Write & { throughEntry: number }
  'snapshot.save': Write & { id: string; title?: string }
  'snapshot.list': EnvironmentPage
  fork: Write & { route: string }
  'snapshot.drop': { snapshot: EnvironmentSnapshotRef }
}
export type EnvironmentMethod = keyof Params
export type EnvironmentParams<M extends EnvironmentMethod> = Params[M]
export type EnvironmentRequest<M extends EnvironmentMethod = EnvironmentMethod> = {
  [K in M]: { requestId: string; method: K; params: Params[K] } & (K extends 'describe'
    ? { projectId?: string }
    : { projectId: string })
}[M]

export type EnvironmentCandidate = Omit<RunCandidate, 'selector'> & {
  selector: RunCandidate['selector'] | EnvironmentBoard
}
export type EnvironmentPlayerInputKind = 'say' | 'move' | 'interact' | 'activity' | 'wait' | 'board'
export type EnvironmentCapabilities = {
  mode: 'environment'
  projectId: string
  pack: EnvironmentPack
  engine: RunEngine
  nextCreateSeq: number
  methods: readonly EnvironmentMethod[]
  units: readonly DebugUnit[]
  replyModes: readonly EnvironmentReply['mode'][]
  protocols: readonly ToolProtocolMode[]
  playerCapabilities: {
    supportedInputs: readonly EnvironmentPlayerInputKind[]
    compound: false
    directedSpeech: false
    narration: false
  }
  timeouts: { activationMs: number; reflectionMs: number; writeLeaseMs: number }
  transport: {
    maxRequestBytes: number
    maxPageLimit: number
    defaultPageMaxBytes: number
    maxRawArgumentsLength: number
  }
  scheduler: { virtualTime: boolean; restore: boolean }
  quotas: 'external'
}

export type EnvironmentPrepared = {
  policyInput: {
    protocol: EnvironmentReply['protocol']
    messages: readonly WorldJsonObject[]
    tools: readonly RunTool[]
    responseSchema?: WorldJsonObject
  }
  controlMeta: EnvironmentPending & { asOfWorldSeq: number; candidates: readonly EnvironmentCandidate[] }
}
export type EnvironmentAdvance = {
  status: EnvironmentStatus
  goalReached: boolean
  stopped: 'boundary' | 'needs-input' | 'frozen' | 'drained' | 'no-frame' | 'failed' | 'ended'
  exact: boolean
  observed: readonly CaseBoundary[]
  committed: readonly number[]
  prepared?: readonly EnvironmentPrepared[]
  diagnostics: readonly EnvironmentDiagnostic[]
}
export type EnvironmentStop = {
  before: EnvironmentStatus
  status: EnvironmentStatus
  committedThroughSeq: number
  complete: boolean
  cleanup: readonly { stage: string; ok: boolean; error?: EnvironmentDiagnostic }[]
  diagnostics: readonly EnvironmentDiagnostic[]
}

export type EnvironmentSettlement = {
  kind: 'decision.settled'
  decisionId: string
  source: 'external' | 'activity_script' | 'actor_tree' | 'other'
  /** Zero-based within the normalized proposal, absent if there is no logical operation. */
  opIndex?: number
  callId?: string
  status:
    | 'accepted'
    | 'rejected'
    | 'skipped'
    | 'invalid_output'
    | 'cancelled'
    | 'abstained'
    | 'budget_exhausted'
    | 'failed'
  reason?: string
} & (
  | {
      transactionId: string
      frame: number
      attribution?: 'verified'
      reflection?: {
        updates: readonly { operationId: string; recordId: string }[]
        habits: readonly { habitId: string; version: number }[]
      }
    }
  | { transactionId: null; frame: null; attribution?: 'unverified' }
)
export type EnvironmentRecord =
  | ({ kind: 'decision.prepared'; decisionId: string } & EnvironmentPending)
  | ({ kind: 'frame.committed' } & Pick<
      RunFrame,
      'step' | 'frame' | 'transactionId' | 'headSeq' | 'headHash' | 'baseHeadSeq' | 'tick' | 'roundId'
    >)
  | EnvironmentSettlement
  | { kind: 'round.sealed'; step: RunRef; headSeq: number }
  | { kind: 'round.interrupted'; step: RunRef; committedThroughSeq: number; reason: string; missing: readonly string[] }
export type EnvironmentEntry = EnvironmentRecord & { entry: number }
/** Only authorized content crosses the policy boundary. Watermarks belong to the controller. */
export type EnvironmentDelivery = { source: RunDelivery['source']; content: WorldJsonValue }
export type EnvironmentObservation = PageInfo & {
  baseline?: WorldJsonValue
  deliveries: readonly EnvironmentDelivery[]
  observedThroughEntry: number
}
export type EnvironmentResultPage = PageInfo & { entries: readonly EnvironmentEntry[]; usage: EnvironmentUsage }
type WithStatus = { status: EnvironmentStatus }
type Results = {
  describe: EnvironmentCapabilities
  list: PageInfo & { instances: readonly { title: string; status: EnvironmentStatus; origin: EnvironmentOrigin }[] }
  create: WithStatus
  read: WithStatus
  freeze: WithStatus & { applied: boolean }
  stop: EnvironmentStop
  observe: EnvironmentObservation
  options: {
    candidates: readonly EnvironmentCandidate[]
    canWait: boolean
    expression: { speech: 'free' | 'choices' | 'none'; speechChoices: readonly string[]; narration: boolean }
    supportedInputs: readonly EnvironmentPlayerInputKind[]
  }
  tools: EnvironmentPrepared
  submit: WithStatus & { queued: true }
  advance: EnvironmentAdvance
  result: EnvironmentResultPage
  diff: PageInfo & { changes: readonly RunStateChange[]; events: readonly RunEvent[] }
  ack: WithStatus & { releasedThrough: number }
  'snapshot.save': WithStatus & { snapshot: EnvironmentSnapshotRef }
  'snapshot.list': PageInfo & { snapshots: readonly EnvironmentSnapshotInfo[] }
  fork: WithStatus & { sourceStatus: EnvironmentStatus }
  'snapshot.drop': { dropped: boolean }
}
export type EnvironmentResult<M extends EnvironmentMethod> = Results[M]
export type EnvironmentResponse<M extends EnvironmentMethod = EnvironmentMethod> = {
  [K in M]: { requestId: string; method: K } & (
    | { ok: true; result: Results[K] }
    | { ok: false; error: EnvironmentDiagnostic; current?: EnvironmentHandle }
  )
}[M]
