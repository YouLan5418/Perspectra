import { projectTrace } from '../../apps/host/src/simulation/debug/normalize.ts'
import { expect, it } from 'vitest'
import { entry, example, workspace, answerPending } from '../support/debug-entry.ts'
import type { CaseV1, DebugStop } from '@perspectra/sdk/debug'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
const actorId = 'character:companion',
  peer = 'character:friend',
  secret = 'PRIVATE_PATROL 只在准备离场时巡到后室'
const ordinary = { actorId, activation: 1, window: 1, attempt: 1 }
const at = { ...ordinary, purpose: 'reflection' as const }
const habit = {
  evidenceContains: '第二条消息',
  habitId: 'patrol',
  version: 1,
  summary: secret,
  trigger: { period: 24, from: 0, until: 24, maxPerCycle: 1, locationId: 'location:front-room' },
  destination: 'location:back-room',
}
async function room() {
  const pack = workspace('prototype-g1')
  await editorCommand(pack, {
    operation: 'reflection-save',
    base: null,
    config: { triggers: [{ kind: 'conversation', actors: [actorId], minimumObservations: 2 }], maxCallsPerCycle: 1 },
  })
  return entry(pack)
}
it('learns from the recipient’s real reflection, suppresses movement on contact and commits the later move and private receipt once', async () => {
  const { server, send, share } = await room()
  try {
    await share()
    const { ref, scenario } = await example(send)
    const doc: CaseV1 = {
      ...scenario,
      mind: 'move-habits',
      steps: [
        {
          id: 'one',
          say: '第一条消息。',
          expect: { evidence: [{ kind: 'event', type: 'character.mind-policy', count: 0 }] },
        },
        {
          id: 'two',
          say: '第二条消息。',
          decisions: [{ at, reply: { protocol: 'reflection', habit } }],
          expect: {
            evidence: [
              { kind: 'request', at, text: '第二条消息', present: true },
              {
                kind: 'event',
                type: 'character.mind-policy',
                match: { op: 'upsert_habit', automatic: true },
                at: { unit: 'decision', edge: 'after', at },
                count: 1,
              },
              { kind: 'event', type: 'character.moved', count: 0 },
            ],
          },
        },
        {
          id: 'three',
          say: '同行者，等一下好吗？',
          expect: {
            evidence: [
              { kind: 'request', at: ordinary, text: 'PRIVATE_PATROL', present: true },
              { kind: 'request', at: { ...ordinary, actorId: peer }, text: 'PRIVATE_PATROL', present: false },
              {
                kind: 'received',
                at: 'after',
                actorId: 'character:player',
                source: 'player-ui',
                text: 'PRIVATE_PATROL',
                present: false,
              },
              { kind: 'event', type: 'character.moved', count: 0 },
            ],
          },
        },
        {
          id: 'four',
          wait: true,
          expect: {
            evidence: [
              {
                kind: 'event',
                type: 'character.mind-policy',
                match: { op: 'habit_result', outcome: 'completed' },
                count: 1,
              },
              { kind: 'event', type: 'character.moved', match: { toLocationId: 'location:back-room' }, count: 1 },
              {
                kind: 'atomic',
                actorId,
                operation: 'move',
                version: 1,
                events: [
                  { type: 'character.moved', count: 1 },
                  { type: 'character.mind-policy', count: 1 },
                  { type: 'action.resolved', count: 1 },
                ],
              },
            ],
          },
        },
        {
          id: 'five',
          wait: true,
          expect: {
            evidence: [
              { kind: 'event', type: 'character.moved', count: 0 },
              { kind: 'event', type: 'character.mind-policy', match: { op: 'habit_result' }, count: 0 },
            ],
          },
        },
      ],
    }
    const { base } = await send('case.put', { ref, scenario: doc, base: null })
    async function run(to: DebugStop) {
      let current = await send('create', { ref, base, route: 'main', policy: 'strict' })
      let pausedOnReflection = false
      for (let i = 0; i < 80 && (!current.drained || current.nextStepId); i++) {
        const result = await send('advance', { expected: current.handle, to }, i % 2 ? 'web' : 'agent')
        current = result.status
        if (to.unit === 'frame') expect(result.committed.length).toBeLessThanOrEqual(1)
        if (
          to.unit === 'decision' &&
          result.observed.some(
            edge =>
              edge.unit === 'decision' &&
              edge.edge === 'after' &&
              edge.at.purpose === 'reflection' &&
              edge.at.actorId === actorId,
          ) &&
          !pausedOnReflection
        ) {
          expect(result.stopped).toBe('boundary')
          const observed = await send('observe', {
            handle: current.handle,
            perspective: 'test-author',
            after: 0,
            limit: 500,
          })
          const saved = observed.frames.find(f => f.events.some(e => e.eventType === 'character.mind-policy'))
          expect(saved).toBeDefined()
          expect(observed.decisions.find(d => d.prepared.at.purpose === 'reflection')?.headSeqAfter).toBe(
            saved!.headSeq,
          )
          pausedOnReflection = true
        }
        if (current.state === 'failed') break
      }
      const { report, trace } = await send('result', { handle: current.handle, includeTrace: true })
      if (to.unit === 'decision') expect(pausedOnReflection).toBe(true)
      const evidence = trace!.frames.map(f => [
        f.step.stepId,
        f.events.map(e =>
          e.eventType === 'character.mind-policy' || e.eventType === 'character.moved' ? e.detail : e.eventType,
        ),
      ])
      expect(
        report.status,
        JSON.stringify({
          diagnostics: report.diagnostics,
          checks: report.routes[0]?.checks.filter(c => c.status !== 'passed'),
          evidence,
          actors: trace?.decisions.map(d => [d.prepared.step.stepId, d.prepared.at]),
        }),
      ).toBe('passed')
      expect(trace!.decisions.filter(d => d.prepared.protocol === 'reflection')[0]!.prepared.at).toEqual(at)
      expect(trace!.decisions.filter(d => d.prepared.step.stepId === 'four')).toHaveLength(0)
      const view = await send('observe', { handle: current.handle, perspective: peer, after: 0, limit: 500 })
      expect(JSON.stringify(view)).not.toContain('PRIVATE_PATROL')
      await send('stop', { expected: current.handle })
      return trace!
    }
    const a = await run({ unit: 'round' })
    const b = await run({ unit: 'frame' })
    expect(b.normalizedDigest).toBe(a.normalizedDigest)
    const byDecision = await run({ unit: 'decision', actorId, edge: 'after' })
    expect(byDecision.normalizedDigest).toBe(a.normalizedDigest)
    const changed = structuredClone(a)
    const commit = changed.frames.flatMap(f => f.events).find(e => e.eventType === 'character.mind-policy')!
    if (commit.detail.availability !== 'captured') throw Error('uncaptured')
    const data = commit.detail.value as Record<string, unknown>
    data.automatic = false
    expect(projectTrace(changed)).not.toEqual(projectTrace(a))
    const learn = {
      ...doc,
      mind: 'reflect' as const,
      steps: doc.steps.slice(0, 2).map(s =>
        s.id !== 'two'
          ? s
          : {
              ...s,
              expect: {
                evidence: [
                  { kind: 'event' as const, type: 'character.mind-policy', count: 1, match: { op: 'upsert_habit' } },
                ],
              },
            },
      ),
    }
    learn.steps.push({
      id: 'watch',
      wait: true,
      expect: { evidence: [{ kind: 'event', type: 'character.moved', count: 0 }] },
    })
    const other = { ...ref, caseId: 'draft-only' }
    const file = await send('case.put', { ref: other, base: null, scenario: learn })
    let current = await send('create', { ref: other, base: file.base, route: 'main', policy: 'strict' })
    for (let n = 0; n < 10 && (!current.drained || current.nextStepId); n++)
      current = (await send('advance', { expected: current.handle, to: { unit: 'round' } })).status
    const outcome = await send('result', { handle: current.handle, includeTrace: true })
    expect(outcome.report.status).toBe('passed')
    const policy = outcome.trace!.frames.flatMap(f => f.events).find(e => e.eventType === 'character.mind-policy')!
    expect(JSON.stringify(policy)).not.toContain('"automatic":true')
  } finally {
    await server.close()
  }
}, 70000)

