import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import type { DebugParams, DebugRequest, DebugResult, CaseReply, CaseV1 } from '@perspectra/sdk/debug'
import { openDebugProject } from '../../apps/host/src/editor/debug-project.ts'
import { DebugSessionService } from '../../apps/host/src/simulation/debug/service.ts'
import { compareTrace, finishTrace } from '../../apps/host/src/simulation/debug/normalize.ts'
import { LiveStep } from '../../apps/host/src/simulation/debug/live-step.ts'
import * as recall from '../../apps/host/src/runtime/character-recall-queries.ts'
import { example, workspace } from '../support/debug-entry.ts'

// Separate receipt namespaces on the same service, with no HTTP listener or external transport.
function clients(root = workspace()) {
  const service = new DebugSessionService(openDebugProject(root))
  onTestFinished(() => service.close())
  type Method = DebugRequest['method']
  function request<M extends Method>(method: M, params: DebugParams<M>, key = 'web', requestId: string = randomUUID()) {
    return service.dispatch({ key, access: 'edit' }, { apiVersion: 'perspectra/debug/v1', method, params, requestId })
  }
  async function send<M extends Method>(
    method: M,
    params: DebugParams<M>,
    key?: string,
    requestId?: string,
  ): Promise<DebugResult<M>> {
    const response = await request(method, params, key, requestId)
    if (!response.ok) throw new Error(method + ' ' + JSON.stringify(response.error))
    return response.result as DebugResult<M>
  }
  async function open(steps?: CaseV1['steps'], epochUtc?: string) {
    const { ref, scenario } = await example(send)
    if (steps) scenario.steps = steps
    if (epochUtc) scenario.determinism.clock.epochUtc = epochUtc
    const { base } = await send('case.put', { ref, scenario, base: null })
    return send('create', { ref, base, route: 'main', policy: 'strict' })
  }
  return { send, request, open }
}

function verifyHead(store: unknown, handle: { headSeq: number; headHash: string }) {
  if (!(store instanceof WorldStore)) throw new Error('Missing committing store')
  const db = new DatabaseSync(Reflect.get(store, 'path'), { readOnly: true })
  try {
    expect(db.prepare('SELECT seq, event_hash FROM events ORDER BY seq DESC LIMIT 1').get()).toEqual({
      seq: handle.headSeq,
      event_hash: handle.headHash,
    })
    expect(db.prepare('SELECT owner_id FROM writer_leases').all()).toEqual([])
  } finally {
    db.close()
  }
}

it('recovers a lost advance acknowledgement without another charge or witness delivery, even if another client retries first', async () => {
  const { open, send, request } = clients()
  const { handle } = await open()
  using commits = vi.spyOn(WorldStore.prototype, 'commitRound')
  const args = { expected: handle, to: { unit: 'round' as const } }
  // Lose the completed response at the transport boundary. Recovery has only the original request.
  const lost = async () => {
    await request('advance', args, 'web', 'search-once')
    throw new Error('ack dropped')
  }
  await expect(lost()).rejects.toThrow('ack dropped')
  const now = await send('read', { handle }, 'agent')
  expect(now.drained).toBe(true)
  expect(now.handle.headSeq).toBeGreaterThan(handle.headSeq)
  verifyHead(commits.mock.instances.at(-1)!, now.handle)
  expect(await request('advance', args, 'agent', 'search-once')).toMatchObject({
    ok: false,
    error: { code: 'STALE_SESSION' },
    current: now.handle,
  })
  const recovered = await send('advance', args, 'web', 'search-once')
  expect(recovered.status).toEqual(now)
  expect(recovered.committed).toEqual([1])
  expect(await request('advance', { ...args, expected: now.handle }, 'web', 'search-once')).toMatchObject({
    ok: false,
    error: { code: 'REQUEST_ID_CONFLICT' },
  })
  const { report, trace } = await send('result', { handle, includeTrace: true }, 'agent')
  expect(report.status, JSON.stringify(report.diagnostics)).toBe('passed')
  expect(trace!.frames).toHaveLength(1)
  expect(trace!.frames[0]!.events.length).toBeGreaterThan(1)
  expect(trace!.resolutions.filter(r => r.operation === 'investigation:search')).toMatchObject([
    { status: 'accepted', frame: 1 },
  ])
  expect(
    trace!.deliveries.filter(
      d => d.actorId === 'character:cheng' && d.source === 'observation' && JSON.stringify(d.evidence).includes('翻找'),
    ),
  ).toHaveLength(1)
  expect(commits).toHaveBeenCalledTimes(1)
  verifyHead(commits.mock.instances.at(-1)!, now.handle)
}, 40000)

