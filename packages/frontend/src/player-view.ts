import {
  canonicalizeWorldJson,
  type CharacterId,
  type EntitySpec,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'

type ComponentTarget = { readonly kind: 'entity' | 'location'; readonly id: string }

export interface PlayerAction {
  readonly actionType: 'move' | 'interact'
  readonly parameters: WorldJsonObject
}

export type PlayerPanel =
  | {
      readonly kind: 'property-table'
      readonly id: string
      readonly title: string
      readonly properties: readonly {
        key: string
        label: string
        value: import('@perspectra/sdk/contracts').WorldJsonValue
      }[]
    }
  | {
      readonly kind: 'entry-list'
      readonly id: string
      readonly title: string
      readonly entries: readonly { id: string; title: string; content: string }[]
    }
export type PlayerPluginControl = {
  readonly id: string
  readonly label: string
  readonly scope: 'world' | 'runtime'
  readonly description?: string
  readonly disabled?: boolean
} & (
  | { readonly kind: 'boolean'; readonly value: boolean }
  | { readonly kind: 'select'; readonly value: string; readonly options: readonly { value: string; label: string }[] }
)
export interface PlayerActionStep {
  readonly kind: 'speech' | 'action'
  readonly status: 'committed' | 'rejected' | 'unknown' | 'not_attempted'
}

/** In execution order. A failed request can include committed steps; never replay an unknown step. */
export interface PlayerActionReceipt {
  readonly actionId: string
  readonly committed: boolean
  readonly steps: readonly PlayerActionStep[]
}

export interface PlayerView {
  /** 只在世界逻辑时钟推进后下发。 */
  readonly logicalTime?: number
  readonly externalCapabilityNotice?: string
  activityStage?: (import('@perspectra/sdk/contracts').ActivityStageView & { readonly moduleId: string }) | null
  game: { title: string }
  player: { name: string }
  scene: {
    locationId?: string
    /** Seq of the latest change to the player's place or company: show it once reading gets there. */
    changedAt?: number
    locationName: string
    visibleCharacters: string[]
    recipients: { id: string; name: string }[]
  } | null
  /** `private` is the player's own record in the activity, such as a role dealt only to them. */
  activity?: {
    key?: string
    id?: string
    revision?: number
    title: string
    active: boolean
    phase: string
    public: WorldJsonObject
    private: WorldJsonObject
  }
  activities?: {
    key: string
    title: string
    active: boolean
    suspended: boolean
    phase: string
    public: WorldJsonObject
    private: WorldJsonObject
  }[]
  status: 'ready' | 'busy' | 'paused' | 'error'
  canInterrupt?: boolean
  /** Only the current input's committed ID, while NPC follow-up can be interrupted. No world metadata. */
  inputProgress?: { actionId: string; committed: true } | null
  /** Snapshot of the current player submission or of this POST's result. */
  actionReceipt?: PlayerActionReceipt | null
  /** In-scene roles currently forming a response; off-scene roles are never listed. */
  responders?: string[]
  expression?: { speech: 'free' | 'none' | 'choices'; speechChoices: string[]; narration: boolean }
  feedback?: { phase: string; message: string }
  settings?: {
    inputCharacters: number
    reading: {
      fontSize: number
      lineHeight: number
      autoFollow: boolean
      autoSpeed?: number
      playView?: 'stage' | 'chat'
    }
    audio?: { volume: number; muted: boolean; voiceEnabled: boolean }
    /** The player's chosen appearance for the stage; absent means follow the system. */
    appearance?: 'system' | 'light' | 'dark'
  }
  pluginControls?: readonly PlayerPluginControl[]
  panels?: readonly PlayerPanel[]
  tailRound?: {
    candidateIds?: readonly string[]
    candidateIndex?: number
    id: string | null
    worldVersion: string
    canRegenerate: boolean
    regenerating: boolean
  }
  /** The player's own known status values; `current:false` is a last confirmed value. Never the true values. */
  /** `self` marks the player's own statuses by holder ID; display names may collide. */
  statusBar?: {
    /** 旧行以 holderId 是否为空区分世界和角色，组件行显式携带目标。 */
    scope?: 'world' | 'character' | 'entity' | 'location'
    target?: ComponentTarget
    key: string
    label: string
    holderId: string | null
    holderName?: string
    self?: boolean
    value: import('@perspectra/sdk/contracts').WorldJsonValue
    /** The value as the player reads it: character, place and item ids replaced by their names. */
    valueText?: string
    current: boolean
    /** The author pinned this status to the status bar (`bar: true`); the rest belong in a status panel. */
    pinned?: true
  }[]
  /** True values of statuses the author declared `playerTruth`; absent otherwise. Showing them is the frontend's choice. */
  statusTruth?: {
    key: string
    label: string
    holderId: string | null
    holderName?: string
    self?: boolean
    value: import('@perspectra/sdk/contracts').WorldJsonValue
  }[]
  /** Items the player can see now: `held` by the player, lying `here`, or `with` someone present (since a
   * handover the player saw). `kind` is the item's current look as the author wrote it. */
  items?: {
    parent?: NonNullable<EntitySpec['parent']>
    access?: NonNullable<EntitySpec['access']>
    reachable?: boolean
    id: string
    name: string
    kind: string
    /** Authorized result row for this held item. Absent on older views. */
    pickupResultSeq?: number
    where: 'held' | 'here' | 'with'
    holderId?: string
    holderName?: string
  }[]
  /** 仅包含 Host 已按玩家权限裁剪的对象和地点组件。 */
  components?: readonly {
    readonly target: ComponentTarget
    readonly key: string
    readonly label?: string
    readonly value: WorldJsonValue
    readonly current?: boolean
  }[]
  messages?: {
    id: string
    seq: number
    contactId: string
    name: string
    outgoing: boolean
    text: string
    attachment?: string
  }[]
  history: {
    seq: number
    speaker: string
    speakerId?: CharacterId
    interactionReceipt?: true
    sceneNotice?: true
    sceneSpeech?: true
    text: string
    player: boolean
    segments?: readonly import('@perspectra/sdk/contracts').ExpressionSegment[]
    /** The player let this round pass (the `wait` action). `text` is empty; show what you like, or nothing. */
    pause?: true
  }[]
  /**
   * Every choice the player can take now, whichever script offers it. `kind` separates moving, acting in the
   * world, an activity's own moves and managing an activity from outside the story; `target` is what the
   * choice is about, so a frontend can list it under that character, item or place.
   */
  actions: {
    id: string
    label: string
    action: PlayerAction
    kind: 'move' | 'interact' | 'activity' | 'manage'
    /** Display semantics only; action.parameters retains the authoritative target reference. */
    target?: { kind: string; id: string; name: string }
    group?: string
    /** Page alias for a currently offered operation. Submission still uses the option id. */
    activityBinding?: { key: string; id: string }
    /** Inputs the player fills in; perform then carries them as `arguments`. Never includes fixed inputs. */
    argumentSchema?: WorldJsonObject
    /** Inputs among `argumentSchema` that name a character in the player's scene. */
    characterArguments?: string[]
    /** Correlate feedback for a status control. Ordinary operations can use the same ID prefix. */
    statusOperation?: true
    messageAttachment?: boolean
    participantSelection?: { min: number; max: number; candidates: { id: string; name: string }[] }
  }[]
}
export const PLAYER_VIEW_PATCH_FIELDS = [
  'game',
  'logicalTime',
  'player',
  'scene',
  'status',
  'canInterrupt',
  'inputProgress',
  'actionReceipt',
  'responders',
  'expression',
  'actions',
  'messages',
  'tailRound',
  'settings',
  'activityStage',
  'activity',
  'activities',
  'feedback',
  'externalCapabilityNotice',
  'statusBar',
  'statusTruth',
  'items',
  'components',
  'pluginControls',
  'panels',
] as const

const historyGenerations = new WeakMap<PlayerView['history'], object>()

/** Internal Host hint. Reuse a generation only across immutable, append-only snapshots.
 * Rebuilding, editing or withdrawing any row requires a fresh generation. Never sent to clients. */
export function markPlayerHistory(history: PlayerView['history'], generation: object): PlayerView['history'] {
  historyGenerations.set(history, generation)
  return history
}

/** Shared with the generated Host page via toString(). Keep this comparison self-contained. */
export function comparePlayerViews(
  before: PlayerView,
  after: PlayerView,
  fields: typeof PLAYER_VIEW_PATCH_FIELDS,
  historyMode: 'compare' | 'append' | 'replace' = 'compare',
): Record<string, unknown> {
  const changes: Record<string, unknown> = {}
  for (const key of fields) {
    if (before[key] !== after[key] && JSON.stringify(before[key]) !== JSON.stringify(after[key]))
      changes[key] = after[key] ?? null
  }
  const previous = before.tailRound,
    next = after.tailRound
  const switched =
    previous &&
    next &&
    (previous.worldVersion !== next.worldVersion ||
      (previous.id &&
        previous.id === next.id &&
        previous.candidateIds?.[(previous.candidateIndex ?? 1) - 1] !==
          next.candidateIds?.[(next.candidateIndex ?? 1) - 1]))
  const length = before.history.length
  if (switched || historyMode === 'replace' || length > after.history.length) {
    changes.history = after.history
  } else if (before.history !== after.history) {
    if (historyMode === 'compare') {
      for (let i = 0; i < length; i++) {
        const old = before.history[i],
          row = after.history[i]
        if (old !== row && JSON.stringify(old) !== JSON.stringify(row)) {
          changes.history = after.history
          return changes
        }
      }
    }
    if (length < after.history.length) changes.historyAppend = after.history.slice(length)
  }
  return changes
}

export function playerViewPatch(before: PlayerView, after: PlayerView): Record<string, unknown> | null {
  const a = historyGenerations.get(before.history),
    b = historyGenerations.get(after.history)
  const changes = comparePlayerViews(
    before,
    after,
    PLAYER_VIEW_PATCH_FIELDS,
    !a || !b ? 'compare' : a === b ? 'append' : 'replace',
  )
  return Object.keys(changes).length ? changes : null
}

export interface FrontendActionRequest {
  requestId: string
  actionId: string
  operation: 'speak' | 'perform' | 'regenerate' | 'selectCandidate' | 'cancelRegeneration' | 'setPluginControl'
  payload: Record<string, unknown>
}
/** Wire envelope for a valid action. JSON escaping can take six bytes per
 * UTF-16 unit of speech, identifier or control text. Arguments are already
 * measured after stringification and use at most three UTF-8 bytes per unit.
 * Kept self-contained for the browser shell. Field validation stays below. */
export function frontendActionByteLimit(inputCharacters: number): number {
  const identifiers = 512 + 8 * 200 + 64 * 200
  const action = 6 * (inputCharacters + identifiers) + 3 * 16384
  const control = 6 * (512 + 16384)
  return 2048 + Math.max(action, control)
}
export function frontendActionRequest(value: unknown, maximumCharacters = 2000): FrontendActionRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('前端请求无效')
  const r = value as Record<string, unknown>
  if (
    Object.keys(r).sort().join(',') !== 'actionId,operation,payload,requestId' ||
    typeof r.requestId !== 'string' ||
    !/^[a-zA-Z0-9:-]{1,100}$/.test(r.requestId) ||
    typeof r.actionId !== 'string' ||
    !/^[a-zA-Z0-9:-]{1,100}$/.test(r.actionId) ||
    !['speak', 'perform', 'regenerate', 'selectCandidate', 'cancelRegeneration', 'setPluginControl'].includes(
      String(r.operation),
    ) ||
    !r.payload ||
    typeof r.payload !== 'object' ||
    Array.isArray(r.payload)
  )
    throw new TypeError('前端请求字段无效')
  const payload = r.payload as Record<string, unknown>
  if (r.operation === 'speak')
    return {
      requestId: r.requestId,
      actionId: r.actionId,
      operation: 'speak',
      payload: speech(payload, maximumCharacters),
    }
  if (r.operation === 'setPluginControl') {
    if (
      Object.keys(payload).sort().join(',') !== 'id,value' ||
      typeof payload.id !== 'string' ||
      !payload.id ||
      payload.id.length > 512 ||
      !(typeof payload.value === 'boolean' || (typeof payload.value === 'string' && payload.value.length <= 16384))
    )
      throw new TypeError('玩法设置只接受已注册的 id 和布尔／选项值')
    return {
      requestId: r.requestId,
      actionId: r.actionId,
      operation: 'setPluginControl',
      payload: { id: payload.id, value: payload.value },
    }
  }
  if (r.operation === 'cancelRegeneration') {
    if (Object.keys(payload).length) throw new TypeError('取消不接受额外参数')
    return { requestId: r.requestId, actionId: r.actionId, operation: 'cancelRegeneration', payload: {} }
  }
  if (r.operation === 'selectCandidate') {
    if (
      Object.keys(payload).sort().join(',') !== 'candidateId,tailId' ||
      ![payload.tailId, payload.candidateId].every(id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))
    )
      throw new TypeError('候选切换须引用当前回合和候选')
    return {
      requestId: r.requestId,
      actionId: r.actionId,
      operation: 'selectCandidate',
      payload: { tailId: payload.tailId, candidateId: payload.candidateId },
    }
  }
  if (r.operation === 'regenerate') {
    if (
      Object.keys(payload).join(',') !== 'tailId' ||
      typeof payload.tailId !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(payload.tailId)
    )
      throw new TypeError('重新生成须引用当前末端回合')
    return {
      requestId: r.requestId,
      actionId: r.actionId,
      operation: 'regenerate',
      payload: { tailId: payload.tailId },
    }
  }
  if (
    Object.keys(payload).some(key => !['optionId', 'npcIds', 'arguments', 'say', 'order'].includes(key)) ||
    typeof payload.optionId !== 'string' ||
    payload.optionId.length > 512
  )
    throw new TypeError('行动须引用玩家当前可用的 optionId')
  if (
    Object.hasOwn(payload, 'npcIds') &&
    (!Array.isArray(payload.npcIds) ||
      payload.npcIds.length > 8 ||
      payload.npcIds.some(id => typeof id !== 'string' || !id || id.length > 200) ||
      new Set(payload.npcIds).size !== payload.npcIds.length)
  )
    throw new TypeError('活动参与者选择无效')
  const args = payload.arguments
  if (args !== undefined) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('行动参数必须是对象')
    canonicalizeWorldJson(args as WorldJsonObject)
    if (JSON.stringify(args).length > 16384) throw new RangeError('行动参数过长')
  }
  if (Object.hasOwn(payload, 'order') && !Object.hasOwn(payload, 'say')) throw new TypeError('没有发言时不能指定顺序')
  if (payload.order !== undefined && payload.order !== 'before' && payload.order !== 'after')
    throw new TypeError('发言顺序只能是 before 或 after')
  const say =
    payload.say === undefined
      ? undefined
      : speech(
          !payload.say || typeof payload.say !== 'object' || Array.isArray(payload.say)
            ? {}
            : (payload.say as Record<string, unknown>),
          maximumCharacters,
        )
  return {
    requestId: r.requestId,
    actionId: r.actionId,
    operation: 'perform',
    payload: {
      optionId: payload.optionId,
      ...(Object.hasOwn(payload, 'npcIds') ? { npcIds: payload.npcIds } : {}),
      ...(args === undefined ? {} : { arguments: args }),
      ...(say === undefined ? {} : { say, order: payload.order ?? 'before' }),
    },
  }
}

