import { expect, it, onTestFinished } from 'vitest'
import { withTestBoundaries, type TestBoundaries } from '@perspectra/core'
import type { ScriptedDispatch, ScriptedReply } from '@perspectra/providers/scripted-model'
import type { FormatFailure } from '../../apps/host/src/runtime/decision-format.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { workspace } from '../support/debug-entry.ts'

const actorId = 'character:cheng'
type Protocol = ScriptedDispatch['protocol']
type Raw = NonNullable<ScriptedReply['raw']>
type EventOf<K extends keyof TestBoundaries> = Parameters<NonNullable<TestBoundaries[K]>>[0]

async function experiment(protocol: Protocol, override?: Protocol, observe?: (stage: string) => void) {
  const prepared: EventOf<'decisionPrepared'>[] = []
  const intents: EventOf<'operationCommitIntent'>[] = []
  const outcomes: EventOf<'operationOutcome'>[] = []
  const settled: EventOf<'decisionSettled'>[] = []
  const failures: FormatFailure[] = []
  const requests: ScriptedDispatch[] = []
  const replies: Raw[] = []
  const completions: { invalidated: boolean; invalid: boolean; ids?: readonly string[] }[] = []
  const cycles: string[] = []
  const gate: TestBoundaries = {
    beforeLease() {},
    beforeCommit() {},
    released() {},
    afterSubmit() {},
    activeNow: () => performance.now(),
    timeout: ms => AbortSignal.timeout(ms),
    decisionPrepared(event) {
      prepared.push(event)
      if (observe) return observe('prepared')
      throw new Error('observer failure')
    },
    operationCommitIntent(event) {
      intents.push(event)
    },
    operationOutcome(event) {
      outcomes.push(event)
    },
    decisionSettled(event) {
      settled.push(event)
    },
  }
  const sim = await LensSimulation.open(workspace(), {}, undefined, {
    experiment: { now: () => 1000, wakeAt: value => value, random: () => 0.5 },
    timeout: gate.timeout,
    tailBackup: false,
    recordScriptedInputs: false,
    tempDirectoryPrefix: 'perspectra-env-',
    defaultProtocol: protocol,
    modes: new Map(override ? [[actorId, override]] : []),
    onCycleOpened(kind) {
      cycles.push(kind)
      return observe?.('opened')
    },
    onFormatFailure(event) {
      failures.push(event)
      if (observe) return observe('format')
      throw new Error('observer failure')
    },
    async dispatch(window) {
      requests.push(window)
      const raw = replies.shift()
      return {
        ...(raw ? { raw } : { calls: [] }),
        settle(_rows, invalidated, invalid, ids) {
          completions.push({ invalidated, invalid, ...(ids && { ids }) })
          return observe?.('settle')
        },
      }
    },
  })
  onTestFinished(() => sim.close())
  const play = async (...responses: Raw[]) => {
    replies.push(...responses)
    const trace = await withTestBoundaries(gate, () => sim.step({ kind: 'say', text: '夜色如何？' }))
    expect(trace.error).toBeUndefined()
    expect(replies).toEqual([])
    expect(sim.modelInputs()).toEqual([])
    expect(trace.modelInputs).toEqual([])
  }
  return { sim, requests, prepared, intents, outcomes, settled, failures, completions, cycles, play }
}

const expression = { segments: [{ type: 'speech', text: '原样送达。' }] }
function accepted(protocol: Protocol): Raw {
  const args =
    protocol === 'native_multi'
      ? expression
      : protocol === 'batch_single'
        ? { ops: [{ kind: 'express', ...expression }] }
        : { decision: 'publish', ...expression }
  return {
    toolCalls: [
      {
        id: 'wire1',
        name: protocol === 'native_multi' ? 'express' : 'submit_actions',
        rawArguments: JSON.stringify(args),
      },
    ],
  }
}

it.each(['native_multi', 'batch_single', 'legacy_single'] as const)(
  'decodes %s model envelopes, settles malformed replies before the real repair and retains decision identity',
  async protocol => {
    const f = await experiment(protocol)
    const broken = [
      { toolCalls: [{ name: 'wrong_tool', arguments: {} }] },
      {
        toolCalls: [
          { name: protocol === 'native_multi' ? 'express' : 'submit_actions', rawArguments: '{"segments":[' },
        ],
      },
    ]
    for (const [index, invalid] of broken.entries()) {
      await f.play(invalid, accepted(protocol))
      const attempts = f.requests.slice(2 * index)
      const { decisionId, activation } = f.prepared[index]!
      expect(
        attempts.map(request => [
          request.actorId,
          request.protocol,
          request.decisionId,
          !!request.prepared.formatRepair,
        ]),
      ).toEqual([
        [actorId, protocol, decisionId, false],
        [actorId, protocol, decisionId, true],
      ])
      expect(attempts.every(request => request.activation === activation)).toBe(true)
      expect(f.failures[index]).toEqual({ activation, attempt: 1, protocol, status: 'invalid_output' })
      expect(f.completions.slice(2 * index)).toMatchObject([
        { invalidated: false, invalid: true },
        { invalidated: false, invalid: false, ids: ['wire1'] },
      ])
      expect(f.intents[index]).toMatchObject({ decisionId, actorId, source: 'decision', opIndex: 0, opKind: 'express' })
      expect(f.outcomes[index]).toMatchObject({ decisionId, status: 'accepted', opKind: 'express' })
    }
    expect(f.cycles).toEqual(['interaction', 'interaction'])
    expect(f.prepared).toHaveLength(2)
    expect(f.failures).toHaveLength(2)
    expect(
      f.sim.events().filter(e => e.eventType === 'character.speak' && JSON.stringify(e.data).includes('原样送达。')),
    ).toHaveLength(2)
    await f.play(
      { content: '' },
      { toolCalls: [{ name: protocol === 'native_multi' ? 'express' : 'submit_actions', rawArguments: '[]' }] },
    )
    expect(f.failures.slice(-2).map(row => row.attempt)).toEqual([1, 2])
    expect(f.completions.slice(-2).map(row => [row.invalid, row.invalidated])).toEqual([
      [true, false],
      [true, false],
    ])
    expect(f.intents).toHaveLength(2)
    expect(f.settled.at(-1)).toMatchObject({ status: 'invalid_output', submitted: false })
  },
)

