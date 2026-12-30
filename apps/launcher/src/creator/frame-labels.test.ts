import { it, expect } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { RunDelivery, RunEntry, RunEvent, RunPrepared, RunResolution } from '@perspectra/sdk/debug'
import { provideFrameEdits } from './frame-edit-state.ts'
import type { TestBook } from './scenario-model.ts'
import { treeName, treeCheck, checkSummary, stateName } from './frame-model.ts'
import FrameKnowledge from './FrameKnowledge.vue'
import FramePlayer from './FramePlayer.vue'
import FrameReply from './FrameReply.vue'
import { activityVerdictLabel, treeTargetLabel, decisionCandidateLabel, observedBy } from './frame-labels.ts'
const step = { branch: 'main', stepId: 'signal' }
it('按决策时的真实候选区分移动与普通、活动操作，同名也不能表示当前位置或已执行', () => {
  const site = { label: '旧渡口', selector: { move: 'pier' } }
  const world = { label: '旧渡口', selector: { interact: 'open', select: { version: 1 } } }
  const bound = {
    label: '旧渡口',
    selector: { interact: 'open', select: { version: 1, activity: { key: 'boat', phase: 'board', port: 'go' } } },
  }
  const local = { label: '旧渡口', selector: { activity: 'boat', operation: 'go' } }
  expect([site, world, bound, local].map(decisionCandidateLabel)).toEqual([
    '移动 · 旧渡口',
    '世界 · 旧渡口',
    '活动 · 旧渡口',
    '活动 · 旧渡口',
  ])
})
const catalog = {
  characters: [{ id: 'w', name: '钟表匠' }],
  locations: [
    { id: 'tower', name: '钟楼' },
    { id: 'double', name: '上锁的房间' },
  ],
  interactionParameters: [
    { id: 'ring', label: '敲钟' },
    { id: 'double', label: '与地点标识冲突' },
  ],
  activities: [
    { key: 'other', title: '另一班次', parameters: [{ id: 'continue', label: '不用的按钮' }] },
    { key: 'fog', title: '大雾中的钟声', parameters: [{ id: 'continue', label: '敲三下' }] },
  ],
  toolLabels: [
    { key: 'custom', title: '核对旧时刻表' },
    { key: 'sealed', title: '未获授权的工具' },
  ],
} as unknown as TestBook['candidates']
it('快捷按钮仅来自本次请求或封装成员，未知工具也可编辑', async () => {
  const tool = (name: string) => ({
    name,
    description: '公开说明 ' + name,
    proposal: 'query' as const,
    parameters: { type: 'object' },
  })
  const render = (envelope: boolean) => {
    const offered = [tool('custom'), tool('new_tool')]
    const request = {
      step,
      at: { actorId: 'w', window: 1, activation: 1, attempt: 1 },
      candidates: [],
      singleDecision: envelope,
      asOfWorldSeq: 4,
      context: { availability: 'captured' as const, value: [] },
      schemaDigest: 'sha256:' + 'a'.repeat(64),
      ...(envelope
        ? {
            protocol: 'batch_single' as const,
            tools: [{ ...tool('submit_actions'), proposal: 'envelope' as const }],
            members: offered,
          }
        : { protocol: 'native_multi' as const, tools: offered }),
    } satisfies RunPrepared
    return renderToString(
      createSSRApp({
        setup() {
          provideFrameEdits()
          return () => h(FrameReply, { request, c: catalog })
        },
      }),
    )
  }
  for (const active of [true, false]) {
    const html = await render(active)
    expect(html).toMatch(/<button [^>]*title="公开说明 custom"[^>]*>核对旧时刻表<\/button>/u)
    expect(html).toMatch(/<button [^>]*title="公开说明 new_tool"[^>]*>new_tool<\/button>/u)
    expect(html).not.toMatch(/未获授权的工具|>submit_actions<\/button>/u)
  }
})
it('玩家本步的活动按钮只取自本次候选，保留绑定动作与局部选项的实际顺序', async () => {
  const menu = { argumentSchema: { type: 'object' }, actualTool: 'choose' }
  const html = await renderToString(
    createSSRApp({
      setup() {
        provideFrameEdits()
        return () =>
          h(FramePlayer, {
            c: catalog,
            count: 0,
            canWait: false,
            candidates: [
              { ...menu, label: '向前', selector: { move: 'hall' } },
              { ...menu, label: '复位', selector: { interact: 'reset', select: { version: 1 } } },
              {
                ...menu,
                label: '敲铃',
                selector: {
                  interact: 'ring',
                  select: { version: 1, activity: { key: 'fog', phase: 'p1', port: 'b' } },
                },
              },
              { ...menu, label: '离开', selector: { activity: 'fog', operation: 'leave' } },
            ],
          })
      },
    }),
  )
  const actions = html.match(/aria-label="本步活动操作"([\s\S]+?)<\/div>/)?.[1] ?? ''
  expect(actions).toMatch(/活动 · p1 \/ 敲铃[\s\S]+活动 \/ 离开/)
  expect(actions).not.toMatch(/向前|复位|aria-pressed="true"/)
  expect(html).not.toContain('静观并推进一回合')
})
it('行为树显示唯一的地点或操作名，守卫原因与歧义标识不猜测', () => {
  const tree = {
    kind: 'tree',
    index: 7,
    step,
    branch: 0,
    characterId: 'w',
    outcome: 'accepted',
    reason: 'tower',
  } satisfies RunEntry
  expect(treeTargetLabel(catalog, tree)).toBe('移动到钟楼')
  expect(treeTargetLabel(catalog, { ...tree, outcome: 'rejected', reason: 'ring' })).toBe('敲钟')
  expect(treeTargetLabel(catalog, { ...tree, outcome: 'skip' })).toBeUndefined()
  expect(treeTargetLabel(catalog, { ...tree, reason: 'double' })).toBeUndefined()
})
it('即使不同活动使用相同操作键也只标注同一次实际结算，证据不足保留原始标识', () => {
  const result = {
    step,
    actorId: 'w',
    operation: 'activity:continue',
    version: 1,
    status: 'accepted',
    frame: 3,
    eventSeq: 19,
  } satisfies RunResolution
  const event = (seq: number, eventType: string, value: object) =>
    ({ seq, eventType, eventHash: 'hash', detail: { availability: 'captured', value } }) as RunEvent
  const start = event(17, 'activity.updated', {
    actorId: 'w',
    actionId: 'call',
    activityKey: 'fog',
    operation: 'continue',
  })
  const another = event(16, 'activity.updated', {
    actorId: 'w',
    actionId: 'else',
    activityKey: 'other',
    operation: 'continue',
  })
  const settled = {
    ...event(19, 'action.resolved', { actorId: 'w', actionId: 'call' }),
    actorId: 'w',
    operation: 'activity:continue',
  }
  expect(activityVerdictLabel(catalog, result, [another, start, settled])).toBe('大雾中的钟声 / 敲三下')
  for (const evidence of [
    [another, settled],
    [start],
    [start, start, settled],
    [start, { ...settled, actorId: 'other' }],
    [start, { ...settled, seq: 18 }],
    [start, { ...settled, detail: { availability: 'redacted', reason: '不可读' } as const }],
  ]) {
    expect(activityVerdictLabel(catalog, result, evidence)).toBeUndefined()
  }
})
it('观察标签取自本次已记录的实际接收者，不从操作者、角色台词或受限内容推断', () => {
  const event = {
    seq: 14,
    eventType: 'observation.upsert',
    actorId: 'speaker',
    eventHash: 'hash',
    detail: {
      availability: 'captured',
      value: { id: 'o', value: { observerId: 'w', content: { observerId: 'other' } } },
    },
  } satisfies RunEvent
  expect(observedBy(catalog, event)).toBe('钟表匠')
  expect(
    observedBy(
      {
        ...catalog,
        characters: [...catalog.characters, { id: 'w2' as (typeof catalog.characters)[number]['id'], name: '钟表匠' }],
      },
      event,
    ),
  ).toBe('钟表匠 · w')
  expect(observedBy(catalog, { ...event, eventType: 'action.resolved' })).toBeUndefined()
  expect(observedBy(catalog, { ...event, detail: { availability: 'redacted', reason: '不可读' } })).toBeUndefined()
  for (const value of [
    { observerId: 'w' },
    { value: { observerId: 4 } },
    { value: { observerId: 'ghost' } },
    { value: { content: { observerId: 'w' } } },
  ]) {
    expect(observedBy(catalog, { ...event, detail: { availability: 'captured', value } } as RunEvent)).toBeUndefined()
  }
})
it('只汇总本条路径同一步同角色的分支结果，界面从 1 数起，失败能定位实际选择', () => {
  const entry = {
    index: 10,
    kind: 'tree',
    characterId: 'w',
    branch: 1,
    outcome: 'accepted',
    step,
    reason: 'ring',
  } as const
  const rows: RunEntry[] = [
    entry,
    { ...entry, index: 11 },
    { ...entry, characterId: 'other' },
    { ...entry, branch: 0 },
    { ...entry, outcome: 'rejected' },
    { ...entry, step: { ...step, branch: 'fork' } },
    { ...entry, step: { ...step, stepId: 'later' } },
  ]
  const check = treeCheck(entry, rows)
  expect(check).toEqual({ kind: 'tree', actorId: 'w', branch: 1, outcome: 'accepted', count: 2 })
  expect(treeName(1, 'accepted')).toBe('分支 2 · 已接受')
  const summary = checkSummary(catalog, {
    kind: 'tree',
    step,
    pointer: '/steps/0/expect/evidence/0',
    status: 'failed',
    assertionIndex: 0,
    expected: { availability: 'captured', value: check },
    actual: {
      availability: 'captured',
      value: {
        count: 0,
        observed: [
          { branch: 0, outcome: 'skip' },
          { branch: 1, outcome: 'rejected' },
        ],
      },
    },
    evidenceEntries: [3, 7],
  })
  expect(summary).toContain('钟表匠')
  expect(summary).toContain('分支 2 · 已接受')
  expect(summary).toContain('分支 2 · 被拒绝')
  expect(summary).toContain('预期 2 次，实际 0 次')
  expect(treeName(2, 'abstain')).toContain('后备策略')
})
it('在知识核对处只列本步同一缺席角色的行为树记录，零请求不会算成负向通过', async () => {
  const row = {
    step,
    kind: 'tree',
    characterId: 'w',
    outcome: 'accepted',
    index: 3,
    branch: 1,
    reason: 'tower',
  } as const
  const view = (include: boolean) =>
    renderToString(
      createSSRApp({
        render: () =>
          h(FrameKnowledge, {
            c: { ...catalog, knowledge: [{ documentId: 'doc', title: '齿轮去向' }] } as TestBook['candidates'],
            step,
            decisions: [],
            deliveries: [],
            allowMark: true,
            entries: [
              { ...row, characterId: 'ghost', branch: 4 },
              { ...row, step: { ...step, branch: 'other' }, branch: 5 },
              ...(include ? [row] : []),
            ],
          }),
      }),
    )
  const html = await view(true)
  expect(html).toContain('钟表匠 · 行为树 · 分支 2 · 已接受')
  expect(html).toContain('查看选择依据')
  expect(html).not.toContain('分支 5')
  expect(html).not.toContain('分支 6')
  expect(html).toContain('0 次普通请求')
  expect(html).not.toContain('未投递')
  expect(html).toMatch(/<button[^>]* disabled[^>]*>加入本步投递断言/)
  const absent = await view(false)
  expect(absent).not.toContain('查看选择依据')
  expect(absent).toContain('角色自主机会')
  expect(absent).toContain('不能判断')
})
it('仅从同一步的实际玩家投影与公开发言观察解释收件，不推断知识投递', async () => {
  const sample = { step, asOfWorldSeq: 34 }
  const projection = (people: { id: string; name: string }[]) => ({
    ...sample,
    source: 'player-ui' as const,
    actorId: 'p',
    evidence: { availability: 'captured' as const, value: { scene: { locationName: '钟楼', recipients: people } } },
  })
  const speech = (actorId: string, scope = 'scene_public', speaker = 'p') => ({
    ...sample,
    source: 'observation' as const,
    actorId,
    evidence: {
      availability: 'captured' as const,
      value: {
        actionType: 'speak',
        actorId: speaker,
        status: 'accepted',
        speech: { scope, characterId: speaker, text: '不在汇总里展示的台词' },
      },
    },
  })
  const other = { ...step, branch: 'other' }
  const paint = (deliveries: RunDelivery[]) =>
    renderToString(
      createSSRApp({
        render: () =>
          h(FrameKnowledge, {
            c: {
              ...catalog,
              playerId: 'p',
              characters: [...catalog.characters, { id: 'p', name: '守夜人' }],
              knowledge: [{ documentId: 'doc', title: '齿轮去向' }],
            } as TestBook['candidates'],
            step,
            decisions: [],
            allowMark: true,
            entries: [],
            deliveries,
          }),
      }),
    )
  const rows: RunDelivery[] = [
    { ...projection([{ id: 'ghost', name: '旧房客' }]), step: other },
    { ...speech('ghost'), step: other },
    speech('secret', 'private'),
    speech('other', 'scene_public', 'w'),
    { ...speech('hidden'), evidence: { availability: 'redacted', reason: '不可用' } },
    { ...projection([{ id: 'foreign', name: '别人的候选' }]), actorId: 'w' },
  ]
  const isolated = await paint([...rows, projection([]), speech('p')])
  expect(isolated).toContain('钟楼')
  expect(isolated).toContain('没有可选对话对象')
  expect(isolated).toContain('公开发言观察记录')
  expect(isolated).toContain('守夜人')
  expect(isolated).toContain('启用到达场景')
  for (const privateValue of [
    '旧房客',
    '别人的候选',
    'secret',
    'other',
    'hidden',
    'ghost',
    '不在汇总里展示的台词',
    '未投递',
  ])
    expect(isolated).not.toContain(privateValue)
  const normal = await paint([projection([{ id: 'w', name: '钟表匠' }]), speech('p'), speech('w')])
  expect(normal).toContain('公开发言观察记录 · 守夜人、钟表匠')
  expect(normal).toContain('可选对话对象 · 钟表匠')
  expect(normal).not.toContain('启用到达场景')
  const missing = await paint([
    ...rows,
    projection([]),
    { ...projection([]), evidence: { availability: 'truncated', reason: '超过限制' } },
  ])
  expect(missing).not.toContain('公开发言观察记录')
  expect(missing).not.toContain('没有可选对话对象')
})
it('活动状态按活动键、范围及持有人匹配保存的名称，保留确切的结构键并拒绝相近项目', () => {
  const variables = [
    { key: 'other', variables: [{ scope: 'shared', key: 'local-1', label: '别处的分数' }] },
    {
      key: 'fog',
      variables: [
        { scope: 'shared', key: 'local-1', label: '回声拍数' },
        { scope: 'private', key: 'seal', label: '个人印记' },
      ],
    },
  ] as const
  const ref = { scope: 'activity', key: 'local-1', area: 'shared', activity: 'fog', openedAt: 'arrive' } as const
  const before = structuredClone(ref)
  const name = stateName(catalog, ref, variables)
  expect(name).toContain('回声拍数')
  expect(name).toContain('大雾中的钟声')
  expect(name).toContain('local-1')
  expect(name).not.toContain('别处')
  expect(stateName(catalog, { ...ref, area: 'internal' }, variables)).not.toContain('回声拍数')
  const privateName = stateName(catalog, { ...ref, area: 'private', holderId: 'w', key: 'seal' }, variables)
  expect(privateName).toContain('钟表匠')
  expect(privateName).toContain('个人印记')
  expect(stateName(catalog, ref)).toContain('local-1')
  expect(stateName(catalog, { ...ref, activity: 'missing' }, variables)).toBe('missing · 共享 / local-1')
  expect(stateName(catalog, { ...ref, activity: 'unknown', area: 'private', holderId: 'w' }, variables)).toContain(
    '钟表匠',
  )
  expect(ref).toEqual(before)
})