const at = (actorId: string, window = 1) => ({ actorId, activation: 1, window, attempt: 1 })
const say = (text: string): CaseReply => ({
  protocol: 'native_multi',
  calls: [{ kind: 'tool', name: 'express', arguments: { segments: [{ type: 'speech', text }], endTurn: true } }],
})
const both: CaseReply = {
  protocol: 'native_multi',
  calls: [
    { kind: 'query', name: 'recall_observations', arguments: { limit: 2 } },
    { kind: 'query', name: 'recall_messages', arguments: { limit: 1 } },
  ],
}

it.each(['2030-01-01T00:00:00Z', '2042-07-19T01:04:02Z'])(
  'waits for the slower first real recall and fills the next native request in proposal order on the test clock %s',
  async epochUtc => {
    const { open, send } = clients()
    const finished: string[] = []
    const second = Promise.withResolvers<void>()
    const create = recall.createCharacterRecallQueries
    using probe = vi.spyOn(recall, 'createCharacterRecallQueries').mockImplementation((...args) => {
      const queries = new Map(create(...args))
      for (const [name, query] of queries) {
        queries.set(name, {
          ...query,
          async read(input) {
            if (name === 'recall_observations') await second.promise
            const result = await query.read(input)
            finished.push(name)
            if (name === 'recall_messages') second.resolve()
            return result
          },
        })
      }
      return queries
    })
    const actor = 'character:cheng'
    const { handle } = await open(
      [
        {
          id: 'ask',
          say: '能回忆一下封蜡的颜色吗？',
          decisions: [
            { at: at(actor), reply: both },
            { at: at(actor, 2), reply: say('我记得是蓝色。') },
          ],
          expect: { evidence: [{ kind: 'frames', count: 2 }] },
        },
      ],
      epochUtc,
    )
    const advanced = await send('advance', { expected: handle, to: { unit: 'round' } })
    expect(probe).toHaveBeenCalled()
    expect(finished).toEqual(['recall_messages', 'recall_observations'])
    expect(advanced.committed).toEqual([1, 2])
    const { trace, report } = await send('result', { handle, includeTrace: true })
    expect(report.status, JSON.stringify(report.diagnostics)).toBe('passed')
    expect(report.spent).toMatchObject({ decisions: 2, toolCalls: 3, frames: 2 })
    const [first, follow] = trace!.decisions
    expect(first!.calls).toMatchObject([
      {
        name: 'recall_observations',
        status: 'accepted',
        returnedOrder: 1,
        frames: [],
        result: { availability: 'captured' },
      },
      {
        name: 'recall_messages',
        status: 'accepted',
        returnedOrder: 2,
        frames: [],
        result: { availability: 'captured' },
      },
    ])
    expect(first!.headSeqAfter).toEqual(first!.prepared.asOfWorldSeq)
    expect(follow!.prepared.asOfWorldSeq).toBe(first!.headSeqAfter)
    const context = follow!.prepared.context
    if (context.availability !== 'captured' || !Array.isArray(context.value))
      throw new Error('Missing second wire request')
    const messages = context.value as Array<{
      role: string
      toolCallId?: string
      timestamp?: number
      content?: Array<{ type: string; id: string; name: string }>
    }>
    const calls = messages
      .filter(m => m.role === 'assistant')
      .flatMap(m => (Array.isArray(m.content) ? m.content.filter(t => t.type === 'toolCall') : []))
    expect(calls.map(c => c.name)).toEqual(['recall_observations', 'recall_messages'])
    expect(new Set(calls.map(c => c.id)).size).toBe(2)
    const results = messages.filter(m => m.role === 'toolResult')
    expect(results.map(r => r.toolCallId)).toEqual(calls.map(c => c.id))
    const epoch = Date.parse(epochUtc)
    expect(report.spent.virtualMs).toBe(0)
    expect(results.map(m => m.timestamp)).toEqual([epoch, epoch])
    const received = trace!.deliveries.filter(d => d.source === 'request' && d.actorId === actor)
    expect(received).toHaveLength(2)
    expect(received[1]!.evidence).toEqual(context)
    // Receipt times are part of the exact scripted input. A one-ms drift should be visible in replay.
    const changed = structuredClone(trace!)
    const prepared = changed.decisions[1]!.prepared.context
    if (prepared.availability !== 'captured' || !Array.isArray(prepared.value))
      throw new Error('Missing captured tools')
    const index = messages.indexOf(results[0]!)
    const receipt = prepared.value[index]
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) throw new Error('Missing tool receipt')
    receipt.timestamp = epoch + 1
    const difference = compareTrace({ branch: 'main', stepId: 'ask' }, trace!, finishTrace(changed))
    expect(difference.diagnostics).toMatchObject([
      { code: 'TRACE_DIVERGED', pointer: '/decisions/1/prepared/context/value/' + index + '/timestamp' },
    ])
    expect(JSON.stringify(results[0])).toContain('封蜡的颜色')
    expect(JSON.stringify(results[1])).not.toContain('封蜡的颜色')
    expect(follow!.calls).toMatchObject([{ name: 'express', status: 'accepted', frames: [2] }])
  },
  40000,
)

