import { expect, it } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { RunTrace, RunDisclosure } from '@perspectra/sdk/debug'
import type { TestBook } from './scenario-model.ts'
import { reachedEntry, validationIssue } from './frame-model.ts'
import FrameTimeline from './FrameTimeline.vue'
import FrameRequestBody from './FrameRequestBody.vue'

async function review(role: string, report?: import('@perspectra/sdk/debug').RunReport) {
  const step = { branch: 'main', stepId: 'patrol' }
  const actorId = 'a'
  const detail = (op: string, extra: object) => ({
    eventType: 'character.mind-policy',
    actorId,
    detail: { availability: 'captured', value: { op, ...extra } },
  })
  const trace = {
    runId: 'one',
    route: 'east',
    entries: [
      { index: 1, kind: 'commit', frame: 1 },
      {
        index: 2,
        kind: 'tree',
        step: { branch: 'old', stepId: 'patrol' },
        characterId: 'a',
        branch: 8,
        outcome: 'accepted',
        reason: '无关分支',
      },
      { index: 3, kind: 'tree', step, characterId: 'a', branch: 0, outcome: 'skip', reason: '条件不满足' },
      { index: 4, kind: 'tree', step, characterId: 'a', branch: 1, outcome: 'accepted', reason: '选择分支' },
      { index: 5, kind: 'commit', frame: 2 },
      { index: 6, kind: 'round', step, edge: 'drained', headSeq: 23 },
    ],
    frames: [
      {
        step,
        frame: 1,
        events: [
          detail('upsert_habit', { automatic: true }),
          { eventType: 'character.mind-policy', detail: { availability: 'redacted' } },
        ],
        changes: [],
      },
      {
        step,
        frame: 2,
        events: [
          detail('habit_result', { outcome: 'completed' }),
          {
            eventType: 'character.moved',
            actorId: 'player',
            detail: {
              availability: 'captured',
              value: { characterId: actorId, fromLocationId: 'dock', toLocationId: 'room' },
            },
          },
          { eventType: 'character.moved', actorId, detail: { availability: 'redacted', reason: '不在证据中' } },
          {
            eventType: 'other',
            actorId,
            detail: {
              availability: 'captured',
              value: { characterId: actorId, fromLocationId: 'dock', toLocationId: 'hidden' },
            },
          },
        ],
        changes: [],
      },
    ],
    decisions: [],
    resolutions: [{ step, frame: 2, actorId, operation: 'check', version: 1, status: 'rejected' }],
  } as unknown as RunTrace
  const c = {
    characters: [{ id: actorId, name: '抄表员' }],
    locations: [
      { id: 'dock', name: '栈桥' },
      { id: 'room', name: '泵房' },
      { id: 'hidden', name: '地下室' },
    ],
    interactionParameters: [{ id: 'check', label: '核表' }],
    knowledge: [],
  } as unknown as TestBook['candidates']
  return renderToString(
    createSSRApp(FrameTimeline, {
      c,
      trace,
      role,
      deliveries: [],
      report,
      allowMark: true,
      evaluation: { source: '作者密注', reason: '' },
    }),
  )
}
it('回合结束时区分习惯学习与执行，单列本步的行为树选择，保留正式裁定结果', async () => {
  const html = await review('test-author')
  expect(html).toContain('抄表员 · 栈桥 → 泵房')
  expect(html).not.toContain('地下室')
  expect(html).toContain('核表')
  expect(html).toContain('抄表员 · 已学会自动习惯')
  expect(html).toContain('抄表员 · 习惯已执行')
  expect(html).toContain('抄表员 · check · 已拒绝')
  const selected = [...html.matchAll(/<button[^>]*>([^<]*行为树[^<]*)<\/button>/gu)].map(m => m[1]!.trim())
  expect(selected).toEqual(['抄表员 · 行为树 · 分支 1 · 跳过', '抄表员 · 行为树 · 分支 2 · 已接受'])
  expect(html).not.toContain('习惯已撤销')
})
it('角色收件视角不显示作者标题、其他事件或行为树选择', async () => {
  const html = await review('a')
  expect(html).toContain('的收件记录')
  expect(html).not.toMatch(/check|作者密注|习惯|行为树|栈桥|泵房|核表/u)
})

