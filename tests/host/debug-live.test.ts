import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { WorldExecutionEngine } from '@perspectra/core'
import { WorldStore } from '@perspectra/core/store'
import type { DebugHandle, DebugParams, CaseV1 } from '@perspectra/sdk/debug'
import { answerPending, entry, example, workspace } from '../support/debug-entry.ts'
import { Journal } from '../../apps/host/src/simulation/debug/journal.ts'

const actorId = 'character:cheng'
const first = { actorId, activation: 1, window: 1, attempt: 1 }
const queries = {
  protocol: 'native_multi' as const,
  calls: [
    { kind: 'query' as const, name: 'recall_observations', arguments: { limit: 2 } },
    { kind: 'query' as const, name: 'recall_messages', arguments: { limit: 1 } },
  ],
}
const speech = {
  protocol: 'native_multi' as const,
  calls: [
    {
      kind: 'tool' as const,
      name: 'express',
      arguments: { segments: [{ type: 'speech', text: '雾已散去。' }], endTurn: true },
    },
  ],
}
const toFrame = { unit: 'frame' as const }
const toRound = { unit: 'round' as const }
const toBefore = { unit: 'decision' as const, edge: 'before' as const, actorId }
const toAfter = { ...toBefore, edge: 'after' as const }
type Client = Awaited<ReturnType<typeof entry>>
async function start({ send, share }: Client, budget: Partial<CaseV1['budget']> = {}) {
  await share()
  const { scenario, ref } = await example(send)
  const ready = await send('create', {
    projectId: ref.projectId,
    pack: scenario.pack,
    start: {},
    policy: 'interactive',
    budget: { ...scenario.budget, ...budget },
    title: '雾中问候',
    determinism: scenario.determinism,
  })
  const { status } = await send('submit', {
    expected: ready.handle,
    proposal: { kind: 'player', id: 'greet', input: { say: '你还记得这间屋子吗？' } },
  })
  return { status, ref }
}
function watch() {
  const spy = vi.spyOn(WorldStore.prototype, 'commitRound')
  const held = (expected: DebugHandle) => {
    const instance = spy.mock.instances.at(-1)
    expect(instance).toBeDefined()
    const db = new DatabaseSync(Reflect.get(instance!, 'path'), { readOnly: true })
    try {
      expect(db.prepare('SELECT seq, event_hash FROM events ORDER BY seq DESC LIMIT 1').get()).toEqual({
        seq: expected.headSeq,
        event_hash: expected.headHash,
      })
      expect(db.prepare('SELECT owner_id FROM writer_leases').all()).toEqual([])
    } finally {
      db.close()
    }
  }
  return { held, count: () => spy.mock.calls.length, close: () => spy.mockRestore() }
}
it.each(['budget', 'stop'])(
  'retains both sides of the search frame link after %s interrupts a native batch',
  async mode => {
    const client = await entry(workspace())
    const { server, send } = client
    const db = watch()
    try {
      const { status } = await start(client, mode === 'budget' ? { frames: 2 } : {})
      using prepared = vi.spyOn(Journal.prototype, 'prepared')
      const before = await send('advance', { expected: status.handle, to: toBefore })
      expect(before).toMatchObject({ committed: [1], stopped: 'needs-input', status: { pending: [{ at: first }] } })
      const pending = before.status.pending[0]!
      const queued = await send('submit', {
        expected: before.status.handle,
        proposal: {
          kind: 'stub',
          pending,
          reply: {
            protocol: 'native_multi',
            calls: [{ kind: 'operation', interact: 'investigation:search', select: { version: 1 } }, speech.calls[0]!],
          },
        },
      })
      const search = await send('advance', { expected: queued.status.handle, to: toFrame })
      expect(search).toMatchObject({ committed: [2], stopped: 'boundary' })
      const { handle } = search.status
      db.held(handle)
      const count = db.count()
      let evidence: Pick<Journal, 'frames' | 'decisions' | 'resolutions'>
      if (mode === 'stop') {
        expect(prepared).toHaveBeenCalledOnce()
        const journal = prepared.mock.contexts[0]
        expect(journal).toBeInstanceOf(Journal)
        await send('stop', { expected: handle })
        evidence = journal as Journal
      } else {
        const blocked = await send('advance', { expected: handle, to: toRound })
        expect(blocked).toMatchObject({ stopped: 'budget', committed: [] })
        const { report, trace } = await send('result', { handle: blocked.status.handle, includeTrace: true })
        expect(report).toMatchObject({ status: 'failed', spent: { frames: 2 } })
        expect(report.diagnostics).toContainEqual(
          expect.objectContaining({
            layer: 'budget',
            code: 'BUDGET_EXCEEDED',
            pointer: '/budget/frames',
          }),
        )
        evidence = trace!
      }
      expect(db.count()).toBe(count)
      const { decisions, resolutions, frames } = evidence
      expect(frames).toMatchObject([{ frame: 1 }, { frame: 2, headSeq: handle.headSeq, headHash: handle.headHash }])
      expect(frames[1]!.events.some(e => e.eventType === 'character.speak')).toBe(false)
      expect(resolutions.filter(r => r.frame === 1)).toMatchObject([{ actorId: 'character:player' }])
      expect(resolutions.find(r => r.frame === 1)).not.toHaveProperty('subject')
      expect(decisions).toMatchObject([{ prepared: { at: first } }])
      expect.soft(decisions[0]!.calls).toMatchObject([
        { index: 1, status: 'accepted', frames: [2], result: { availability: 'captured' } },
        { index: 2, status: 'cancelled', frames: [] },
      ])
      expect(resolutions.filter(r => r.actorId === actorId)).toMatchObject([
        { frame: 2, actorId, operation: 'investigation:search', status: 'accepted', subject: { at: first, call: 1 } },
      ])
    } finally {
      db.close()
      await server.close()
    }
  },
  60000,
)

