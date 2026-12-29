import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import type { CaseV1, CaseExpectedFailure } from '@perspectra/sdk/debug'
import { entry, example, workspace } from '../support/debug-entry.ts'

const actorId = 'character:cheng'
const at = { actorId, activation: 1, window: 1, attempt: 1 }
const subject = { at, call: 1 }
const failure: CaseExpectedFailure = {
  kind: 'failure',
  layer: 'adjudication',
  code: 'SEARCH_PAUSED',
  effect: 'recorded-rejection',
}
const search = { interact: 'investigation:search', select: { version: 1 } }

function testRoom() {
  const root = mkdtempSync(join(tmpdir(), 'verdicts-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const pack = join(root, 'study')
  execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', pack])
  // The player is allowed to search and the same room is visible to the other role.
  // Its operation must be rejected by the real resolver, not hidden from the menu.
  const script = join(pack, 'scripts/gameplay.cjs')
  const original = readFileSync(script, 'utf8')
  const changed = original.replace(
    "if (!state['search-enabled'])",
    "if (actorId === 'character:cheng' || !state['search-enabled'])",
  )
  expect(changed).not.toBe(original)
  writeFileSync(script, changed)
  return pack
}
it('a rejected role proposal never proves a failure of the accepted player input even when their operations are identical', async () => {
  const { send, server, share } = await entry(testRoom())
  try {
    await share()
    const { scenario, ref } = await example(send)
    for (const targeted of [false, true]) {
      const id = { ...ref, caseId: targeted ? 'role' : 'player' }
      const doc: CaseV1 = {
        ...scenario,
        steps: [
          {
            id: 'same',
            ...search,
            intent: 'negative',
            decisions: [{ at, reply: { protocol: 'native_multi', calls: [{ kind: 'operation', ...search }] } }],
            expect: { evidence: [targeted ? { ...failure, subject } : failure] },
          },
        ],
      }
      const { base } = await send('case.put', { ref: id, base: null, scenario: doc }, 'agent')
      const state = await send('create', { ref: id, base, route: 'main', policy: 'strict' })
      const { status } = await send('advance', { expected: state.handle, to: { unit: 'round' } })
      const { trace, report } = await send('result', { handle: status.handle, includeTrace: true }, 'agent')
      expect(
        trace!.resolutions,
        JSON.stringify({ diagnostics: report.diagnostics, calls: trace?.decisions.map(d => d.calls) }).slice(0, 700),
      ).toMatchObject([
        { actorId: 'character:player', operation: search.interact, status: 'accepted' },
        { actorId, operation: search.interact, status: 'rejected', code: 'SEARCH_PAUSED', subject },
      ])
      expect.soft(report.status).toBe(targeted ? 'passed' : 'failed')
      if (targeted) {
        const { draft } = await send('record', { handle: status.handle, route: 'main' })
        expect(draft.steps[0]?.expect?.evidence).toEqual([{ ...failure, subject }])
      }
      await send('stop', { expected: status.handle })
    }
  } finally {
    await server.close()
  }
}, 60000)

it('does not pass a second ending using assertions belonging only to the common prefix', async () => {
  const root = workspace()
  const { server, send } = await entry(root)
  try {
    const { scenario, ref } = await example(send)
    scenario.branches = [
      {
        id: 'alternate',
        after: 'search',
        steps: [{ id: 'close', say: '算了，先离开这里。', stops: [{ unit: 'round' }] }],
      },
    ]
    const { base } = await send('case.put', { ref, scenario, base: null })
    let status = await send('create', { ref, base, route: 'alternate', policy: 'strict' })
    for (const id of ['search', 'close'])
      status = (await send('advance', { expected: status.handle, stepId: id, to: { unit: 'round' } })).status
    expect(
      (await send('result', { handle: status.handle, step: { branch: 'main', stepId: 'search' } })).report.status,
    ).toBe('passed')
    const { report } = await send('result', { handle: status.handle })
    expect(report.routes[0]?.executed).toEqual(['search', 'close'])
    expect.soft(report.status).toBe('insufficient')
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'MISSING_ROUTE_ASSERTION', pointer: '/branches/0/steps/0/expect' }),
    )
    const { runTests, exportTests } = await import('../../apps/host/src/editor/tests.ts')
    const { runAcceptance } = await import('../../apps/host/src/simulation/acceptance.ts')
    const { exportProject } = await import('../../apps/host/src/editor/export.ts')
    const selected = await runTests(root, ['letter'])
    expect.soft(selected.cases[0]?.status).toBe('insufficient')
    const delivery = mkdtempSync(join(tmpdir(), 'open-ending-'))
    onTestFinished(() => rmSync(delivery, { recursive: true, force: true }))
    const exported = await exportProject(root, join(delivery, 'play'))
    const suite = exportTests(root, join(delivery, 'tests'))
    const outcome = await runAcceptance(exported.directory, join(suite.directory!, 'manifest.json'), [])
    expect(outcome.report.deliveryPassed).toBe(false)
  } finally {
    await server.close()
  }
}, 60000)

