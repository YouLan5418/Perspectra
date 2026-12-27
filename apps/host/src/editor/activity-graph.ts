import { createHash } from 'node:crypto'
import { SCRIPT_SOURCE_LIMIT } from '@perspectra/sdk/contracts'
import {
  conditionLeaves,
  parseVariable,
  variableKey,
  type ChoiceCondition,
  type ConditionLeaf,
  type LocalVariable,
  type VariableUse,
} from '@perspectra/world-pack/editor-fields'
import {
  allowsCondition,
  conditionDefinitions,
  definitionOf,
  flowOutputs,
  nodeDefinitions,
  assignmentDefinitions,
  audiences,
} from './flow-definitions.ts'
import { readRuling, type ChoiceRuling } from './adjudication.ts'
import { rulingCode, sourcesMarker } from './adjudication-code.ts'
export type { ChoiceCondition } from '@perspectra/world-pack/editor-fields'
export function conditionReferences(condition: ChoiceCondition, autoStart = false) {
  const field = autoStart ? 'autoStart' : 'condition'
  const label = autoStart ? '自动开始条件' : '出现条件'
  return conditionLeaves(condition).map((use, i) => ({
    use,
    field: 'conditions' in condition ? field + '/' + i : field,
    label: 'conditions' in condition ? label + ' ' + (i + 1) : label,
  }))
}
export interface EditorChoice {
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

function row(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(key => !keys.includes(key))
  )
    throw new TypeError('活动字段格式无效')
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
function variableUse(raw: Record<string, unknown>): VariableUse {
  const declaration = definitionOf(assignmentDefinitions, raw.kind)
  if (declaration) row(raw, ['kind', ...declaration.fields])
  if ((raw.kind !== 'local' && raw.kind !== 'world') || !['string', 'number', 'boolean'].includes(typeof raw.value))
    throw new TypeError('变量引用需要范围、键和值')
  return { kind: raw.kind, ref: variableKey(raw.ref), value: raw.value as VariableUse['value'] }
}
function readLeaf(value: unknown): ConditionLeaf {
  const declaration = definitionOf(conditionDefinitions, (value as { kind?: unknown } | null)?.kind)
  if (!declaration) throw new TypeError('选项条件无效')
  const p = row(value, ['kind', ...declaration.fields])
  if ((p.kind === 'always' || p.kind === 'alone') && Object.keys(p).length === 1) return { kind: p.kind }
  if (Object.hasOwn(p, 'negate') && (p.negate !== true || (p.kind !== 'present' && p.kind !== 'location')))
    throw new TypeError('只有地点和在场条件可取反')
  if (p.kind === 'world' || p.kind === 'local') return variableUse(p)
  if ((p.kind === 'present' || p.kind === 'location') && !Object.hasOwn(p, 'value'))
    return { kind: p.kind, ref: text(p.ref, '引用', 200), ...(p.negate ? { negate: true } : {}) }
  if ((p.kind === 'held' || p.kind === 'party') && !Object.hasOwn(p, 'value'))
    return { kind: p.kind, ref: text(p.ref, '引用', 200) }
  throw new TypeError('选项条件无效')
}
export function readCondition(value: unknown): ChoiceCondition {
  if (!value || typeof value !== 'object' || !('kind' in value) || (value.kind !== 'all' && value.kind !== 'any'))
    return readLeaf(value)
  const group = row(value, ['kind', ...conditionDefinitions[value.kind].fields])
  if (!Array.isArray(group.conditions) || group.conditions.length < 2) throw new TypeError('组合条件至少需要两项')
  return {
    kind: value.kind,
    conditions: group.conditions.map(raw => {
      const c = readLeaf(raw)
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
  id: string
  label: string
  condition: ChoiceCondition
  speech?: string
}
type FlowNode = { id: string; title: string } & (
  | { kind: 'stage'; description: string; freeTalk?: boolean; ports: StagePort[] }
  | { kind: 'ruling'; ruling: ChoiceRuling }
  | {
      kind: 'effect' | 'auto'
      description: string
      audience?: 'self' | 'scene'
      effects?: VariableUse[]
      speech?: string
    }
  | { kind: 'end'; description?: string; nextActivity?: string }
)
export interface EditorGraphV2 {
  graphVersion: 2
  key: string
  title: string
  entryStageId: string
  autoStart?: { condition: ChoiceCondition; once?: boolean }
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

function parseFlow(value: unknown, checkSize = true) {
  const g = row(value, [
    'graphVersion',
    'key',
    'title',
    'entryStageId',
    'autoStart',
    'handoffOnly',
    'variables',
    'nodes',
    'edges',
    'layout',
  ])
  let autoStart: EditorGraphV2['autoStart']
  if (g.autoStart !== undefined) {
    const start = row(g.autoStart, ['condition', 'once'])
    const condition = readCondition(start.condition)
    if (conditionLeaves(condition).some(c => !allowsCondition(c.kind, 'autoStart')))
      throw new TypeError('自动开始条件不能使用活动局部变量')
    if (start.once !== undefined && typeof start.once !== 'boolean') throw new TypeError('仅自动触发一次须为布尔值')
    autoStart = { condition, ...(start.once === undefined ? {} : { once: start.once }) }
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
  const nodes = g.nodes.map((raw): FlowNode => {
    const n = raw as Record<string, unknown>
    const base = { id: unique(ids, n?.id), title: text(n.title, '节点标题', 80) }
    const declaration = definitionOf(nodeDefinitions, n.kind)
    if (!declaration) throw new TypeError('未知活动节点类型')
    row(n, ['kind', 'id', 'title', ...declaration.fields])
    if (n.kind === 'stage') {
      if (!Array.isArray(n.ports) || (n.freeTalk !== undefined && typeof n.freeTalk !== 'boolean'))
        throw new TypeError('阶段选项或自由发言设置无效')
      return {
        ...base,
        kind: n.kind,
        description: text(n.description, '阶段说明', 2000, false),
        ...(n.freeTalk === undefined ? {} : { freeTalk: n.freeTalk }),
        ports: n.ports.map(raw => {
          const p = row(raw, ['id', 'label', 'condition', 'speech'])
          return {
            id: unique(ops, p.id),
            label: text(p.label, '选项文案', 80),
            condition: readCondition(p.condition),
            ...speech(p.speech),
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
      if (n.nextActivity !== undefined && editorKey(n.nextActivity) === g.key)
        throw new TypeError('结束后不能接力到当前活动自身')
      return {
        ...base,
        kind: n.kind,
        ...(n.nextActivity === undefined ? {} : { nextActivity: editorKey(n.nextActivity) }),
        ...(n.description === undefined ? {} : { description: text(n.description, '结局', 2000, false) }),
      }
    }
    if (n.kind !== 'auto' && n.kind !== 'effect') throw new TypeError('未知活动节点类型')
    if (n.audience !== undefined && (typeof n.audience !== 'string' || !Object.hasOwn(audiences, n.audience)))
      throw new TypeError('结果受众无效')
    if (n.effects !== undefined && !Array.isArray(n.effects)) throw new TypeError('赋值列表无效')
    return {
      ...base,
      kind: n.kind,
      description: text(n.description, '结果', 2000, false),
      ...speech(n.speech),
      ...(n.audience === undefined ? {} : { audience: n.audience as keyof typeof audiences }),
      ...(n.effects === undefined
        ? {}
        : { effects: n.effects.map(e => variableUse(row(e, ['kind', 'ref', 'value']))) }),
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
  // Automatic results cannot reject or speak for a player. Validate the whole segment up to
  // the next phase boundary, including both branches of a ruling.
  for (const origin of nodes) {
    if (origin.kind !== 'auto' && !(origin.kind === 'stage' && origin.freeTalk === false)) continue
    if (origin.kind === 'stage' && origin.ports.some(p => p.speech))
      throw new TypeError('禁止发言的阶段不能配置玩家发言：' + origin.id)
    const seen = new Set<string>()
    function checkSegment(node: FlowNode) {
      if (seen.has(node.id)) return
      seen.add(node.id)
      for (const port of outputs(node)) {
        const to = links.get(node.id + '/' + port)
        if (!to && origin.kind === 'auto') throw new TypeError('自动步骤后的裁定须连接拒绝分支：' + node.id)
        if (to?.kind === 'effect' && to.speech) throw new TypeError('当前步骤不能提交玩家发言：' + to.id)
        if (to?.kind === 'effect' || to?.kind === 'ruling') checkSegment(to)
      }
    }
    checkSegment(origin)
  }
  const variables = readVariables(g.variables)
  const layout = parseLayout(g.layout, [...index.keys()], entryStageId)
  const graph: EditorGraphV2 = {
    graphVersion: 2,
    key: editorKey(g.key),
    title: text(g.title, '活动名称', 80),
    entryStageId,
    ...(autoStart ? { autoStart } : {}),
    ...(g.handoffOnly === undefined ? {} : { handoffOnly: g.handoffOnly }),
    ...(variables ? { variables } : {}),
    nodes,
    edges,
    ...(g.layout === undefined ? {} : { layout }),
  }
  if (checkSize) flowScript(graph, {})
  // Legacy in-process consumers read opening and choices. Keep the wire and draft shape strictly v2.
  return Object.defineProperties(graph, {
    opening: { get: () => (index.get(entryStageId) as Extract<FlowNode, { kind: 'stage' }>).description },
    choices: { get: () => graphPorts(graph).map(p => ({ ...p, result: '', speech: p.speech ?? '', next: 'stay' })) },
  }) as EditorGraphV2 & EditorGraph
}
export function parseGraph(value: { graphVersion: 2 }): EditorGraphV2 & EditorGraph
export function parseGraph(value: unknown): ParsedGraph
export function parseGraph(value: unknown): ParsedGraph {
  if (value && typeof value === 'object' && 'graphVersion' in value && value.graphVersion === 2) return parseFlow(value)

  const graph = row(value, ['key', 'title', 'opening', 'choices', 'variables', 'layout'])
  if (!Array.isArray(graph.choices) || graph.choices.length > 16) throw new TypeError('每个活动最多 16 个选项')
  const ids = new Set(['start', 'retry', 'resume', 'suspend', 'abandon', 'escape'])
  const variables = readVariables(graph.variables)
  const choices = graph.choices.map((raw): EditorChoice => {
    const c = row(raw, ['id', 'label', 'condition', 'result', 'speech', 'next', 'effect', 'ruling'])
    const id = editorKey(c.id)
    if (ids.has(id)) throw new TypeError('选项标识重复或已保留：' + id)
    ids.add(id)
    const condition = readCondition(c.condition)
    if (c.next !== 'end' && c.next !== 'stay') throw new TypeError('选项去向无效：' + id)
    return {
      id,
      label: text(c.label, '选项文案', 80),
      condition,
      ...(c.ruling == null ? {} : { ruling: readRuling(c.ruling) }),
      ...(c.effect === undefined ? {} : { effect: variableUse(row(c.effect, ['kind', 'ref', 'value'])) }),
      result: text(c.result, '结果', 2000, false),
      speech: text(c.speech, '玩家发言', 2000, false),
      next: c.next,
    }
  })
  const layout = parseLayout(
    graph.layout,
    choices.map(c => c.id),
  )
  return {
    key: editorKey(graph.key),
    title: text(graph.title, '活动名称', 80),
    opening: text(graph.opening, '开场', 500, false),
    ...(variables?.length ? { variables } : {}),
    choices,
    ...(layout.length ? { layout } : {}),
  }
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
  if (!graph.autoStart && !receives) return ''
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
    return {when}
`
    : ''
  const manual = receives && !graph.autoStart && !graph.handoffOnly ? 'canStart(){return true},\n  ' : ''
  return `${manual}autoStart(truth,world,previous) {
${relay}${condition}  },
  `
}
function flowScript(graph: EditorGraphV2, sources: Record<string, string>, bindings: FlowBindings = {}) {
  const sends = graph.nodes.some(n => n.kind === 'end' && n.nextActivity)
  const receives = bindings.receives === true
  const config: FlowBindings = {
    ...(graph.autoStart ? { playerId: text(bindings.playerId ?? 'character:player', '玩家槽', 200) } : {}),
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
  const receipt = receives ? ',handoff:truth.public[startBindings.handoffKey]' : ''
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
  let shared=true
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
    if(node.description) {
      descriptions.push(node.description)
      if(node.audience!=='scene') shared=false
    }
    if(node.speech) expressions.push(node.speech)
    node=next(node,'next')
  }
${send}  game.active=node.kind!=='end'
  game.phase=game.active?node.id:'ended'
  game.turn=game.active?actor:null
  game.round++
  game.public.statusText=node.kind==='stage'?node.description:node.title
  if(node.kind==='end' && node.description) descriptions.push(node.description)
  const description=descriptions.join('\\n')
  const text=expressions.join('\\n')
  return {game,description,audience:shared && descriptions.length?'participants':'self',
    ...(writes.size?{status:{changes:[...writes.values()],reveals:[]}}:{}),
    ...(text?{playerExpression:{text}}:{})}
}
const opening=nodes.get(graph.entryStageId).description
globalThis.activityScript={
  phases:${JSON.stringify(graphPhases(graph))},
  definition:{title:graph.title,npcIds:[],readsScene:true,readsStatus:true,
    ...(opening.trim() && opening.length<=500?{opening}:{}),
    steps:${JSON.stringify(steps)},
    operations:graph.nodes.flatMap(n=>n.ports??[]).map(p=>({id:p.id,label:p.label,requiresTurn:true,
      schema:{type:'object',additionalProperties:false,properties:{}}}))},
  ${startHooks(graph, receives)}initialize({playerId${receives ? ',truth' : ''}}) {
    const values=s=>Object.fromEntries((graph.variables??[]).filter(v=>v.scope===s).map(v=>[v.key,v.initial]))
    return {active:true,phase:graph.entryStageId,turn:playerId,round:1,
      public:{statusText:opening,variables:values('shared')},private:{[playerId]:{variables:values('private')${receipt}}},internal:{variables:values('internal')}}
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
    if(!port || !available(port,scene,actor,{...state.game,private:state.game.private[actor]},truth?.public??{}))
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
  const signed = script + '// sha256 ' + createHash('sha256').update(script).digest('hex') + '\n'
  if (Buffer.byteLength(signed) > SCRIPT_SOURCE_LIMIT) throw new TypeError('生成的活动脚本超出运行时上限：' + graph.key)
  return signed
}
export function activityScript(
  graph: EditorGraph | EditorGraphV2,
  sources: Record<string, string> = {},
  bindings: FlowBindings = {},
): string {
  if (isFlow(graph)) return flowScript(parseFlow(graph, false), sources, bindings)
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
    operations: graph.choices.map(choice => ({
      id: choice.id, label: choice.label, requiresTurn: true,
      schema: { type: 'object', additionalProperties: false, properties: {} }
    }))
  },
  initialize({playerId}) {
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
    if (!choice || !available(choice, scene${usesVariables ? ', {...state.game, private:state.game.private[actor]}, ' + (readsStatus ? 'truth.public' : '{}') : ''})) return {rejectReason:'条件已改变，请重新选择。'}
    const active = choice.next === 'stay'
${
  usesVariables
    ? `    const game = state.game
    ${applyRuling}const effect = choice.effect
    if (effect?.kind === 'local') {
      const scope = graph.variables.find(v => v.key === effect.ref).scope
      const group = scope === 'shared' ? game.public : scope === 'private' ? game.private[actor] : game.internal
      group.variables = {...group.variables, [effect.ref]:effect.value}
    }
`
    : ''
}    ${appendEffect}return { ${statusResult}game:{...state.game, active, turn:active ? actor : null, phase:active ? 'choice' : 'ended',
      round:state.game.round+1, public:{...state.game.public,statusText:choice.result}},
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
  const normalized = source.replaceAll('\r\n', '\n')
  if (!normalized.startsWith(header)) return undefined
  const line = normalized.slice(header.length).split('\n', 1)[0]!
  try {
    const graph = parseGraph(JSON.parse(line))
    const lines = normalized.slice(header.length + line.length + 1).split('\n', 2)
    const bound = lines[0]!.startsWith(bindingsMarker)
    const bindings = bound ? JSON.parse(lines[0]!.slice(bindingsMarker.length)) : {}
    const second = lines[bound ? 1 : 0]!
    const sources = second.startsWith(sourcesMarker) ? JSON.parse(second.slice(sourcesMarker.length)) : {}
    return activityScript(graph, sources, bindings) === normalized ? graph : undefined
  } catch {
    return undefined
  }
}