it('uses only the selected role’s current evidence, leaving the real reflection pending on invalid input and recording stable selectors', async () => {
  const { send, server, request } = await room()
  try {
    const { scenario, ref } = await example(send)
    const opened = await send('create', {
      projectId: ref.projectId,
      pack: scenario.pack,
      mind: 'move-habits',
      start: {},
      determinism: scenario.determinism,
      budget: scenario.budget,
      title: '记录巡查',
      policy: 'interactive',
    })
    expect(opened.mind).toBe('move-habits')
    let state = opened
    for (const [id, say] of [
      ['one', '第一条消息。'],
      ['two', '第二条消息。'],
    ] as const) {
      state = (await send('submit', { expected: state.handle, proposal: { kind: 'player', id, input: { say } } }))
        .status
      for (let i = 0; i < 10; i++) {
        state = (await send('advance', { expected: state.handle, to: { unit: 'round' } })).status
        if (state.drained || state.pending.some(p => p.at.purpose === 'reflection')) break
        for (const pending of state.pending)
          state = (
            await send('submit', {
              expected: state.handle,
              proposal: { kind: 'stub', pending, reply: { protocol: 'native_multi', abstain: true } },
            })
          ).status
      }
    }
    const pending = state.pending.find(p => p.at.purpose === 'reflection')!
    expect(pending.at).toEqual(at)
    const tool = await send('tools', { handle: state.handle, actorId, pointRef: pending.pointRef })
    expect(tool.request.protocol).toBe('reflection')
    expect(JSON.stringify(tool.request)).toContain('habitProposals')
    expect(tool.request.observations).toContain('第二条消息。')
    expect(JSON.stringify(tool.request.observations)).not.toMatch(/sourceHash|actionId|observationId/)

    for (const bad of [
      { evidenceContains: '从未观察的人' },
      { evidenceContains: '消息' },
      { version: 8 },
      { destination: 'location:nonexistent' },
      { trigger: { ...habit.trigger, locationId: 'location:nonexistent' } },
    ]) {
      const invalid = await request('submit', {
        expected: state.handle,
        proposal: { kind: 'stub', pending, reply: { protocol: 'reflection', habit: { ...habit, ...bad } } },
      })
      expect(invalid).toMatchObject({ ok: false })
      expect((await send('read', { handle: state.handle })).pending).toContainEqual(pending)
    }
    const good = await send('submit', {
      expected: state.handle,
      proposal: { kind: 'stub', pending, reply: { protocol: 'reflection', habit } },
    })
    state = await answerPending(send, good.status)
    const { draft } = await send('record', { handle: state.handle, route: 'main' })
    expect(draft.mind).toBe('move-habits')
    expect(JSON.stringify(draft)).not.toContain('evidenceSeq')
    expect(draft.steps[1]?.decisions).toContainEqual({ at, reply: { protocol: 'reflection', habit } })
  } finally {
    await server.close()
  }
}, 45000)

