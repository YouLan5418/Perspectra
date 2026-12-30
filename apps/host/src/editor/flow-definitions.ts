import {
  conditionCatalog,
  type ChoiceCondition,
  type ConditionLeaf,
  type EditorVariable,
  type VariableUse,
} from '@perspectra/world-pack/editor-fields'
import type { FlowOutcomes } from './activity-outcomes.ts'
import type { EditorGraphV2 } from './activity-graph.ts'
import type { ChoiceRuling } from './adjudication.ts'
import type { InteractionsDraft } from './interaction-compiler.ts'

type FlowNode = EditorGraphV2['nodes'][number]
type DailyEffect = InteractionsDraft['interactions'][number]['effects'][number]
export type ConditionContext = 'activity' | 'autoStart' | 'canStart' | 'interaction' | 'travelLock'
interface Definition {
  title: string
  description: string
  fields: readonly string[]
  contexts: readonly ConditionContext[]
}

// Do not accept inherited object properties as declaration keys.
export function definitionOf<T extends Record<string, Definition>>(definitions: T, kind: unknown) {
  return typeof kind === 'string' && Object.hasOwn(definitions, kind) ? definitions[kind] : undefined
}

const activity = ['activity'] as const
const daily = ['interaction'] as const
const readable = ['activity', 'autoStart', 'interaction', 'travelLock'] as const
const anywhere = [...readable, 'canStart'] as const
const next = [{ id: 'next', label: '下一步' }] as const

export const flowFields = [
  'graphVersion',
  'key',
  'title',
  'entryStageId',
  'npcIds',
  'privateInitial',
  'canStart',
  'autoStart',
  'handoffOnly',
  'variables',
  'nodes',
  'edges',
  'layout',
] as const satisfies readonly (keyof EditorGraphV2)[]
export const autoStartFields = [
  'condition',
  'once',
  'notice',
  'sceneNotice',
] as const satisfies readonly (keyof NonNullable<EditorGraphV2['autoStart']>)[]
const outcomeFields = ['reveals', 'privateNotes', 'items', 'moves'] as const satisfies readonly (keyof FlowOutcomes)[]
export function isOutcomeField(field: string): field is (typeof outcomeFields)[number] {
  return outcomeFields.some(candidate => candidate === field)
}
export const flowAudiences = { self: '仅自己', participants: '活动参与者' } as const

// Both canvas creation and graph validation use these fields and the same fixed output ports.
// A stage's outputs are authored on the stage itself.
export const nodeDefinitions = {
  stage: {
    title: '阶段',
    description:
      '在「出口与连线」选择每个选项的去向。结算可用「提交」写入变量，再连到下一阶段或结束。绑定操作只可追加活动局部赋值。',
    contexts: activity,
    fields: ['description', 'freeTalk', 'ports'],
    outputs: [],
    initial: { description: '' },
  },
  ruling: {
    title: '裁定',
    description: '检验消耗或脚本裁定，分别连接通过和拒绝分支。',
    contexts: activity,
    fields: ['ruling'],
    outputs: [
      { id: 'pass', label: '通过' },
      { id: 'reject', label: '拒绝' },
    ],
    initial: { kind: 'cost', amount: 1, rejectReason: '数值不足。' },
  },
  effect: {
    title: '提交',
    description: '提交选择结果和变量变化，可记录玩家发言。',
    contexts: activity,
    fields: ['description', 'audience', 'speech', 'effects', ...outcomeFields],
    outputs: next,
    initial: { description: '' },
  },
  auto: {
    title: '自动步',
    description: '无需玩家选择即可推进，不能代替玩家发言。',
    contexts: activity,
    fields: ['description', 'audience', 'effects', ...outcomeFields],
    outputs: next,
    initial: { description: '' },
  },
  end: {
    title: '结束',
    description: '结束当前活动，可接力到另一项活动。',
    contexts: activity,
    fields: ['description', 'audience', 'nextActivity'],
    outputs: [],
    initial: { description: '' },
  },
} as const satisfies Record<
  FlowNode['kind'],
  Definition & {
    outputs: readonly { id: string; label: string }[]
    initial: object
  }
>

export function flowOutputs(node: FlowNode): readonly { id: string; label: string }[] {
  return node.kind === 'stage' ? node.ports : nodeDefinitions[node.kind].outputs
}

/** A binding owns every reachable continuation until the next player choice.
 * Follow both ruling branches and automatic chains even on an incomplete canvas.
 * The map doubles as a visited set so a draft loop cannot hang the inspector. */