it('标出失败数量、首个失败步骤和断言的步内帧范围，不给角色暴露作者结果', async () => {
  const failed = {
    step: { branch: 'main', stepId: 'patrol' },
    status: 'failed',
    pointer: '/steps/1/expect/evidence/0',
    kind: 'event',
    reason: '实际结果与预期不符。',
    expected: {
      availability: 'captured',
      value: { kind: 'event', type: 'character.mind-policy', at: { unit: 'frame', ordinal: 2 }, count: 1 },
    },
    actual: { availability: 'captured', value: 0 },
    evidenceEntries: [5],
  }
  const report = {
    status: 'failed',
    diagnostics: [],
    runId: 'one',
    routes: [
      {
        route: 'east',
        status: 'failed',
        checks: [{ ...failed, status: 'passed' }, failed, { ...failed, status: 'insufficient' }],
      },
    ],
  } as unknown as import('@perspectra/sdk/debug').RunReport
  const html = await review('test-author', report)
  for (const line of ['失败 1', '证据不足 1', '通过 1', '定位首个失败', '本步第 2 帧', '预期 1 次，实际 0 次'])
    expect(html).toContain(line)
  const fromOther = {
    ...report.routes[0]!,
    route: 'west',
    checks: [{ ...report.routes[0]!.checks[0]!, status: 'passed' as const }],
  }
  const both = await review('test-author', { ...report, routes: [fromOther, ...report.routes] })
  expect(both).toContain('定位首个失败')
  for (const other of [
    { ...report, routes: [fromOther] },
    { ...report, runId: 'another' },
  ]) {
    const value = await review('test-author', other)
    expect(value).not.toContain('定位首个失败')
    expect(value).not.toContain('通过 1')
  }
  const privateView = await review('a', report)
  expect(privateView).not.toContain('首个失败')
  expect(privateView).not.toContain('预期 1 次')
})

it('单步后定位此次命中的决策或提交，保留其后的调度抽样，不回退到旧窗口', () => {
  const step = { branch: 'main', stepId: 'ask' }
  const at = { actorId: 'a', activation: 1, window: 1, attempt: 1 }
  const entries = [
    { index: 1, kind: 'decision', step, edge: 'after', at },
    { index: 2, kind: 'decision', step, edge: 'after', at: { ...at, actorId: 'b' } },
    { index: 3, kind: 'decision', step, edge: 'before', at: { ...at, window: 2 } },
    { index: 4, kind: 'commit', frame: 1 },
    { index: 5, kind: 'decision', step, edge: 'after', at: { ...at, window: 2 } },
    { index: 6, kind: 'random', step, draw: 3, source: 'scheduler', mantissa53: 45 },
  ] as RunTrace['entries']
  const next = { unit: 'decision', edge: 'after' } as const
  expect(reachedEntry(entries, 1, next)?.index).toBe(2)
  expect(reachedEntry(entries, 1, { ...next, actorId: 'a' })?.index).toBe(5)
  expect(reachedEntry(entries, 1, { ...next, edge: 'before' })?.index).toBe(3)
  expect(reachedEntry(entries, 1, { unit: 'frame' })?.index).toBe(4)
  expect(reachedEntry(entries, 5, next)).toBeUndefined()
  expect(reachedEntry(entries, 1, { ...next, actorId: 'c' })).toBeUndefined()
  expect(entries.at(-1)?.kind).toBe('random')
})

