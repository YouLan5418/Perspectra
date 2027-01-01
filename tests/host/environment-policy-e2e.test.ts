import type { ToolProtocolMode } from '@perspectra/providers/chat'
import { isJsonObject, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type { CaseProposalCall } from '@perspectra/sdk/debug'
import { expect, it, vi } from 'vitest'
import { playSettings } from '../../apps/host/src/play-settings.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import type {
  EnvironmentPending,
  EnvironmentPrepared,
  EnvironmentReply,
  EnvironmentToolCall,
} from '../../apps/host/src/simulation/environment/protocol.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { cheng, companion, policyService } from '../fixtures/environment-policy.ts'

type Policy = EnvironmentPrepared['policyInput']
const friend = 'character:friend'
const secret = 'PRIVATE_NOTE 别忘了藏在后室的信。'
const say = { say: '听到我了吗？' }
const expression = { segments: [{ type: 'speech', text: '听得见。' }] }
const abstain = ({ policyInput }: EnvironmentPrepared): EnvironmentReply => ({
  mode: 'structured',
  protocol: policyInput.protocol,
  abstain: true,
})

function observationSeq(policy: Policy) {
  const message = policy.messages.findLast(m => m.role === 'user')
  expect(policy.responseSchema).toBeDefined()
  const { evidence } = JSON.parse(String(message?.content)) as {
    evidence: { kind: string; seq: number; excerpt: string }[]
  }
  // The absolute number in the formal reflection prompt must be returned as-is.
  const row = evidence.find(e => e.kind === 'observation' && e.excerpt.includes('记得带伞'))
  expect(row?.seq).toBeGreaterThan(0)
  return row!.seq
}

// Tap the official model channel before the environment builds either response.
// Forward every request to the real service and let the external client answer it.
function captureDispatch() {
  const open = LensSimulation.open.bind(LensSimulation)
  const requests: { actorId: string; policy: unknown }[] = []
  const spy = vi.spyOn(LensSimulation, 'open').mockImplementation((pack, start, composition, options) => {
    const reflection = options?.reflection ?? options?.experiment.reflection
    if (!options || !reflection) throw new Error('Expected an active reflection transport')
    return open(pack, start, composition, {
      ...options,
      dispatch(window) {
        const { actorId, messages, protocol } = window
        const tools = window.tools.map(({ name, description, schema }) => ({ name, description, parameters: schema }))
        requests.push(structuredClone({ actorId, policy: { messages, protocol, tools } }))
        return options.dispatch(window)
      },
      reflection(actorId, call, ...args) {
        requests.push(
          structuredClone({
            actorId,
            policy: { protocol: 'reflection', messages: call.messages, tools: [], responseSchema: call.schema },
          }),
        )
        return reflection(actorId, call, ...args)
      },
    })
  })
  return { requests, spy }
}

it('E06 keeps private reflection out of a peer’s policy and deliveries, preserving the actual model inputs', async () => {
  const create = await policyService('reflection')
  const capture = captureDispatch()
  using spy = capture.spy
  async function run(hidden: boolean) {
    const world = await create({ mind: 'reflect' })
    const baseline = await world.observe(friend)
    expect(baseline.deliveries).toEqual([])
    const peer: Policy[] = []
    let reflections = 0
    const answer = (prepared: EnvironmentPrepared, pending: EnvironmentPending): EnvironmentReply => {
      const { policyInput } = prepared
      const { actorId } = pending.at
      expect({ actorId, policy: policyInput }).toStrictEqual(capture.requests.shift())
      if (actorId === friend) peer.push(policyInput)
      if (policyInput.protocol !== 'reflection') return abstain(prepared)
      expect(actorId).toBe(companion)
      reflections++
      const update = { kind: 'open-loop', status: 'open', text: secret, evidenceSeq: observationSeq(policyInput) }
      return { mode: 'model', protocol: 'reflection', output: { updates: hidden ? [update] : [] } }
    }
    await world.round({ say: '明天会下雨。' }, answer)
    await world.round({ say: '记得带伞。' }, answer)
    const seen = await world.observe(friend, baseline.cursor)
    expect(seen.more).toBe(false)
    expect(JSON.stringify(seen.deliveries)).toContain('记得带伞')
    await world.round({ say: '我们走吧。' }, answer)
    const next = await world.observe(friend, seen.cursor)
    expect(JSON.stringify(next.deliveries)).toContain('我们走吧')
    expect(next.observedThroughEntry).toBe(world.status.sealedThrough)
    expect((await world.observe(friend, next.cursor)).deliveries).toEqual([])
    expect(peer).toHaveLength(3)
    expect(reflections).toBe(1)
    expect(capture.requests).toEqual([])
    const { events } = await world.diff()
    const commits = events.filter(e => e.eventType === 'character.reflect')
    expect(commits).toHaveLength(hidden ? 1 : 0)
    if (hidden) expect(JSON.stringify(commits)).toContain(secret)
    const visible = { peer, baseline: baseline.baseline, before: seen.deliveries, after: next.deliveries }
    expect(JSON.stringify(visible)).not.toContain(secret)
    return { visible, frames: world.status.lastFrame }
  }
  const base = await run(false)
  const extra = await run(true)
  expect(spy).toHaveBeenCalledTimes(2)
  expect(extra.frames).toBe(base.frames + 1)
  expect(extra.visible).toStrictEqual(base.visible)
}, 60000)

