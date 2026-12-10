import type { StatusOperation, WorldJsonObject } from '@perspectra/sdk/contracts'
import type { RulebookResolution } from '@perspectra/core/kernel'
import {
  statusExact as exact,
  statusObject as object,
  statusStrings as strings,
  statusText as text,
} from './status-state.ts'

const OPERATION_PREFIX = 'status:'

/** The author's policy result: the operations an actor may perform, some narrowed to listed items. */
export interface StatusOffers {
  readonly operations: readonly string[]
  readonly targets?: Readonly<Record<string, readonly string[]>>
  readonly argumentChoices?: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>
  /** Ephemeral offer identity supplied by the Host. */
  readonly bindings?: Readonly<Record<string, string>>
}

/** Checks a mechanism's policy against the declared operations; a malformed one throws, it never widens an offer. */
export function parseStatusOffers(result: unknown, operations: readonly StatusOperation[]): StatusOffers {
  if (result === null) return { operations: operations.map(op => op.id) }
  const policy = object(result, '状态操作许可')
  exact(policy, ['operations'], ['targets', 'argumentChoices'])
  const offered = strings(policy.operations, '状态操作许可')
  if (offered.some(id => !operations.some(op => op.id === id))) throw new TypeError('状态许可包含未声明的操作')
  const narrowed = policy.targets === undefined ? {} : object(policy.targets, '状态许可物品')
  const targets: Record<string, readonly string[]> = Object.create(null)
  for (const [id, value] of Object.entries(narrowed)) {
    const op = operations.find(o => o.id === id)
    if (op?.targets === undefined) throw new TypeError('只能为作用于物品的操作列出物品：' + id)
    const ids = strings(value, '状态许可物品')
    if (ids.some(entity => !op.targets!.includes(entity)))
      throw new TypeError('状态许可列出了操作没有声明的物品：' + id)
    targets[id] = ids
  }
  const choices: Record<string, Record<string, readonly string[]>> = Object.create(null)
  for (const [id, value] of Object.entries(
    policy.argumentChoices === undefined ? {} : object(policy.argumentChoices, '状态参数候选'),
  )) {
    const op = operations.find(entry => entry.id === id)
    if (!op || !offered.includes(id)) throw new TypeError('状态许可包含未声明的参数候选')
    const properties = object(op.schema.properties, '状态参数字段')
    choices[id] = Object.create(null)
    const fields = Object.entries(object(value, '状态参数候选'))
    if (fields.length < 1 || fields.length > 8) throw new TypeError('状态参数候选字段数量无效')
    for (const [field, candidates] of fields) {
      if (
        !Object.hasOwn(properties, field) ||
        !Array.isArray(op.schema.required) ||
        !op.schema.required.includes(field)
      )
        throw new TypeError('状态参数候选必须对应已有必填字段')
      const declared = object(properties[field], '状态参数定义').enum
      const allowed = strings(candidates, '状态参数候选')
      if (
        !Array.isArray(declared) ||
        allowed.length > 16 ||
        new Set(allowed).size !== allowed.length ||
        allowed.some(item => item.length > 128 || !declared.includes(item))
      )
        throw new TypeError('状态参数候选只能缩小声明中的有限枚举')
      choices[id]![field] = allowed
    }
  }
  return {
    operations: offered,
    ...(policy.targets === undefined ? {} : { targets }),
    ...(policy.argumentChoices === undefined ? {} : { argumentChoices: choices }),
  }
}

/** Whether this actor may attempt this operation now. A refusal names the actor's own mistake and no status value.
 * The policy and the scene are read only when the cheaper checks have passed. */
export function admitStatusOperation(input: {
  readonly operations: readonly StatusOperation[]
  readonly operationId: string
  readonly targetId: string | undefined
  readonly parameters: unknown
  readonly actorId: string
  readonly playerId: string
  /** The foreground activity this actor takes part in. */
  readonly activityKey: string | undefined
  readonly characterIds: readonly string[]
  validArguments(operationId: string, parameters: unknown): boolean
  offers(): StatusOffers
  sceneIds(): readonly string[]
  isReachable(entityId: string, sceneIds: readonly string[]): boolean
}): { readonly op: StatusOperation; readonly sceneIds: readonly string[] } | { readonly rejected: string } {
  const { targetId, actorId, activityKey } = input
  const op = input.operations.find(o => o.id === input.operationId)
  if (!op) return { rejected: '没有这个状态操作，什么都没有发生。' }
  if (
    (op.targets === undefined) !== (targetId === undefined) ||
    (targetId !== undefined && !op.targets!.includes(targetId))
  )
    return { rejected: '这个操作不能对这件物品进行，什么都没有发生。' }
  if (op.activities && (activityKey === undefined || !op.activities.includes(activityKey)))
    return { rejected: '这个操作只能在指定活动中进行，什么都没有发生。' }
  if (!input.validArguments(op.id, input.parameters)) return { rejected: '操作缺少有效的必要信息，什么都没有发生。' }
  const parameters = input.parameters as Record<string, unknown>
  if (op.actors === 'player' ? actorId !== input.playerId : op.actors === 'npc' && actorId === input.playerId)
    return { rejected: '你不能进行这个操作，什么都没有发生。' }
  const offers = input.offers()
  if (
    !offers.operations.includes(op.id) ||
    Object.entries(offers.argumentChoices?.[op.id] ?? {}).some(
      ([key, allowed]) => !Object.hasOwn(parameters, key) || !allowed.includes(parameters[key] as string),
    ) ||
    (targetId !== undefined && offers.targets?.[op.id] !== undefined && !offers.targets[op.id]!.includes(targetId))
  )
    return { rejected: '当前已知条件不允许这个操作，什么都没有发生。' }
  const sceneIds = input.sceneIds()
  for (const name of op.characterParameters) {
    if (!Object.hasOwn(parameters, name)) continue
    const id = parameters[name]
    if (typeof id !== 'string' || !input.characterIds.includes(id))
      return { rejected: '操作指定的角色不存在，什么都没有发生。' }
    if (!sceneIds.includes(id)) return { rejected: '操作指定的角色不在你当前的场景里，什么都没有发生。' }
  }
  if (targetId !== undefined && !input.isReachable(targetId, sceneIds))
    return { rejected: '这件物品不在你够得着的地方，什么都没有发生。' }
  return { op, sceneIds }
}

