import {
  brandId,
  activityOperationId,
  canonicalizeWorldJson,
  ACTIVITY_MANAGEMENT_OPERATIONS,
  isMechanismOperation,
  type AutonomousRole,
  type AutonomyTrigger as Trigger,
} from '@perspectra/sdk/contracts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { matchesAutonomyStatus, type AutonomyInstance, type AutonomySource, type SeamProvider } from '@perspectra/sdk'
export const autonomyInstruction =
  '现在是你自主处理自身目标的机会。依据自己的目标、经历和眼前情况决定是否行动；可以表达或 abstain。没有新消息不代表发生了你不知道的事；但 context.statusChanges 里的变化已经发生，例如时间已经推进，请按现在的时段与处境行动，不要接着已经过去的对话收尾。'
function object(value: unknown): WorldJsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('自主配置需要对象')
  return value as WorldJsonObject
}
function exact(value: WorldJsonObject, required: string[], optional: string[] = []): void {
  if (
    required.some(key => !Object.hasOwn(value, key)) ||
    Object.keys(value).some(key => ![...required, ...optional].includes(key))
  )
    throw new TypeError('自主配置字段无效')
}
function ids(
  row: WorldJsonObject,
  index: number,
  key: 'interactions' | 'targetIds' | 'locationIds',
  known: (id: string) => boolean,
): string[] {
  const label = { interactions: '允许的交互', locationIds: '可活动地点', targetIds: '允许交互的对象' }[key]
  const owner = '自主角色 ' + (index + 1) + ' · ' + label
  const path = '/characters/' + index + '/' + key
  const values = row[key]
  if (!Array.isArray(values)) throw new TypeError(owner + '需要列表 · ' + path)
  if (key === 'locationIds' && !values.length) throw new TypeError(owner + '至少选择一处 · ' + path)
  const first = new Map<string, number>()
  return values.map((id, i) => {
    const item = owner + '第 ' + (i + 1) + ' 项'
    const at = ' · ' + path + '/' + i
    if (typeof id !== 'string' || !id.trim()) throw new TypeError(item + '未选择，请选择或移除该项' + at)
    if (first.has(id)) throw new TypeError(item + '与第 ' + (first.get(id)! + 1) + ' 项重复' + at)
    const message = key === 'targetIds' ? '自主目标未声明' : '自主交互或地点未声明'
    if (!known(id)) throw new TypeError(item + '引用的 ' + id.slice(0, 150) + ' 无效（' + message + '）' + at)
    first.set(id, i)
    return id
  })
}
function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 100)
    throw new TypeError('自主频率和机会必须为 1–100 的整数')
  return value
}
const management = ACTIVITY_MANAGEMENT_OPERATIONS
const interval = (trigger: WorldJsonObject) =>
  trigger.everyPlayerTurns === undefined ? {} : { everyPlayerTurns: integer(trigger.everyPlayerTurns) }

/** Declarative package asset; no script, new manifest version or durable scheduling queue. */
export class AutonomyPolicy implements AutonomyInstance {
  readonly instruction = autonomyInstruction
  constructor(
    readonly roles: readonly AutonomousRole[],
    private readonly registered?: ReadonlySet<string>,
  ) {}
  static parse(
    value: unknown,
    source: Omit<AutonomySource, 'definitionIds'> & Partial<Pick<AutonomySource, 'definitionIds'>>,
    playerId: string,
  ): AutonomyPolicy {
    const root = object(value)
    exact(root, ['characters'])
    if (!Array.isArray(root.characters)) throw new TypeError('自主角色必须为列表')
    const characters = new Set(source.characterIds)
    const locations = new Set(source.locationIds)
    const targets = new Set(source.targetIds)
    // Static pack validation precedes generation of plugin operations. The Host supplies its final catalog.
    const definitions = source.definitionIds && new Set(source.definitionIds)
    // Activity and author status operations are named by their own scripts, not by the interaction catalog.
    const knownDefinition = (id: string) => definitions === undefined || definitions.has(id) || isMechanismOperation(id)
    const roles = root.characters.map((entry, index) => {
      const row = object(entry)
      exact(
        row,
        ['characterId', 'triggers', 'opportunities', 'interactions', 'locationIds'],
        ['targetIds', 'waitForDecision', 'everyPlayerTurns'],
      )
      if (typeof row.characterId !== 'string' || row.characterId === playerId || !characters.has(row.characterId))
        throw new TypeError('自主角色必须是已声明 NPC')
      if (row.waitForDecision !== undefined && typeof row.waitForDecision !== 'boolean')
        throw new TypeError('waitForDecision 必须是布尔值')
      if (!Array.isArray(row.triggers) || !row.triggers.length || row.triggers.length > 32)
        throw new TypeError('自主触发列表无效')
      const triggers: Trigger[] = row.triggers.map(value => {
        const trigger = object(value)
        if (Object.hasOwn(trigger, 'statusKey')) {
          exact(trigger, ['statusKey'], ['from', 'to'])
          if (typeof trigger.statusKey !== 'string' || !trigger.statusKey.trim())
            throw new TypeError('自主状态触发需要状态键')
          canonicalizeWorldJson(trigger)
          return {
            statusKey: trigger.statusKey,
            ...(trigger.from !== undefined ? { from: trigger.from } : {}),
            ...(trigger.to !== undefined ? { to: trigger.to } : {}),
          }
        }
        if (Object.hasOwn(trigger, 'activityKey')) {
          exact(trigger, ['activityKey', 'operation'], ['everyPlayerTurns'])
          if (
            typeof trigger.activityKey !== 'string' ||
            !/^[a-z][a-z0-9-]{0,40}$/u.test(trigger.activityKey) ||
            typeof trigger.operation !== 'string' ||
            !/^[a-z][a-z0-9-]*$/u.test(trigger.operation) ||
            management.has(trigger.operation)
          )
            throw new TypeError('自主触发需要实际活动操作')
          return { activityKey: trigger.activityKey, operation: trigger.operation, ...interval(trigger) }
        }
        exact(trigger, ['actionType'], ['definitionId', 'everyPlayerTurns'])
        if (
          !['speak', 'move', 'interact'].includes(String(trigger.actionType)) ||
          (trigger.definitionId !== undefined &&
            (trigger.actionType !== 'interact' ||
              typeof trigger.definitionId !== 'string' ||
              !knownDefinition(trigger.definitionId)))
        )
          throw new TypeError('自主触发交互无效')
        return {
          actionType: trigger.actionType as 'speak' | 'move' | 'interact',
          ...(trigger.definitionId === undefined ? {} : { definitionId: String(trigger.definitionId) }),
          ...interval(trigger),
        }
      })
      const interactions = ids(row, index, 'interactions', knownDefinition),
        locationIds = ids(row, index, 'locationIds', id => locations.has(id)),
        targetIds = row.targetIds === undefined ? undefined : ids(row, index, 'targetIds', id => targets.has(id))
      return {
        characterId: brandId(row.characterId, 'CharacterId'),
        triggers,
        everyPlayerTurns:
          row.everyPlayerTurns === undefined && triggers.every(trigger => 'statusKey' in trigger)
            ? 1
            : integer(row.everyPlayerTurns),
        opportunities: integer(row.opportunities),
        ...(row.waitForDecision === true ? { waitForDecision: true } : {}),
        interactions,
        locationIds,
        ...(targetIds === undefined ? {} : { targetIds }),
      }
    })
    if (new Set(roles.map(r => r.characterId)).size !== roles.length) throw new TypeError('自主角色重复')
    return new AutonomyPolicy(roles, definitions)
  }

