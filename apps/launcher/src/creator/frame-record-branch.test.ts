import type { CaseV1, RunTrace } from '@perspectra/sdk/debug'
import { inputKey, mergeRecordedBranch } from './frame-model.ts'
import { it, expect } from 'vitest'
const before = {
  id: 'ready',
  say: '向左向右？',
  decisions: [
    {
      at: { actorId: 'character:ally', activation: 1, attempt: 1, window: 1 },
      reply: { protocol: 'native_multi', abstain: true },
    },
  ],
}
const ended = { id: 'end', activity: 'jetty', operation: 'return' }
const next = { ...ended, operation: 'depart' }
const source = {
  schemaVersion: 'perspectra/scenario/v1',
  title: '雾里',
  pack: { packHash: 'one' },
  start: {},
  extensions: { custom: { note: '原样保留' } },
  determinism: { seed: 'a' },
  unmatched: 'abstain',
  budget: { branches: 2 },
  steps: [{ ...before, expect: { evidence: [{ kind: 'frames', count: 1 }] } }, ended],
  branches: [{ id: 'other', after: 'ready', steps: [{ id: 'wait', wait: true }] }],
} as unknown as CaseV1
const captured = { ...source, title: '测试', steps: [before, next] } as unknown as CaseV1
delete captured.branches
const trace = {
  fromSnapshot: { digest: 'test' },
  complete: true,
  entries: [
    { kind: 'round', edge: 'begin', step: { branch: 'main', stepId: 'end' } },
    { kind: 'round', edge: 'drained', step: { branch: 'main', stepId: 'end' } },
  ],
} as unknown as RunTrace
it('快照后实测直接成为标准分支，主线同名后续步骤、既有断言、扩展、其他分支一字不变', () => {
  const preserved = structuredClone(source)
  const result = mergeRecordedBranch(source, captured, trace, 'depart')
  expect(result).toEqual({
    ...source,
    branches: [...source.branches!, { id: 'depart', after: 'ready', steps: [next] }],
  })
  expect(source).toEqual(preserved)
  expect(result.branches![1]!.steps[0]).not.toBe(captured.steps[1])
})
it('拒绝不同开局、前缀提议或决定、冒名同一步、重复路线和未完成的录制', () => {
  const fn =
    (changed: Partial<CaseV1>, observed: Partial<RunTrace> = {}, name = 'depart') =>
    () =>
      mergeRecordedBranch(source, { ...captured, ...changed }, { ...trace, ...observed }, name)
  expect(fn({ start: { scenes: { a: 'b' } } })).toThrow('不一致')
  expect(
    fn({ steps: [{ ...captured.steps[0]!, say: '别走。' } as CaseV1['steps'][number], captured.steps[1]!] }),
  ).toThrow()
  expect(fn({ steps: [{ ...captured.steps[0]!, decisions: [] }, captured.steps[1]!] })).toThrow()
  expect(fn({ steps: [captured.steps[0]!, { ...captured.steps[1]!, id: 'other' }] })).toThrow()
  expect(fn({}, {}, 'other')).toThrow('分支名')
  expect(fn({}, { complete: false })).toThrow()
  expect(fn({}, { entries: [] })).toThrow()
  expect(fn({}, { fromSnapshot: undefined } as unknown as RunTrace)).toThrow()
})

it('外部作者保存的标准 JSON 字段顺序不改变前缀是否相同，同一步内多次调用的次序必须一致', () => {
  const doc = {
    ...captured,
    steps: [
      {
        ...before,
        decisions: [
          {
            at: before.decisions[0]!.at,
            reply: {
              protocol: 'native_multi',
              calls: [
                { kind: 'query', name: 'one', arguments: {} },
                { kind: 'query', name: 'two', arguments: {} },
              ],
            },
          },
        ],
      },
      next,
    ],
  } as unknown as CaseV1
  const sorted = JSON.parse(
    JSON.stringify(doc, (_key, x) =>
      x && typeof x === 'object' && !Array.isArray(x)
        ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))
        : x,
    ),
  )
  const sourceFile = { ...sorted, steps: [sorted.steps[0], ended] }
  const copy = JSON.stringify(sourceFile)
  expect(mergeRecordedBranch(sourceFile, doc, trace, 'B').branches?.[0]?.steps).toEqual([next])
  expect(JSON.stringify(sourceFile)).toEqual(copy)
  sorted.steps[0].decisions[0].reply.calls.reverse()
  expect(() => mergeRecordedBranch(sourceFile, doc, trace, 'B')).toThrow('不一致')
})
it('严格回放依约补出的不行动可作为相同前缀，显式决定或其他协议差异不可忽略', () => {
  const implicit = structuredClone(source)
  delete implicit.steps[0]!.decisions
  const saved = structuredClone(implicit)
  expect(mergeRecordedBranch(implicit, captured, trace, 'leave').steps[0]).toEqual(saved.steps[0])
  expect(implicit).toEqual(saved)
  const one = structuredClone(captured)
  one.steps[0]!.decisions![0]!.reply = {
    protocol: 'native_multi',
    calls: [{ kind: 'tool', name: 'express', arguments: {} }],
  }
  expect(() => mergeRecordedBranch(implicit, one, trace, 'leave')).toThrow()
  const changed = structuredClone(captured)
  changed.steps[0]!.decisions![0]!.reply = { protocol: 'batch_single', abstain: true }
  expect(() => mergeRecordedBranch(source, changed, trace, 'leave')).toThrow()
  expect(() =>
    mergeRecordedBranch({ ...implicit, unmatched: 'fail' }, { ...captured, unmatched: 'fail' }, trace, 'leave'),
  ).toThrow()
  const extra = structuredClone(captured)
  extra.steps[0]!.decisions!.push({
    at: { ...before.decisions[0]!.at, window: 2 },
    reply: { protocol: 'native_multi', abstain: true },
  })
  expect(mergeRecordedBranch(source, extra, trace, 'leave').steps).toEqual(source.steps)
  const repeated = structuredClone(captured)
  repeated.steps[0]!.decisions!.push(structuredClone(repeated.steps[0]!.decisions![0]!))
  expect(() => mergeRecordedBranch(implicit, repeated, trace, 'leave')).toThrow()
})

it('把指定负测的窗口纳入输入身份，共用前缀不接受更换过对象的负测', () => {
  const left = structuredClone(source),
    right = structuredClone(captured)
  const target = (actorId: string) => ({
    kind: 'failure' as const,
    layer: 'tool-protocol' as const,
    code: 'INVALID_OUTPUT',
    effect: 'no-business-change' as const,
    subject: { at: { ...before.decisions[0]!.at, actorId } },
  })
  for (const d of [left, right]) {
    const step = d.steps[0]!
    step.intent = 'negative'
    step.expect = { evidence: [target('character:ally'), target('character:b')] }
  }
  const sig = inputKey(left)
  left.steps[0]!.expect!.evidence!.push({ kind: 'frames', count: 1 })
  expect(inputKey(left)).toBe(sig)
  expect(mergeRecordedBranch(left, right, trace, 'new').branches).toHaveLength(2)
  left.steps[0]!.expect!.evidence!.shift()
  expect(inputKey(left)).not.toBe(sig)
  expect(() => mergeRecordedBranch(left, right, trace, 'new')).toThrow('不一致')
})