export function boundContinuations({ nodes, edges }: Pick<EditorGraphV2, 'nodes' | 'edges'>) {
  const links = new Map(edges.map(e => [e.fromNode + '/' + e.fromPort, e.toNode]))
  const index = new Map(nodes.map(n => [n.id, n]))
  const owners = new Map<string, string>()
  function follow(from: string, output: string, alias: string) {
    const id = links.get(from + '/' + output)
    if (id && index.get(id)?.kind !== 'stage' && !owners.has(id)) owners.set(id, alias)
  }
  for (const stage of nodes)
    if (stage.kind === 'stage') for (const port of stage.ports) if (port.operation) follow(stage.id, port.id, port.id)
  for (const [id, alias] of owners) {
    const node = index.get(id)
    if (node) for (const port of flowOutputs(node)) follow(id, port.id, alias)
  }
  return owners
}

/** One walk for the compiler and the unfinished canvas. A ruling does not start a
 * new turn. A stage or automatic step does, even if multiple paths reach it. */
export function quietSegments({ nodes, edges }: Pick<EditorGraphV2, 'nodes' | 'edges'>) {
  const links = new Map(edges.map(e => [e.fromNode + '/' + e.fromPort, e.toNode]))
  const byId = new Map(nodes.map(n => [n.id, n]))
  const limits: { origin: FlowNode; node: FlowNode; message: string }[] = []
  let missingRefusal: FlowNode | undefined
  for (const origin of nodes) {
    if (origin.kind !== 'auto' && !(origin.kind === 'stage' && origin.freeTalk === false)) continue
    const cause =
      origin.kind === 'auto'
        ? '自动步「' + origin.title + '」(' + origin.id + ') 不能替玩家说话'
        : '阶段「' + origin.title + '」(' + origin.id + ') 已关闭自由发言'
    const seen = new Set<FlowNode>([origin])
    for (const step of seen)
      for (const output of flowOutputs(step)) {
        const next = byId.get(links.get(step.id + '/' + output.id) ?? '')
        if (!next) {
          if (origin.kind === 'auto') missingRefusal ??= step
          continue
        }
        if (seen.has(next) || (next.kind !== 'effect' && next.kind !== 'ruling')) continue
        seen.add(next)
        if (next.kind === 'effect') {
          const tip =
            origin.kind === 'auto' ? '请清空玩家发言或改由玩家选择。' : '请开启该阶段的自由发言，或清空这里的玩家发言。'
          limits.push({
            origin,
            node: next,
            message: cause + '，提交「' + next.title + '」(' + next.id + ') 不能提交玩家发言。' + tip,
          })
        }
      }
  }
  return { limits, missingRefusal }
}

export const conditionGroups = {
  all: {
    title: '全部满足',
    description: '至少两项具体条件，必须全部成立。',
    fields: ['conditions'],
    contexts: anywhere,
  },
  any: {
    title: '满足任一项',
    description: '至少两项具体条件，其中一项成立即可。',
    fields: ['conditions'],
    contexts: anywhere,
  },
} as const satisfies Record<Exclude<ChoiceCondition['kind'], ConditionLeaf['kind']>, Definition>

const variableFields = ['ref', 'value'] as const
const predicates = {
  always: { title: '始终满足', description: '单独使用，不加入组合条件。', fields: [], contexts: anywhere },
  alone: { title: '玩家独自在场', description: '检查当前场景是否只有自己。', fields: [], contexts: anywhere },
  present: {
    title: '角色在场',
    description: '检查指定角色是否在场，可取反。',
    fields: ['ref', 'negate'],
    contexts: anywhere,
    label: '{}在场',
    negative: '{}不在场',
  },
  party: {
    title: '在场且随队',
    description: '检查指定角色是否在场且在玩家队伍中。',
    fields: ['ref'],
    contexts: ['activity', 'autoStart'],
    label: '{}在场且随队',
  },
  location: {
    title: '所在地点',
    description: '检查是否位于选定地点，可取反。',
    fields: ['ref', 'negate'],
    contexts: anywhere,
    label: '位于{}',
    negative: '不在{}',
  },
  held: {
    title: '持有物品',
    description: '检查是否持有指定物品。',
    fields: ['ref'],
    contexts: anywhere,
    label: '持有{}',
  },
  world: {
    title: '世界变量',
    description: '比较可读取的公共变量和给定值。',
    fields: variableFields,
    contexts: readable,
  },
  character: {
    title: '操作者个人状态',
    description: '检查亲自执行交互或移动的角色自己的持久值。',
    fields: variableFields,
    contexts: ['interaction', 'travelLock'],
  },
  local: {
    title: '活动变量',
    description: '比较本活动中可读取的变量和给定值。',
    fields: variableFields,
    contexts: activity,
  },
} as const satisfies Record<ConditionLeaf['kind'], Definition & { label?: string; negative?: string }>
export const conditionDefinitions = { ...predicates, ...conditionGroups }
export function allowsCondition(kind: ChoiceCondition['kind'], context: ConditionContext) {
  const definition: Definition = conditionDefinitions[kind]
  return definition.contexts.includes(context)
}

