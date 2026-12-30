import { expect, it } from 'vitest'
import { createSSRApp, h, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { CaseEvidence, CaseStep, CaseV1, RunDelivery } from '@perspectra/sdk/debug'
import type { TestBook } from './scenario-model.ts'
import { provideFrameEdits, trackFrameEdit } from './frame-edit-state.ts'
import { changeEventScope, playerRecap, validationIssue, suiteIssue } from './frame-model.ts'
import FrameCase from './FrameCase.vue'

const step = { branch: 'main', stepId: 'patrol' }
const at = { actorId: 'a', activation: 1, attempt: 1, window: 1 }
const learned = {
  kind: 'event',
  actorId: 'a',
  type: 'character.mind-policy',
  at: { unit: 'frame', ordinal: 5 },
  count: 1,
  match: { op: 'upsert_habit', automatic: true },
} as const
const rules: CaseEvidence[] = [
  learned,
  { kind: 'event', type: 'gate', operation: 'unlock', at: { unit: 'decision', at, edge: 'after' }, count: 0 },
  { kind: 'event', type: 'seen', at: { unit: 'round' }, count: 2 },
  { kind: 'event', type: 'lamp', count: 1 },
]
function patrol(): CaseStep {
  return {
    id: step.stepId,
    say: '巡逻',
    stops: [{ unit: 'frame', ordinal: 5 }],
    expect: { evidence: structuredClone(rules) },
  }
}
it('逐项显示事件断言作用的帧、操作者、操作和决策停点', async () => {
  const c = {
    characters: [{ id: 'a', name: '抄表员' }],
    knowledge: [],
    statuses: [],
    playerId: 'player',
  } as unknown as TestBook['candidates']
  const doc = { title: '闸门', steps: [patrol()] } as CaseV1
  const html = await renderToString(
    createSSRApp({
      setup() {
        provideFrameEdits()
        return () => h(FrameCase, { doc, c, selection: step, preparedWindows: undefined })
      },
    }),
  )
  for (const s of [
    '抄表员 · character.mind-policy',
    '本步第 5 帧',
    '步内帧序',
    '事件核对范围',
    '截至抄表员决策后',
    'unlock',
    '回合末',
    '本步全部帧',
  ])
    expect(html).toContain(s)
})
it('只改选中的相对帧或改为整步统计，不连带移动必达停点、清空筛选或改写高级边界', () => {
  const changed = patrol()
  changeEventScope(changed, 0, { unit: 'frame', ordinal: 6 })
  const next = patrol()
  next.expect!.evidence![0] = { ...learned, at: { unit: 'frame', ordinal: 6 } }
  expect(changed).toEqual(next)
  changeEventScope(changed, 0, undefined)
  expect(changed.expect!.evidence![0]).not.toHaveProperty('at')
  expect(changed.expect!.evidence![0]).toEqual({
    kind: 'event',
    actorId: 'a',
    type: learned.type,
    match: learned.match,
    count: 1,
  })
  expect(changed.stops).toEqual(next.stops)
  expect(changed.expect!.evidence!.slice(1)).toEqual(rules.slice(1))
})
it('只从玩家上个完整回合的玩家界面取地点和活动，不把其他人或旧收件误报为当前', () => {
  const delivered = (actorId: string, locationName: string): RunDelivery => ({
    step,
    actorId,
    source: 'player-ui',
    asOfWorldSeq: 10,
    evidence: {
      availability: 'captured',
      value: {
        scene: { locationName },
        activity: { title: '闸门', phase: '排查', active: true, private: { note: '私有参数' } },
      },
    },
  })
  const own = delivered('player', '码头')
  const rows = [delivered('player', '旧位置'), own, delivered('other', '别处'), { ...own, source: 'request' as const }]
  expect(playerRecap(rows, 'player', 'test-author')).toEqual('patrol · 码头 · 闸门 / 排查')
  expect(playerRecap(rows, 'player', 'player')).toEqual('patrol · 码头 · 闸门 / 排查')
  expect(playerRecap(rows, 'player', 'a')).toBeUndefined()
  expect(playerRecap([], 'player', 'test-author')).toBeUndefined()
  expect(
    playerRecap(
      [...rows, { ...own, evidence: { availability: 'redacted', reason: '不可读' } }],
      'player',
      'test-author',
    ),
  ).toBeUndefined()
  expect(
    playerRecap(
      [
        {
          ...own,
          evidence: { availability: 'captured', value: { scene: null, activity: { active: false, phase: '旧阶段' } } },
        },
      ],
      'player',
      'test-author',
    ),
  ).toBeUndefined()
})

it('验收底栏直接指出失败分支、步骤、事件范围、参与者和差值，没有判定条目时保留原诊断', () => {
  const failed = {
    step: { branch: 'rescue', stepId: 'move' },
    status: 'failed',
    kind: 'event',
    pointer: '/branches/0/steps/0/expect/evidence/3',
    expected: { availability: 'captured', value: learned },
    actual: { availability: 'captured', value: 0 },
  }
  const report = {
    identity: { scenarioFileDigest: 'v2' },
    status: 'failed',
    routes: [
      { route: 'main', status: 'passed', checks: [] },
      { route: 'rescue', status: 'failed', checks: [{ ...failed, status: 'passed' }, failed] },
    ],
    diagnostics: [],
  } as unknown as import('@perspectra/sdk/debug').RunReport
  const roster = { characters: [{ id: 'a', name: '抄表员' }] }
  const issue = validationIssue('station', report, roster)!
  expect(issue).toMatchObject({ id: 'station', base: 'v2', route: 'rescue', step: failed.step })
  for (const text of ['rescue', 'move', '抄表员', '本步第 5 帧', '预期 1 次，实际 0 次', failed.pointer])
    expect(issue.summary).toContain(text)
  expect(validationIssue('station', { ...report, status: 'passed' }, roster)).toBeUndefined()
  const conflict = {
    ...report,
    routes: [],
    diagnostics: [{ message: '快照不在本机', pointer: '/start/snapshot', code: 'UNKNOWN_CHECKPOINT' }],
  } as unknown as import('@perspectra/sdk/debug').RunReport
  expect(validationIssue('station', conflict, roster)?.summary).toContain('快照不在本机')
})

it('未应用的一条录制回复或其原文禁止覆盖玩家输入以及编辑另一条回复', async () => {
  const c = {
    characters: [{ id: 'a', name: '抄表员' }],
    knowledge: [],
    statuses: [],
    locations: [],
    playerId: 'player',
  } as unknown as TestBook['candidates']
  const patrolStep: CaseStep = {
    id: step.stepId,
    say: '出发',
    decisions: [{ at, reply: { protocol: 'native_multi', abstain: true } }],
  }
  const doc = { title: '闸门', steps: [patrolStep] } as CaseV1
  const request = {
    step,
    at,
    protocol: 'native_multi',
    tools: [],
    candidates: [],
    context: { availability: 'captured', value: 'hi' },
  } as unknown as import('@perspectra/sdk/debug').RunPrepared
  for (const pendingKind of ['reply', 'raw'] as const) {
    const holder = {
      setup() {
        // A different recorded reply already owns the edit in the shared frame lab.
        const owner = Symbol()
        trackFrameEdit(() => true, pendingKind, '先应用', ref(), owner)
        return () => h(FrameCase, { doc, c, selection: step, preparedWindows: [request] })
      },
    }
    const html = await renderToString(
      createSSRApp({
        setup() {
          provideFrameEdits()
          return () => h(holder)
        },
      }),
    )
    expect(html).toMatch(/<textarea [^>]*disabled[^>]*>出发/)
    expect(html).toMatch(/<fieldset (?=[^>]*class="reply")(?=[^>]*disabled)/)
  }
})
it('无失败条目时优先定位该分支缺失的断言，不能把另一条已通过路线上的预期拒绝标成失败', () => {
  const expected = { step, layer: 'adjudication', code: 'DENIED', message: '另一条路线的预期拒绝', pointer: '/steps/0' }
  const need = {
    step: { branch: 'return', stepId: 'leave' },
    layer: 'assertion',
    code: 'MISSING_ROUTE_ASSERTION',
    pointer: '/branches/0/steps/0/expect',
    message: '给备用结局加断言',
  }
  const report = {
    identity: { scenarioFileDigest: 'v1' },
    status: 'insufficient',
    routes: [
      { route: 'main', status: 'passed', checks: [] },
      { route: 'return', status: 'insufficient', checks: [] },
    ],
    diagnostics: [expected, need],
  } as unknown as import('@perspectra/sdk/debug').RunReport
  const issue = validationIssue('two', report, { characters: [] })!
  expect(issue).toMatchObject({ route: 'return', step: need.step })
  expect(issue.summary).toContain(need.message)
  expect(issue.summary).not.toContain(expected.message)
  report.diagnostics.pop()
  const other = validationIssue('two', report, { characters: [] })!
  expect(other.route).toBe('return')
  expect(other.step).toBeUndefined()
  expect(other.summary).not.toContain(expected.message)
})
it('includes only the failed step author site when there are earlier expected errors', () => {
  const before = { ...step, stepId: 'before' }
  const d = {
    layer: 'plugin',
    code: 'HOST_PLUGIN_FAULT',
    pointer: '/steps/1',
    step,
    hint: '作者诊断 · fixture › resolve:search',
    message: '插件未完成',
    retryable: false,
  }
  const check = {
    kind: 'execution',
    step,
    status: 'failed',
    pointer: d.pointer,
    actual: { availability: 'captured', value: d.code },
    expected: { availability: 'captured', value: 'completed' },
    reason: '未成功',
  }
  const report = {
    identity: { scenarioFileDigest: 'v3' },
    status: 'failed',
    routes: [{ route: 'main', status: 'failed', checks: [check] }],
    diagnostics: [{ ...d, step: before, hint: '之前的预期异常' }, d],
  } as unknown as import('@perspectra/sdk/debug').RunReport
  const summary = validationIssue('fault', report, { characters: [] })!.summary
  expect(summary).toContain('resolve:search')
  expect(summary).not.toContain('之前的预期异常')
})

it('用例在生成报告前停止时按当次核对的标准文件定位，不依据同名、文字或旧文件猜测', () => {
  const row = { id: 'second', status: 'not-run' as const, reason: '/pack/packHash · source changed' }
  const files = [
    { id: 'first', base: 'same', mode: 'versioned' as const },
    { id: 'second', base: 'checked', mode: 'versioned' as const },
  ]
  const cast = { characters: [] }
  expect(suiteIssue(row, files, cast)).toMatchObject({
    id: 'second',
    route: 'main',
    base: 'checked',
    summary: expect.stringContaining('/pack/packHash'),
  })
  expect(suiteIssue(row, undefined, cast)).toBeUndefined()
  expect(suiteIssue(row, files.slice(0, 1), cast)).toBeUndefined()
  for (const mode of ['incompatible', 'legacy'] as const)
    expect(suiteIssue(row, [{ ...files[1]!, mode }], cast)).toBeUndefined()
  for (const status of ['cancelled', 'passed'] as const)
    expect(suiteIssue({ ...row, status }, files, cast)).toBeUndefined()
  expect(suiteIssue({ ...row, reason: 'invalid-export' }, files, cast)).toBeUndefined()
})