it('parks after each real commit outside the lease, checks one pending reply across clients and resumes the same activation', async () => {
  const client = await entry(workspace())
  const { server, send, request } = client
  const db = watch()
  try {
    const { status, ref } = await start(client)
    const opened = await send('advance', { expected: status.handle, to: toFrame }, 'agent')
    expect(opened).toMatchObject({
      committed: [1],
      stopped: 'boundary',
      status: { drained: false, frozen: true, pending: [] },
    })
    const { handle } = opened.status
    db.held(handle)
    const count = db.count()
    await delay(160)
    expect(db.count()).toEqual(count)
    expect(await send('read', { handle })).toEqual(opened.status)
    expect((await send('observe', { handle, perspective: 'test-author', after: 0, limit: 100 })).decisions).toEqual([])
    expect((await request('snapshot.save', { expected: handle, id: 'half' })).ok).toBe(false)
    const before = await send('advance', { expected: handle, to: toBefore })
    expect(before).toMatchObject({
      stopped: 'needs-input',
      committed: [],
      status: { frozen: true, drained: false, pending: [{ at: first }] },
    })
    const expected = before.status.handle,
      pending = before.status.pending[0]!
    const observe = (perspective: string) => send('observe', { handle, perspective, after: 0, limit: 100 }, 'agent')
    const playerView = await observe('character:player')
    expect(playerView.status.actors).toEqual(['character:player'])
    expect(playerView.status.pending).toEqual([])
    expect(JSON.stringify(playerView)).not.toContain(pending.pointRef)
    expect(JSON.stringify(playerView)).not.toContain(pending.schemaDigest)
    const acting = await observe(actorId)
    expect(acting.status.pending).toEqual([pending])
    expect(acting.status.actors).toEqual([actorId])
    expect((await observe('test-author')).status).toEqual(before.status)
    db.held(expected)
    const { request: menu } = await send('tools', { handle, actorId, pointRef: pending.pointRef }, 'agent')
    expect(menu).toMatchObject({
      at: first,
      protocol: 'native_multi',
      schemaDigest: pending.schemaDigest,
      asOfWorldSeq: handle.headSeq,
    })
    expect(menu.tools).toContainEqual(expect.objectContaining({ name: 'recall_messages', proposal: 'query' }))
    expect(menu.tools).toContainEqual(expect.objectContaining({ name: 'express', proposal: 'tool' }))
    expect(menu.people?.map(p => p.id)).toContain('character:player')
    expect(menu.people?.map(p => p.id)).not.toContain(actorId)
    const bypass = await request('submit', {
      expected,
      proposal: {
        kind: 'stub',
        pending,
        reply: {
          protocol: 'native_multi',
          calls: [{ kind: 'tool', name: 'move', arguments: { locationId: 'location:forged' } }],
        },
      },
    })
    expect(bypass).toMatchObject({ ok: false, error: { code: 'UNKNOWN_TOOL' } })
    expect((await request('tools', { handle, actorId: 'character:player', pointRef: pending.pointRef })).ok).toBe(false)
    const args: DebugParams<'submit'> = { expected, proposal: { kind: 'stub', pending, reply: queries } }
    for (const changed of [
      { ...pending, schemaDigest: 'sha256:' + '0'.repeat(64) },
      { ...pending, pointRef: 'missing' },
    ]) {
      expect(
        (await request('submit', { expected, proposal: { kind: 'stub', pending: changed, reply: queries } })).ok,
      ).toBe(false)
    }
    const malformed = await request('submit', {
      expected,
      proposal: {
        kind: 'stub',
        pending,
        reply: {
          protocol: 'native_multi',
          calls: [{ kind: 'query', name: 'recall_messages', arguments: { limit: 'x' } }],
        },
      },
    })
    expect(malformed).toMatchObject({
      ok: false,
      error: { pointer: expect.stringContaining('/params/proposal/reply') },
    })
    expect(await send('read', { handle })).toEqual(before.status)
    const replies = await Promise.all([
      request('submit', args, 'web', 'author'),
      request('submit', args, 'agent', 'other'),
    ])
    expect(replies.map(r => r.ok).sort()).toEqual([false, true])
    expect(await request('submit', args, 'web', 'author')).toEqual(replies[0])
    const queued = await send('read', { handle })
    expect(queued).toMatchObject({ frozen: true, pending: [], queued: true })
    expect(db.count()).toEqual(count)
    const after = await send('advance', { expected: queued.handle, to: toAfter })
    expect(after).toMatchObject({
      committed: [],
      stopped: 'boundary',
      status: { frozen: true, pending: [], drained: false },
    })
    expect(after.observed).toContainEqual({ unit: 'decision', at: first, edge: 'after' })
    const receipt = await send('observe', { handle, after: 0, limit: 100, perspective: 'test-author' })
    expect(receipt.decisions).toHaveLength(1)
    expect(receipt.decisions[0]?.calls.map(c => [c.name, c.status])).toEqual([
      ['recall_observations', 'accepted'],
      ['recall_messages', 'accepted'],
    ])
    db.held(after.status.handle)
    const next = await send('advance', { expected: after.status.handle, to: toFrame })
    expect(next).toMatchObject({
      committed: [],
      stopped: 'needs-input',
      status: { pending: [{ at: { ...first, window: 2 } }] },
    })
    const second = next.status.pending[0]!
    const submitted = await send(
      'submit',
      { expected: next.status.handle, proposal: { kind: 'stub', pending: second, reply: speech } },
      'agent',
    )
    const spoke = await send('advance', { expected: submitted.status.handle, to: toFrame })
    expect(spoke).toMatchObject({ committed: [2], stopped: 'boundary', status: { frozen: true, drained: false } })
    db.held(spoke.status.handle)
    await answerPending(send, spoke.status)
    const { draft } = await send('record', { handle, route: 'main' })
    expect(draft.steps[0]?.decisions?.map(d => d.reply)).toEqual([queries, speech])
    expect(JSON.stringify(draft)).not.toMatch(/callId|bindingId|pointRef/)
    const { report } = await send('result', { handle })
    // A recording with no assertion is evidence, never an acceptance verdict.
    expect(report.status).toBe('insufficient')
    const { base } = await send('case.put', { ref, scenario: draft, base: null })
    const current = await send('read', { handle })
    const replay = await send(
      'replay',
      { expected: current.handle, ref, base, route: 'main', compareTrace: report.routes[0]!.traceDigest! },
      'agent',
    )
    const strict = await send('advance', { expected: replay.handle, to: toBefore })
    expect(strict).toMatchObject({ stopped: 'boundary', status: { pending: [{ at: first }] } })
    expect(
      await request('submit', {
        expected: strict.status.handle,
        proposal: { kind: 'stub', pending: strict.status.pending[0]!, reply: queries },
      }),
    ).toMatchObject({ ok: false, error: { code: 'STRICT_MODE' } })
    const done = await send('advance', { expected: strict.status.handle, to: toRound })
    expect(done.status.drained).toBe(true)
    const right = await send('result', { handle: replay.handle })
    expect(right.report.status, JSON.stringify(right.report.diagnostics)).toBe('insufficient')
    expect(right.report.routes[0]?.checks).toMatchObject([{ status: 'passed' }])
    expect(right.report.routes[0]!.traceDigest).toEqual(report.routes[0]!.traceDigest)
    draft.steps[0]!.expect = {
      evidence: [
        { kind: 'frames', count: 2 },
        { kind: 'call', subject: { at: first, call: 2 }, status: 'accepted' },
        { kind: 'request', at: second.at, text: 'recall_messages', present: true },
      ],
    }
    const revised = await send('case.put', { ref, base, scenario: draft }, 'agent')
    const tested = await send('create', { ref, base: revised.base, policy: 'strict', route: 'main' })
    const auto = await send('advance', { expected: tested.handle, to: toRound })
    expect(auto.committed).toEqual([1, 2])
    const checked = await send('result', { handle: tested.handle })
    expect(checked.report.status, JSON.stringify(checked.report.diagnostics)).toBe('passed')
    expect(checked.report.routes[0]!.checks).toHaveLength(3)
  } finally {
    db.close()
    await server.close()
  }
}, 60000)