  due({ actions, afterSeq, statusTransitions = [] }: Parameters<AutonomyInstance['due']>[0]): readonly string[] {
    return this.roles
      .filter(role => {
        if (
          role.triggers.some(
            trigger =>
              'statusKey' in trigger &&
              statusTransitions.some(
                change =>
                  change.characterId === role.characterId &&
                  change.seq > afterSeq &&
                  matchesAutonomyStatus(trigger, change),
              ),
          )
        )
          return true
        if (!role.triggers.some(trigger => !('statusKey' in trigger))) return false
        // Triggers with their own interval are counted alone; the rest and the player's pause share the role's.
        const groups = new Map<number, Map<string, number>>()
        const count = (group: number, action: (typeof actions)[number]) => {
          const matched = groups.get(group) ?? new Map<string, number>()
          matched.set(action.transactionId, Math.max(matched.get(action.transactionId) ?? 0, action.seq))
          groups.set(group, matched)
        }
        for (const action of actions) {
          if (action.pause) count(-1, action)
          // A bound ordinary action retains its own definition even when it also updates an activity.
          const scoped =
            action.activityKey &&
            action.operation &&
            action.definitionId === activityOperationId(action.operation) &&
            !this.registered?.has(action.definitionId)
              ? activityOperationId(action.activityKey + ':' + action.operation)
              : undefined
          role.triggers.forEach((trigger, index) => {
            if ('statusKey' in trigger) return
            const matches =
              'activityKey' in trigger
                ? trigger.activityKey === action.activityKey && trigger.operation === action.operation
                : trigger.actionType === action.actionType &&
                  (trigger.definitionId === undefined ||
                    trigger.definitionId === action.definitionId ||
                    trigger.definitionId === scoped)
            if (matches) count(trigger.everyPlayerTurns === undefined ? -1 : index, action)
          })
        }
        return [...groups].some(([group, matched]) => {
          const trigger = role.triggers[group]
          const every =
            trigger && !('statusKey' in trigger)
              ? (trigger.everyPlayerTurns ?? role.everyPlayerTurns)
              : role.everyPlayerTurns
          return [...matched.values()].some((seq, index) => seq > afterSeq && (index + 1) % every === 0)
        })
      })
      .map(role => role.characterId)
  }
  permits(input: Parameters<AutonomyInstance['permits']>[0]): boolean {
    const role = this.roles.find(role => role.characterId === input.characterId)
    if (!role) return false
    if (input.actionType === 'speak') return true
    if (!role.locationIds.includes(input.locationId ?? '')) return false
    if (input.actionType === 'move') return role.locationIds.includes(String(input.parameters.locationId))
    const definition = input.parameters.definitionRef as WorldJsonObject | undefined,
      target = input.parameters.targetRef as WorldJsonObject | undefined
    return (
      input.actionType === 'interact' &&
      role.interactions.includes(String(definition?.id)) &&
      (role.targetIds === undefined || role.targetIds.includes(String(target?.id)))
    )
  }
}
export const officialAutonomyProvider: SeamProvider<AutonomyInstance> = {
  id: 'official-autonomy',
  version: '1.0.0',
  open: async world =>
    world.autonomySource
      ? AutonomyPolicy.parse(world.autonomySource.config, world.autonomySource, world.cast.playerId)
      : new AutonomyPolicy([]),
}
