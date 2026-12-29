import { createHash } from 'node:crypto'
import type { OperationBinding } from '@perspectra/sdk'
import { operationBindings } from '../gameplay/activity-bindings.ts'
import { activityOutcomeLimits } from '../gameplay/activity-projection.ts'
import { SCRIPT_SOURCE_LIMIT } from '@perspectra/sdk/contracts'
import {
  conditionLeaves,
  parseVariable,
  requireVariableValue,
  variableKey,
  type ChoiceCondition,
  type ConditionLeaf,
  type LocalVariable,
  type VariableUse,
} from '@perspectra/world-pack/editor-fields'
import {
  allowsCondition,
  type ConditionContext,
  conditionDefinitions,
  definitionOf,
  flowOutputs,
  boundContinuations,
  quietSegments,
  isOutcomeField,
  nodeDefinitions,
  assignmentDefinitions,
  flowFields,
  autoStartFields,
  flowAudiences,
} from './flow-definitions.ts'
import { readRuling, type ChoiceRuling } from './adjudication.ts'
import { rulingCode, sourcesMarker } from './adjudication-code.ts'
import { parseParticipants, parseOutcomes, type FlowParticipants, type FlowOutcomes } from './activity-outcomes.ts'
export type { ChoiceCondition } from '@perspectra/world-pack/editor-fields'
export { conditionReferences } from '../managed/state-uses.ts'
export interface EditorOperation {
  id: string
  version: number
  mode: OperationBinding['mode']
}

function readOperation(raw: unknown) {
  if (raw === undefined) return {}
  const op = row(raw, ['id', 'version', 'mode'])
  // The shared binding parser below validates the ref, mode and all aliases together.
  return { operation: { id: text(op.id, '操作', 200), version: op.version, mode: op.mode } as EditorOperation }
}

function bindingsFor(ports: readonly StagePort[], phase: string) {
  return ports.flatMap(({ id, label, operation }) =>
    operation
      ? [
          {
            id,
            label,
            operation: { id: operation.id, version: operation.version },
            mode: operation.mode,
            phases: [phase],
            requiresTurn: true,
          },
        ]
      : [],
  )
}
/** Both the generated script and authoring catalogue use the host's binding validation. */
export function graphBindings(graph: EditorGraph | EditorGraphV2): readonly OperationBinding[] {
  const declarations = isFlow(graph)
    ? graph.nodes.flatMap(n => (n.kind === 'stage' ? bindingsFor(n.ports, n.id) : []))
    : bindingsFor(graph.choices, 'choice')
  return operationBindings(
    declarations,
    graphPorts(graph).filter(port => !port.operation),
    graphPhases(graph),
  )
}
export interface EditorChoice {
  operation?: EditorOperation
  id: string
  label: string
  condition: ChoiceCondition
  ruling?: ChoiceRuling
  effect?: VariableUse
  result: string
  speech: string
  next: 'end' | 'stay'
}
export interface LayoutNode {
  id: string
  title?: string
  parent?: string
  x?: number
  y?: number
}
export interface EditorGraph {
  layout?: LayoutNode[]
  key: string
  title: string
  opening: string
  variables?: LocalVariable[]
  choices: EditorChoice[]
}