it('parks an admitted foreground commit while a separate-room role is still deciding, with no lease held at the stop', async () => {
  const { send, open } = clients(workspace('character-autonomy'))
  const near = 'character:companion',
    far = 'character:friend'
  const { handle } = await open([
    {
      id: 'evening',
      say: '晚饭准备好了吗？',
      decisions: [
        { at: at(near), reply: say('马上就好。') },
        { at: at(far), reply: { protocol: 'native_multi', abstain: true } },
      ],
      expect: { evidence: [{ kind: 'frames', count: 2 }] },
    },
  ])
  const prepare = LiveStep.prototype.prepared
  const release = Promise.withResolvers<void>()
  const admitted = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const prompts: string[] = []
  // Add latency to a real, already prepared reply. No scheduler, decision or store result is replaced.
  using replies = vi.spyOn(LiveStep.prototype, 'prepared').mockImplementation(async function (this: LiveStep, input) {
    const actor = input.request.at.actorId
    prompts.push(actor)
    if (actor === far) await release.promise
    return prepare.call(this, input)
  })
  const commit = WorldStore.prototype.commitRound
  let ordinal = 0
  using commits = vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementation(async function (
    this: WorldStore,
    ...args
  ) {
    if (++ordinal === 2) {
      admitted.resolve()
      await resume.promise
    }
    return commit.apply(this, args)
  })
  const work = send('advance', { expected: handle, to: { unit: 'round' } })
  try {
    await Promise.race([
      admitted.promise,
      work.then(r => {
        throw new Error('No foreground write: ' + JSON.stringify(r.diagnostics))
      }),
    ])
    expect(prompts.toSorted()).toEqual([near, far])
    const current = await send('read', { handle }, 'agent')
    const ack = await send('freeze', { expected: current.handle }, 'agent')
    expect(ack).toMatchObject({ state: 'freezing', frozen: false })
    resume.resolve()
    const stop = await work
    expect(stop).toMatchObject({ stopped: 'frozen', committed: [1, 2], status: { frozen: true, drained: false } })
    verifyHead(commits.mock.instances.at(-1)!, stop.status.handle)
    const page = await send('observe', { handle, after: 0, limit: 100, perspective: 'test-author' })
    expect(page.decisions.find(d => d.prepared.at.actorId === far)).toMatchObject({ status: 'awaiting', calls: [] })
    expect(page.deliveries.some(d => d.source === 'player-ui')).toBe(false)
    release.resolve()
    const final = await send('advance', { expected: stop.status.handle, to: { unit: 'round' } }, 'agent')
    expect(final.status.drained).toBe(true)
    const { report, trace } = await send('result', { handle, includeTrace: true })
    expect(report.status, JSON.stringify(report.diagnostics)).toBe('passed')
    expect(trace!.decisions.find(d => d.prepared.at.actorId === far)?.status).toBe('abstained')
    expect(replies).toHaveBeenCalledTimes(2)
    expect(commits).toHaveBeenCalledTimes(2)
  } finally {
    release.resolve()
    resume.resolve()
    await work
  }
}, 40000)