function envelope(protocol: ToolProtocolMode): EnvironmentToolCall {
  if (protocol === 'native_multi') return { name: 'express', arguments: expression }
  const args =
    protocol === 'batch_single' ? { ops: [{ kind: 'express', ...expression }] } : { decision: 'publish', ...expression }
  return { name: 'submit_actions', arguments: args }
}

function structured(protocol: ToolProtocolMode, call: CaseProposalCall): EnvironmentReply {
  // CaseReply distinguishes single-call legacy proposals from both multi-call protocols.
  if (protocol === 'legacy_single') return { mode: 'structured', protocol: 'legacy_single', calls: [call] }
  return { mode: 'structured', protocol, calls: [call] }
}

function expectRepair(first: EnvironmentPending, second: EnvironmentPending) {
  expect(first.at.attempt).toBe(1)
  expect(second.step).toEqual(first.step)
  expect(second.at).toEqual({ ...first.at, attempt: 2 })
  expect(second.pointRef).not.toBe(first.pointRef)
  expect(second.schemaDigest).not.toBe(first.schemaDigest)
}

it.each(['native_multi', 'batch_single', 'legacy_single'] as const)(
  'E07 validates structured %s proposals before consumption and runs real model repairs through settlement',
  async protocol => {
    const create = await policyService('investigation')
    const world = await create({ protocols: { default: protocol } })
    const wire = envelope(protocol)
    await world.round(say, async ({ policyInput }, pending) => {
      expect(policyInput.protocol).toBe(protocol)
      expect(policyInput.tools.map(tool => tool.name)).toContain(wire.name)
      expect(pending.at.actorId).toBe(cheng)
      await world.reject(pending, structured(protocol, { kind: 'move', locationId: 'location:absent' }), 'NO_CANDIDATE')
      await world.reject(
        pending,
        structured(protocol, { kind: 'tool', name: 'wrong_tool', arguments: {} }),
        'UNKNOWN_TOOL',
      )
      const tool = protocol === 'legacy_single' ? 'submit_actions' : 'express'
      await world.reject(
        pending,
        structured(protocol, { kind: 'tool', name: tool, arguments: { segments: 7 } }),
        'ARGUMENTS_INVALID',
      )
      const args = protocol === 'legacy_single' ? { decision: 'publish', ...expression } : expression
      return structured(protocol, { kind: 'tool', name: tool, arguments: args })
    })
    const first = await world.result()
    expect(first.usage).toMatchObject({ decisions: 1, externalRequests: 1, responsesConsumed: 1, formatRepairs: 0 })
    expect(first.entries.filter(e => e.kind === 'decision.settled')).toMatchObject([
      { source: 'external', status: 'accepted', frame: 2, opIndex: 0 },
    ])
    for (const [index, invalid] of [
      { name: 'wrong_tool', arguments: {} },
      { name: wire.name, rawArguments: '{"segments":[' },
      { name: wire.name, rawArguments: '[]' },
    ].entries()) {
      const succeeds = index !== 2
      const before = await world.result()
      const attempts: EnvironmentPending[] = []
      await world.round(say, ({ policyInput }, pending) => {
        expect(policyInput.protocol).toBe(protocol)
        attempts.push(pending)
        const retry = succeeds
          ? { name: wire.name, rawArguments: JSON.stringify(wire.arguments) }
          : { name: wire.name, arguments: { segments: 3 } }
        return {
          mode: 'model',
          protocol,
          toolCalls: [attempts.length === 1 ? { ...invalid, callId: 'invalid' } : retry],
        }
      })
      expect(attempts).toHaveLength(2)
      expectRepair(attempts[0]!, attempts[1]!)
      const after = await world.result()
      const rows = after.entries.slice(before.entries.length)
      const prepared = rows.filter(e => e.kind === 'decision.prepared')
      expect(prepared).toMatchObject(attempts)
      expect(prepared[1]!.decisionId).toBe(prepared[0]!.decisionId)
      const settled = rows.filter(e => e.kind === 'decision.settled')
      expect(settled).toMatchObject([
        {
          source: 'external',
          decisionId: prepared[0]!.decisionId,
          status: 'invalid_output',
          transactionId: null,
          frame: null,
        },
        {
          source: 'external',
          decisionId: prepared[1]!.decisionId,
          status: succeeds ? 'accepted' : 'invalid_output',
          transactionId: succeeds ? expect.any(String) : null,
          frame: succeeds ? before.usage.frames + 2 : null,
        },
      ])
      expect(settled[0]!.entry).toBeLessThan(prepared[1]!.entry)
      expect(settled[0]!.callId).toBe('invalid')
      expect(settled[1]).not.toHaveProperty('callId')
      expect(rows.at(-1)?.kind).toBe('round.sealed')
      expect(after.usage).toMatchObject({
        decisions: before.usage.decisions + 1,
        externalRequests: before.usage.externalRequests + 2,
        responsesConsumed: before.usage.responsesConsumed + 2,
        formatRepairs: before.usage.formatRepairs + 1,
        toolCalls: before.usage.toolCalls + 2,
        frames: before.usage.frames + (succeeds ? 2 : 1),
      })
    }
    // A failed repair ends this activation. A fresh model reply can still commit in the same world.
    await world.round(say, () => ({ mode: 'model', protocol, toolCalls: [wire] }))
    expect((await world.result()).usage).toMatchObject({
      decisions: 5,
      externalRequests: 8,
      responsesConsumed: 8,
      formatRepairs: 3,
      toolCalls: 7,
      frames: 9,
    })
    const { events } = await world.diff()
    expect(
      events.filter(e => e.eventType === 'character.speak' && JSON.stringify(e.detail).includes('听得见。')),
    ).toHaveLength(4)
    expect((await world.observe('character:aru')).deliveries).toEqual([])
  },
  60000,
)