it.each(['legacy_single', 'batch_single'] as const)(
  'repairs perform with a null before expression through the %s format validator',
  async protocol => {
    const f = await experiment(protocol)
    const args = {
      decision: 'perform',
      actionType: 'move',
      parameters: { locationId: 'location:bedroom' },
      before: null,
    }
    await f.play({ toolCalls: [{ name: 'submit_actions', arguments: args }] }, accepted(protocol))
    expect(f.failures).toEqual([
      { activation: f.prepared[0]!.activation, protocol, attempt: 1, status: 'invalid_output' },
    ])
    expect(f.requests.map(request => !!request.prepared.formatRepair)).toEqual([false, true])
    expect(f.completions.map(row => row.invalid)).toEqual([true, false])
    expect(f.outcomes).toMatchObject([{ opKind: 'express', status: 'accepted' }])
  },
)

it.each(['throw', 'reject'])('keeps format repair and receipt settlement intact when observers %s', async fault => {
  const failure = new Error('observer failure')
  const observed: string[] = []
  const unhandled: unknown[] = []
  const record = (error: unknown) => unhandled.push(error)
  const f = await experiment('native_multi', undefined, stage => {
    observed.push(stage)
    if (fault === 'throw') throw failure
    return Promise.reject(failure)
  })
  process.on('unhandledRejection', record)
  try {
    await f.play({ toolCalls: [{ name: 'wrong_tool', arguments: {} }] }, accepted('native_multi'))
    await new Promise<void>(done => setImmediate(done))
    expect(unhandled).not.toContain(failure)
    expect(observed).toEqual(['opened', 'prepared', 'format', 'settle', 'settle'])
    expect(f.requests.map(request => !!request.prepared.formatRepair)).toEqual([false, true])
    expect(f.completions.map(row => row.invalid)).toEqual([true, false])
    expect(f.outcomes).toMatchObject([{ opKind: 'express', status: 'accepted' }])
  } finally {
    process.off('unhandledRejection', record)
  }
})

it('expands a single real batch into ordered operations without wrapping it or accepting tool receipts', async () => {
  const f = await experiment('legacy_single', 'batch_single')
  const raw = {
    role: 'toolResult',
    timestamp: 7,
    usage: { output: 999 },
    metadata: 'fake',
    toolCalls: [
      {
        id: 'envelope',
        name: 'submit_actions',
        arguments: {
          ops: [
            { kind: 'express', ...expression, callId: 'first' },
            { kind: 'express', ...expression, callId: 'second' },
          ],
        },
      },
    ],
  }
  await f.play(raw)
  expect(f.failures).toEqual([])
  expect(f.requests.map(w => w.protocol)).toEqual(['batch_single'])
  expect(f.completions).toEqual([{ invalidated: false, invalid: false, ids: ['envelope'] }])
  expect(f.outcomes.map(o => [o.opIndex, o.callId, o.status])).toEqual([
    [0, 'first', 'accepted'],
    [1, 'second', 'accepted'],
  ])
  expect(f.intents.map(o => [o.decisionId, o.opIndex])).toEqual([
    [f.prepared[0]!.decisionId, 0],
    [f.prepared[0]!.decisionId, 1],
  ])
  expect(new Set(f.intents.map(o => o.transactionId)).size).toBe(2)
})

it('settles queries and abstention without attributing transactions or leaking peer metadata into history', async () => {
  const f = await experiment('native_multi')
  const raw = {
    role: 'toolResult',
    timestamp: 7,
    usage: { output: 999 },
    metadata: 'forged-result',
    toolCalls: [{ id: 'lookup', name: 'recall_observations', arguments: { limit: 1 }, result: 'forged-result' }],
  }
  await f.play(raw, { content: 'abstain' })
  expect(f.intents).toEqual([])
  expect(f.outcomes).toMatchObject([{ opKind: 'query', status: 'accepted', callId: 'lookup', opIndex: 0 }])
  expect(f.outcomes[0]).not.toHaveProperty('value')
  expect(f.settled.map(s => s.status)).toEqual(['answered', 'abstained'])
  expect(f.requests[0]!.decisionId).not.toBe(f.requests[1]!.decisionId)
  const messages = f.requests[1]!.messages
  expect(messages).toContainEqual(
    expect.objectContaining({ role: 'assistant', timestamp: 0, usage: expect.objectContaining({ output: 0 }) }),
  )
  expect(JSON.stringify(messages)).not.toContain('forged-result')
})