function row(value: unknown, keys: readonly string[], path = ''): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('活动字段格式无效')
  const extra = Object.keys(value).find(key => !keys.includes(key))
  if (extra !== undefined) throw new TypeError('活动字段格式无效，不支持字段：' + (path ? path + '.' : '') + extra)
  return value as Record<string, unknown>
}
function text(value: unknown, field: string, max: number, required = true): string {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()))
    throw new TypeError('请检查字段：' + field)
  return value
}
export function editorKey(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[a-z][a-z0-9-]{0,40}$/.test(value) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value)
  )
    throw new TypeError('标识须为可移植的小写字母、数字或连字符')
  return value
}
function variableUse(value: unknown, path = ''): VariableUse {
  const kind = (value as { kind?: unknown } | null)?.kind
  const declaration = definitionOf(assignmentDefinitions, kind)
  if (!declaration || (kind !== 'local' && kind !== 'world'))
    throw new TypeError('活动不支持该赋值类型：' + String(kind))
  const raw = row(value, ['kind', ...declaration.fields], path)
  return { kind, ...variableOperand(raw) }
}
function variableOperand(raw: Record<string, unknown>) {
  const type = typeof raw.value
  if (type !== 'string' && type !== 'number' && type !== 'boolean') throw new TypeError('变量引用需要范围、键和值')
  const ref = variableKey(raw.ref)
  requireVariableValue({ type }, raw.value, ref)
  return { ref, value: raw.value }
}
// A bound continuation can consume only a local assignment. Check its definition even
// when compiling a standalone graph without a project or a world status catalog.
function checkSettlement(effect: VariableUse, variables: LocalVariable[] | undefined, id: string) {
  if (effect.kind !== 'local') throw new TypeError('操作绑定只可追加活动局部赋值：' + id)
  requireVariableValue(
    variables?.find(v => v.key === effect.ref),
    effect.value,
    id + ' › 操作绑定 › ' + effect.ref,
  )
}
function readLeaf(value: unknown, context: ConditionContext): ConditionLeaf {
  const declaration = definitionOf(conditionDefinitions, (value as { kind?: unknown } | null)?.kind)
  if (!declaration) throw new TypeError('选项条件无效')
  const p = row(value, ['kind', ...declaration.fields])
  if (!allowsCondition(p.kind as ConditionLeaf['kind'], context))
    throw new TypeError(
      p.kind === 'character'
        ? '操作者个人状态只能用于日常交互和通行锁。活动请绑定对应交互。'
        : context === 'autoStart'
          ? '自动开始条件不能使用活动局部变量'
          : context === 'canStart'
            ? '开始资格只能检查玩家可见的场景和持有物'
            : '日常交互无法读取队伍或活动局部变量',
    )
  if ((p.kind === 'always' || p.kind === 'alone') && Object.keys(p).length === 1) return { kind: p.kind }
  if (Object.hasOwn(p, 'negate') && (p.negate !== true || (p.kind !== 'present' && p.kind !== 'location')))
    throw new TypeError('只有地点和在场条件可取反')
  if (p.kind === 'character') return { kind: p.kind, ...variableOperand(p) }
  if (p.kind === 'world' || p.kind === 'local') return variableUse(p)
  if ((p.kind === 'present' || p.kind === 'location') && !Object.hasOwn(p, 'value'))
    return { kind: p.kind, ref: text(p.ref, '引用', 200), ...(p.negate ? { negate: true } : {}) }
  if ((p.kind === 'held' || p.kind === 'party') && !Object.hasOwn(p, 'value'))
    return { kind: p.kind, ref: text(p.ref, '引用', 200) }
  throw new TypeError('选项条件无效')
}
export function readCondition(value: unknown, context: ConditionContext = 'activity'): ChoiceCondition {
  if (!value || typeof value !== 'object' || !('kind' in value) || (value.kind !== 'all' && value.kind !== 'any'))
    return readLeaf(value, context)
  const group = row(value, ['kind', ...conditionDefinitions[value.kind].fields])
  if (!Array.isArray(group.conditions) || group.conditions.length < 2) throw new TypeError('组合条件至少需要两项')
  return {
    kind: value.kind,
    conditions: group.conditions.map(raw => {
      const c = readLeaf(raw, context)
      if (c.kind === 'always') throw new TypeError('组合中的每一项都需要具体条件')
      return c
    }),
  }
}
function readVariables(input: unknown) {
  const localKeys = new Set<string>()
  if (input !== undefined && (!Array.isArray(input) || input.length > 64)) throw new TypeError('活动变量列表无效')
  const variables = (input as unknown[] | undefined)?.map(raw => {
    const v = row(raw, ['key', 'label', 'type', 'scope', 'initial', 'options'])
    const def = parseVariable(v)
    if (localKeys.has(def.key) || (v.scope !== 'shared' && v.scope !== 'private' && v.scope !== 'internal'))
      throw new TypeError('活动变量范围无效或键重复：' + def.key)
    localKeys.add(def.key)
    return { ...def, scope: v.scope } as LocalVariable
  })
  return variables
}
export interface StagePort {
  operation?: EditorOperation
  id: string
  label: string
  condition: ChoiceCondition
  speech?: string
}
type FlowNode = { id: string; title: string } & (
  | { kind: 'stage'; description: string; freeTalk?: boolean; ports: StagePort[] }
  | { kind: 'ruling'; ruling: ChoiceRuling }
  | (FlowOutcomes & {
      kind: 'effect' | 'auto'
      description: string
      audience?: keyof typeof flowAudiences | 'scene'
      effects?: VariableUse[]
      speech?: string
    })
  | { kind: 'end'; description?: string; audience?: keyof typeof flowAudiences; nextActivity?: string }
)
export interface EditorGraphV2 extends FlowParticipants {
  graphVersion: 2
  key: string
  title: string
  entryStageId: string
  canStart?: ChoiceCondition
  autoStart?: { condition: ChoiceCondition; once?: boolean; notice?: string; sceneNotice?: string }
  handoffOnly?: boolean
  variables?: LocalVariable[]
  nodes: FlowNode[]
  edges: { id: string; fromNode: string; fromPort: string; toNode: string }[]
  layout?: LayoutNode[]
}
export type ParsedGraph = EditorGraph & ({ graphVersion?: never } | EditorGraphV2)
export function isFlow(graph: EditorGraph | EditorGraphV2): graph is EditorGraphV2 {
  return 'graphVersion' in graph && graph.graphVersion === 2
}
export function graphPhases(graph: EditorGraph | EditorGraphV2) {
  return isFlow(graph)
    ? [...graph.nodes.filter(n => n.kind === 'stage' || n.kind === 'auto').map(n => n.id), 'ended']
    : ['choice']
}
export function graphPorts(graph: EditorGraph | EditorGraphV2, phase?: string): StagePort[] {
  return isFlow(graph)
    ? graph.nodes.flatMap(n => (n.kind === 'stage' && (phase === undefined || phase === n.id) ? n.ports : []))
    : graph.choices
}
export { graphReferences, effectField } from './activity-references.ts'