it('把同一次请求的工具参数和反思格式定位到本人，屏蔽旁人的内容、其他分支及作者候选', async () => {
  const step = { branch: 'main', stepId: 'opening' }
  const at = { actorId: 'a', activation: 1, window: 1, attempt: 1 }
  const reflect = { ...at, purpose: 'reflection' }
  const context = { availability: 'captured', value: ['这是一封信'] }
  const base = { step, at, asOfWorldSeq: 11, context, tools: [] }
  const tool = {
    name: 'move',
    description: '选择目的地',
    parameters: { properties: { destination: { type: 'string' } } },
    proposal: '作者提议提示',
  }
  const reflection = {
    ...base,
    at: reflect,
    protocol: 'reflection',
    observations: ['亲眼看见的船灯'],
    responseSchema: { privateCue: '反思格式限定语' },
    habitVersions: [{ habitId: '内部版本' }],
  }
  const alien = { ...reflection, observations: ['来自隔壁港口的密语'], responseSchema: { privateCue: '旁人的格式' } }
  const trace = {
    entries: [],
    frames: [],
    decisions: [
      { ...alien, at: { ...reflect, actorId: 'b' } },
      { ...alien, asOfWorldSeq: 12 },
      { ...alien, step: { ...step, branch: 'backup' } },
      { ...alien, at: { ...reflect, attempt: 2 } },
      { ...base, protocol: 'native_multi', tools: [tool], candidates: [{ label: '候选密注' }] },
      reflection,
    ].map(prepared => ({ prepared })),
  } as unknown as RunTrace
  const c = {
    characters: [
      { id: 'a', name: '守灯人' },
      { id: 'b', name: '外来者' },
    ],
    knowledge: [],
  } as unknown as TestBook['candidates']
  const msg = { step, actorId: 'a', source: 'request', asOfWorldSeq: 11, evidence: context }
  const deliveries = [
    { ...msg, at },
    { ...msg, at: reflect },
    { ...msg, at: { ...at, actorId: 'b' }, actorId: 'b', evidence: { availability: 'captured', value: '他人的信' } },
  ] as RunTrace['deliveries']
  const view = (input: RunTrace['deliveries']) =>
    renderToString(
      createSSRApp(FrameTimeline, {
        c,
        trace,
        role: 'a',
        deliveries: input,
        allowMark: true,
        report: undefined,
        evaluation: undefined,
      }),
    )
  const html = await view(deliveries)
  for (const phrase of ['这是一封信', '选择目的地', 'destination', '亲眼看见的船灯', '反思格式限定语'])
    expect(html).toContain(phrase)
  expect(html).not.toMatch(/他人的信|隔壁港口|旁人的格式|作者提议提示|候选密注|内部版本/)
  const withheld = await view([{ ...deliveries[1]!, evidence: { availability: 'redacted', reason: '内容未采集' } }])
  expect(withheld).toContain('内容未采集')
  expect(withheld).not.toMatch(/亲眼看见的船灯|反思格式限定语/)
})
it('在收件记录中先显示角色本次输入，完整请求仍可展开，切到其他角色不携带上一次内容', async () => {
  const messages = [
    { role: 'system', content: '', toolsAdded: [{ name: 'tools_hidden_below', parameters: {} }] },
    { role: 'system', content: '角色约束原文' },
    {
      role: 'user',
      content: JSON.stringify({
        context: {
          character: { name: '守灯人' },
          stimulus: [{ text: '码头<新消息>' }],
          history: ['早先的铃声'],
          extraSection: { flag: 12 },
        },
        toolProtocolMode: 'native_multi',
      }),
    },
  ]
  const c = {
    characters: [
      { id: 'a', name: '守灯人' },
      { id: 'b', name: '报信人' },
    ],
    knowledge: [],
  } as unknown as TestBook['candidates']
  const input = {
    step: { branch: 'main', stepId: 'after' },
    actorId: 'a',
    source: 'request',
    asOfWorldSeq: 11,
    at: { actorId: 'a', activation: 1, window: 1, attempt: 1 },
  }
  const view = (role: string, evidence: unknown) =>
    renderToString(
      createSSRApp(FrameTimeline, {
        c,
        trace: { entries: [], frames: [], decisions: [] } as unknown as RunTrace,
        role,
        allowMark: true,
        deliveries: [{ ...input, evidence }] as RunTrace['deliveries'],
      }),
    )
  const original = structuredClone(messages)
  for (const needle of ['"toolProtocolMode":"native_multi"', '"flag":12']) {
    const view = await renderToString(
      createSSRApp(FrameRequestBody, { evidence: { availability: 'captured', value: messages }, needle }),
    )
    const reading = view.split('完整请求原文')[0]!
    expect(reading).toMatch(/<pre class="(?:found reading|reading found)"/)
    expect(reading).toContain(needle.replaceAll('"', '&quot;'))
  }
  const html = await view('a', { availability: 'captured', value: messages })
  expect(html).toContain('请求正文分段')
  const [reading, raw] = html.split('完整请求原文')
  expect(reading).toContain('码头&lt;新消息&gt;')
  expect(reading).toContain('extraSection')
  expect(reading).not.toContain('tools_hidden_below')
  expect(raw).toContain('tools_hidden_below')
  expect(raw).toContain('早先的铃声')
  expect(messages).toEqual(original)
  const hidden = await view('b', { availability: 'captured', value: messages })
  expect(hidden).not.toMatch(/早先的铃声|新消息|extraSection|tools_hidden_below/)
  const clipped = await view('a', { availability: 'truncated', reason: '超过上限', value: messages })
  expect(clipped).toContain('超过上限')
  expect(clipped).not.toMatch(/早先的铃声|新消息|extraSection|tools_hidden_below/)
  const other = await view('a', {
    availability: 'captured',
    value: [{ role: 'user', content: '{"context":{"stimulus":"甲","stimulus":"乙"}}' }],
  })
  expect(other).toContain('甲')
  expect(other).toContain('乙')
  expect(other).not.toContain('本次输入 · stimulus')
  const prose = await view('a', {
    availability: 'captured',
    value: [{ role: 'user', content: '{"context":{"stimulus":"日记里的话"}}' }],
  })
  expect(prose).not.toContain('本次输入 · stimulus')
  expect(prose).toContain('日记里的话')
})
it('先解释同一步的执行异常，同时保留首个失败的预期、实际次数，作者以外不显示', async () => {
  const step = { branch: 'main', stepId: 'patrol' }
  const rule = {
    step,
    kind: 'rule',
    status: 'failed',
    expected: { availability: 'captured', value: { count: 1 } },
    actual: { availability: 'captured', value: 0 },
    evidenceEntries: [],
    pointer: '/steps/0/expect/evidence/1',
  }
  const execution = {
    ...rule,
    kind: 'execution',
    reason: '本步发生了未预期的插件异常。',
    expected: { availability: 'captured', value: 'completed' },
    actual: { availability: 'captured', value: '插件 bell 的 policy 操作失败。' },
  }
  const report = {
    runId: 'one',
    status: 'failed',
    diagnostics: [],
    routes: [
      {
        route: 'east',
        status: 'failed',
        checks: [
          rule,
          {
            ...execution,
            step: { branch: 'south', stepId: 'patrol' },
            actual: { availability: 'captured', value: '另一条路径' },
          },
          execution,
        ],
      },
    ],
  } as unknown as import('@perspectra/sdk/debug').RunReport
  const header = (await review('test-author', report)).split('回看步骤')[0]!
  expect(header).toContain('插件 bell 的 policy 操作失败。')
  expect(header).toContain('预期 1 次，实际 0 次')
  expect(header).not.toContain('另一条路径')
  expect(await review('a', report)).not.toContain('插件 bell')
  const issue = validationIssue('bell', { ...report, identity: { scenarioFileDigest: 'v1' } } as typeof report, {
    characters: [],
  })
  expect(issue?.summary).toContain('插件 bell 的 policy 操作失败。')
  expect(issue?.summary).toContain('预期 1 次，实际 0 次')
  expect(issue?.summary).not.toContain('另一条路径')
  const hidden = { ...execution, actual: { availability: 'truncated', value: '应保密', reason: '已截断' } }
  const masked = {
    ...report,
    routes: [{ route: 'east', status: 'failed', checks: [rule, hidden] }],
  } as unknown as typeof report
  const caption = (await review('test-author', masked)).split('回看步骤')[0]!
  expect(caption).toContain('本步发生了未预期的插件异常。')
  expect(caption).not.toContain('应保密')
})
it('回看某条路径不附带另一条路径的诊断，无路径的本实例故障仍可见', async () => {
  const west = {
    layer: 'plugin',
    code: 'HOST_PLUGIN_FAULT',
    pointer: '/steps/1',
    step: { branch: 'west', stepId: 'patrol' },
    hint: '西线专有诊断',
    message: '西线校验失败',
    retryable: false,
  }
  const globalFault = {
    layer: 'session',
    code: 'UNKNOWN_CHECKPOINT',
    pointer: '',
    message: '本机没有可用的快照',
    retryable: false,
  }
  const both = {
    runId: 'one',
    status: 'failed',
    routes: [
      { route: 'east', status: 'passed', checks: [] },
      { route: 'west', status: 'failed', checks: [] },
    ],
    diagnostics: [west],
  } as unknown as import('@perspectra/sdk/debug').RunReport
  const east = await review('test-author', both)
  expect(east).not.toContain('西线校验失败')
  expect(east).not.toContain('西线专有诊断')
  const blocked = { ...both, routes: [], diagnostics: [globalFault] } as unknown as typeof both
  expect(await review('test-author', blocked)).toContain(globalFault.message)
  expect(await review('test-author', { ...blocked, runId: 'other' })).not.toContain(globalFault.message)
  expect(await review('a', blocked)).not.toContain(globalFault.message)
})