/** A player line: speech, optional narration and its audience, normalized the same for speak and perform. */
function speech(payload: Record<string, unknown>, maximumCharacters: number): Record<string, unknown> {
  if (
    Object.keys(payload).some(key => !['text', 'narration', 'scope', 'addresseeIds'].includes(key)) ||
    typeof payload.text !== 'string' ||
    (Object.hasOwn(payload, 'narration') && typeof payload.narration !== 'string')
  )
    throw new TypeError('发言字段无效')
  const scope = payload.scope ?? 'scene_public'
  const recipients = payload.addresseeIds ?? []
  if (
    typeof scope !== 'string' ||
    !['scene_public', 'direct', 'private', 'self'].includes(scope) ||
    !Array.isArray(recipients) ||
    recipients.some(id => typeof id !== 'string' || !id || id.length > 200) ||
    recipients.length > 64 ||
    new Set(recipients).size !== recipients.length ||
    (scope === 'direct' || scope === 'private' ? recipients.length === 0 : recipients.length !== 0)
  )
    throw new TypeError('发言范围与接收对象不匹配')
  const text = payload.text.replace(/\r\n?/gu, '\n').trim()
  const narration =
    typeof payload.narration === 'string' ? payload.narration.replace(/\r\n?/gu, '\n').trim() : undefined
  if (!(text || narration) || text.length + (narration?.length ?? 0) > maximumCharacters)
    throw new RangeError(`发言与描写合计需为 1 至 ${maximumCharacters} 个字符`)
  return {
    text,
    ...(narration === undefined ? {} : { narration }),
    ...(Object.hasOwn(payload, 'scope') || Object.hasOwn(payload, 'addresseeIds')
      ? { scope, addresseeIds: recipients }
      : {}),
  }
}