function isFlowAudience(value: unknown): value is keyof typeof flowAudiences {
  return typeof value === 'string' && Object.hasOwn(flowAudiences, value)
}
function parseFlow(value: unknown, checkSize = true) {
  const g = row(value, flowFields)
  const canStart = g.canStart === undefined ? undefined : readCondition(g.canStart, 'canStart')
  if (canStart && g.handoffOnly) throw new TypeError('开始资格不能与仅接力开始同时设置')
  let autoStart: EditorGraphV2['autoStart']
  if (g.autoStart !== undefined) {
    const start = row(g.autoStart, autoStartFields)
    const condition = readCondition(start.condition, 'autoStart')
    if (start.once !== undefined && typeof start.once !== 'boolean') throw new TypeError('仅自动触发一次须为布尔值')
    autoStart = {
      condition,
      ...(start.once === undefined ? {} : { once: start.once }),
      ...(start.notice === undefined ? {} : { notice: text(start.notice, '自动开始的玩家提示', 500) }),
      ...(start.sceneNotice === undefined ? {} : { sceneNotice: text(start.sceneNotice, '自动开始的现场告示', 500) }),
    }
  }
  if (g.handoffOnly !== undefined && typeof g.handoffOnly !== 'boolean') throw new TypeError('仅接力开始须为布尔值')
  if (!Array.isArray(g.nodes) || !Array.isArray(g.edges)) throw new TypeError('需要活动节点和连线列表')
  const ids = new Set(['ended', 'host-aborted'])
  const reserved = ['start', 'retry', 'resume', 'suspend', 'abandon', 'escape']
  const ops = new Set(reserved)
  function unique(set: Set<string>, raw: unknown) {
    const id = editorKey(raw)
    if (set.has(id)) throw new TypeError('标识重复或已保留：' + id)
    set.add(id)
    return id
  }
  const speech = (raw: unknown) => (raw === undefined ? {} : { speech: text(raw, '玩家发言', 2000, false) })
  const nodes = g.nodes.map((raw, index): FlowNode => {
    const path = 'nodes[' + index + ']'
    const n = raw as Record<string, unknown>
    const base = { id: unique(ids, n?.id), title: text(n.title, '节点标题', 80) }
    const declaration = definitionOf(nodeDefinitions, n.kind)
    if (!declaration) throw new TypeError('未知活动节点类型')
    row(n, ['kind', 'id', 'title', ...declaration.fields], path)
    if (n.kind === 'stage') {
      if (!Array.isArray(n.ports) || (n.freeTalk !== undefined && typeof n.freeTalk !== 'boolean'))
        throw new TypeError('阶段选项或自由发言设置无效')
      return {
        ...base,
        kind: n.kind,
        description: text(n.description, '阶段说明', 2000, false),
        ...(n.freeTalk === undefined ? {} : { freeTalk: n.freeTalk }),
        ports: n.ports.map((raw, i) => {
          const p = row(raw, ['id', 'label', 'condition', 'speech', 'operation'], path + '.ports[' + i + ']')
          return {
            id: unique(ops, p.id),
            label: text(p.label, '选项文案', 80),
            condition: readCondition(p.condition),
            ...speech(p.speech),
            ...readOperation(p.operation),
          }
        }),
      }
    }
    if (n.kind === 'ruling') {
      const ruling = readRuling(n.ruling)
      row(n.ruling, Object.keys(ruling))
      row((n.ruling as ChoiceRuling).target, ['kind', 'ref'])
      return { ...base, kind: n.kind, ruling }
    }
    if (n.kind === 'end') {
      if (n.audience !== undefined && !isFlowAudience(n.audience)) throw new TypeError('结局受众无效')
      if (n.nextActivity !== undefined && editorKey(n.nextActivity) === g.key)
        throw new TypeError('结束后不能接力到当前活动自身')
      return {
        ...base,
        kind: n.kind,
        ...(n.nextActivity === undefined ? {} : { nextActivity: editorKey(n.nextActivity) }),
        ...(n.description === undefined ? {} : { description: text(n.description, '结局', 2000, false) }),
        ...(n.audience === undefined ? {} : { audience: n.audience }),
      }
    }
    if (n.kind !== 'auto' && n.kind !== 'effect') throw new TypeError('未知活动节点类型')
    // In older activity graphs "scene" already meant participants. Preserve the source spelling on read.
    if (n.audience !== undefined && n.audience !== 'scene' && !isFlowAudience(n.audience))
      throw new TypeError('结果受众无效')
    if (n.effects !== undefined && !Array.isArray(n.effects)) throw new TypeError('赋值列表无效')
    return {
      ...base,
      kind: n.kind,
      description: text(n.description, '结果', 2000, false),
      ...speech(n.speech),
      ...parseOutcomes(n, path),
      ...(n.audience === undefined ? {} : { audience: n.audience }),
      ...(n.effects === undefined
        ? {}
        : { effects: n.effects.map((v, i) => variableUse(v, path + '.effects[' + i + ']')) }),
    }
  })
  if (ops.size - reserved.length > 16 || nodes.filter(n => n.kind === 'auto').length > 32)
    throw new TypeError('Host 每项活动最多支持 16 个操作、32 个自动步骤')
  const entryStageId = editorKey(g.entryStageId)
  const index = new Map(nodes.map(n => [n.id, n]))
  if (index.get(entryStageId)?.kind !== 'stage') throw new TypeError('入口必须指向已有阶段')
  const outputs = (node: FlowNode) => flowOutputs(node).map(p => p.id)
  const links = new Map<string, FlowNode>(),
    edgeIds = new Set<string>()
  const edges = g.edges.map(raw => {
    const e = row(raw, ['id', 'fromNode', 'fromPort', 'toNode'])
    const fromNode = editorKey(e.fromNode),
      fromPort = editorKey(e.fromPort),
      toNode = editorKey(e.toNode)
    const from = index.get(fromNode),
      to = index.get(toNode),
      key = fromNode + '/' + fromPort
    if (!from || !to || !outputs(from).includes(fromPort)) throw new TypeError('连线节点或端口不存在：' + key)
    if (links.has(key)) throw new TypeError('端口出边重复：' + key)
    links.set(key, to)
    return { id: unique(edgeIds, e.id), fromNode, fromPort, toNode }
  })
  const done = new Set<string>(),
    visiting = new Set<string>()
  function visit(node: FlowNode) {
    if (done.has(node.id)) return
    if (visiting.has(node.id)) throw new TypeError('存在不经过阶段的循环：' + node.id)
    visiting.add(node.id)
    for (const port of outputs(node)) {
      const key = node.id + '/' + port,
        to = links.get(key)
      if (!to) {
        if (node.kind === 'ruling' && port === 'reject') continue
        throw new TypeError('端口缺少连线：' + key)
      }
      if (to.kind !== 'stage') visit(to)
    }
    visiting.delete(node.id)
    done.add(node.id)
  }
  nodes.forEach(visit)
  const variables = readVariables(g.variables)
  // ActivitySettlement accepts only game, description and declared points.
  // Never compile a result that walk() would produce and settle() would drop.
  const bound = boundContinuations({ nodes, edges })
  for (const [i, node] of nodes.entries()) {
    const owner = bound.get(node.id)
    if (!owner || node.kind === 'stage' || node.kind === 'ruling') continue
    const path = 'nodes[' + i + '].'
    const detail = '操作绑定 ' + owner + ' › ' + node.id + ' › ' + path
    if (node.kind !== 'end') {
      const field = Object.keys(node)
        .filter(isOutcomeField)
        .find(key => node[key]?.length)
      if (field) throw new TypeError(detail + field + ' 无法在同一次操作结算中执行，请改用独立活动选项。')
    }
    if (node.description && node.audience && node.audience !== 'self')
      throw new TypeError(detail + 'audience 不支持场景或参与者广播，请改成仅自己或使用独立活动选项。')
  }
  // Bound ports call an existing business operation. Their optional continuation can
  // update only this game's local state, never issue a second business command.
  for (const stage of nodes) {
    if (stage.kind !== 'stage') continue
    for (const port of stage.ports) {
      if (!port.operation) continue
      let target: FlowNode = links.get(stage.id + '/' + port.id)!
      if (port.speech || (port.operation.mode === 'allow' && target !== stage))
        throw new TypeError('操作绑定不能代替玩家发言，允许模式必须回到原阶段：' + port.id)
      const descriptions: string[] = []
      while (target.kind === 'effect') {
        if (target.description) descriptions.push(target.description)
        if (target.speech) throw new TypeError('操作绑定不能代替玩家发言：' + target.id)
        for (const effect of target.effects ?? []) checkSettlement(effect, variables, target.id)
        target = links.get(target.id + '/next')!
      }
      if (target.kind === 'end' && target.description) descriptions.push(target.description)
      if (descriptions.join('\n').length > 2000)
        throw new TypeError('操作绑定的结算说明合计不能超过 2000 字符：' + port.id)
      if (target.kind !== 'stage' && !(target.kind === 'end' && !target.nextActivity))
        throw new TypeError('操作绑定须转到阶段或结束，暂不支持裁定、自动步骤或接力：' + port.id)
    }
  }
  // Automatic results cannot reject or speak for a player. Keep the same
  // segment boundaries in the compiler and in the inspector.
  for (const stage of nodes)
    if (stage.kind === 'stage' && stage.freeTalk === false && stage.ports.some(p => p.speech))
      throw new TypeError(
        '禁止发言的阶段不能配置玩家发言：' +
          stage.id +
          ' · ' +
          stage.title +
          '。请开启自由发言或清空选项中的玩家发言。',
      )
  const { limits, missingRefusal } = quietSegments({ nodes, edges })
  if (missingRefusal) throw new TypeError('自动步骤后的裁定须连接拒绝分支：' + missingRefusal.id)
  for (const { node, message } of limits) if (node.kind === 'effect' && node.speech) throw new TypeError(message)
  const layout = parseLayout(g.layout, [...index.keys()], entryStageId)
  const graph: EditorGraphV2 = {
    graphVersion: 2,
    key: editorKey(g.key),
    title: text(g.title, '活动名称', 80),
    entryStageId,
    ...parseParticipants(g),
    ...(canStart ? { canStart } : {}),
    ...(autoStart ? { autoStart } : {}),
    ...(g.handoffOnly === undefined ? {} : { handoffOnly: g.handoffOnly }),
    ...(variables ? { variables } : {}),
    nodes,
    edges,
    ...(g.layout === undefined ? {} : { layout }),
  }
  // A valid prior file may already fill the byte budget. Check its minimum
  // representation here, then check the exact bytes selected for export below.
  if (checkSize) checkSourceSize(flowScript(graph, {}, {}, ''), graph.key)
  // Legacy in-process consumers read opening and choices. Keep the wire and draft shape strictly v2.
  return Object.defineProperties(graph, {
    opening: { get: () => (index.get(entryStageId) as Extract<FlowNode, { kind: 'stage' }>).description },
    choices: { get: () => graphPorts(graph).map(p => ({ ...p, result: '', speech: p.speech ?? '', next: 'stay' })) },
  }) as EditorGraphV2 & EditorGraph
}
type ResultNode = Extract<FlowNode, { kind: 'effect' | 'auto' | 'end' }>