it('用消息原文找正文片段，不把展示缩进、外层 JSON 或未采集原因当作请求字样', async () => {
  const message = JSON.stringify({
    context: { stimulus: [{ flag: 12, documentId: 'document:needle', label: '码头' }] },
    toolProtocolMode: 'native_multi',
  })
  const evidence = { availability: 'captured' as const, value: [{ role: 'user', content: message }] }
  const show = (needle: string, data: RunDisclosure = evidence) =>
    renderToString(createSSRApp(FrameRequestBody, { evidence: data, needle }))
  for (const term of ['"flag": 12', '"documentId": "document:needle"', '"role": "user"', String.raw`\"flag\":12`]) {
    const html = await show(term)
    expect(html, term).not.toMatch(/class="[^"]*\bfound\b/)
  }
  for (const term of ['"flag":12', '"documentId":"document:needle"', '码头']) {
    const html = await show(term)
    const reading = html.split('完整请求原文')[0]!
    expect(reading, term).toMatch(/<pre class="(?:found reading|reading found)"/)
    expect(reading).toContain(term.replaceAll('"', '&quot;'))
  }
  const hidden = await show('无权查看', { availability: 'redacted', reason: '无权查看' })
  expect(hidden).toContain('无权查看')
  expect(hidden).not.toContain('found')
  const ordinary = {
    role: 'user',
    content: JSON.stringify({ context: { stimulus: '不是协议' }, turnInstructions: 'x', continuation: false }),
  }
  const plain = await show('不是协议', { availability: 'captured', value: [ordinary] })
  expect(plain).not.toContain('本次输入')
  expect(plain).toContain('不是协议')
})