it('resumes a learned habit with the same mode and isolates a genuine retirement branch', async () => {
  const { server, send, request, share } = await room()
  try {
    await share()
    const { ref, scenario } = await example(send)
    const doc: CaseV1 = {
      ...scenario,
      mind: 'move-habits',
      steps: [
        { id: 'one', say: '第一条消息。' },
        { id: 'two', say: '第二条消息。', decisions: [{ at, reply: { protocol: 'reflection', habit } }] },
      ],
    }
    const { base } = await send('case.put', { ref, base: null, scenario: doc })
    let status = await send('create', { ref, base, route: 'main', policy: 'strict' })
    for (let i = 0; i < 2; i++)
      status = (await send('advance', { expected: status.handle, to: { unit: 'round' } })).status
    expect(status.drained).toBe(true)
    const saved = await send('snapshot.save', { expected: status.handle, id: 'learned' })
    const active = await send('snapshot.load', { expected: saved.status.handle, snapshot: saved.snapshot })
    const retired = await send('fork', { expected: active.handle, route: 'retire' }, 'agent')
    const off = { ...ref, caseId: 'cannot-change-mode' }
    const next = { ...scenario, start: { snapshot: saved.snapshot }, steps: [{ id: 'no', wait: true as const }] }
    const other = await send('case.put', { ref: off, scenario: next, base: null })
    expect(await request('create', { ref: off, base: other.base, route: 'main', policy: 'strict' })).toMatchObject({
      ok: false,
      error: { layer: 'checkpoint', code: 'CHECKPOINT_MODE_MISMATCH' },
    })
    const contact = await send('submit', {
      expected: retired.handle,
      proposal: { kind: 'player', id: 'stop', input: { say: '同行者，等一下好吗？' } },
    })
    let state = (await send('advance', { expected: contact.status.handle, to: { unit: 'round' } })).status
    let retiredOnce = false
    for (let n = 0; n < 10 && !state.drained; n++) {
      for (const pending of state.pending) {
        const { request: tool } = await send('tools', {
          handle: state.handle,
          actorId: pending.at.actorId,
          pointRef: pending.pointRef,
        })
        const retire = pending.at.actorId === actorId && tool.protocol === 'native_multi' && !retiredOnce
        if (retire) {
          expect(tool.tools.map(t => t.name)).toContain('retire_habit')
          retiredOnce = true
        }
        const result = await send('submit', {
          expected: state.handle,
          proposal: {
            kind: 'stub',
            pending,
            reply: retire
              ? {
                  protocol: 'native_multi',
                  calls: [{ kind: 'tool', name: 'retire_habit', arguments: { habitId: 'patrol', expectedVersion: 1 } }],
                }
              : { protocol: tool.protocol, abstain: true },
          },
        })
        state = result.status
      }
      state = (await send('advance', { expected: state.handle, to: { unit: 'round' } })).status
    }
    expect(retiredOnce).toBe(true)
    const wait = async (handle: typeof state.handle) => {
      const now = await send('read', { handle })
      const queued = await send('submit', {
        expected: now.handle,
        proposal: { kind: 'player', id: 'later', input: { wait: true } },
      })
      const drained = await answerPending(
        send,
        (await send('advance', { expected: queued.status.handle, to: { unit: 'round' } })).status,
      )
      const trace = (await send('result', { handle: drained.handle, includeTrace: true })).trace!
      return trace.frames.flatMap(f => f.events)
    }
    const a = await wait(state.handle),
      b = await wait(active.handle)
    expect(JSON.stringify(a)).toContain('retire_habit')
    expect(a.filter(e => e.eventType === 'character.moved')).toHaveLength(0)
    expect(b.filter(e => e.eventType === 'character.moved')).toHaveLength(1)
    expect((await send('read', { handle: saved.status.handle })).handle.headHash).toBe(saved.status.handle.headHash)
  } finally {
    await server.close()
  }
}, 60000)
it('反思取证按原观察文字检查，带引号和反斜杠的原文不能被排除', async () => {
  const { server, send } = await room()
  try {
    const { ref, scenario } = await example(send)
    const schemaOnly = '该状态的实际 JSON 值，保留原类型'
    const say = '第二条消息 "找北风" 沿甲\\乙线。'
    const doc: CaseV1 = {
      ...scenario,
      mind: 'move-habits',
      steps: [
        { id: 'one', say: '第一条消息。' },
        {
          id: 'two',
          say,
          decisions: [{ at, reply: { protocol: 'reflection', habit } }],
          expect: {
            evidence: [
              { kind: 'request', at, text: say, present: true },
              { kind: 'request', at, text: say, present: false },
              { kind: 'request', at, text: '没有出现的其他话', present: false },
              { kind: 'request', at, text: schemaOnly, present: true },
              { kind: 'request', at, text: schemaOnly, present: false },
            ],
          },
        },
      ],
    }
    const { base } = await send('case.put', { ref, base: null, scenario: doc })
    const run = await send('create', { ref, base, route: 'main', policy: 'strict' })
    const first = await send('advance', { expected: run.handle, to: { unit: 'round' } })
    const { status } = await send('advance', { expected: first.status.handle, to: { unit: 'round' } })
    const { report, trace } = await send('result', { handle: status.handle, includeTrace: true })
    const prepared = trace!.decisions.find(d => d.prepared.protocol === 'reflection')!.prepared
    expect(prepared.observations).toContain(say)
    expect(JSON.stringify(prepared.context)).not.toContain(schemaOnly)
    expect(JSON.stringify(prepared.responseSchema)).toContain(schemaOnly)
    expect(report.routes[0]!.checks.map(c => c.status)).toEqual(['passed', 'failed', 'passed', 'passed', 'failed'])
    expect(report.status).toBe('failed')
  } finally {
    await server.close()
  }
}, 60000)