function midnight(scenario: CaseV1): CaseV1 {
  return {
    ...scenario,
    start: {
      status: { public: { slot: '深夜' } },
      scenes: { 'character:player': 'scene:living-room', 'character:deepseek': 'scene:kitchen' },
      skipAutoStart: ['prologue'],
    },
    steps: [{ id: 'go', move: 'location:kitchen', expect: { started: 'midnight-fridge' } }],
  }
}
it('stops between movement and immediate world work and refuses a new write before exhausting a single frame allowance', async () => {
  const { server, send } = await entry(workspace('kitchen'))
  const db = watch()
  try {
    const { scenario, ref } = await example(send)
    const doc = midnight(scenario)
    const { base } = await send('case.put', { ref, scenario: doc, base: null })
    const setup = { ref, base, route: 'main', policy: 'strict' as const }
    const full = await send('create', setup)
    const moved = await send('advance', { expected: full.handle, to: toFrame })
    expect(moved).toMatchObject({ stopped: 'boundary', committed: [1], status: { drained: false } })
    db.held(moved.status.handle)
    const began = await send('advance', { expected: moved.status.handle, to: toFrame })
    expect(began).toMatchObject({ stopped: 'boundary', committed: [2], status: { drained: false } })
    db.held(began.status.handle)
    const end = await send('advance', { expected: began.status.handle, to: toRound })
    expect(end.status.drained).toBe(true)
    expect((await send('result', { handle: full.handle })).report.status).toBe('passed')
    const limit = await send('create', { ...setup, budget: { ...scenario.budget, frames: 1 } })
    const blocked = await send('advance', { expected: limit.handle, to: toRound })
    expect(blocked).toMatchObject({ stopped: 'budget', committed: [1], status: { state: 'failed' } })
    db.held(blocked.status.handle)
    const { report: stopped, trace } = await send('result', { handle: limit.handle, includeTrace: true })
    expect(stopped.spent.frames).toBe(1)
    expect(stopped.status).toBe('failed')
    expect(stopped.diagnostics).toContainEqual(
      expect.objectContaining({ layer: 'budget', code: 'BUDGET_EXCEEDED', pointer: '/budget/frames' }),
    )
    expect(stopped.routes[0]?.checks).toContainEqual(expect.objectContaining({ kind: 'execution', status: 'failed' }))
    expect(stopped.diagnostics.filter(issue => issue.code === 'ASSERTION_FAILED')).toEqual([])
    expect(trace?.frames).toHaveLength(1)
  } finally {
    db.close()
    await server.close()
  }
}, 60000)
it('terminates an unanswered decision without delivering a reply or consuming another frame', async () => {
  const client = await entry(workspace())
  const { server, send } = client
  const db = watch()
  try {
    const { status } = await start(client)
    const asked = await send('advance', { expected: status.handle, to: toRound })
    expect(asked).toMatchObject({
      stopped: 'needs-input',
      committed: [1],
      status: { drained: false, pending: [{ at: first }] },
    })
    db.held(asked.status.handle)
    const frozen = await send('freeze', { expected: asked.status.handle }, 'agent')
    expect(frozen.frozen).toBe(true)
    const count = db.count()
    await send('stop', { expected: frozen.handle })
    expect(db.count()).toBe(count)
  } finally {
    db.close()
    await server.close()
  }
}, 30000)