const batch = {
  name: 'submit_actions',
  arguments: {
    ops: [
      { kind: 'express', ...expression, callId: 'inner-a' },
      { kind: 'express', ...expression, callId: 'inner-b' },
    ],
  },
}
const native = { name: 'express', arguments: expression }
it.each([
  { protocol: 'batch_single', toolCalls: [{ ...batch, callId: 'outer' }], ids: ['outer', 'outer'] },
  { protocol: 'batch_single', toolCalls: [batch], ids: [undefined, undefined] },
  {
    protocol: 'native_multi',
    toolCalls: [
      { ...native, callId: 'native-a' },
      { ...native, callId: 'native-b' },
    ],
    ids: ['native-a', 'native-b'],
  },
  { protocol: 'native_multi', toolCalls: [native, { ...native, callId: 'native-b' }], ids: [undefined, 'native-b'] },
] as const)(
  'E07 settlement IDs follow the explicit $protocol reply slots $ids',
  async ({ protocol, toolCalls, ids }) => {
    const create = await policyService('investigation')
    const world = await create({ protocols: { default: protocol } })
    await world.round(say, () => ({ mode: 'model', protocol, toolCalls }))
    const settlements = (await world.result()).entries.filter(e => e.kind === 'decision.settled')
    expect(settlements).toMatchObject(
      ids.map((_, opIndex) => ({ opIndex, attribution: 'verified', status: 'accepted' })),
    )
    for (const [index, id] of ids.entries()) {
      if (id === undefined) expect(settlements[index]).not.toHaveProperty('callId')
      else expect(settlements[index]!.callId).toBe(id)
    }
  },
  30000,
)

