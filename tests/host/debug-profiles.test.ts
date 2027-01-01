import { expect, it } from 'vitest'
import type { CaseV1, DebugStatus } from '@perspectra/sdk/debug'
import { answerPending, entry, example, workspace } from '../support/debug-entry.ts'

type Send = Awaited<ReturnType<typeof entry>>['send']
const at = { actorId: 'character:cheng', activation: 1, window: 1, attempt: 1 }

async function replay(send: Send, scenario: CaseV1, projectId: string) {
  const ref = { projectId, caseId: 'replay' }
  const { base } = await send('case.put', { ref, base: null, scenario }, 'agent')
  let state = await send('create', { ref, base, route: 'main', policy: 'strict' })
  for (const step of scenario.steps) {
    const result = await send('advance', { expected: state.handle, to: { unit: 'round' }, stepId: step.id })
    expect(result.status.state, JSON.stringify(result.diagnostics)).toBe('settled')
    state = result.status
  }
  const { report, trace } = await send('result', { handle: state.handle, includeTrace: true }, 'agent')
  expect(report.status, JSON.stringify(report.diagnostics)).toBe('passed')
  return trace!.decisions.map(d => [d.prepared.at.actorId, d.prepared.protocol])
}

it.each([
  ['legacy_single', 'fork'],
  ['batch_single', 'snapshot.load'],
] as const)(
  'keeps the %s connection through %s and strictly replays the complete recording',
  async (protocol, method) => {
    const { server, send, share } = await entry(workspace())
    try {
      await share()
      const { scenario, ref } = await example(send)
      scenario.steps = [
        {
          id: 'planned',
          say: '夜色如何？',
          decisions: [{ at, reply: { protocol, abstain: true } }],
          expect: { evidence: [{ kind: 'request', at, text: '夜色如何', present: true }] },
        },
      ]
      const { base } = await send('case.put', { ref, scenario, base: null })
      const origin = await send('create', { ref, base, route: 'main', policy: 'strict' })
      let child: DebugStatus
      if (method === 'fork') {
        const { status } = await send('advance', { expected: origin.handle, to: { unit: 'round' } })
        child = await send('fork', { expected: status.handle, route: 'another' }, 'agent')
      } else {
        // The actor has not had a decision yet. Its connection is declared in the remaining plan.
        const saved = await send('snapshot.save', { expected: origin.handle, id: 'before' })
        child = await send('snapshot.load', { expected: saved.status.handle, snapshot: saved.snapshot }, 'agent')
      }
      const { status } = await send('submit', {
        expected: child.handle,
        proposal: { kind: 'player', id: 'next', input: { say: '可以读信吗？' } },
      })
      const next = await send('advance', { expected: status.handle, to: { unit: 'round' } })
      const done = await answerPending(send, next.status)
      const { draft } = await send('record', { handle: done.handle, route: done.handle.branch }, 'agent')
      const last = draft.steps.at(-1)!
      expect.soft(last.decisions?.find(d => d.at.actorId === at.actorId)?.reply.protocol).toBe(protocol)
      last.expect = { evidence: [{ kind: 'request', at, text: '可以读信吗', present: true }] }
      const actual = await replay(send, draft, ref.projectId)
      expect(actual.filter(([id]) => id === at.actorId)).toEqual(draft.steps.map(() => [at.actorId, protocol]))
    } finally {
      await server.close()
    }
  },
  60000,
)

it('replays a real single-decision activity without changing the same actor’s ordinary connection', async () => {
  const { server, send, share } = await entry(workspace('ai-girls-awaken-v10'))
  try {
    await share()
    const { scenario, ref } = await example(send)
    let state = await send('create', {
      projectId: ref.projectId,
      pack: scenario.pack,
      policy: 'interactive',
      start: {},
      budget: scenario.budget,
      title: '交流和接力',
      determinism: scenario.determinism,
    })
    for (const input of [
      { say: '大家早上好。' },
      { activity: 'default', operation: 'start' },
      { activity: 'default', operation: 'pass' },
    ]) {
      const id = input.operation ?? 'hello'
      const { status } = await send('submit', {
        expected: state.handle,
        proposal: { kind: 'player', id, input },
      })
      state = await answerPending(
        send,
        (await send('advance', { expected: status.handle, to: { unit: 'round' } })).status,
      )
    }
    const { draft } = await send('record', { handle: state.handle, route: 'main' })
    const actor = 'character:gpt'
    const expected = draft.steps.flatMap(s => s.decisions?.map(d => [d.at.actorId, d.reply.protocol]) ?? [])
    expect(expected.filter(([id]) => id === actor)).toEqual([
      [actor, 'native_multi'],
      [actor, 'native_multi'],
    ])
    draft.steps[0]!.expect = {
      evidence: [{ kind: 'request', at: { ...at, actorId: actor }, text: '大家早上好', present: true }],
    }
    expect(await replay(send, draft, ref.projectId)).toEqual(expected)
  } finally {
    await server.close()
  }
}, 60000)