it.each([false, true])(
  '同一实例接受 Agent 省略单次桩调用的目标并录下角色窗口，先做歧义和越界拒绝检查 %s',
  async checkInvalid => {
    const { send, request, share, server } = await entry(testRoom())
    try {
      await share()
      const { scenario, ref } = await example(send)
      const state = await send('create', {
        projectId: ref.projectId,
        title: '检视拒绝归属',
        pack: scenario.pack,
        determinism: scenario.determinism,
        start: {},
        budget: scenario.budget,
        policy: 'interactive',
      })
      const input = await send(
        'submit',
        { expected: state.handle, proposal: { kind: 'player', id: 'same', input: search } },
        'agent',
      )
      const ask = (await send('advance', { expected: input.status.handle, to: { unit: 'round' } })).status
      const pending = ask.pending.find(row => row.at.actorId === actorId)!
      expect(pending?.at).toEqual(at)
      const call = { kind: 'operation' as const, ...search }
      const proposal = {
        kind: 'stub' as const,
        pending,
        intent: 'negative' as const,
        expectedFailure: failure,
        reply: { protocol: 'native_multi' as const, calls: [call] },
      }
      const invalid = [
        { ...proposal, reply: { ...proposal.reply, calls: [call, call] } },
        { ...proposal, expectedFailure: { ...failure, subject: { at, call: 2 } } },
      ]
      for (const [i, retry] of (checkInvalid ? invalid : []).entries()) {
        const response = await request('submit', { expected: ask.handle, proposal: retry }, i ? 'web' : 'agent')
        expect(response).toMatchObject({
          ok: false,
          error: { code: 'UNSUPPORTED_FAILURE', pointer: '/params/proposal/expectedFailure/subject/call' },
        })
        const check = await send('read', { handle: ask.handle })
        expect(check.handle).toEqual(ask.handle)
        expect(check.pending).toEqual(ask.pending)
      }
      const answered = await send('submit', { expected: ask.handle, proposal }, 'agent')
      let done = (await send('advance', { expected: answered.status.handle, to: { unit: 'round' } })).status
      for (let count = 0; count < 3 && done.pending.length; count++) {
        const fallback = await send(
          'submit',
          {
            expected: done.handle,
            proposal: { kind: 'stub', pending: done.pending[0]!, reply: { protocol: 'native_multi', abstain: true } },
          },
          'web',
        )
        done = (await send('advance', { expected: fallback.status.handle, to: { unit: 'round' } })).status
      }
      expect(done.drained).toBe(true)
      const { report, trace } = await send('result', { handle: done.handle, includeTrace: true })
      expect(trace!.resolutions).toMatchObject([
        { actorId: 'character:player', status: 'accepted' },
        { actorId, subject, status: 'rejected', code: failure.code },
      ])
      expect(report.status).toBe('passed')
      const { draft } = await send('record', { handle: done.handle, route: 'main' })
      expect(draft.steps[0]?.expect?.evidence).toEqual([{ ...failure, subject }])
      const { base } = await send('case.put', { ref, base: null, scenario: draft })
      const replay = await send('create', { ref, base, route: 'main', policy: 'strict' }, 'agent')
      const result = await send('advance', { expected: replay.handle, to: { unit: 'round' } }, 'agent')
      expect((await send('result', { handle: result.status.handle })).report.status).toBe('passed')
    } finally {
      await server.close()
    }
  },
  60000,
)
