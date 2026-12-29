import { afterEach, expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import { useCapabilityDirectory } from './capability-directory.ts'
import { newFlow } from './activity-flow-model.ts'
import FlowInspector from './FlowInspector.vue'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('首访检索定位已有活动的自动开始字段，不新增声明或向无次数限制的声明提供入口', async () => {
  const activity = {
    kind: 'authoring',
    key: 'activity',
    title: '活动画布',
    id: 'authoring/activity',
    source: { kind: 'engine', id: 'perspectra', version: '1' },
    route: 'activity',
    fields: ['autoStart.condition', 'autoStart.once'],
    dependencies: [],
  }
  const page = useCapabilityDirectory('porch')
  const book = (fields: string[]) => Response.json({ packId: 'porch', entries: [{ ...activity, fields }] })
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(book(activity.fields))
      .mockResolvedValueOnce(book(['autoStart.condition'])),
  )
  await page.reload()
  expect(page.matches.value).toEqual([activity])
  expect(page.destinationField.value).toBeUndefined()
  page.query.value = '活动'
  expect(page.destinationField.value).toBeUndefined()
  for (const query of ['访', '首访', '首次到访', '首次到达', '进入', '首次进入', '只一次', '只触发一次']) {
    page.query.value = query
    expect(page.matches.value, query).toEqual([activity])
    expect(page.destination.value).toBe('activity')
    expect(page.destinationField.value).toBe('autoStart')
    expect(page.destinationId.value).toBeUndefined()
  }
  page.query.value = '首访'
  await page.reload()
  expect(page.matches.value).toEqual([])
  expect(page.destinationField.value).toBeUndefined()
})

it('在启用前说明判定时间、玩家地点和活动次数的范围，查看提示不改活动', async () => {
  const graph = newFlow('porch')
  const project: EditorProject = {
    packId: 'pack:porch' as EditorProject['packId'],
    playerId: undefined,
    graphs: [],
    characters: [],
    partyCharacters: [],
    items: [],
    scenes: [],
    locations: [{ id: 'porch', name: '门廊' }],
    scripts: [],
    plugins: [],
    adjudications: [],
    rules: { variables: [], events: [], pacing: [] },
  }
  const before = structuredClone(graph)
  const html = await renderToString(
    createSSRApp(FlowInspector, { graph, project, others: [], node: undefined, edge: undefined }),
  )
  const start = html.slice(html.indexOf('data-start'), html.indexOf('data-eligibility'))
  for (const hint of ['首访', '玩家', '位于', '回合', '复访', '每个地点', '独立启动资格']) expect(start).toContain(hint)
  expect(html).toContain('不能读取世界变量')
  expect(html).toContain('查看自动开始条件')
  expect(graph).toEqual(before)
})
