import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withTestBoundaries, type TestBoundaries } from '@perspectra/core'
import type { ScriptedPeer, ScriptedReply } from '@perspectra/providers/scripted-model'
import { expect, it, onTestFinished, vi } from 'vitest'
import { applyScenario } from '../../apps/host/src/simulation/scenario.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'

const actorId = 'character:cheng'
async function passBook(mode: 'script' | 'search' | 'multiple') {
  const home = mkdtempSync(join(tmpdir(), 'environment-activity-'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const pack = join(home, 'study')
  execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', pack])
  if (mode === 'script')
    appendFileSync(
      join(pack, 'scripts/activities/field-study.js'),
      "\nactivityScript.simulate = () => ({decision:'publish',segments:[{type:'speech',text:'我来登记。'}]})\n",
    )

  const settle = vi.fn<ScriptedReply['settle']>()
  const dispatch = vi.fn<ScriptedPeer>(async ({ prepared }) => {
    const choice = prepared.turnToolPlan?.routes.find(route => route.name === 'search_room')?.choices[0]
    if (choice === undefined) return { calls: [], settle }
    const search = { id: 'record', name: 'search_room', arguments: { choice, arguments: {} } }
    return { raw: { toolCalls: mode === 'multiple' ? [search, { ...search, id: 'again' }] : [search] }, settle }
  })
  const onFormatFailure = vi.fn()
  const timeout = (ms: number) => AbortSignal.timeout(ms)
  let now = Date.UTC(2030, 0, 1)
  const sim = await LensSimulation.open(pack, {}, undefined, {
    dispatch,
    onFormatFailure,
    timeout,
    modes: new Map(),
    defaultProtocol: 'native_multi',
    tailBackup: false,
    recordScriptedInputs: false,
    tempDirectoryPrefix: 'perspectra-env-',
    experiment: { now: () => now, random: () => 0.5, wakeAt: time => (now = Math.max(now, time)) },
  })
  onTestFinished(() => sim.close())
  const operationCommitIntent = vi.fn<NonNullable<TestBoundaries['operationCommitIntent']>>()
  const operationOutcome = vi.fn<NonNullable<TestBoundaries['operationOutcome']>>()
  const decisionSettled = vi.fn<NonNullable<TestBoundaries['decisionSettled']>>()
  const control: TestBoundaries = {
    beforeLease() {},
    beforeCommit() {},
    released() {},
    afterSubmit() {},
    activeNow: () => performance.now(),
    timeout,
    operationCommitIntent,
    operationOutcome,
    decisionSettled,
  }
  const result = await withTestBoundaries(control, () =>
    applyScenario(sim, {
      title: '交接勘查簿',
      steps: ['start', 'pass-book'].map(operation => ({ activity: 'field-study', operation })),
    }),
  )
  expect(result.steps.map(step => step.error)).toEqual([undefined, undefined])
  return {
    dispatch,
    settle,
    onFormatFailure,
    intents: operationCommitIntent.mock.calls.flat(),
    outcomes: operationOutcome.mock.calls.flat(),
    decisions: decisionSettled.mock.calls.flat(),
    events: sim.events(),
    state: await sim.state(),
  }
}

it('attributes the activity script publication and its transaction without dispatching externally', async () => {
  const { dispatch, decisions, intents, outcomes, events, state } = await passBook('script')
  expect(dispatch).not.toHaveBeenCalled()
  const tx = events.filter(e => e.transactionId === intents[0]!.transactionId)
  expect(tx.filter(e => e.eventType === 'world.tick-advanced')).toHaveLength(1)
  expect(tx.filter(e => e.eventType === 'action.resolved')).toMatchObject([{ data: { actorId, accepted: true } }])
  expect(state.transcript.filter(line => line.text.includes('我来登记。'))).toHaveLength(1)
  const origin = { actorId, source: 'activity_script', decisionId: expect.any(String) }
  expect(decisions).toMatchObject([{ ...origin, status: 'answered', submitted: true }])
  const op = { ...origin, decisionId: decisions[0]!.decisionId, opIndex: 0, opKind: 'express' }
  expect(outcomes).toMatchObject([{ ...op, status: 'accepted' }])
  expect(intents).toMatchObject([op])
  expect(events).toContainEqual(
    expect.objectContaining({ eventType: 'character.speak', transactionId: intents[0]!.transactionId }),
  )
}, 30000)

it('links one native activity call to operation zero and its committed record', async () => {
  const { dispatch, settle, intents, outcomes, decisions, events } = await passBook('search')
  const first = dispatch.mock.calls[0]![0]
  expect(first).toMatchObject({
    actorId,
    protocol: 'native_multi',
    decisionId: expect.any(String),
    prepared: { turnToolPlan: { singleDecision: true } },
  })
  const origin = { actorId, source: 'decision', decisionId: first.decisionId }
  const op = { ...origin, opIndex: 0, opKind: 'world_action' }
  expect(decisions[0]).toMatchObject({ ...origin, status: 'answered', submitted: true })
  expect(outcomes).toMatchObject([{ ...op, status: 'accepted' }])
  expect(intents).toMatchObject([op])
  expect(settle.mock.calls[0]).toMatchObject([[{ callId: 'record', status: 'accepted' }], false, false, ['record']])
  expect(
    events.filter(e => e.transactionId === intents[0]!.transactionId && e.eventType === 'activity.updated'),
  ).toMatchObject([{ data: { operation: 'record' } }])
}, 30000)

it('rejects multiple calls in a single activity decision without dispatching a format repair', async () => {
  const { dispatch, settle, onFormatFailure, decisions, intents, outcomes, events } = await passBook('multiple')
  expect(dispatch).toHaveBeenCalledTimes(1)
  const [first] = dispatch.mock.calls[0]!
  expect(first.prepared.turnToolPlan?.singleDecision).toBe(true)
  expect(onFormatFailure.mock.calls).toMatchObject([
    [{ protocol: 'native_multi', attempt: 1, status: 'invalid_output' }],
  ])
  expect(settle.mock.calls).toEqual([[[], false, true, ['record', 'again']]])
  expect(decisions).toMatchObject([
    { actorId, source: 'decision', decisionId: first.decisionId, status: 'invalid_output', submitted: false },
  ])
  expect(intents).toEqual([])
  expect(outcomes).toEqual([])
  expect(events).not.toContainEqual(
    expect.objectContaining({ eventType: 'activity.updated', data: expect.objectContaining({ operation: 'record' }) }),
  )
}, 30000)