// One walk() ends at a stage or just before the next automatic step. Each branch
// includes its shared tail. Memoize suffixes so a chain of diamonds stays bounded.
function checkSegments<T>(
  graph: EditorGraphV2,
  empty: T,
  append: (node: ResultNode, rest: T) => T,
  branch: (pass: T, reject: T) => T,
  check: (path: string, value: T, speech?: string) => void,
) {
  const nodes = new Map(graph.nodes.map(n => [n.id, n]))
  const links = new Map(graph.edges.map(e => [e.fromNode + '/' + e.fromPort, nodes.get(e.toNode)]))
  const next = (node: FlowNode, port: string) => links.get(node.id + '/' + port)
  const cache = new Map<string, T>()
  function suffix(node: FlowNode | undefined): T {
    if (!node || node.kind === 'stage' || node.kind === 'auto') return empty
    const cached = cache.get(node.id)
    if (cached !== undefined) return cached
    const value =
      node.kind === 'ruling'
        ? branch(suffix(next(node, 'pass')), suffix(next(node, 'reject')))
        : append(node, node.kind === 'end' ? empty : suffix(next(node, 'next')))
    cache.set(node.id, value)
    return value
  }
  for (const node of graph.nodes) {
    if (node.kind === 'auto') check(node.id + '/next', append(node, suffix(next(node, 'next'))))
    if (node.kind === 'stage')
      for (const port of node.ports) check(node.id + '/' + port.id, suffix(next(node, port.id)), port.speech)
  }
}

function noteRecipients(graph: EditorGraphV2) {
  const recipients = new Set<string>()
  for (const node of graph.nodes)
    if (node.kind === 'auto' || node.kind === 'effect')
      for (const note of node.privateNotes ?? []) recipients.add(note.characterId)
  return [...recipients]
}

export function validateFlowOutcomeLimits(graph: EditorGraphV2) {
  for (const field of ['items', 'moves', 'reveals'] as const) {
    checkSegments(
      graph,
      0,
      (node, rest) => rest + (node.kind === 'end' ? 0 : (node[field]?.length ?? 0)),
      Math.max,
      (path, count) => {
        const max = activityOutcomeLimits[field]
        if (count > max)
          throw new TypeError(`${graph.key} › ${path} › ${field} 同次结算最多 ${max} 项，当前 ${count} 项`)
      },
    )
  }
  const ids = noteRecipients(graph)
  const max = activityOutcomeLimits.privateNotes
  if (ids.length <= max) return
  if (ids.length > (graph.npcIds?.length ?? 0) + 1)
    throw new TypeError(graph.key + ' › privateNotes 接收人数超过活动参与人数')
  // walk() joins each recipient's notes. Track one mask per distinct branch
  // outcome (at most 2^9), never the union of mutually exclusive recipients.
  checkSegments(
    graph,
    new Set([0]),
    (node, rest) => {
      if (node.kind === 'end' || !node.privateNotes?.length) return rest
      const mask = node.privateNotes.reduce((bits, n) => bits | (1 << ids.indexOf(n.characterId)), 0)
      return new Set([...rest].map(bits => bits | mask))
    },
    (pass, reject) => new Set([...pass, ...reject]),
    (path, masks) => {
      for (const bits of masks)
        if (ids.filter((_, i) => bits & (1 << i)).length > max)
          throw new TypeError(`${graph.key} › ${path} › privateNotes 同次结算最多 ${max} 名接收者`)
    },
  )
}

// Validate at save and export. Older generated scripts must still open for repairs.
export function validateFlowTextLimits(graph: EditorGraphV2) {
  const joined = (a: number, b: number) => a + b + (a && b ? 1 : 0)
  function check(label: string, read: (node: ResultNode) => string | undefined, speech = false) {
    checkSegments(
      graph,
      0,
      (node, rest) => joined(read(node)?.length ?? 0, rest),
      Math.max,
      (path, length, start) => {
        const size = joined(speech ? (start?.length ?? 0) : 0, length)
        if (size > 2000)
          throw new TypeError(`${graph.key} › ${path} 的${label}同次结算含换行最多 2000 字，当前最长 ${size} 字`)
      },
    )
  }
  check('结果与结局文字', node => node.description)
  check('玩家发言', node => (node.kind === 'effect' ? node.speech : undefined), true)
  for (const id of noteRecipients(graph))
    check('个人记录（' + id + '）', node =>
      node.kind === 'end' ? undefined : node.privateNotes?.find(n => n.characterId === id)?.text,
    )
}

