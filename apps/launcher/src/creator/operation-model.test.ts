import { describe, expect, it } from 'vitest'
import * as contract from '@perspectra/host/editor/activity-references'
import * as toolGuidance from '@perspectra/host/editor/operation-tool-guidance'
import * as model from './operation-model.ts'
import type { OperationGrantBook } from '../../../host/src/editor/operation-grants.ts'
import {
  grantRows,
  setGrant,
  bindingOptions,
  setBinding,
  setAvailability,
  hasToolNameConflict,
  setTool,
  setToolText,
} from './operation-model.ts'
import { newFlow } from './activity-flow-model.ts'
import { boundContinuations } from '@perspectra/host/editor/activity-references'
import type { InteractionsDraft } from '../../../host/src/editor/interaction-compiler.ts'
import type { StagePort } from '../../../host/src/editor/activity-graph.ts'

const actor = 'character:a'
const search = 'daily:search'
const book: OperationGrantBook = {
  base: 'rev1',
  characters: [
    { id: actor, name: '甲' },
    { id: 'character:b', name: '乙' },
  ],
  operations: [
    {
      id: search,
      version: 2,
      label: '搜查',
      kind: 'interaction',
      availability: { scope: 'world', access: 'assigned' },
      modes: ['allow', 'bind'],
    },
    {
      id: 'daily:sort',
      version: 1,
      label: '整理',
      kind: 'interaction',
      availability: { scope: 'activity', access: 'participant' },
      modes: ['grant'],
    },
    {
      id: 'status:take',
      version: 1,
      label: '拾取',
      kind: 'status',
      availability: { scope: 'world', access: 'everyone' },
      modes: [],
    },
  ],
  operationGrants: {
    default: { allow: [search] },
    groups: {
      visitors: { members: [actor], deny: [search] },
      staff: { members: ['character:b'], allow: ['daily:sort'] },
    },
    characters: {
      [actor]: { allow: [search, 'missing:old'], deny: ['daily:sort'] },
      'character:b': { allow: [search] },
    },
  },
}

it('uses the same operation options and veto precedence as the Host for the current unsaved draft', () => {
  const scopes = model.scopes.map(({ scope, access }) => ({ scope, access }))
  expect(scopes).toEqual(contract.operationAccess)
  expect(model.tools.map(choice => choice.id)).toEqual(contract.toolPresentations)
  const resolver = new contract.OperationGrantResolver(book.operationGrants)
  for (const id of [actor, 'character:b']) {
    const rows = grantRows(book, id)
    for (const op of book.operations) {
      expect(rows.find(r => r.id === op.id)?.granted).toBe(resolver.allows(id, op.id, op.availability.access))
    }
  }
  expect(grantRows(book, actor).find(r => r.id === search)).toMatchObject({
    allowed: true,
    denied: true,
    granted: false,
  })
  expect(grantRows(book, actor).find(r => r.id === 'missing:old')?.granted).toBe(false)
})