it('keeps the real activity decision pending after a two-call refusal and then commits exactly one legal candidate', async () => {
  const { send, request } = clients(workspace('ai-girls-awaken-v10'))
  const { ref, scenario } = await example(send)
  const ready = await send('create', {
    projectId: ref.projectId,
    pack: scenario.pack,
    policy: 'interactive',
    title: '轮到谁',
    start: {},
    budget: scenario.budget,
    determinism: scenario.determinism,
  })
  async function play(expected: typeof ready.handle, operation: string) {
    const { status } = await send('submit', {
      expected,
      proposal: { kind: 'player', id: operation, input: { activity: 'default', operation } },
    })
    return send('advance', { expected: status.handle, to: { unit: 'round' } })
  }
  const start = await play(ready.handle, 'start')
  expect(start.status.drained, JSON.stringify(start.diagnostics)).toBe(true)
  const { status } = await play(start.status.handle, 'pass')
  expect(status.pending).toHaveLength(1)
  const pending = status.pending[0]!
  const { request: menu } = await send('tools', {
    handle: status.handle,
    pointRef: pending.pointRef,
    actorId: pending.at.actorId,
  })
  expect(menu).toMatchObject({ singleDecision: true, protocol: 'native_multi', at: { actorId: 'character:gpt' } })
  const selector = menu.candidates.find(
    c => 'interact' in c.selector && c.selector.interact === 'activity:pass',
  )?.selector
  if (!selector || !('interact' in selector))
    throw new Error('Missing activity pass: ' + JSON.stringify(menu.candidates))
  const call = { kind: 'operation' as const, ...selector }
  const proposal = {
    kind: 'stub' as const,
    pending,
    reply: { protocol: 'native_multi' as const, calls: [call, call] },
  }
  expect(await request('submit', { expected: status.handle, proposal })).toMatchObject({
    ok: false,
    error: { layer: 'tool-protocol', code: 'SINGLE_DECISION', pointer: '/params/proposal/reply/calls' },
  })
  expect(await send('read', { handle: status.handle })).toEqual(status)
  const answer = await send(
    'submit',
    { expected: status.handle, proposal: { ...proposal, reply: { ...proposal.reply, calls: [call] } } },
    'agent',
  )
  const end = await send('advance', { expected: answer.status.handle, to: { unit: 'round' } })
  expect(end.committed).toHaveLength(1)
  // The production activity follows a committed action with a separate expression opportunity.
  expect(end.status.pending).toHaveLength(1)
  const next = end.status.pending[0]!
  expect(next.at.actorId).toBe(pending.at.actorId)
  expect(next.pointRef).not.toBe(pending.pointRef)
  const follow = await send('tools', { handle: end.status.handle, pointRef: next.pointRef, actorId: next.at.actorId })
  expect(follow.request).toMatchObject({ singleDecision: true, protocol: 'native_multi' })
  expect(JSON.stringify(follow.request.context)).not.toContain('player-only')
  const closed = await send('submit', {
    expected: end.status.handle,
    proposal: { kind: 'stub', pending: next, reply: { protocol: follow.request.protocol, abstain: true } },
  })
  const drained = await send('advance', { expected: closed.status.handle, to: { unit: 'round' } })
  expect(drained.status.drained).toBe(true)
  expect(drained.committed).toEqual([])
  const { trace } = await send('result', { handle: status.handle, includeTrace: true })
  expect(trace!.decisions).toMatchObject([
    { calls: [{ status: 'accepted', frames: [end.committed[0]] }] },
    { status: 'abstained' },
  ])
  expect(trace!.frames.flatMap(f => f.events).filter(e => e.eventType === 'activity.updated')).toHaveLength(3)
}, 40000)