it('重复的行为树结果只计本步、同一角色与分支，区分机会数与已提交变化', async () => {
  const step = { branch: 'main', stepId: 'breach' }
  const entry = { kind: 'tree', step, characterId: 'a', branch: 0, outcome: 'accepted', reason: 'daily:measure' }
  const render = (repeat: boolean, role = 'test-author') => {
    const visits = [
      { ...entry, step: { ...step, branch: 'earlier' } },
      { ...entry, characterId: 'b' },
      { ...entry, branch: 1 },
      { ...entry, outcome: 'rejected' },
      ...(repeat ? [entry] : []),
      entry,
    ].map((e, i) => ({ ...e, index: i + 1 }))
    const c = {
      characters: [
        { id: 'a', name: '值守人' },
        { id: 'b', name: '记录人' },
      ],
      locations: [],
      knowledge: [],
    } as unknown as TestBook['candidates']
    const trace = {
      runId: 'same-step',
      route: 'main',
      entries: visits,
      frames: [],
      decisions: [],
    } as unknown as RunTrace
    return renderToString(createSSRApp(FrameTimeline, { c, trace, role, allowMark: true, deliveries: [] }))
  }
  const note = '本步这名角色的同一分支和结果共记录 2 次'
  expect(await render(false)).not.toContain(note)
  const twice = await render(true)
  expect(twice).toContain(note)
  expect(twice).toContain('点名唤醒')
  expect(twice).toContain('轨迹未标明每次机会的来源')
  expect(twice).not.toContain('共记录 3 次')
  expect(await render(true, 'a')).not.toContain(note)
})