it('E07 rejects a mixed query batch as a whole and carries only the repaired read into the next window', async () => {
  const create = await policyService('investigation')
  const world = await create({ protocols: { default: 'legacy_single', characters: { [cheng]: 'native_multi' } } })
  const query = { name: 'recall_observations', arguments: { limit: 1 } }
  const windows: EnvironmentPending[] = []
  await world.round(say, ({ policyInput }, pending) => {
    expect(policyInput.protocol).toBe('native_multi')
    windows.push(pending)
    const protocol = 'native_multi'
    if (windows.length === 1) return { mode: 'model', protocol, toolCalls: [query, envelope(protocol)] }
    if (windows.length === 2) {
      expectRepair(windows[0]!, pending)
      return { mode: 'model', protocol, toolCalls: [{ ...query, callId: 'read-again' }] }
    }
    expect(pending.at).toEqual({ ...windows[0]!.at, window: 2, attempt: 1 })
    expect(policyInput.messages).toContainEqual(
      expect.objectContaining({ role: 'toolResult', toolName: query.name, toolCallId: 'read-again' }),
    )
    return { mode: 'structured', protocol, abstain: true }
  })
  expect(windows).toHaveLength(3)
  const { usage, entries } = await world.result()
  expect(usage).toMatchObject({ decisions: 2, externalRequests: 3, responsesConsumed: 3, formatRepairs: 1, frames: 1 })
  expect(entries.filter(e => e.kind === 'decision.settled')).toMatchObject([
    { status: 'invalid_output', frame: null },
    { status: 'accepted', opIndex: 0, callId: 'read-again', frame: null },
    { status: 'abstained', frame: null },
  ])
  expect((await world.observe(cheng)).deliveries.filter(d => d.source === 'query')).toHaveLength(1)
}, 30000)

it('E07 charges the repair that spends the final call before the official loop can submit perform', async () => {
  const create = await policyService('investigation')
  const open = WorldHostRuntime.create.bind(WorldHostRuntime)
  // Configure the real scheduler, without altering the loop or the service counters.
  using budget = vi
    .spyOn(WorldHostRuntime, 'create')
    .mockImplementationOnce(options => open({ ...options, playSettings: playSettings({ maximumNpcCalls: 2 }) }))
  const protocol = 'legacy_single'
  const world = await create({ protocols: { default: protocol } })
  expect(budget).toHaveBeenCalledOnce()
  await world.round(say, ({ controlMeta }, pending) => {
    const locationId = 'location:bedroom'
    expect(controlMeta.candidates.some(c => 'move' in c.selector && c.selector.move === locationId)).toBe(true)
    const args = { decision: 'perform', actionType: 'move', parameters: { locationId } }
    const name = 'submit_actions'
    const call = pending.at.attempt === 1 ? { name, rawArguments: '{' } : { name, arguments: args }
    return { mode: 'model', protocol, toolCalls: [call] }
  })
  const { usage, entries } = await world.result()
  expect(usage).toMatchObject({
    decisions: 1,
    externalRequests: 2,
    responsesConsumed: 2,
    formatRepairs: 1,
    frames: 1,
    operations: 0,
  })
  expect(entries.filter(e => e.kind === 'decision.settled')).toMatchObject([
    { status: 'invalid_output', transactionId: null, frame: null },
    { status: 'budget_exhausted', transactionId: null, frame: null },
  ])
  expect((await world.diff()).events.some(e => e.eventType === 'character.moved')).toBe(false)
}, 30000)

it.each(['tree', 'activity'] as const)(
  'E07 attributes %s decisions without an external request',
  async kind => {
    const create = await policyService(kind)
    const world = await create()
    if (kind === 'tree') await world.round(say)
    else {
      await world.round({ activity: 'field-study', operation: 'start' })
      await world.round({ activity: 'field-study', operation: 'pass-book' })
    }
    const { entries, usage } = await world.result()
    expect(usage).toMatchObject({
      decisions: 0,
      externalRequests: 0,
      responsesConsumed: 0,
      formatRepairs: 0,
      toolCalls: 0,
      scriptedResponses: 1,
    })
    expect(entries.filter(e => e.kind === 'decision.prepared')).toEqual([])
    const settlements = entries.filter(e => e.kind === 'decision.settled')
    expect(settlements).toMatchObject([
      {
        source: kind === 'tree' ? 'actor_tree' : 'activity_script',
        opIndex: 0,
        status: 'accepted',
        frame: expect.any(Number),
        transactionId: expect.any(String),
      },
    ])
    const { frame, transactionId } = settlements[0]!
    expect(entries).toContainEqual(expect.objectContaining({ kind: 'frame.committed', frame, transactionId }))
    const { events } = await world.diff(frame! - 1, frame!)
    if (kind === 'tree')
      expect(
        events.some(e => e.eventType === 'status.updated' && JSON.stringify(e.detail).includes('clue:letter')),
      ).toBe(true)
    else
      expect(
        events.some(e => e.eventType === 'character.speak' && JSON.stringify(e.detail).includes('我来登记。')),
      ).toBe(true)
  },
  30000,
)

