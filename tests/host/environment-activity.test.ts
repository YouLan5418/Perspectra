import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withTestBoundaries, type TestBoundaries } from '@perspectra/core'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import type { ScriptedPeer, ScriptedReply } from '@perspectra/providers/scripted-model'
import { expect, it, onTestFinished, vi } from 'vitest'
import { applyScenario } from '../../apps/host/src/simulation/scenario.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'

const actorId = 'character:cheng'
async function passBook(
  mode: 'script' | 'search' | 'multiple' | 'pass' | 'silent' | 'fixed' | 'mixed' | 'wrong',
  protocol?: 'native_multi' | 'legacy_single' | 'batch_single',
) {
  const home = mkdtempSync(join(tmpdir(), 'environment-activity-'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const pack = join(home, 'study')
  execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', pack])
  if (protocol) {
    const file = join(pack, 'scripts/activities/field-study.js')
    writeFileSync(
      file,
      readFileSync(file, 'utf8')
        .replaceAll("'leave'", "'pass'")
        .replace("['record']", "['pass']")
        .replace("speech: 'free'", "speech: 'choices'")
        .replace('speechChoices: []', "speechChoices: ['轮到你了']")
        .replace('narration: true', 'narration: false'),
    )
  }
  if (mode === 'script')
    appendFileSync(
      join(pack, 'scripts/activities/field-study.js'),
      "\nactivityScript.simulate = () => ({decision:'publish',segments:[{type:'speech',text:'我来登记。'}]})\n",
    )

  const settle = vi.fn<ScriptedReply['settle']>()
  const dispatch = vi.fn<ScriptedPeer>(async ({ prepared, authorized }) => {
    const choiceFor = (id: string, tool = 'interact') =>
      Number(
        Object.entries(prepared.catalog?.bindings ?? {}).find(
          ([, row]) => row.tool === tool && (row.parameters.definitionRef as WorldJsonObject).id === id,
        )?.[0],
      )
    if (protocol) {
      if (mode === 'silent' || prepared.messages.some(m => m.content.includes('operationReceipts')))
        return { calls: [], settle }
      const option = (
        authorized.affordances as {
          interactions?: {
            targetRef: WorldJsonObject
            bindingId: string
            definitionRef: WorldJsonObject
            arguments: WorldJsonObject
          }[]
        }[]
      )
        .flatMap(a => a.interactions ?? [])
        .find(row => row.definitionRef.id === 'activity:pass')
      if (!option) return { calls: [], settle }
      const { targetRef, bindingId, definitionRef, arguments: args } = option
      const action = {
        name: 'interact',
        arguments:
          protocol === 'legacy_single'
            ? { targetRef, bindingId, definitionRef, arguments: args }
            : { choice: choiceFor('activity:pass') },
      }
      const speech = {
        name: 'express',
        arguments: { segments: [{ type: 'speech', text: mode === 'wrong' ? '改写' : '轮到你了' }] },
      }
      const calls = mode === 'mixed' ? [action, speech] : [mode === 'pass' ? action : speech]
      if (protocol === 'legacy_single')
        return {
          raw: {
            toolCalls: calls.map(c => ({
              name: 'submit_actions',
              arguments:
                c.name === 'express'
                  ? { decision: 'publish', ...c.arguments }
                  : { decision: 'perform', actionType: 'interact', parameters: c.arguments },
            })),
          },
          settle,
        }
      return { calls, settle }
    }
    const choice = choiceFor('investigation:search', 'search_room')
    if (!Number.isSafeInteger(choice)) return { calls: [], settle }
    const search = { id: 'record', name: 'search_room', arguments: { choice } }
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
    defaultProtocol: protocol ?? 'native_multi',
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
  expect(first.tools.map(t => t.name)).toContain('search_room')
  expect(first).toMatchObject({
    actorId,
    protocol: 'native_multi',
    decisionId: expect.any(String),
    prepared: { catalog: { singleDecision: true } },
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
  expect(first.prepared.catalog?.singleDecision).toBe(true)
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

for (const protocol of ['native_multi', 'batch_single', 'legacy_single'] as const) {
  it.each(['pass', 'silent', 'fixed', 'mixed', 'wrong'] as const)(
    'unnamed activity keeps ' + protocol + ' and admits one logical choice (%s)',
    async mode => {
      const { dispatch, intents, outcomes, events, onFormatFailure } = await passBook(mode, protocol)
      const first = dispatch.mock.calls[0]![0]
      expect(first.protocol).toBe(protocol)
      expect(first.prepared.catalog?.singleDecision).toBe(true)
      expect(first.tools.map(t => t.name)).toEqual(
        protocol === 'native_multi'
          ? ['express', 'move', 'interact', 'recall_observations', 'recall_messages']
          : ['submit_actions'],
      )
      if (protocol !== 'legacy_single') expect(JSON.stringify(first.tools)).not.toMatch(/activityId|revision|轮到你了/u)
      expect(first.authorized.activity).toMatchObject({ id: expect.any(String), revision: 2 })
      const updates = events.filter(
        e => e.eventType === 'activity.updated' && (e.data as { operation?: string }).operation === 'pass',
      )
      expect(updates).toHaveLength(Number(mode === 'pass'))
      if (mode === 'pass')
        expect(updates[0]!.data).toMatchObject({
          state: { revision: 3, id: (first.authorized.activity as { id: string }).id },
        })
      if (mode === 'wrong' || mode === 'mixed') {
        expect(dispatch).toHaveBeenCalledTimes(1)
        expect(onFormatFailure.mock.calls).toMatchObject([[{ protocol, attempt: 1, status: 'invalid_output' }]])
      } else expect(onFormatFailure).not.toHaveBeenCalled()
      if (mode === 'pass' || mode === 'fixed') {
        expect(intents).toHaveLength(1)
        expect(outcomes).toMatchObject([{ status: 'accepted', opKind: mode === 'pass' ? 'world_action' : 'express' }])
      } else {
        expect(intents).toEqual([])
        expect(outcomes).toEqual([])
      }
      expect(
        events.filter(e => e.eventType === 'character.speak' && JSON.stringify(e.data).includes('轮到你了')),
      ).toHaveLength(Number(mode === 'fixed'))
    },
    30000,
  )
}
