import { expect, it } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { CaseState, RunEntry, RunTrace, RunReport } from '@perspectra/sdk/debug'
import type { TestBook } from './scenario-model.ts'
import { objectAncestorHistory } from './frame-model.ts'
import FrameTimeline from './FrameTimeline.vue'

const main = { branch: 'main', stepId: 'pass' }
const side = { branch: 'low-tide', stepId: 'pass' }
const c = {
  characters: [{ id: 'mei', name: '梅' }],
  activities: [],
  knowledge: [],
  statuses: [{ key: 'lock', label: '门闩' }],
  interactionParameters: [{ id: 'open', label: '拨开门闩' }],
} as unknown as TestBook['candidates']
const capture = (value: unknown) => ({ availability: 'captured', value })
const at = { actorId: 'mei', activation: 1, window: 1, attempt: 1, purpose: 'action' }
const frame = {
  frame: 1,
  step: side,
  events: [],
  changes: [{ ref: { scope: 'world', key: 'lock' }, before: capture(0), after: capture(1) }],
}
const ref = { scope: 'world', key: 'lock' }
const check = {
  kind: 'state',
  status: 'failed',
  pointer: '/lock',
  step: side,
  evidenceEntries: [5],
  assertionIndex: 0,
  expected: capture({ ref, equals: 0 }),
  actual: capture(1),
}
const entries = [
  { index: 1, kind: 'round', step: main, edge: 'begin', headSeq: 0 },
  { index: 2, kind: 'round', step: main, edge: 'drained', headSeq: 0 },
  { index: 3, kind: 'round', step: side, edge: 'begin', headSeq: 0 },
  { index: 4, kind: 'decision', step: side, edge: 'before', at },
  { index: 5, kind: 'commit', frame: 1 },
  { index: 6, kind: 'decision', step: side, edge: 'after', at },
  { index: 7, kind: 'round', step: side, edge: 'drained', headSeq: 1 },
] as unknown as RunEntry[]

const run = (list = entries) =>
  ({
    runId: 'r1',
    route: side.branch,
    entries: list,
    frames: [frame],
    decisions: [
      {
        prepared: { step: side, at },
        calls: [{ index: 1, name: 'open', returnedOrder: 1, status: 'accepted', frames: [1] }],
      },
    ],
    deliveries: [],
    diagnostics: [],
    resolutions: [{ frame: 1, step: side, actorId: 'mei', operation: 'open', status: 'accepted' }],
  }) as unknown as RunTrace
const report = (id = 'r1') =>
  ({
    runId: id,
    diagnostics: [],
    routes: [
      { route: 'main', status: 'failed', checks: [check] },
      { route: side.branch, status: 'failed', checks: [check, { ...check, step: main }] },
    ],
  }) as unknown as RunReport
function render(trace = run(), role = 'test-author', result = report(), candidates = c) {
  return renderToString(
    createSSRApp(FrameTimeline, {
      trace,
      c: candidates,
      report: result,
      evaluation: undefined,
      allowMark: false,
      role,
      deliveries: [],
    }),
  )
}
function card(html: string, i: number) {
  const body = html.match(new RegExp('<button[^>]*data-entry="' + i + '"[^>]*>[\\s\\S]*?</button>', 'u'))?.[0]
  expect(body, 'missing entry ' + i).toBeDefined()
  return body!
}
it('retains chronology, distinguishes decisions from commits and scopes assertions to this path and step', async () => {
  const html = await render()
  expect(html).toContain('aria-label="世界帧历史"')
  expect([...html.matchAll(/data-entry="(\d+)"/g)].map(m => Number(m[1]))).toEqual([1, 2, 3, 4, 5, 6, 7])
  expect(html).toContain('data-turn-branch="main"')
  expect(html).toContain('data-turn-branch="low-tide"')
  expect(card(html, 4)).not.toMatch(/data-frame=|已接受|回填|调用|失败/)
  expect(card(html, 5)).toMatch(/data-checks="1"/)
  for (const value of ['梅', '拨开门闩', '门闩', '0 → 1', '已接受', '失败']) expect(card(html, 5)).toContain(value)
  expect(card(html, 6)).toContain('1 次调用')
  expect(card(html, 7)).toContain('aria-current="step"')
  expect(card(await render(run(), 'test-author', report('r0')), 5)).not.toMatch(/失败|data-checks="1"/)
})
it('never mounts author history in a character inbox', async () => {
  const html = await render(run(), 'mei')
  expect(html).toContain('梅')
  expect(html).not.toMatch(/世界帧历史|data-entry|data-checks|失败|门闩|low-tide/)
})
it('renders a bounded final page without fabricating extra frames for draws or clock entries', async () => {
  const list = Array.from({ length: 1049 }, (_, i) => ({
    index: i + 1,
    kind: 'clock' as const,
    step: main,
    virtualMs: i,
  }))
  const html = await render(run(list))
  const rows = Array.from(html.matchAll(/data-entry="(\d+)"/g), m => Number(m[1]))
  expect(rows.length).toBeGreaterThan(0)
  expect(rows.length).toBeLessThanOrEqual(64)
  expect(rows.at(-1)).toBe(1049)
  expect(card(html, 1049)).not.toContain('data-frame=')
  expect(html).toContain('aria-label="较早一页"')
})