it('preserves the committed move and skips the now ineligible expression from the same native proposal', async () => {
  const { open, send } = clients()
  const actor = 'character:cheng'
  const forbidden = '这一句不应送到任一房间。'
  const { handle } = await open([
    {
      id: 'move-away',
      say: '请去卧室看看。',
      decisions: [
        {
          at: at(actor),
          reply: {
            protocol: 'native_multi',
            calls: [
              { kind: 'move', locationId: 'location:bedroom' },
              {
                kind: 'tool',
                name: 'express',
                arguments: { segments: [{ type: 'speech', text: forbidden }], endTurn: true },
              },
            ],
          },
        },
      ],
      expect: {
        evidence: [
          { kind: 'frames', count: 2 },
          { kind: 'call', subject: { at: at(actor), call: 1 }, status: 'accepted' },
          { kind: 'call', subject: { at: at(actor), call: 2 }, status: 'skipped' },
        ],
      },
    },
  ])
  const first = await send('advance', { expected: handle, to: { unit: 'frame' } })
  expect(first.committed).toEqual([1])
  const moved = await send('advance', { expected: first.status.handle, to: { unit: 'frame' } })
  expect(moved.committed, JSON.stringify(moved.diagnostics)).toEqual([2])
  const end = await send('advance', { expected: moved.status.handle, to: { unit: 'round' } })
  expect(end.committed).toEqual([])
  expect(end.status.handle.headHash).toBe(moved.status.handle.headHash)
  const { trace, report } = await send('result', { handle, includeTrace: true })
  expect(report.status, JSON.stringify(report.diagnostics)).toBe('passed')
  expect(trace!.decisions.find(d => d.prepared.at.actorId === actor)?.calls).toMatchObject([
    { status: 'accepted', frames: [2] },
    { name: 'express', status: 'skipped', reason: 'scene_changed', frames: [] },
  ])
  expect(JSON.stringify(trace!.frames)).not.toContain(forbidden)
  expect(
    JSON.stringify(trace!.deliveries.filter(d => d.source === 'observation' || d.source === 'message')),
  ).not.toContain(forbidden)
}, 40000)

it.each(['store.before-commit', 'store.after-commit'] as const)(
  'retains the exact durable prefix across a fault at %s and an advance retry',
  async point => {
    const { open, send, request } = clients()
    const { handle } = await open()
    const commit = WorldStore.prototype.commitRound
    let injected = 0
    using probe = vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementationOnce(async function (
      this: WorldStore,
      ...args
    ) {
      const writer = new WorldStore(Reflect.get(this, 'path'), {
        hit(cut) {
          if (cut === point) {
            injected++
            throw new Error('test interruption at ' + cut)
          }
        },
      })
      try {
        return await commit.apply(writer, args)
      } finally {
        writer.close()
      }
    })
    const args = { expected: handle, to: { unit: 'round' as const } }
    const result = await send('advance', args, 'agent', 'cut')
    expect(injected).toBe(1)
    expect(result.stopped).toBe('failed')
    const committed = point === 'store.after-commit'
    expect(result.committed).toEqual(committed ? [1] : [])
    if (committed) expect(result.status.handle.headSeq).toBeGreaterThan(handle.headSeq)
    else {
      expect(result.status.handle.headSeq).toBe(handle.headSeq)
      expect(result.status.handle.headHash).toBe(handle.headHash)
    }
    verifyHead(probe.mock.instances[0]!, result.status.handle)
    expect(await send('advance', args, 'agent', 'cut')).toEqual(result)
    expect(await request('advance', args, 'web', 'cut')).toMatchObject({ ok: false, error: { code: 'STALE_SESSION' } })
    const { trace, report } = await send('result', { handle, includeTrace: true })
    expect(report.spent.frames).toBe(Number(committed))
    expect(trace!.frames).toHaveLength(Number(committed))
    expect(
      trace!.resolutions.filter(r => r.operation === 'investigation:search' && r.status === 'accepted'),
    ).toHaveLength(Number(committed))
    const observations = trace!.deliveries.filter(
      d => d.actorId === 'character:cheng' && d.source === 'observation' && JSON.stringify(d.evidence).includes('翻找'),
    )
    expect(observations).toHaveLength(Number(committed))
    expect(report.status).toBe('failed')
    expect(trace!.complete).toBe(false)
    expect((await send('read', { handle })).handle).toEqual(result.status.handle)
    verifyHead(probe.mock.instances[0]!, result.status.handle)
    // A pre-commit fault leaves the inbox claimed. The Host deliberately warns and preserves
    // that unsettled turn base during stop, before the isolated test directory is removed.
    await send('stop', { expected: result.status.handle })
  },
  40000,
)