it('本次输入只展开这条请求中精确指向现场观察的提示，原文和其它消息保持独立', async () => {
  const history = (notice: string, kind = 'observed') => [{ kind, content: { content: { eventNotice: notice } } }]
  const msg = (context: object) => ({
    role: 'user',
    content: JSON.stringify({ toolProtocolMode: 'native_multi', context }),
  })
  const render = (stimulus: unknown, extra: object = { history: history('西边落雨') }) =>
    renderToString(
      createSSRApp(FrameRequestBody, {
        evidence: {
          availability: 'captured',
          value: [msg({ history: history('东边放晴') }), msg({ ...extra, stimulus, knowledge: ['连廊地滑'] })],
        },
      }),
    )
  const pointer = [{ observation: 'context.history[0]' }]
  const html = await render(pointer)
  const reading = html.split('完整请求原文')[0]!
  expect(reading).toContain('context.history[0]')
  expect(reading).toContain('本次输入引用的经历')
  expect(reading).toContain('第 1 条')
  expect(reading).toContain('西边落雨')
  expect(reading).not.toContain('东边放晴')
  expect(reading).not.toContain('连廊地滑')
  for (const ref of [
    'context.history[01]',
    'context.history[-1]',
    'context.history[1]',
    'context.history[0].content',
    ' context.history[0]',
    'context.history[0]\\n',
  ])
    expect(await render([{ observation: ref }])).not.toContain('本次输入引用的经历')
  for (const context of [
    {},
    { history: [] },
    { history: history('假消息', 'spoken') },
    { history: [{ kind: 'observed', content: '不完整' }] },
  ])
    expect(await render(pointer, context)).not.toContain('本次输入引用的经历')
})

it('长收件只在实际原文中突出首个字面命中，保留其余内容与转义', async () => {
  const phrase = '<海灯>[1].*?'
  const content = '潮声'.repeat(280) + phrase + '\n又见' + phrase
  const messages: RunDisclosure = { availability: 'captured', value: [{ role: 'user', content }] }
  const show = (needle: string, evidence: RunDisclosure = messages) =>
    renderToString(createSSRApp(FrameRequestBody, { evidence, needle }))
  const selected = (await show(phrase)).split('完整请求原文')[0]!
  const hits = [...selected.matchAll(/<mark\b[^>]*>(.*?)<\/mark>/g)]
  expect(hits.map(hit => hit[1])).toEqual(['&lt;海灯&gt;[1].*?'])
  const raw = selected.match(/<pre\b[^>]*>([\s\S]*?)<\/pre>/)?.[1] ?? ''
  expect(raw.replace(/<[^>]*>/g, '')).toBe(content.replaceAll('<', '&lt;').replaceAll('>', '&gt;'))
  expect(await show('海灯.+')).not.toContain('<mark')
  expect(await show('  ')).not.toContain('<mark')
  expect(await show('无权限', { availability: 'redacted', reason: '无权限' })).not.toContain('<mark')
})

it('renders literal marked sections of a non-JSON request without parsing adjacent author text', async () => {
  const evidence = {
    availability: 'captured' as const,
    value: [
      {
        role: 'user',
        content: '甲 乙  丙',
        rendered: {
          notes: [[0, '甲']],
          sections: [
            { name: 'history', start: 0, end: 1 },
            { name: 'stimulus', start: 2, end: 6 },
          ],
        },
      },
    ],
  }
  const html = await renderToString(createSSRApp(FrameRequestBody, { evidence }))
  expect(html).toContain('本次输入')
  expect(html).toContain('经历记录')
  expect(html).toContain('>乙  丙<')
  expect(html).toContain('第 1 条 · 甲')
})

it('D3 reads old JSON and new UTF-16 ranges without rewriting either recording', async () => {
  const old = JSON.stringify({ toolProtocolMode: 'native_multi', context: { history: [], stimulus: ['旧原文'] } })
  const prefix = '🧭前段\n'
  const current = '新原文  保留空白'
  for (const [row, expected] of [
    [{ role: 'user', content: old }, '旧原文'],
    [
      {
        role: 'user',
        content: prefix + current,
        rendered: {
          sections: [{ name: 'stimulus', start: prefix.length, end: prefix.length + current.length }],
          notes: [],
        },
      },
      current,
    ],
  ] as const) {
    const evidence = { availability: 'captured' as const, value: [structuredClone(row)] }
    const original = structuredClone(evidence)
    const html = await renderToString(createSSRApp(FrameRequestBody, { evidence }))
    expect(html.split('完整请求原文')[0]).toContain(expected)
    expect(html).toContain('本次输入')
    expect(evidence).toEqual(original)
  }
})