it('renders actual entity ancestor changes and every descendant affected by a container move', async () => {
  const candidates = {
    ...c,
    locations: [{ id: 'room', name: '房间' }],
    items: [
      { id: 'box', name: '木盒' },
      { id: 'pouch', name: '布袋' },
      { id: 'key', name: '铜钥匙' },
    ],
  } as unknown as TestBook['candidates']
  const trace = run([{ index: 1, kind: 'commit', frame: 2 } as RunEntry])
  trace.frames = [
    {
      ...frame,
      frame: 1,
      events: [
        {
          seq: 1,
          eventType: 'entity.created',
          detail: capture({ entityId: 'box', parent: { kind: 'location', id: 'room' } }),
        },
        {
          seq: 2,
          eventType: 'entity.created',
          detail: capture({ entityId: 'pouch', parent: { kind: 'entity', id: 'box' } }),
        },
        {
          seq: 3,
          eventType: 'entity.created',
          detail: capture({ entityId: 'key', parent: { kind: 'entity', id: 'pouch' } }),
        },
      ],
    },
    {
      ...frame,
      frame: 2,
      events: [
        {
          seq: 4,
          eventType: 'entity.reparented',
          detail: capture({
            entityId: 'box',
            fromParent: { kind: 'location', id: 'room' },
            toParent: { kind: 'character', id: 'mei' },
            characterId: 'mei',
          }),
        },
        {
          seq: 5,
          eventType: 'entity.reparented',
          detail: { availability: 'redacted', reason: '不展示' },
        },
      ],
    },
  ] as unknown as RunTrace['frames']
  const history = objectAncestorHistory(candidates, trace)
  expect(
    history?.changes
      .filter(row => row.frame === 2)
      .map(row => [row.entityId, row.before?.parts, row.after?.parts, row.eventSeqs]),
  ).toEqual([
    ['box', ['木盒（box）', '房间（room）'], ['木盒（box）', '梅（mei）'], [4]],
    ['pouch', ['布袋（pouch）', '木盒（box）', '房间（room）'], ['布袋（pouch）', '木盒（box）', '梅（mei）'], [4]],
    [
      'key',
      ['铜钥匙（key）', '布袋（pouch）', '木盒（box）', '房间（room）'],
      ['铜钥匙（key）', '布袋（pouch）', '木盒（box）', '梅（mei）'],
      [4],
    ],
  ])
  const html = await render(trace, 'test-author', report(), candidates)
  expect(html).toContain('对象祖先链历史 · 3')
  expect(html).toContain('铜钥匙（key） › 布袋（pouch） › 木盒（box） › 梅（mei）')
  expect(await render(trace, 'mei', report(), candidates)).not.toContain('对象祖先链历史')
})

