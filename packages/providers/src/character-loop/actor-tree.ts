import type { CharacterLoopInstance, ContentGenerator, ContentPackFacts } from '@perspectra/sdk'
import { isJsonObject, type WorldJsonObject } from '@perspectra/sdk/contracts'

type Action =
  | { kind: 'move'; locationId: string }
  | { kind: 'operation'; definitionId: string; version: number; targetId?: string }
type Branch = { atLocation?: string; withCharacter?: string; context?: 'activity' | 'ordinary' | 'any'; action: Action }
type RoleTree = { characterId: string; branches: Branch[]; fallback: 'model' | 'abstain' }
export type ActorTrees = { characters: RoleTree[] }
export type ActorVisit = {
  characterId: string
  branch: number
  outcome: 'skip' | 'accepted' | 'rejected' | 'model' | 'abstain'
  reason: string
}

const ref = { type: 'string', minLength: 1, maxLength: 256 }
const closed = (properties: object, required: string[]) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
})
const action = {
  oneOf: [
    {
      title: '执行获准操作',
      ...closed(
        {
          kind: { type: 'string', const: 'operation' },
          definitionId: ref,
          version: { type: 'integer', minimum: 1, default: 1 },
          targetId: ref,
        },
        ['kind', 'definitionId', 'version'],
      ),
    },
    {
      title: '移动到地点',
      ...closed({ kind: { type: 'string', const: 'move' }, locationId: ref }, ['kind', 'locationId']),
    },
  ],
}
const branch = closed(
  {
    atLocation: ref,
    withCharacter: ref,
    context: { type: 'string', enum: ['any', 'ordinary', 'activity'], default: 'any' },
    action,
  },
  ['action'],
)
const role = closed(
  {
    characterId: ref,
    branches: { type: 'array', minItems: 1, maxItems: 32, items: branch },
    fallback: { type: 'string', enum: ['model', 'abstain'], default: 'model' },
  },
  ['characterId', 'branches', 'fallback'],
)
const root = ['characters', '*']
const node = [...root, 'branches', '*']
const editorFields: ContentGenerator['editorFields'] = [
  { path: ['characters'], title: '角色行为树' },
  { path: [...root, 'characterId'], title: '执行角色', reference: 'npc' },
  { path: [...root, 'fallback'], title: '没有可用分支时', choices: { model: '按原方式决策', abstain: '本次不行动' } },
  { path: [...root, 'branches'], title: '优先选择 · 从上到下尝试' },
  { path: [...node, 'atLocation'], title: '自己在这里时', reference: 'location' },
  { path: [...node, 'withCharacter'], title: '能在场景中看到此人时', reference: 'character' },
  {
    path: [...node, 'context'],
    title: '操作来源',
    choices: { ordinary: '普通操作', activity: '活动绑定操作', any: '不限' },
  },
  { path: [...node, 'action'], title: '动作' },
  { path: [...node, 'action', 'kind'], title: '动作类型', choices: { move: '移动', operation: '执行操作' } },
  { path: [...node, 'action', 'locationId'], title: '目的地', reference: 'location' },
  { path: [...node, 'action', 'definitionId'], title: '获准的操作', reference: 'operation' },
  { path: [...node, 'action', 'version'], title: '操作版本' },
  { path: [...node, 'action', 'targetId'], title: '限定目标 ID' },
]
export const actorTreeDescriptor = {
  id: 'official-actor-tree',
  version: '1',
  configFile: 'actor-trees.json',
  configSchema: closed({ characters: { type: 'array', maxItems: 256, items: role } }, ['characters']),
  editorFields,
  validateConfig(config: unknown, pack: ContentPackFacts) {
    const issues: { path: string; message: string }[] = []
    const seen = new Set<string>()
    for (const [i, tree] of (config as ActorTrees).characters.entries()) {
      const path = '/characters/' + i
      if (
        tree.characterId === pack.playerId ||
        !pack.characterIds.includes(tree.characterId) ||
        seen.has(tree.characterId)
      )
        issues.push({ path: path + '/characterId', message: '请选择未配置过行为树的非玩家角色' })
      seen.add(tree.characterId)
      for (const [j, b] of tree.branches.entries()) {
        const p = path + '/branches/' + j
        if (b.atLocation && !pack.locationIds.includes(b.atLocation))
          issues.push({ path: p + '/atLocation', message: '条件地点不存在' })
        if (b.withCharacter && (b.withCharacter === tree.characterId || !pack.characterIds.includes(b.withCharacter)))
          issues.push({ path: p + '/withCharacter', message: '请指定现场的其他角色' })
        if (b.action.kind === 'move') {
          if (!pack.locationIds.includes(b.action.locationId))
            issues.push({ path: p + '/action/locationId', message: '目的地点不存在' })
          if (b.context && b.context !== 'any')
            issues.push({ path: p + '/context', message: '移动不区分操作来源，请选不限' })
        } else if (
          b.action.targetId &&
          ![...pack.entityIds, ...pack.characterIds, ...pack.locationIds].includes(b.action.targetId)
        )
          issues.push({ path: p + '/action/targetId', message: '请选择世界中的物品、角色或地点。动态活动凭据不能保存' })
      }
    }
    return issues
  },
}
function objects(value: unknown): WorldJsonObject[] {
  return Array.isArray(value) ? value.filter((v): v is WorldJsonObject => isJsonObject(v)) : []
}
type Choice = { actionType: 'move' | 'interact'; parameters: WorldJsonObject }
function choose(b: Branch, context: WorldJsonObject): Choice | string {
  const scene = context.scene
  if (!isJsonObject(scene)) return '场景不可见'
  if (b.atLocation && scene.locationId !== b.atLocation) return '不在指定地点'
  if (b.withCharacter && !objects(scene.people).some(row => row.characterId === b.withCharacter))
    return '未看到指定角色'
  const menu = objects(context.affordances)
  const a = b.action
  if (a.kind === 'move') {
    if (
      !menu.some(
        item => item.actionType === 'move' && objects(item.destinations).some(row => row.locationId === a.locationId),
      )
    )
      return '没有可用的移动候选'
    return { actionType: 'move', parameters: { locationId: a.locationId } }
  }
  const offers = menu
    .filter(item => item.actionType === 'interact')
    .flatMap(item => objects(item.interactions))
    .filter(o => {
      const ref = o.definitionRef
      return (
        isJsonObject(ref) &&
        ref.id === a.definitionId &&
        ref.version === a.version &&
        (!b.context || b.context === 'any' || (o.activityBinding !== undefined) === (b.context === 'activity')) &&
        (!a.targetId || (isJsonObject(o.targetRef) && o.targetRef.id === a.targetId))
      )
    })
  if (!offers.length) return '当前没有符合条件的获准操作'
  if (offers.length !== 1) return '匹配到多个候选，请限定目标'
  const { definitionRef, targetRef, bindingId, arguments: args, argumentSchema: schema } = offers[0]!
  if (
    !isJsonObject(definitionRef) ||
    !isJsonObject(targetRef) ||
    typeof bindingId !== 'string' ||
    !isJsonObject(args) ||
    !isJsonObject(schema) ||
    (Array.isArray(schema.required) && schema.required.some(k => typeof k !== 'string' || !Object.hasOwn(args, k)))
  )
    return '当前候选还需手工提供参数'
  return { actionType: 'interact', parameters: { definitionRef, targetRef, bindingId, arguments: args } }
}