it('keeps the exact same request and virtual time across time spent on a human reply', async () => {
  const client = await entry(workspace())
  const { server, send } = client
  try {
    const { status } = await start(client)
    // A short aggregate deadline must pause, too. The default for an entire scene is 120s.
    const open = WorldExecutionEngine.prototype.beginRequest
    using total = vi.spyOn(WorldExecutionEngine.prototype, 'beginRequest').mockImplementation(function (
      this: WorldExecutionEngine,
      options,
    ) {
      return open.call(this, { ...options, budget: { ...options?.budget, deadlineMs: 5000 } })
    })
    const first = await send('advance', { expected: status.handle, to: toRound })
    expect(total).toHaveBeenCalled()
    expect(first.status.state).toBe('needs-input')
    const expected = first.status.handle
    expect(await send('freeze', { expected })).toEqual(first.status)
    await delay(10200)
    expect(await send('read', { handle: expected }, 'agent')).toEqual(first.status)
    const blocked = await send('advance', { expected, to: toFrame }, 'agent')
    expect(blocked).toMatchObject({ stopped: 'needs-input', status: first.status, committed: [] })
    await answerPending(send, first.status)
    expect((await send('result', { handle: expected })).report.spent.decisions).toEqual(1)
  } finally {
    await server.close()
  }
}, 30000)