it('marks snapshot ancestry before the first observed move as incomplete', async () => {
  const candidates = {
    ...c,
    locations: [{ id: 'room', name: '房间' }],
    items: [{ id: 'box', name: '木盒' }],
  } as unknown as TestBook['candidates']
  const trace = run([{ index: 1, kind: 'commit', frame: 1 } as RunEntry])
  trace.fromSnapshot = {
    id: 'snapshot-1',
    digest: 'digest',
    producerEngineDigest: 'engine',
    prefixDigest: 'prefix',
    format: 'snapshot/v1',
  }
  trace.base = { instance: 'instance-1', branch: 'main', generation: 1, revision: 0, headSeq: 2, headHash: 'hash' }
  trace.frames[0]!.events = [
    {
      seq: 3,
      eventType: 'entity.reparented',
      detail: capture({
        entityId: 'box',
        fromParent: { kind: 'entity', id: 'unseen-container' },
        toParent: { kind: 'location', id: 'room' },
        characterId: 'mei',
      }),
    },
  ] as unknown as RunTrace['frames'][number]['events']
  const history = objectAncestorHistory(candidates, trace)
  expect(history?.baseline).toBe('snapshot')
  expect(history?.changes[0]?.before).toEqual({
    ids: ['box', 'unseen-container'],
    parts: ['木盒（box）', 'unseen-container'],
    complete: false,
  })
  expect(history?.changes[0]?.after?.complete).toBe(true)
  expect(await render(trace, 'test-author', report(), candidates)).toContain('快照起点及对象位置不在事件流中')
})

it('resolves state assertions from their captured reference even at a round with no change entry', async () => {
  const route = report()
  const refs: CaseState[] = [
    { scope: 'world', key: 'lock' },
    { scope: 'character', key: 'lock', holderId: 'mei' },
    { scope: 'activity', activity: 'watch', key: 'lock', area: 'shared', openedAt: 'open', occurrence: 2 },
    {
      scope: 'activity',
      activity: 'watch',
      key: 'lock',
      area: 'private',
      holderId: 'mei',
      openedAt: 'restart',
      occurrence: 1,
    },
  ]
  const rows = route.routes[1]!.checks
  rows.splice(
    0,
    rows.length,
    ...refs.map((ref, i) => ({
      ...rows[0]!,
      assertionIndex: i,
      pointer: '/check/' + i,
      expected: { availability: 'captured' as const, value: { kind: 'state', ref, equals: 0 } },
      evidenceEntries: [7],
    })),
  )
  const html = await render(run(), 'test-author', route)
  const section = html.split('aria-label="关联断言"').pop()!.split('</section>')[0]!
  expect(section).toContain('世界 / 门闩')
  expect(section).toContain('梅 / 门闩')
  expect(section).toContain('watch · 共享 / lock')
  expect(section).toContain('watch · 个人 · 梅 / lock')
  expect(section).toContain('open · 第 2 次')
  expect(section).toContain('restart · 第 1 次')
})
it('does not attribute a decision to an ambiguous matching window', async () => {
  const t = run()
  t.decisions.push(structuredClone(t.decisions[0]!))
  const html = await render(t)
  expect(card(html, 6)).not.toContain('1 次调用')
})

