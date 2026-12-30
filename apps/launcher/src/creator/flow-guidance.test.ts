import { it, expect } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import { newFlow, addPort, connect, routeOutput, type FlowNode } from './activity-flow-model.ts'
import { provideOperations } from './operation-catalogue.ts'
import type { ChoiceCondition } from '@perspectra/world-pack/editor-fields'
import ConditionBuilder from './ConditionBuilder.vue'
import FlowInspector from './FlowInspector.vue'
const project: EditorProject = {
  packId: 'pack:coast' as EditorProject['packId'],
  playerId: undefined,
  graphs: [],
  characters: [],
  partyCharacters: [],
  items: [],
  scenes: [],
  locations: Array.from({ length: 6 }, (_, i) => ({ id: 'harbor' + i, name: '港区' + i })),
  scripts: [],
  plugins: [],
  adjudications: [],
  rules: { variables: [], events: [], pacing: [] },
}
function opening() {
  const graph = newFlow('coast')
  const stage = graph.nodes[0]!
  if (stage.kind !== 'stage') throw Error()
  stage.freeTalk = false
  const next: typeof stage = { id: 'next', kind: 'stage', title: '第二天', description: '', ports: [] }
  graph.nodes.push(next)
  addPort(graph, next)
  return { graph, stage, next }
}
async function render(graph: ReturnType<typeof newFlow>, node: FlowNode, source = project) {
  const before = structuredClone(graph)
  const html = await renderToString(
    createSSRApp({
      setup() {
        provideOperations(() => false)
        return () => h(FlowInspector, { graph, project: source, node, others: [], edge: undefined })
      },
    }),
  )
  expect(graph).toEqual(before)
  return html
}
it('在输入处说明关闭发言的原因，显示本阶段与全局选项数、可组合条件和当前出口', async () => {
  const { stage, graph } = opening()
  const html = await render(graph, stage)
  expect(html).toContain('本阶段已关闭自由发言')
  expect(html).toContain('开启本阶段自由发言')
  expect(html).toContain('本阶段 1 项')
  expect(html).toContain('全活动 2/16')
  expect(html).toContain('选项条件')
  expect(html).toContain('添加条件')
  expect(html).toContain('满足任一项')
  expect(html).toContain('筛选条件')
  expect(html).toContain('位于港区5')
  expect(html).toContain('不在港区5')
  expect(html).toContain('出口与连线')
  expect(html).toContain('继续的去向')
})
it('带有操作绑定时保留不兼容的旧发言，清楚提示清除原因，不承诺单独启用自由发言就能生效', async () => {
  const { stage, graph } = opening()
  stage.ports[0]!.speech = '尚未保存的文字'
  stage.ports[0]!.operation = { id: 'demo:inspect', version: 1, mode: 'bind' }
  const html = await render(graph, stage)
  expect(html).toContain('尚未保存的文字')
  expect(html).toContain('已绑定操作')
  expect(html).not.toContain('开启本阶段自由发言')
})
it('下拉重连与拖动操作更新同一条边，目标失效不覆盖草稿，断开只移除指定输出', () => {
  const { graph, stage, next } = opening()
  const id = graph.edges[0]!.id
  const port = stage.ports[0]!.id
  connect(graph, next.id, next.ports[0]!.id, 'finish')
  const other = { ...graph.edges[1]! }
  routeOutput(graph, stage.id, port, next.id)
  expect(graph.edges[0]).toMatchObject({ id, toNode: next.id })
  connect(graph, stage.id, port, 'finish')
  routeOutput(graph, stage.id, port, 'missing')
  expect(graph.edges[0]).toMatchObject({ id, toNode: 'finish' })
  expect(graph.edges).toHaveLength(2)
  routeOutput(graph, stage.id, port, '')
  expect(graph.edges).toEqual([other])
})

it('按前序阶段提示提交节点的发言限制，保留已有发言；自动步只能改文字或改连线', async () => {
  const { stage, graph, next } = opening()
  const result: FlowNode = { kind: 'effect', title: '告知', id: 'note', description: '', speech: '今天送达。' }
  graph.nodes.push(result)
  connect(graph, stage.id, stage.ports[0]!.id, result.id)
  connect(graph, result.id, 'next', next.id)
  const html = await render(graph, result)
  expect(html).toContain('开启「开场」自由发言')
  expect(html).toContain('添加赋值')
  expect(html.indexOf('添加赋值')).toBeLessThan(html.indexOf('开启「开场」自由发言'))
  expect(html).toContain('今天送达。')
  expect(html).toContain('清空')
  expect(await render(graph, stage)).toContain('告知')
  stage.freeTalk = true
  expect(await render(graph, result)).not.toContain('清空')
  graph.nodes.push({ kind: 'auto', id: 'go', title: '清晨', description: '' })
  connect(graph, 'go', 'next', result.id)
  const continued = await render(graph, result)
  expect(continued).toContain('自动步')
  expect(continued).toContain('清晨')
  expect(continued).not.toContain('开启「')
})