export function parseGraph(value: { graphVersion: 2 }): EditorGraphV2 & EditorGraph
export function parseGraph(value: unknown): ParsedGraph
export function parseGraph(value: unknown): ParsedGraph {
  if (value && typeof value === 'object' && 'graphVersion' in value && value.graphVersion === 2) return parseFlow(value)

  const graph = row(value, ['key', 'title', 'opening', 'choices', 'variables', 'layout'])
  if (!Array.isArray(graph.choices) || graph.choices.length > 16) throw new TypeError('每个活动最多 16 个选项')
  const ids = new Set(['start', 'retry', 'resume', 'suspend', 'abandon', 'escape'])
  const variables = readVariables(graph.variables)
  const choices = graph.choices.map((raw, i): EditorChoice => {
    const path = 'choices[' + i + ']'
    const c = row(raw, ['id', 'label', 'condition', 'result', 'speech', 'next', 'effect', 'ruling', 'operation'], path)
    const id = editorKey(c.id)
    if (ids.has(id)) throw new TypeError('选项标识重复或已保留：' + id)
    ids.add(id)
    const condition = readCondition(c.condition)
    if (c.next !== 'end' && c.next !== 'stay') throw new TypeError('选项去向无效：' + id)
    const choice: EditorChoice = {
      id,
      label: text(c.label, '选项文案', 80),
      ...readOperation(c.operation),
      condition,
      ...(c.ruling == null ? {} : { ruling: readRuling(c.ruling) }),
      ...(c.effect === undefined ? {} : { effect: variableUse(c.effect, path + '.effect') }),
      result: text(c.result, '结果', 2000, false),
      speech: text(c.speech, '玩家发言', 2000, false),
      next: c.next,
    }
    if (choice.operation) {
      if (choice.effect) checkSettlement(choice.effect, variables, id)
      if (choice.speech || choice.ruling) throw new TypeError('操作绑定只可追加活动局部赋值与阶段变化：' + id)
      if (choice.operation.mode === 'allow' && (choice.next !== 'stay' || choice.result || choice.effect))
        throw new TypeError('操作绑定的允许模式不能附加效果或结束活动：' + id)
    }
    return choice
  })
  const layout = parseLayout(
    graph.layout,
    choices.map(c => c.id),
  )
  const result: EditorGraph = {
    key: editorKey(graph.key),
    title: text(graph.title, '活动名称', 80),
    opening: text(graph.opening, '开场', 500, false),
    ...(variables?.length ? { variables } : {}),
    choices,
    ...(layout.length ? { layout } : {}),
  }
  graphBindings(result)
  return result
}

function parseLayout(raw: unknown, choices: string[], entry = 'start'): LayoutNode[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 128) throw new TypeError('画布节点数量无效')
  const nodes = new Map<string, LayoutNode>()
  const fixed = new Set([entry, ...choices])
  for (const input of raw) {
    const v = row(input, ['id', 'title', 'parent', 'x', 'y'])
    const id = editorKey(v.id)
    const node: LayoutNode = { id }
    if (nodes.has(id)) throw new TypeError('画布节点重复：' + id)
    if (v.title !== undefined) node.title = text(v.title, '子流程名称', 80)
    if (fixed.has(id) === !!node.title) throw new TypeError('画布节点与活动不匹配：' + id)
    if (v.parent !== undefined) node.parent = editorKey(v.parent)
    if (id === entry && node.parent) throw new TypeError('开场必须位于主流程')
    if (v.x !== undefined || v.y !== undefined) {
      for (const k of ['x', 'y'] as const) {
        const n = v[k]
        if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n > 12000) throw new TypeError('画布坐标无效')
        node[k] = n
      }
    }
    nodes.set(id, node)
  }
  for (const node of nodes.values()) {
    const seen = new Set([node.id])
    let parent = node.parent
    while (parent) {
      if (seen.has(parent) || !nodes.get(parent)?.title) throw new TypeError('子流程层级无效：' + node.id)
      seen.add(parent)
      parent = nodes.get(parent)?.parent
    }
  }
  return [...nodes.values()]
}

