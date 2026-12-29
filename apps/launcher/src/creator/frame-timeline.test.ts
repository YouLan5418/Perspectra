import { expect, it } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { RunTrace } from '@perspectra/sdk/debug'
import type { TestBook } from './scenario-model.ts'
import { reachedEntry } from './frame-model.ts'
import FrameTimeline from './FrameTimeline.vue'

async function review(role: string, report?: import('@perspectra/sdk/debug').RunReport) {
  const step = { branch: 'main', stepId: 'patrol' }
  const actorId = 'a'
  const detail = (op: string, extra: object) => ({
    eventType: 'character.mind-policy',
    actorId,
    detail: { availability: 'captured', value: { op, ...extra } },
  })
  const trace = {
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
    routes: [{ checks: [{ ...failed, status: 'passed' }, failed, { ...failed, status: 'insufficient' }] }],
  } as unknown as import('@perspectra/sdk/debug').RunReport
  const html = await review('test-author', report)
  for (const line of ['失败 1', '证据不足 1', '通过 1', '定位首个失败', '本步第 2 帧', '预期 1 次，实际 0 次'])
    expect(html).toContain(line)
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