it('keeps repeated check sources lazy, with no buttons for hidden lists and a bounded first page', async () => {
  const t = run()
  const reportRow = report()
  const route = reportRow.routes[1]!
  const source = route.checks[0]!
  t.frames = Array.from({ length: 74 }, (_, i) => ({ ...t.frames[0]!, frame: i + 1 }))
  t.entries = t.frames.map(f => ({ kind: 'commit', index: f.frame, frame: f.frame }))
  t.entries.push({ kind: 'round', step: side, index: 75, edge: 'drained', headSeq: 1 })
  const indices = t.entries.map(e => e.index)
  route.checks = Array.from({ length: 41 }, (_, i) => ({
    ...source,
    kind: 'event',
    status: i === 0 ? 'failed' : 'passed',
    pointer: '/event/' + i,
    assertionIndex: i,
    evidenceEntries: indices,
    expected: { availability: 'captured', value: { kind: 'event', count: 2, type: 'action.resolved' } },
    actual: { availability: 'captured', value: 1 },
  }))
  const html = await render(t, 'test-author', reportRow)
  expect(html).toContain('75 条记录')
  const shown = [...html.matchAll(/aria-label="转到证据 /gu)]
  expect(shown.length).toBeGreaterThan(0)
  expect(shown.length).toBeLessThanOrEqual(32)
})
it('历史把提交中的公开发言、活动记录和世界裁定分开，不把未公开信息拼进摘要或角色投影', async () => {
  const trace = run()
  trace.frames[0]!.events = [
    {
      seq: 1,
      eventType: 'character.speak',
      detail: capture({ scope: 'scene_public', characterId: 'mei', text: '灯在桥头。' }),
    },
    { seq: 2, eventType: 'activity.updated', detail: capture({ description: '吊桥已经放下。' }) },
    {
      seq: 3,
      eventType: 'character.speak',
      detail: capture({ scope: 'private', characterId: 'mei', text: '门后的暗号' }),
    },
    { seq: 4, eventType: 'character.speak', detail: { availability: 'redacted', reason: '仅供归档' } },
  ] as unknown as RunTrace['frames'][number]['events']
  const html = await render(trace)
  const value = card(html, 5)
  expect(value).toContain('现场发言 · 梅')
  expect(value).toContain('灯在桥头。')
  expect(value).toContain('活动记录 · 吊桥已经放下。')
  expect(value).not.toMatch(/门后的暗号|仅供归档/)
  expect(card(html, 4)).not.toMatch(/灯在桥头|吊桥已经放下|已接受/)
  expect(await render(trace, 'mei')).not.toMatch(/灯在桥头|吊桥已经放下|门后的暗号|仅供归档/)
})
it('按真实回填区分没有调用的决策和产生提交的决策，不在决策前泄露结果', async () => {
  const trace = run()
  trace.decisions[0]!.calls = []
  trace.decisions[0]!.status = 'abstained'
  const html = await render(trace)
  expect(card(html, 6)).toContain('本次不行动')
  expect(card(html, 6)).not.toMatch(/已接受|世界帧 1/)
  expect(card(html, 4)).not.toContain('本次不行动')
})

it('角色筛选只列出本人投递过的步骤，不从作者记录或其他人的请求补出来源、结果和次数', async () => {
  const delivered = { actorId: 'mei', source: 'message', step: main, asOfWorldSeq: 7, evidence: capture('在雾里等我') }
  const records = [
    delivered,
    { ...delivered, actorId: 'other', step: side, evidence: capture('其他来信') },
    {
      ...delivered,
      source: 'request',
      step: { ...main, stepId: 'hidden' },
      at: { ...at, actorId: 'other' },
      evidence: capture('他人请求'),
    },
  ] as unknown as RunTrace['deliveries']
  const html = await renderToString(
    createSSRApp(FrameTimeline, {
      trace: run(),
      c,
      role: 'mei',
      report: report(),
      evaluation: undefined,
      allowMark: false,
      deliveries: records,
    }),
  )
  expect(html).toContain('aria-label="收件步骤"')
  expect(html).toContain('aria-label="收件来源"')
  expect(html).toContain('data-step="main/pass"')
  expect(html).toContain('data-source="message"')
  expect(html).toContain('在雾里等我')
  expect(html).not.toMatch(/低潮|low-tide|main\/hidden|其他来信|他人请求|世界帧历史|门闩/)
  expect(html.match(/data-seq=/g)).toHaveLength(1)
})

it('只把玩家投影中实际返回的按钮列为当时的可选操作，不从其他消息、作者或其他人补全', async () => {
  const packet = {
    actorId: 'mei',
    source: 'player-ui',
    step: main,
    asOfWorldSeq: 8,
    evidence: capture({ actions: ['点起微火', '将火柴留给明天'] }),
  }
  const trace = run()
  const html = await renderToString(
    createSSRApp(FrameTimeline, {
      trace,
      c,
      role: 'mei',
      report: report(),
      allowMark: false,
      evaluation: undefined,
      deliveries: [
        packet,
        { ...packet, actorId: 'other', evidence: capture({ actions: ['他人专有操作'] }) },
        { ...packet, at: { ...at, actorId: 'other' }, evidence: capture({ actions: ['未授权的提议'] }) },
        { ...packet, source: 'message' },
        { ...packet, evidence: capture({ actions: [1, {}] }) },
        { ...packet, evidence: { availability: 'redacted', reason: '仅测试屏蔽' } },
      ],
    }),
  )
  expect(html.match(/aria-label="当时的可选操作"/gu)).toHaveLength(1)
  expect(html.match(/点起微火/gu)).toHaveLength(3)
  expect(html).not.toMatch(/他人专有操作|未授权的提议|世界帧历史|拨开门闩|查找历史记录|low-tide/)
})

it('部分严格回放只报已核对数量，不掩盖失败、证据缺失、诊断或终止', async () => {
  const trace = { ...run(), complete: false }
  const row = { ...report().routes[1]!, notRun: ['next'], executed: ['pass'], status: 'insufficient' as const }
  const passed = { ...row.checks[0]!, status: 'passed' as const }
  async function progress(status: string, state = 'frozen', diagnostics: object[] = [], id = 'r1') {
    return renderToString(
      createSSRApp(FrameTimeline, {
        trace,
        c,
        role: 'test-author',
        allowMark: false,
        deliveries: [],
        evaluation: undefined,
        session: { handle: { instance: id }, policy: 'strict', state, nextStepId: 'next' },
        report: { runId: 'r1', diagnostics, routes: [{ ...row, checks: [{ ...passed, status }] }] },
      }),
    )
  }
  const text = await progress('passed')
  expect(text).toContain('已核对 1 项')
  expect(text).not.toMatch(/证据不足|class="review-counts"/u)
  expect(await progress('insufficient')).toContain('定位缺失证据')
  expect(await progress('failed')).toContain('定位首个失败')
  for (const other of [
    await progress('passed', 'frozen', [{ code: 'x', message: 'oops' }]),
    await progress('passed', 'failed'),
    await progress('passed', 'frozen', [], 'elsewhere'),
  ]) {
    expect(other).not.toContain('已核对 1 项')
    expect(other).toContain('证据不足')
  }
})

it('活动记录从同包同图唯一选项和实际提交的阶段取名，兼容未收录、旧版本或选项有歧义的图', async () => {
  const trace = run(entries.slice(0, 5))
  const stage = { id: 'up', title: '水位升高', ports: [{ id: 'lift', label: '拉动铁环' }] }
  const other = { ...stage, title: '外地水位', ports: [{ id: 'lift', label: '举起石块' }] }
  const graph = { key: 'bridge', variables: [], stages: [stage] }
  const old = { ...graph, key: 'dam', stages: [other] }
  const state = { game: { phase: 'up', active: true } }
  const event = {
    eventType: 'activity.updated',
    detail: capture({ activityKey: graph.key, operation: 'lift', state, actorId: 'mei' }),
  }
  trace.frames[0]!.events = [event] as unknown as RunTrace['frames'][number]['events']
  async function inspect(stages = [stage], previousPack = false, role = 'test-author') {
    return renderToString(
      createSSRApp(FrameTimeline, {
        trace,
        c,
        role,
        report: undefined,
        evaluation: undefined,
        allowMark: false,
        deliveries: [],
        previousPack,
        activityNames: [old, { ...graph, stages }],
      }),
    )
  }
  const html = await inspect()
  for (const text of ['水位升高', '拉动铁环']) expect(card(html, 5)).toContain(text)
  expect(html).not.toMatch(/外地水位|举起石块/)
  expect(card(await inspect([stage, { ...other, id: 'lower' }]), 5)).not.toMatch(/拉动铁环|举起石块/)
  expect(card(await inspect([], false), 5)).toContain('up')
  expect(await inspect([stage], true)).not.toMatch(/水位升高|拉动铁环/)
  expect(await inspect([stage], false, 'mei')).not.toMatch(/水位升高|拉动铁环|up ·/)
  state.game.active = false
  const ended = card(await inspect(), 5)
  expect(ended).toContain('活动结束')
  expect(ended).not.toContain('水位升高')
  state.game.phase = 'host-aborted'
  expect(card(await inspect(), 5)).toContain('活动中止')
  state.game.phase = 'up'
  Object.assign(state, { suspendedTurn: 'mei' })
  const paused = card(await inspect(), 5)
  expect(paused).toContain('活动暂停')
  expect(paused).not.toContain('活动结束')
  expect(paused).toContain('水位升高')
})

it('分段公开发言只在提交后显示，区分旁白和台词并保留顺序', async () => {
  const trace = run()
  const segments = [
    { type: 'speech', text: '第一声钟响。' },
    { type: 'narration', text: '雨快停了。' },
    { type: 'speech', text: '第二声钟响。' },
  ]
  const publicLine = { scope: 'scene_public', characterId: 'mei', segments }
  const hidden = [{ type: 'speech', text: '帘幕后面' }]
  trace.frames[0]!.events = [
    publicLine,
    { ...publicLine, scope: 'private', segments: hidden },
    { ...publicLine, characterId: 'notMe', segments: hidden },
  ].map((v, i) => ({
    seq: i + 1,
    actorId: 'mei',
    eventType: 'character.speak',
    detail: capture(v),
  })) as unknown as RunTrace['frames'][number]['events']
  const html = await render(trace)
  const note = card(html, 5)
  expect(note).toMatch(/现场发言 · 梅「第一声钟响。」.*旁白.*未裁定.*雨快停了。.*「第二声钟响。」/u)
  expect(note).not.toMatch(/帘幕后面|「雨快停了。」/u)
  for (const h of [card(html, 4), await render(trace, 'mei')]) expect(h).not.toMatch(/声钟响|雨快停|帘幕后面/u)
})

it('按实际路径与实例显示未使用的桩回复，不当作尚待执行、无断言或一次真实决策', async () => {
  const unused = [{ step: side, at: { ...at, activation: 9 } }]
  async function inspect(role = 'test-author', id = 'r1', path = side.branch, withCheck = true) {
    const checks = withCheck ? [{ ...check, status: 'passed' }] : []
    return renderToString(
      createSSRApp(FrameTimeline, {
        trace: { ...run(), complete: false },
        c,
        role,
        allowMark: false,
        deliveries: [],
        evaluation: undefined,
        session: { handle: { instance: 'r1' }, policy: 'strict', state: 'frozen', nextStepId: 'next' },
        report: {
          runId: id,
          diagnostics: [],
          routes: [{ route: path, unused, status: 'insufficient', executed: ['pass'], checks }],
        },
      }),
    )
  }
  for (const h of [await inspect(), await inspect('test-author', 'r1', side.branch, false)]) {
    expect(h).toContain('证据不足')
    expect(h).not.toMatch(/回放中 · 已核对|已执行 · 尚无断言/u)
    expect(h).toContain('aria-label="未使用的桩回复"')
    expect(h).toMatch(/梅 · 第 9 次激活 · 窗口 1/u)
    expect([...h.matchAll(/data-entry="/gu)]).toHaveLength(entries.length)
  }
  for (const h of [
    await inspect('mei'),
    await inspect('test-author', 'previous'),
    await inspect('test-author', 'r1', 'main'),
  ])
    expect(h).not.toMatch(/未使用的桩回复|第 9 次激活/u)
})

it('观察视角和时间线区分同名角色，不给角色使用作者保留标识', async () => {
  const cast = { ...c, characters: [...c.characters, { id: 'yu', name: '梅' }, { id: 'test-author', name: '小鸟' }] }
  const inspect = (role: string) =>
    renderToString(
      createSSRApp(FrameTimeline, {
        trace: run(),
        c: cast,
        role,
        allowMark: false,
        deliveries: [],
        evaluation: undefined,
        report: report(),
      }),
    )
  const h = await inspect('test-author')
  expect(h.match(/<option[^>]*value="test-author"/gu)).toHaveLength(1)
  expect(h).toContain('梅 · mei · 实际收到')
  expect(h).toContain('梅 · yu · 实际收到')
  expect(h).not.toContain('小鸟 · 实际收到')
  expect(h).toMatch(/小鸟.*作者视角.*保留/u)
  expect(card(h, 5)).toContain('梅 · mei')
  const role = await inspect('yu')
  expect(role).toContain('梅 · yu 的收件记录')
  expect(role).not.toMatch(/保留标识|完整提交记录|世界帧历史|拨开门闩/u)
})

// Same step name in different branches, plus a transfer from the common
// prefix. Only the captured input immediately bracketing this commit counts.
const next = { ...side, stepId: 'leave' }
const sceneAction = { frame: 1, step: side, actorId: 'mei', operation: 'activity:wait', status: 'accepted' }
function projection(step: typeof side, seq: number, label: string) {
  return { step, actorId: 'mei', source: 'player-ui', asOfWorldSeq: seq, evidence: capture({ actions: [label] }) }
}
const menuBefore = projection(main, 0, '留在月台')
const menuAfter = projection(side, 1, '登上末班车')
const hidden = '与这次提交无关'
function showCommit(deliveries: unknown[], role = 'test-author', rule = sceneAction) {
  const trace = {
    ...run(entries.slice(0, 5)),
    frames: [{ ...frame, baseHeadSeq: 0, headSeq: 1 }],
    resolutions: [rule],
    deliveries,
  } as unknown as RunTrace
  return renderToString(
    createSSRApp(FrameTimeline, {
      trace,
      role,
      c: { ...c, playerId: 'mei' },
      deliveries: [],
      report: report(),
      evaluation: undefined,
      allowMark: false,
    }),
  )
}
it('活动提交分别核对共同前缀和分支的真实玩家菜单。投影不推断操作 ID', async () => {
  const rows = [
    menuBefore,
    menuAfter,
    projection(side, 2, hidden),
    projection(next, 1, hidden),
    { ...menuAfter, source: 'message', evidence: capture({ actions: [hidden] }) },
    { ...menuBefore, actorId: 'other', evidence: capture({ actions: [hidden] }) },
  ]
  const html = await showCommit(rows)
  expect(html).toContain('这次提交前后的玩家菜单')
  expect(html).toMatch(/提交前玩家菜单[\s\S]*留在月台[\s\S]*提交后玩家菜单[\s\S]*登上末班车/u)
  expect(html).not.toContain(hidden)
  for (const other of [
    await showCommit(rows, 'other'),
    await showCommit(rows, 'mei'),
    await showCommit(rows, 'test-author', { ...sceneAction, actorId: 'other' }),
    await showCommit(rows, 'test-author', { ...sceneAction, operation: 'move' }),
  ]) {
    expect(other).not.toContain('这次提交前后的玩家菜单')
    expect(other).not.toContain('留在月台')
  }
})
it('菜单只认对应序号的唯一完整投影，不从更早、未来、重复、部分内容或未采集的证据补出', async () => {
  for (const rows of [
    [projection(next, 0, hidden), projection(side, 2, hidden)],
    [{ ...menuBefore, evidence: { availability: 'missing' } }, menuAfter],
    [menuBefore, projection(main, 0, hidden), menuAfter],
    [{ ...menuBefore, evidence: capture({ actions: [hidden, null] }) }, menuAfter],
    [{ ...menuBefore, at: { ...at, actorId: 'other' } }, menuAfter],
  ]) {
    const html = await showCommit(rows)
    expect(html).toContain('没有对应的玩家菜单记录')
    expect(html).not.toContain(hidden)
    expect(html).not.toContain('留在月台')
  }
})
function showDocs(expects: unknown[], runId = 'r1') {
  const doc = (documentId: string) => ({ documentId, title: '文档 ' + documentId })
  const route = report(runId)
  route.routes[1]!.checks = expects as RunReport['routes'][number]['checks']
  return renderToString(
    createSSRApp(FrameTimeline, {
      trace: run(),
      role: 'test-author',
      c: { ...c, knowledge: [doc('first'), doc('second'), doc('third')] } as TestBook['candidates'],
      deliveries: [],
      report: route,
      evaluation: undefined,
      allowMark: false,
    }),
  )
}
const note = (id: string, step = side) => ({
  ...check,
  step,
  kind: 'knowledge',
  expected: capture({ kind: 'knowledge', at, documentId: id, present: true }),
})
it('优先显示实测报告当前步骤核对的知识。多条断言按首次出现排序，去掉重复并提示可切换', async () => {
  const html = await showDocs([note('first', main), note('second'), note('second'), note('third')])
  expect(html).toMatch(/<summary[^>]*>[^<]*知识投递(?:(?!<\/summary>)[\s\S]){0,440}文档 second/u)
  expect(html).toContain('本步核对 2 条知识')
  expect(html).not.toContain('本步核对 3 条知识')
})
it('不使用其他实例、其他步骤、其他断言类型、未知条目或没有采集到的知识预期', async () => {
  for (const html of [
    await showDocs([
      note('second', main),
      note('missing'),
      { ...note('second'), kind: 'rule' },
      { ...note('third'), expected: { availability: 'missing' } },
    ]),
    await showDocs([note('second')], 'elsewhere'),
  ]) {
    expect(html).not.toContain('本步核对 1 条知识')
    expect(html).toMatch(/<summary[^>]*>[^<]*知识投递(?:(?!<\/summary>)[\s\S]){0,440}文档 first/u)
  }
})