it('组合条件只追加明确选中的候选，空值或失效选择不会暗中加入独处限制', async () => {
  const location = { kind: 'location' as const, ref: 'harbor0' }
  const updates: ChoiceCondition[] = []
  const app = createSSRApp(ConditionBuilder, {
    project,
    variables: [{ key: 'ready', kind: 'world', label: '已检票', type: 'boolean', initial: false }],
    context: 'autoStart',
    modelValue: location,
    'onUpdate:modelValue': (value: ChoiceCondition) => updates.push(value),
  })
  app.mixin({
    serverPrefetch() {
      if (this.$parent) return
      const state = Reflect.get(this.$, 'setupState')
      for (const v of ['', 'always', 'world/missing', 'world/ready']) state.add(v)
    },
  })
  const html = await renderToString(app)
  expect(updates).toEqual([{ kind: 'all', conditions: [location, { kind: 'world', ref: 'ready', value: false }] }])
  expect(html).toContain('选择要添加的条件')
})

it('仅在作者选择后添加赋值，连到绑定操作时在原值旁解释冲突，保留可恢复的草稿', async () => {
  const { stage, graph } = opening()
  graph.variables = [{ key: 'count', label: '检票数', scope: 'shared', type: 'number', initial: 0 }]
  const result: FlowNode = {
    id: 'count-entry',
    title: '检票',
    kind: 'effect',
    description: '',
    effects: [{ kind: 'world', ref: 'ready', value: true }],
  }
  graph.nodes.push(result)
  const source = structuredClone(project)
  source.rules.variables.push({
    key: 'ready',
    label: '已检票',
    type: 'boolean',
    initial: false,
    editable: true,
    readable: true,
    writable: true,
  })
  const before = await render(graph, result, source)
  expect(before).toContain('选择要写入的变量')
  expect(before).toContain('本活动 · 检票数')
  stage.ports[0]!.operation = { id: 'daily:look', version: 1, mode: 'bind' }
  connect(graph, stage.id, stage.ports[0]!.id, result.id)
  const bound = await render(graph, result, source)
  expect(bound).toContain('绑定操作只能追加本活动变量')
  expect(bound).toContain('返回选项「继续」')
  expect(bound).toContain('daily:look@1')
  expect(bound).toContain('绑定并追加结算')
  const ruling: FlowNode = {
    kind: 'ruling',
    id: 'cost',
    title: '扣费',
    ruling: { kind: 'cost', amount: 1, target: { kind: 'local', ref: 'count' }, rejectReason: '余额不足。' },
  }
  graph.nodes.push(ruling)
  connect(graph, result.id, 'next', ruling.id)
  expect(await render(graph, ruling, source)).toContain('返回选项「继续」')
  expect(bound).toContain('ready')
  expect(bound).toContain('本活动 · 检票数')
})
it('更换结果变量保留兼容的数值，枚举不兼容时才采用目标初值', async () => {
  const { graph } = opening()
  graph.variables = [
    { key: 'a', scope: 'shared', label: '甲', type: 'boolean', initial: false },
    { key: 'b', scope: 'shared', label: '乙', type: 'boolean', initial: false },
    { key: 'c', scope: 'shared', label: '进度', type: 'string', options: ['起点', '终点'], initial: '起点' },
    { key: 'd', scope: 'shared', label: '归属', type: 'string', options: ['甲', '乙'], initial: '乙' },
  ]
  const node: FlowNode = {
    id: 'result',
    title: '换目标',
    kind: 'effect',
    description: '',
    effects: [{ kind: 'local', ref: 'a', value: true }],
  }
  graph.nodes.push(node)
  const app = createSSRApp({
    setup() {
      provideOperations(() => false)
      return () => h(FlowInspector, { graph, project, node, others: [], edge: undefined })
    },
  })
  const seen: unknown[] = []
  app.mixin({
    serverPrefetch() {
      if (this.$.type !== FlowInspector) return
      const state = Reflect.get(this.$, 'setupState')
      for (const i of [1, 2, 3]) {
        state.assign(node, 0, i)
        seen.push(structuredClone(node.effects![0]))
      }
    },
  })
  await renderToString(app)
  expect(seen).toEqual([
    { kind: 'local', ref: 'b', value: true },
    { kind: 'local', ref: 'c', value: '起点' },
    { kind: 'local', ref: 'd', value: '乙' },
  ])
})