describe('角色操作授权', () => {
  it('按当前角色区分授权来源，显式拒绝优先，保留未解析条目', () => {
    const rows = grantRows(book, actor)
    expect(rows.find(r => r.id === search)).toMatchObject({
      value: 'allow',
      denied: true,
      allowed: true,
      sources: ['默认允许', '组 visitors 拒绝'],
    })
    expect(rows.find(r => r.id === 'daily:sort')).toMatchObject({ value: 'deny', denied: true, sources: [] })
    expect(rows.find(r => r.id === 'missing:old')).toMatchObject({ value: 'allow', missing: true })
    expect(rows.find(r => r.id === 'status:take')).toMatchObject({ value: 'inherit', denied: false, allowed: true })
    expect(grantRows(book, 'character:b').some(r => r.id === 'missing:old')).toBe(false)
  })
  it('只更新选中角色和操作，不丢弃其他个人条目、组、默认或旧引用', () => {
    const before = structuredClone(book.operationGrants)
    const changed = setGrant(book.operationGrants, actor, search, 'deny')
    expect(changed).toEqual({
      ...before,
      characters: { ...before.characters, [actor]: { allow: ['missing:old'], deny: ['daily:sort', search] } },
    })
    expect(setGrant(changed, actor, search, 'inherit').characters?.[actor]).toEqual({
      allow: ['missing:old'],
      deny: ['daily:sort'],
    })
    expect(book.operationGrants).toEqual(before)
    expect(setGrant(setGrant({}, actor, search, 'allow'), actor, search, 'inherit')).toEqual({})
  })
})
describe('共享操作绑定', () => {
  it('跨阶段检查别名冲突，明确选择版本后才替换未解析绑定，可还原为本地选项', () => {
    const graph = newFlow('walk')
    const stage = graph.nodes[0]!
    if (stage.kind !== 'stage') throw new Error()
    const first = stage.ports[0]!
    first.operation = { id: search, version: 1, mode: 'allow' }
    const other: StagePort = { id: 'other', label: '找', condition: { kind: 'always' } }
    graph.nodes.push({ ...stage, id: 'second', ports: [other] })
    const options = bindingOptions(book.operations, graph, other)
    expect(options.map(row => [row.id, row.used])).toEqual([
      [search, true],
      ['daily:sort', false],
    ])
    expect(bindingOptions(book.operations, graph, first)[0]?.used).toBe(false)
    expect(first.operation.version).toBe(1)
    setBinding(other, options[0])
    expect(other.operation).toBeUndefined()
    setBinding(other, options[1])
    expect(other.operation).toEqual({ id: 'daily:sort', version: 1, mode: 'grant' })
    setBinding(other, undefined)
    expect(other).not.toHaveProperty('operation')
  })
  it('同版业务操作可跨阶段再次选择，同阶段的其他出口仍禁止重复', () => {
    const graph = newFlow('walk')
    const stage = graph.nodes[0]!
    if (stage.kind !== 'stage') throw new Error()
    const first = stage.ports[0]!
    first.operation = { id: search, version: 2, mode: 'bind' }
    const second: StagePort = { id: 'recheck', label: '复核', condition: { kind: 'always' } }
    const conflict: StagePort = { ...second, id: 'duplicate' }
    graph.nodes.push({ ...stage, id: 'second', ports: [second, conflict] })
    const option = bindingOptions(book.operations, graph, second)[0]!
    expect(option.used).toBe(false)
    setBinding(second, option)
    expect(second.operation).toEqual(first.operation)
    expect(bindingOptions(book.operations, graph, first)[0]!.used).toBe(false)
    expect(bindingOptions(book.operations, graph, conflict)[0]!.used).toBe(true)
  })
  it('绑定路径只约束直至下一阶段的节点，草稿中的断线和循环也能退出', () => {
    const graph = newFlow('walk')
    const stage = graph.nodes[0]!
    if (stage.kind !== 'stage') throw new Error()
    stage.ports[0]!.operation = { id: search, version: 2, mode: 'bind' }
    graph.nodes.push(
      { kind: 'effect', id: 'step', title: '记下', description: '' },
      {
        kind: 'stage',
        id: 'second',
        title: '复核',
        description: '',
        ports: [{ id: 'confirm', label: '确认', condition: { kind: 'always' } }],
      },
    )
    graph.edges[0]!.toNode = 'step'
    graph.edges.push({ id: 'later', fromNode: 'second', fromPort: 'confirm', toNode: 'finish' })
    const step = { id: 'step-edge', fromNode: 'step', fromPort: 'next', toNode: 'second' }
    expect([...boundContinuations(graph)]).toEqual([['step', 'continue']])
    graph.edges.push(step)
    expect([...boundContinuations(graph)]).toEqual([['step', 'continue']])
    step.toNode = 'step'
    expect([...boundContinuations(graph)]).toEqual([['step', 'continue']])
    step.toNode = 'finish'
    expect(boundContinuations(graph).get('finish')).toBe('continue')
  })
  it('切换日常交互工具提示保留可选文案，并能恢复旧格式省略字段', () => {
    const action: InteractionsDraft['interactions'][number] = {
      id: search,
      label: '搜查',
      targetKind: 'self',
      allowNpc: false,
      responders: 'scene',
      when: { kind: 'always' },
      effects: [],
    }
    const original = structuredClone(action)
    setAvailability(action, 'activity:assigned')
    setTool(action, 'native')
    setToolText(action, 'name', 'search_here')
    setToolText(action, 'description', '查找线索')
    setTool(action, 'auto')
    expect(action).toMatchObject({
      availability: { scope: 'activity', access: 'assigned' },
      tool: { presentation: 'auto', name: 'search_here', description: '查找线索' },
    })
    setToolText(action, 'description', '')
    expect(action.tool).not.toHaveProperty('description')
    setTool(action, '')
    setAvailability(action, '')
    expect(action).toEqual(original)
  })
  it('工具说明区分协议、活动或冻结候选、操作 ID 和模型工具名，并只提示草稿内已知冲突', () => {
    expect(model.toolGuidance.auto).toContain('native_multi')
    expect(model.toolGuidance.auto).toContain('legacy_single 和 batch_single')
    expect(model.toolGuidance.auto).toContain('活动或冻结窗口')
    expect(model.toolGuidance.interaction).toContain('不投影独立具名工具')
    expect(model.toolGuidance.native).toContain('操作 ID 派生（冒号替换为下划线）')
    expect(model.defaultToolGuidance).toContain('运行时默认策略')
    expect(toolGuidance.operationToolName(search, { presentation: 'native' })).toBe('daily_search')
    expect(toolGuidance.operationToolName(search, { presentation: 'auto' })).toBeUndefined()
    expect(toolGuidance.operationToolName(search, { presentation: 'interaction', name: 'search_room' })).toBeUndefined()

    const named: InteractionsDraft['interactions'][number] = {
      id: search,
      label: '搜查',
      targetKind: 'self',
      allowNpc: false,
      responders: 'scene',
      when: { kind: 'always' },
      effects: [],
      tool: { presentation: 'native', name: 'search_room' },
    }
    const other = { ...structuredClone(named), id: 'daily:inspect' }
    expect(hasToolNameConflict([named, other], named)).toBe(true)
    expect(hasToolNameConflict([named, { ...other, tool: { ...other.tool!, name: 'inspect_room' } }], named)).toBe(
      false,
    )
    expect(hasToolNameConflict([named, { ...other, id: named.id }], named)).toBe(false)
    expect(toolGuidance.operationToolGuidanceReport([named, other]).operations[0]).toMatchObject({
      id: search,
      modelToolName: 'search_room',
      conflictsWith: [{ id: 'daily:inspect' }],
    })
    expect(toolGuidance.operationToolGuidanceReport([named, other]).conflictGuidance).toContain('本轮查询')
  })
})

it('按操作选择执行者与按角色查看授权使用同一套声明、组拒绝与未解析保护', () => {
  const before = structuredClone(book)
  for (const op of book.operations) {
    const rows = model.granteeRows(book, op.id)
    expect(rows.map(item => item.actor)).toEqual(book.characters)
    for (const item of rows) expect(item.row).toEqual(grantRows(book, item.actor.id).find(r => r.id === op.id))
  }
  const other = book.characters[1]!
  const next = {
    ...book,
    operationGrants: setGrant(setGrant(book.operationGrants, actor, search, 'allow'), other.id, search, 'deny'),
  }
  const rows = model.granteeRows(next, search)
  expect(rows[0]?.row).toMatchObject({
    value: 'allow',
    denied: true,
    granted: false,
    sources: ['默认允许', '组 visitors 拒绝'],
  })
  expect(rows[1]?.row).toMatchObject({ value: 'deny', denied: true, granted: false })
  expect(model.granteeRows(book, 'missing:old')).toEqual([])
  expect(book).toEqual(before)
})