export const assignmentDefinitions = {
  world: {
    title: '世界变量赋值',
    description: '设置当前活动允许写入的公共变量。',
    fields: variableFields,
    contexts: activity,
    scope: '世界',
  },
  local: {
    title: '活动变量赋值',
    description: '设置本活动中的共享、私有或内部变量。',
    fields: variableFields,
    contexts: activity,
    scope: '本活动',
  },
} as const satisfies Record<VariableUse['kind'], Definition & { scope: string }>

export const audiences = { self: '仅自己', scene: '同场角色' }
export const destinations = { self: '自己', target: '目标角色', ground: '地面' }
export const interactionEffects = {
  'set-world-var': {
    title: '公共变量赋值',
    description: '由确定性规则校验后更新可写的世界变量。',
    contexts: daily,
    fields: variableFields,
  },
  'set-character-var': {
    title: '操作者个人状态赋值',
    description: '只改变本次操作者的个人值，各人独立保留。',
    contexts: daily,
    fields: variableFields,
  },
  'emit-observation': {
    title: '发送观察',
    description: '写入所选角色的感知记录。玩家舞台可能只显示操作完成，请在世界帧调试器中核对。',
    contexts: daily,
    fields: ['audience', 'text'],
  },
  'transfer-item': {
    title: '移动物品',
    description: '拾取、放下物品，或将物品交给同场的目标角色。',
    contexts: daily,
    fields: ['entityId', 'to'],
  },
} as const satisfies Record<DailyEffect['kind'], Definition>

export const rulings = {
  cost: {
    title: '消耗数值',
    description: '从可读写的数值变量中扣减正整数，余额不足时拒绝。',
    contexts: activity,
    fields: ['target', 'amount', 'rejectReason'],
  },
  script: {
    title: '脚本裁定',
    description: '按项目脚本声明选择变量并填写所需参数。',
    contexts: activity,
    fields: ['target', 'script', 'parameters'],
  },
} as const satisfies Record<ChoiceRuling['kind'], Definition>

// Only declarative metadata leaves this module for catalog consumers.
function rows<K extends 'node' | 'condition' | 'effect' | 'ruling'>(kind: K, group: Record<string, Definition>) {
  return Object.entries(group).map(([key, { title, description, fields, contexts }]) => ({
    kind,
    key,
    title,
    description,
    fields,
    contexts,
    version: '1' as const,
  }))
}
export const flowDefinitions = [
  ...rows('node', nodeDefinitions),
  ...rows('condition', conditionDefinitions),
  ...rows('effect', { ...assignmentDefinitions, ...interactionEffects }),
  ...rows('ruling', rulings),
] as const

type Named = { id: string; name: string }
type References = Record<(typeof conditionCatalog)[keyof typeof conditionCatalog], readonly Named[]>
type Variable = EditorVariable & { kind: 'world' | 'local' | 'character' }
export function conditionValueKey(c: ConditionLeaf) {
  return ('negate' in c && c.negate ? '!' : '') + c.kind + ('ref' in c ? '/' + c.ref : '')
}

export function conditionChoices(
  project: References,
  variables: readonly Variable[],
  context: ConditionContext,
  grouped: boolean,
) {
  const rows: { value: string; key: string; label: string; leaf: ConditionLeaf; definition?: EditorVariable }[] = []
  const add = (leaf: ConditionLeaf, label: string, definition?: EditorVariable) => {
    rows.push({
      value: conditionValueKey(leaf),
      key: 'ref' in leaf ? leaf.ref : '',
      label,
      leaf,
      ...(definition ? { definition } : {}),
    })
  }
  for (const kind of Object.keys(predicates) as ConditionLeaf['kind'][]) {
    if (!allowsCondition(kind, context)) continue
    if (kind === 'always' || kind === 'alone') {
      if (kind !== 'always' || !grouped) add({ kind }, predicates[kind].title)
    } else if (kind === 'world' || kind === 'local' || kind === 'character') {
      for (const v of variables)
        if (v.kind === kind)
          add(
            { kind, ref: v.key, value: v.initial },
            (kind === 'character' ? predicates.character.title : assignmentDefinitions[kind].scope) + ' · ' + v.label,
            v,
          )
    } else {
      const def = predicates[kind]
      for (const r of project[conditionCatalog[kind]]) {
        add(
          { kind, ref: r.id },
          def.label.replace('{}', () => r.name),
        )
        if (kind === 'present' || kind === 'location')
          add(
            { kind, ref: r.id, negate: true },
            predicates[kind].negative.replace('{}', () => r.name),
          )
      }
    }
  }
  return rows
}