it('acknowledges an in-flight freeze only after the actual FIFO worker is finished and before any new request', async () => {
  const client = await entry(workspace())
  const { server, send, request } = client
  const admitted = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>()
  const original = WorldStore.prototype.commitRound
  const spy = vi.spyOn(WorldStore.prototype, 'commitRound')
  try {
    const { status } = await start(client)
    spy.mockImplementationOnce(async function (this: WorldStore, ...args) {
      admitted.resolve()
      await resume.promise
      return original.apply(this, args)
    })
    const advancing = send('advance', { expected: status.handle, to: toRound })
    await admitted.promise
    const now = await send('read', { handle: status.handle }, 'agent')
    expect(now).toMatchObject({ state: 'running', frozen: false, drained: false })
    const requested = await send('freeze', { expected: now.handle }, 'agent')
    expect(requested).toMatchObject({ state: 'freezing', frozen: false, drained: false })
    expect((await request('advance', { expected: requested.handle, to: toFrame }, 'agent')).ok).toBe(false)
    resume.resolve()
    const frozen = await advancing
    expect(frozen).toMatchObject({
      stopped: 'frozen',
      committed: [1],
      status: { state: 'frozen', frozen: true, drained: false, pending: [] },
    })
    expect(
      (await send('observe', { handle: now.handle, after: 0, limit: 100, perspective: 'test-author' })).decisions,
    ).toEqual([])
    const next = await send('advance', { expected: frozen.status.handle, to: toBefore })
    expect(next.stopped).toBe('needs-input')
    await answerPending(send, next.status)
  } finally {
    resume.resolve()
    spy.mockRestore()
    await server.close()
  }
}, 30000)