/** A priority selector whose children are guard/action sequences. Use only this activation's
 * view and offers. A failed guard can try the next child, a submitted action consumes the choice. */
export function withActorTrees(
  original: CharacterLoopInstance,
  config: ActorTrees,
  visit?: (entry: ActorVisit) => void,
): CharacterLoopInstance & { readonly directSubmissionSource: 'actor_tree' } {
  const roles = new Map(config.characters.map(tree => [tree.characterId, tree]))
  return {
    ...original,
    directSubmissionSource: 'actor_tree',
    async run(activation) {
      const characterId = activation.characterId
      const tree = roles.get(characterId)
      if (!tree || activation.continuation) return original.run(activation)
      activation.signal.throwIfAborted()
      const request = activation.prepare({ canPerform: true, continuation: false })
      for (const [branch, b] of tree.branches.entries()) {
        const choice = choose(b, request.context)
        if (typeof choice === 'string') {
          visit?.({ characterId, branch, outcome: 'skip', reason: choice })
          continue
        }
        const result = await activation.submit({ decision: 'perform', ...choice })
        const accepted = result.status === 'accepted' && result.controlledCommitted
        visit?.({
          characterId,
          branch,
          outcome: accepted ? 'accepted' : 'rejected',
          reason: b.action.kind === 'move' ? b.action.locationId : b.action.definitionId,
        })
        return accepted ? 'abstained' : 'failed'
      }
      visit?.({ characterId, branch: tree.branches.length, outcome: tree.fallback, reason: '未命中，执行后备策略' })
      if (tree.fallback === 'model') return original.run(activation)
      const result = await activation.submit({ decision: 'abstain' })
      return result.status === 'accepted' ? 'abstained' : 'failed'
    },
  }
}