it('records a rejected action and a valid reflection in one round and replays both windows without spreading negative intent', async () => {
  const { server, send, share } = await room()
  try {
    await share()
    const { ref, scenario } = await example(send)
    let st = await send('create', {
      projectId: ref.projectId,
      pack: scenario.pack,
      mind: 'move-habits',
      start: {},
      determinism: scenario.determinism,
      budget: scenario.budget,
      title: '同一步内分别判断',
      policy: 'interactive',
    })
    let refused = false,
      learned = false
    for (const [id, say] of [
      ['one', '第一条消息。'],
      ['two', '第二条消息。'],
    ] as const) {
      st = (await send('submit', { expected: st.handle, proposal: { kind: 'player', id, input: { say } } })).status
      for (let i = 0; i < 16; i++) {
        st = (await send('advance', { expected: st.handle, to: { unit: 'round' } })).status
        if (st.drained) break
        for (const pending of st.pending) {
          const { request } = await send(
            'tools',
            { handle: st.handle, actorId: pending.at.actorId, pointRef: pending.pointRef },
            'agent',
          )
          if (id === 'two' && request.at.actorId === actorId && !refused && request.protocol === 'native_multi') {
            st = (
              await send(
                'submit',
                {
                  expected: st.handle,
                  proposal: {
                    kind: 'stub',
                    pending,
                    intent: 'negative',
                    expectedFailure: {
                      kind: 'failure',
                      layer: 'tool-protocol',
                      code: 'INVALID_OUTPUT',
                      effect: 'no-business-change',
                    },
                    reply: {
                      protocol: request.protocol,
                      calls: [{ kind: 'tool', name: 'express', arguments: { segments: [], endTurn: true } }],
                    },
                  },
                },
                'agent',
              )
            ).status
            refused = true
          } else if (id === 'two' && request.protocol === 'reflection' && request.at.actorId === actorId) {
            st = (
              await send('submit', {
                expected: st.handle,
                proposal: { kind: 'stub', pending, reply: { protocol: 'reflection', habit } },
              })
            ).status
            learned = true
          } else {
            st = (
              await send('submit', {
                expected: st.handle,
                proposal: { kind: 'stub', pending, reply: { protocol: request.protocol, abstain: true } },
              })
            ).status
          }
        }
      }
      expect(st.drained).toBe(true)
    }
    expect({ refused, learned }).toEqual({ refused: true, learned: true })
    const { draft } = await send('record', { handle: st.handle, route: 'main' })
    const live = await send('result', { handle: st.handle, includeTrace: true }, 'agent')
    expect(draft.steps[1]?.intent).toBe('negative')
    expect(draft.steps[1]?.decisions).toContainEqual({ at, reply: { protocol: 'reflection', habit } })
    const count = (r: typeof live) =>
      r.trace!.frames.flatMap(f => f.events).filter(e => e.eventType === 'character.mind-policy').length
    expect(count(live)).toBe(1)
    const { base } = await send('case.put', { ref, base: null, scenario: draft }, 'agent')
    let replay = await send('create', { ref, base, route: 'main', policy: 'strict' })
    for (let i = 0; i < draft.steps.length; i++)
      replay = (await send('advance', { expected: replay.handle, to: { unit: 'round' } })).status
    const checked = await send('result', { handle: replay.handle, includeTrace: true })
    expect(checked.report.status, JSON.stringify(checked.report.diagnostics).slice(0, 860)).toBe('passed')
    expect(count(checked)).toBe(1)
    expect(checked.trace!.normalizedDigest).toBe(live.trace!.normalizedDigest)
  } finally {
    await server.close()
  }
}, 65000)