/** The shape of a mechanism's operation result. An author refusal is an answer; a malformed result is a fault. */
export function parseStatusOperationResult(
  value: unknown,
  playerOperation = false,
):
  | { readonly rejected: string }
  | {
      readonly changes: unknown[]
      readonly reveals: unknown[]
      readonly description: string
      readonly audience: unknown
      readonly sceneReaction?: false
      readonly items?: unknown
    } {
  const result = object(value, '状态操作结果')
  if (Object.hasOwn(result, 'rejectReason')) {
    exact(result, ['rejectReason'])
    return { rejected: text(result.rejectReason, '状态操作拒绝说明') }
  }
  exact(result, ['changes', 'reveals', 'description', 'audience'], ['items', 'sceneReaction'])
  if (Object.hasOwn(result, 'sceneReaction') && (!playerOperation || result.sceneReaction !== false))
    throw new TypeError('只有玩家状态操作结果可声明 sceneReaction: false')
  if (typeof result.description !== 'string' || result.description.length > 2000)
    throw new TypeError('状态操作结果描述无效')
  if (!Array.isArray(result.changes) || !Array.isArray(result.reveals)) throw new TypeError('状态变化或告知必须是列表')
  return result as {
    changes: unknown[]
    reveals: unknown[]
    description: string
    audience: unknown
    sceneReaction?: false
    items?: unknown
  }
}

/** Who may see a result: only the actor, the actor's scene, or named characters inside that scene. */
export function statusObservationScope(
  audience: unknown,
  actorId: string,
  sceneIds: readonly string[],
): NonNullable<RulebookResolution['observationScope']> {
  if (audience === 'self') return { scope: 'direct', recipientIds: [actorId] }
  if (audience === 'scene') return { scope: 'scene_public' }
  const named = object(audience, '结果接收者')
  exact(named, ['characters'])
  const recipientIds = strings(named.characters, '结果接收者')
  if (recipientIds.some(id => !sceneIds.includes(id))) throw new TypeError('结果接收者不在当前场景')
  // The actor always learns its own result, so telling nobody else means telling only the actor.
  return { scope: 'direct', recipientIds: recipientIds.length ? recipientIds : [actorId] }
}

function narrowStatusSchema(op: StatusOperation, choices?: Readonly<Record<string, readonly string[]>>) {
  if (!choices) return op.schema
  const schema = structuredClone(op.schema) as Record<string, unknown>
  const properties = schema.properties as Record<string, WorldJsonObject>
  for (const [name, entries] of Object.entries(choices)) {
    const { default: _default, ...field } = properties[name]!
    properties[name] = { ...field, enum: [...entries] }
  }
  return schema as WorldJsonObject
}

/** The choices one actor sees: the actors rule, activity scoping and, for items, what it can reach. */
export function statusOperationChoices(input: {
  readonly operations: readonly StatusOperation[]
  readonly offers: StatusOffers
  readonly activityKey: string | undefined
  readonly actorId: string
  readonly playerId: string
  isReachable(entityId: string): boolean
  entityName(entityId: string): string | undefined
}): WorldJsonObject[] {
  const { offers, activityKey, actorId, playerId } = input
  return input.operations
    .filter(
      op =>
        offers.operations.includes(op.id) &&
        (!op.activities || (activityKey !== undefined && op.activities.includes(activityKey))) &&
        (op.actors === 'any' || (op.actors === 'player') === (actorId === playerId)),
    )
    .flatMap(op => {
      if (Object.values(offers.argumentChoices?.[op.id] ?? {}).some(choices => !choices.length)) return []
      const offer = (targetRef: WorldJsonObject, name?: string) => ({
        // "{item}" in the author's label names the item; otherwise several items are told apart by a suffix.
        label:
          name === undefined
            ? op.label
            : op.label.includes('{item}')
              ? op.label.replaceAll('{item}', name)
              : op.targets!.length > 1
                ? op.label + ' · ' + name
                : op.label,
        targetRef,
        bindingId: offers.bindings?.[op.id] ?? 'status',
        definitionRef: { id: OPERATION_PREFIX + op.id, version: 1 },
        arguments: {},
        argumentSchema: narrowStatusSchema(op, offers.argumentChoices?.[op.id]),
      })
      if (op.targets === undefined) return [offer({ kind: 'character', id: actorId })]
      // Offered only for what the actor holds or what lies where it is, narrowed by the author's policy.
      const narrowed = offers.targets?.[op.id]
      return op.targets
        .filter(id => input.isReachable(id) && (narrowed === undefined || narrowed.includes(id)))
        .map(id => offer({ kind: 'entity', id }, input.entityName(id)))
    })
}