const header = '// Perspectra authored activity\nconst graph = '
interface FlowBindings {
  playerId?: string
  handoffKey?: string
  receives?: boolean
}
const bindingsMarker = 'const startBindings = '
function startHooks(graph: EditorGraphV2, receives: boolean) {
  const eligibility = graph.canStart
    ? `canStart(world) {
    const actor=startBindings.playerId
    const scene={locationId:world.locationId,characterIds:world.characterIds,
      heldEntityIds:world.items.current.filter(i=>i.holderId===actor).map(i=>i.entityId)}
    return available({condition:graph.canStart},scene,actor,null,{})
  },
  `
    : ''
  if (!graph.autoStart && !receives) return eligibility
  const notices =
    (graph.autoStart?.notice ? ',notice:graph.autoStart.notice' : '') +
    (graph.autoStart?.sceneNotice ? ',sceneNotice:graph.autoStart.sceneNotice' : '')
  // The official provider prefers the most specific nomination. A fresh relay has three
  // checks, ahead of an independent condition (one or two). An old relay falls through.
  const relay = receives
    ? `    const token=truth?.public[startBindings.handoffKey]
    const checks=[
      ['存在接力',typeof token==='string' && token.length>0],
      ['目标活动',typeof token==='string' && token.startsWith(graph.key+':')],
      ['尚未接收',token!==previous?.game.private.handoff]
    ]
    if(!graph.autoStart || checks.every(c=>c[1])) return {when:checks}
`
    : ''
  const condition = graph.autoStart
    ? `    const actor=startBindings.playerId
    const scene={locationId:world.locationId,characterIds:world.characterIds,
      heldEntityIds:world.items.current.filter(i=>i.holderId===actor).map(i=>i.entityId)}
    const when=[['自动开始条件',available(graph.autoStart,scene,actor,null,truth?.public??{})]]
    if(graph.autoStart.once!==false) when.push(['尚未开始过',previous===null])
    return {when${notices}}
`
    : ''
  const manual =
    eligibility || (receives && !graph.autoStart && !graph.handoffOnly ? 'canStart(){return true},\n  ' : '')
  return `${manual}autoStart(truth,world,previous) {
${relay}${condition}  },
  `
}
// Old generated files are verified by re-emitting their exact previous format.
// Only fresh or edited graphs opt into a private result observation.
const selfReceipt = ",audience:'self'"
function flowScript(
  graph: EditorGraphV2,
  sources: Record<string, string>,
  bindings: FlowBindings,
  receipt: typeof selfReceipt | '',
) {
  const refs = graphBindings(graph)
  const settle = refs.some(b => b.mode !== 'allow')
    ? `settle({state,actorId,bindingId}) {
    const {game,description}=walk(state,actorId,null,next(nodes.get(state.game.phase),bindingId),'',false)
    return {status:'accepted',game,description${receipt}}
  },
  `
    : ''
  const sends = graph.nodes.some(n => n.kind === 'end' && n.nextActivity)
  const receives = bindings.receives === true
  const config: FlowBindings = {
    ...(graph.autoStart || graph.canStart
      ? { playerId: text(bindings.playerId ?? 'character:player', '玩家槽', 200) }
      : {}),
    ...(sends || receives ? { handoffKey: variableKey(bindings.handoffKey ?? 'activity-handoff') } : {}),
    ...(receives ? { receives: true } : {}),
  }
  const declaration = Object.keys(config).length ? bindingsMarker + JSON.stringify(config) + '\n' : ''
  const send = sends
    ? `  if(node.kind==='end' && node.nextActivity)
    write({holderId:null,key:startBindings.handoffKey,value:node.nextActivity+':'+state.id})
`
    : ''
  // Consume at initialization, before even the first operation. Both host escape and
  // abandon preserve the player's private game data in the next scoped previous.
  const handoffReceipt = receives ? ',handoff:truth.public[startBindings.handoffKey]' : ''
  const party = !!(graph.npcIds?.length || graph.privateInitial?.length)
  const initial = party
    ? `Object.fromEntries([playerId,...(graph.npcIds??[])].map(id=>[id,{
        variables:{...values('private'),...Object.fromEntries((graph.privateInitial??[]).filter(r=>r.characterId===id).map(r=>[r.key,r.value]))}${receives ? ',...(id===playerId?{handoff:truth.public[startBindings.handoffKey]}:{})' : ''}
      }]))`
    : `{[playerId]:{variables:values('private')${handoffReceipt}}}`
  // Only emit the extensions requested by the graph. Older generated scripts must still compare byte for byte.
  const outcomes = graph.nodes.some(
    n =>
      (n.kind === 'effect' || n.kind === 'auto') &&
      (n.reveals?.length || n.items?.length || n.moves?.length || n.privateNotes?.length),
  )
  const setup = outcomes
    ? `  const reveals=[],items=[],moves=[],notes=new Map()
`
    : ''
  const collect = outcomes
    ? `    for(const r of node.reveals??[]) reveals.push({observerId:r.observerId,holderId:null,key:r.key})
    items.push(...(node.items??[]))
    moves.push(...(node.moves??[]))
    for(const n of node.privateNotes??[]) notes.set(n.characterId,notes.has(n.characterId)?notes.get(n.characterId)+'\\n'+n.text:n.text)
`
    : ''
  const result = outcomes
    ? `...(writes.size||reveals.length?{status:{changes:[...writes.values()],reveals}}:{}),
    ...(items.length?{items}:{}),...(moves.length?{moves}:{}),
    ...(notes.size?{privateNotes:Object.fromEntries(notes)}:{}),`
    : '...(writes.size?{status:{changes:[...writes.values()],reveals:[]}}:{}),'
  const audience = graph.nodes.some(n => (n.kind === 'effect' || n.kind === 'auto') && n.audience === 'participants')
    ? "node.audience!=='scene'&&node.audience!=='participants'"
    : "node.audience!=='scene'"
  const ending =
    graph.npcIds?.length || graph.nodes.some(n => n.kind === 'end' && n.audience)
      ? "{ descriptions.push(node.description); if(node.audience!=='participants') shared=false }"
      : 'descriptions.push(node.description)'
  const steps = graph.nodes.filter(n => n.kind === 'auto').map(n => n.id)
  const script =
    header +
    JSON.stringify({ ...graph, layout: undefined }) +
    '\n' +
    declaration +
    rulingCode(sources) +
    `const nodes = new Map(graph.nodes.map(n=>[n.id,n]))
const links = new Map(graph.edges.map(e=>[e.fromNode+'/'+e.fromPort,nodes.get(e.toNode)]))
const next = (node,port) => links.get(node.id+'/'+port)
const scope = key => graph.variables.find(v=>v.key===key).scope
function available(port,scene,actor,game,known) {
  function test(c) {
    if(c.kind==='always') return true
    if(c.kind==='world') return Object.hasOwn(known,c.ref) && known[c.ref]===c.value
    if(c.kind==='local') return game[scope(c.ref)==='shared'?'public':'private'].variables[c.ref]===c.value
    if(c.kind==='held') return scene.heldEntityIds.includes(c.ref)
    if(c.kind==='location') return typeof scene.locationId==='string' && (scene.locationId===c.ref)!==!!c.negate
    const ids=scene.characterIds
    if(c.kind==='alone') return ids.length===1 && ids.includes(actor)
    if(c.kind==='party') return ids.includes(c.ref) && Array.isArray(known['rpg-party']) && known['rpg-party'].includes(c.ref)
    return c.negate ? ids.includes(actor) && !ids.includes(c.ref) : ids.includes(c.ref)
  }
  const c=port.condition
  return c.kind==='all'?c.conditions.every(test):c.kind==='any'?c.conditions.some(test):test(c)
}
function walk(state,actor,truth,node,speech,automatic) {
  const game=JSON.parse(JSON.stringify(state.game))
  const current={public:{...truth?.public}}
  const writes=new Map()
  function write(change) {
    writes.set(change.key,change)
    current.public[change.key]=change.value
  }
  const descriptions=[],expressions=speech?[speech]:[]
${setup}  let shared=true
  while(node.kind==='ruling'||node.kind==='effect'||automatic) {
    automatic=false
    if(node.kind==='ruling') {
      const changes=[]
      const rejection=settleRuling(node.ruling,game,actor,current,changes)
      const branch=next(node,rejection?'reject':'pass')
      if(rejection && (!branch || branch.id===state.game.phase)) return rejection
      changes.forEach(write)
      node=branch
      continue
    }
    for(const e of node.effects??[]) {
      if(e.kind==='world') write({holderId:null,key:e.ref,value:e.value})
      else {
        const s=scope(e.ref)
        const group=s==='shared'?game.public:s==='private'?game.private[actor]:game.internal
        group.variables[e.ref]=e.value
      }
    }
${collect}    if(node.description) {
      descriptions.push(node.description)
      if(${audience}) shared=false
    }
    if(node.speech) expressions.push(node.speech)
    node=next(node,'next')
  }
${send}  game.active=node.kind!=='end'
  game.phase=game.active?node.id:'ended'
  game.turn=game.active?actor:null
  game.round++
  game.public.statusText=node.kind==='stage'?node.description:node.title
  if(node.kind==='end' && node.description) ${ending}
  const description=descriptions.join('\\n')
  const text=expressions.join('\\n')
  return {game,description,audience:shared && descriptions.length?'participants':'self',
    ${result}
    ...(text?{playerExpression:{text}}:{})}
}
const opening=nodes.get(graph.entryStageId).description
globalThis.activityScript={
  phases:${JSON.stringify(graphPhases(graph))},
  definition:{title:graph.title,npcIds:${JSON.stringify(graph.npcIds ?? [])},readsScene:true,readsStatus:true,
    ...(opening.trim() && opening.length<=500?{opening}:{}),
    steps:${JSON.stringify(steps)},
    ${refs.length ? 'bindings:' + JSON.stringify(refs) + ',' : ''}operations:graph.nodes.flatMap(n=>n.ports??[])${refs.length ? '.filter(p=>!p.operation)' : ''}.map(p=>({id:p.id,label:p.label,requiresTurn:true,
      schema:{type:'object',additionalProperties:false,properties:{}}}))},
  ${settle}${startHooks(graph, receives)}initialize({playerId${receives ? ',truth' : ''}}) {
    const values=s=>Object.fromEntries((graph.variables??[]).filter(v=>v.scope===s).map(v=>[v.key,v.initial]))
    return {active:true,phase:graph.entryStageId,turn:playerId,round:1,
      public:{statusText:opening,variables:values('shared')},private:${initial},internal:{variables:values('internal')}}
  },
  policy(view,actor) {
    const node=nodes.get(view.game.phase)
    const stage=node?.kind==='stage'
    return {speech:stage && node.freeTalk!==false?'free':'none',speechChoices:[],narration:true,move:true,interactions:[],
      operations:stage?node.ports.filter(p=>available(p,view.scene,actor,view.game,view.knownPublic??{})).map(p=>p.id):[]}
  },
  resolve(state,actor,operation,parameters,world,truth) {
    const node=nodes.get(state.game.phase)
    const port=node?.ports?.find(p=>p.id===operation)
    const scene={locationId:world.locationId,characterIds:world.characterIds,
      heldEntityIds:world.items.current.filter(i=>i.holderId===actor).map(i=>i.entityId)}
    if(!port || ${refs.length ? 'port.operation || ' : ''}!available(port,scene,actor,{...state.game,private:state.game.private[actor]},truth?.public??{}))
      return {rejectReason:'条件已改变，请重新选择。'}
    return walk(state,actor,truth,next(node,operation),port.speech,false)
  },
  ${
    steps.length
      ? `advance(state,world,truth) {
    const node=nodes.get(state.game.phase)
    if(node?.kind!=='auto') return null
    return {step:node.id,result:walk(state,state.game.turn,truth,node,'',true)}
  },`
      : ''
  }
  schedule(){return {kind:'wait'}},
  onOutcome(){return {kind:'wait'}}
}
`
  return script + '// sha256 ' + createHash('sha256').update(script).digest('hex') + '\n'
}
function checkSourceSize(source: string, key: string) {
  if (Buffer.byteLength(source) > SCRIPT_SOURCE_LIMIT) throw new TypeError('生成的活动脚本超出运行时上限：' + key)
  return source
}
export function activityScript(
  input: EditorGraph | EditorGraphV2,
  sources: Record<string, string> = {},
  bindings: FlowBindings = {},
  prior?: { name: string; source: string },
): string {
  let output: string
  if (isFlow(input)) {
    const graph = parseFlow(input, false)
    validateFlowOutcomeLimits(graph)
    output = flowScript(graph, sources, bindings, selfReceipt)
  } else output = singleStageScript(input, sources, bindings, selfReceipt)
  if (prior) {
    const existing = generatedActivitySource(prior.source)
    if (existing?.graph.key !== input.key) throw new TypeError('保留手写脚本，请更换活动键：' + prior.name)
    // Compare the whole script, including inline rules and bindings. Re-exporting
    // an untouched graph must not silently change a legacy script's recipients.
    if (existing.currentSource === output) output = prior.source
  }
  return checkSourceSize(output, input.key)
}
function singleStageScript(
  input: EditorGraph,
  sources: Record<string, string>,
  bindings: FlowBindings,
  receipt: typeof selfReceipt | '',
) {
  const graph: EditorGraph = input.choices.some(c => c.operation) ? parseGraph(input) : input
  const refs = graphBindings(graph)
  const hasRulings = graph.choices.some(c => c.ruling)
  const predicates = graph.choices.flatMap(c => conditionLeaves(c.condition))
  const party = predicates.some(p => p.kind === 'party')
  const worldConditions = party || predicates.some(p => p.kind === 'world')
  const places = predicates.some(p => p.kind === 'location')
  const presence = predicates.some(p => p.kind === 'alone' || (p.kind === 'present' && p.negate))
  // Emit only the new checks a graph uses to preserve the source signatures of existing exports.
  const sceneChecks: string[] = []
  if (places)
    sceneChecks.push(
      "if (condition.kind === 'location') return typeof scene.locationId === 'string' && (scene.locationId === condition.ref) !== !!condition.negate",
    )
  if (presence)
    sceneChecks.push(
      "if (condition.kind === 'alone') return scene.characterIds.length === 1 && scene.characterIds[0] === scene.actorId",
      "if (condition.kind === 'present' && condition.negate) return scene.characterIds.includes(scene.actorId) && !scene.characterIds.includes(condition.ref)",
    )
  if (party)
    sceneChecks.push(
      "if (condition.kind === 'party') return scene.characterIds.includes(condition.ref) && Array.isArray(known['rpg-party']) && known['rpg-party'].includes(condition.ref)",
    )
  const sceneCode = sceneChecks.map(check => '  ' + check + '\n').join('')
  const usesVariables = hasRulings || !!graph.variables?.length || worldConditions || graph.choices.some(c => c.effect)
  const readsStatus = worldConditions || graph.choices.some(c => c.ruling?.target.kind === 'world')
  const args = usesVariables ? ', game, known' : ''
  // Keep the original source signature for existing single-condition activities.
  const predicateBody = graph.choices.some(c => 'conditions' in c.condition)
    ? `  const c = choice.condition
  const test = p => matches(p, scene${args})
  return c.kind === 'all' ? c.conditions.every(test) : c.kind === 'any' ? c.conditions.some(test) : test(c)
}
function matches(condition, scene${args}) {`
    : '  const condition = choice.condition'
  const localEffect = `    if (effect?.kind === 'local') {
      const scope = graph.variables.find(v => v.key === effect.ref).scope
      const group = scope === 'shared' ? game.public : scope === 'private' ? game.private[actor] : game.internal
      group.variables = {...group.variables, [effect.ref]:effect.value}
    }`
  const nextGame = `{...state.game, active, turn:active ? actor : null, phase:active ? 'choice' : 'ended',
      round:state.game.round+1, public:{...state.game.public,statusText:choice.result}}`
  const settle = refs.some(b => b.mode !== 'allow')
    ? `settle({state, actorId:actor, bindingId}) {
    const choice=graph.choices.find(c=>c.id===bindingId)
    const active=choice.next==='stay'
    const game=state.game
    const effect=choice.effect
${localEffect}
    return {status:'accepted',game:${nextGame},description:choice.result${receipt}}
  },
  `
    : ''
  let applyRuling = '',
    appendEffect = ''
  let statusResult = usesVariables
    ? " ...(effect?.kind === 'world' ? {status:{changes:[{holderId:null,key:effect.ref,value:effect.value}],reveals:[]}} : {}),"
    : ''
  if (hasRulings) {
    applyRuling = `const changes=[]
    if(choice.ruling) {
      const rejection=settleRuling(choice.ruling,game,actor,${readsStatus ? 'truth' : 'null'},changes)
      if(rejection)return rejection
    }
    `
    appendEffect = "if(effect?.kind==='world') changes.push({holderId:null,key:effect.ref,value:effect.value})\n    "
    statusResult = '...(changes.length ? {status:{changes,reveals:[]}} : {}),'
  }
  return (
    header +
    JSON.stringify({ ...graph, layout: undefined }) +
    '\n' +
    (hasRulings ? rulingCode(sources) : '') +
    `function available(choice, scene${args}) {
${predicateBody}
  if (condition.kind === 'always') return true
${
  usesVariables
    ? `  if (condition.kind === 'world') return Object.hasOwn(known, condition.ref) && known[condition.ref] === condition.value
  if (condition.kind === 'local') {
    const scope = graph.variables.find(v => v.key === condition.ref).scope
    return game[scope === 'shared' ? 'public' : 'private'].variables[condition.ref] === condition.value
  }
`
    : ''
}${sceneCode}  return (condition.kind === 'present' ? scene.characterIds : scene.heldEntityIds).includes(condition.ref)
}
globalThis.activityScript = {
  definition: {
    title: graph.title, npcIds: [], readsScene: true,${readsStatus ? ' readsStatus: true,' : ''}
    ...(graph.opening ? { opening: graph.opening } : {}),
    ${refs.length ? 'bindings:' + JSON.stringify(refs) + ',' : ''}operations: graph.choices${refs.length ? '.filter(c=>!c.operation)' : ''}.map(choice => ({
      id: choice.id, label: choice.label, requiresTurn: true,
      schema: { type: 'object', additionalProperties: false, properties: {} }
    }))
  },
  ${settle}initialize({playerId}) {
${
  usesVariables
    ? `    const values = scope => Object.fromEntries((graph.variables ?? []).filter(v => v.scope === scope).map(v => [v.key,v.initial]))
`
    : ''
}    return { active: true, phase: 'choice', turn: playerId, round: 1,
      public: {statusText:graph.opening${usesVariables ? ",variables:values('shared')" : ''}}, private: {[playerId]:{${usesVariables ? "variables:values('private')" : ''}}}, internal: {${usesVariables ? "variables:values('internal')" : ''}} }
  },
  policy(view${presence ? ', actor' : ''}) {
    return { speech:'free', speechChoices:[], narration:true, move:true, interactions:[],
      operations:graph.choices.filter(choice => available(choice, ${presence ? '{...view.scene, actorId:actor}' : 'view.scene'}${usesVariables ? ', view.game, view.knownPublic ?? {}' : ''})).map(choice => choice.id) }
  },
  resolve(state, actor, operation, parameters, world${readsStatus ? ', truth' : ''}) {
    const choice = graph.choices.find(c => c.id === operation)
    const scene = { ${places ? 'locationId: world.locationId, ' : ''}${presence ? 'actorId: actor, ' : ''}characterIds: world.characterIds, heldEntityIds: world.items.current.filter(i => i.holderId === actor).map(i => i.entityId) }
    if (!choice || ${refs.length ? 'choice.operation || ' : ''}!available(choice, scene${usesVariables ? ', {...state.game, private:state.game.private[actor]}, ' + (readsStatus ? 'truth.public' : '{}') : ''})) return {rejectReason:'条件已改变，请重新选择。'}
    const active = choice.next === 'stay'
${
  usesVariables
    ? `    const game = state.game
    ${applyRuling}const effect = choice.effect
${localEffect}
`
    : ''
}    ${appendEffect}return { ${statusResult}game:${nextGame},
      description:choice.result, audience:'self', ...(choice.speech ? {playerExpression:{text:choice.speech}} : {}) }
  },
  schedule() { return {kind:'wait'} },
  onOutcome() { return {kind:'wait'} }
}
`
  )
}