it.each([
  { cognition: true, habit: false },
  { cognition: false, habit: true },
  { cognition: true, habit: true },
  { cognition: false, habit: false },
])(
  'E13 settles the actual reflection transaction (cognition=$cognition, habit=$habit)',
  async ({ cognition, habit }) => {
    const create = await policyService('reflection')
    const world = await create({ mind: 'move-habits' })
    await world.round({ say: '明天会下雨。' }, abstain)
    let beforeFrame = -1
    let beforeSeq = -1
    await world.round({ say: '记得带伞。' }, prepared => {
      if (prepared.policyInput.protocol !== 'reflection') return abstain(prepared)
      expect(prepared.controlMeta.at.actorId).toBe(companion)
      beforeFrame = world.status.lastFrame
      beforeSeq = world.status.handle.headSeq
      const evidenceSeq = observationSeq(prepared.policyInput)
      const patrol = {
        habitId: 'patrol',
        version: 1,
        summary: '去后室看看。',
        trigger: { period: 24, from: 0, until: 24 },
        actionTemplate: { kind: 'move', locationId: 'location:back-room' },
        evidenceSeq,
      }
      return {
        mode: 'model',
        protocol: 'reflection',
        output: {
          updates: [
            { kind: 'open-loop', text: '明天还有雨吗？', status: 'open', evidenceSeq },
            // One bad reference invalidates the entire cognition batch, including the good first row.
            {
              kind: 'character-goal',
              text: '确认天气。',
              status: 'active',
              evidenceSeq: cognition ? evidenceSeq : beforeSeq + 1,
            },
          ],
          habitProposals: [
            // This sibling violates responseSchema itself. The model track must still reach the provider.
            { ...patrol, habitId: 'wrong-version', version: '1' },
            ...(habit ? [patrol] : []),
            { ...patrol, habitId: 'duplicate' },
            { ...patrol, habitId: 'duplicate' },
          ],
        },
      }
    })
    expect(beforeFrame).toBeGreaterThan(0)
    const { entries } = await world.result()
    const points = entries.filter(e => e.kind === 'decision.prepared').filter(e => e.at.purpose === 'reflection')
    expect(points).toHaveLength(1)
    const rows = entries.filter(e => e.kind === 'decision.settled').filter(e => e.decisionId === points[0]!.decisionId)
    expect(rows).toHaveLength(1)
    const { events, more } = await world.diff(beforeFrame)
    expect(more).toBe(false)
    const settlement = rows[0]!
    if (!cognition && !habit) {
      expect(settlement).toMatchObject({ source: 'external', status: 'rejected', frame: null, transactionId: null })
      expect(settlement).not.toHaveProperty('reflection')
      expect(world.status.lastFrame).toBe(beforeFrame)
      expect(world.status.handle.headSeq).toBe(beforeSeq)
      expect(events).toEqual([])
      return
    }
    expect(world.status.lastFrame).toBe(beforeFrame + 1)
    const frame = entries.filter(e => e.kind === 'frame.committed').find(e => e.frame === beforeFrame + 1)!
    expect(frame.baseHeadSeq).toBe(beforeSeq)
    expect(events.map(e => e.eventType)).toEqual([
      ...(cognition ? ['character.reflect'] : []),
      ...(habit ? ['character.mind-policy'] : []),
      'world.tick-advanced',
    ])
    expect(events.map(e => e.seq)).toEqual(events.map((_, index) => beforeSeq + index + 1))
    expect(events.at(-1)!.seq).toBe(frame.headSeq)
    function detail(type: string) {
      const value = events.find(e => e.eventType === type)!.detail
      if (value.availability !== 'captured' || !isJsonObject(value.value)) throw new Error('Missing event ' + type)
      expect(value.value.actorId).toBe(companion)
      return value.value
    }
    const operations = cognition ? (detail('character.reflect').operations as WorldJsonObject[]) : []
    if (cognition)
      expect(operations).toMatchObject([
        { kind: 'open-loop', value: { summary: '明天还有雨吗？' } },
        { kind: 'character-goal', value: { objective: { value: '确认天气。' } } },
      ])
    const habits = habit ? [{ habitId: 'patrol', version: 1 }] : []
    if (habit) expect(detail('character.mind-policy')).toMatchObject({ ...habits[0], op: 'upsert_habit' })
    expect(settlement).toMatchObject({
      source: 'external',
      status: 'accepted',
      attribution: 'verified',
      transactionId: frame.transactionId,
      frame: frame.frame,
      reflection: {
        updates: operations.map(({ operationId, recordId }) => ({ operationId, recordId })),
        habits,
      },
    })
  },
  30000,
)
