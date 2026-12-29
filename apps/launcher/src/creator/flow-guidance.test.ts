import { it, expect } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import { newFlow, addPort, connect, routeOutput, type FlowNode } from './activity-flow-model.ts'
import { provideOperations } from './operation-catalogue.ts'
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
async function render(graph: ReturnType<typeof newFlow>, node: FlowNode) {
  const before = structuredClone(graph)
  const html = await renderToString(
    createSSRApp({
      setup() {
        provideOperations(() => false)
        return () => h(FlowInspector, { graph, project, node, others: [], edge: undefined })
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