/** Verify the complete generated file before replacing it in a new export. */
export function generatedActivity(source: string): ParsedGraph | undefined {
  return generatedActivitySource(source)?.graph
}

/** Only intact generator output proves which hooks this editor can safely rebuild. */
export function generatedActivitySource(
  source: string,
): { graph: ParsedGraph; bindings: FlowBindings; currentSource: string } | undefined {
  const normalized = source.replaceAll('\r\n', '\n')
  if (!normalized.startsWith(header) || Buffer.byteLength(normalized) > SCRIPT_SOURCE_LIMIT) return undefined
  const line = normalized.slice(header.length).split('\n', 1)[0]!
  try {
    const graph = parseGraph(JSON.parse(line))
    const lines = normalized.slice(header.length + line.length + 1).split('\n', 2)
    const bound = lines[0]!.startsWith(bindingsMarker)
    const bindings = bound ? JSON.parse(lines[0]!.slice(bindingsMarker.length)) : {}
    const second = lines[bound ? 1 : 0]!
    const sources = second.startsWith(sourcesMarker) ? JSON.parse(second.slice(sourcesMarker.length)) : {}
    // Existing graphs can still open for repair when a combined result now exceeds an
    // execution limit. New compilation and export revalidate the entire path.
    const render = (receipt: typeof selfReceipt | '') =>
      graph.graphVersion === 2
        ? flowScript(graph, sources, bindings, receipt)
        : singleStageScript(graph, sources, bindings, receipt)
    const currentSource = render(selfReceipt)
    if (
      currentSource !== normalized &&
      (!graphBindings(graph).some(b => b.mode !== 'allow') || render('') !== normalized)
    )
      return
    return { graph, bindings, currentSource }
  } catch {
    return undefined
  }
}
