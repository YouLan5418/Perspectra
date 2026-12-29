import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isJsonObject, type StoredWorldEvent, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type { ScriptedPeer } from '@perspectra/providers/scripted-model'
import { assembleRoleplay, composeModelChannel } from '../../apps/host/src/official-bundle.ts'
import { WorldStore } from '@perspectra/core/store'
import type { RunTrace, DebugResponse, DebugResult, DebugRequest, DebugParams, CaseV1 } from '@perspectra/sdk/debug'
import { expect, it, vi } from 'vitest'
import { startEditorServer } from '../../apps/host/src/editor/server.ts'
import { connectDebug } from '../../apps/host/src/simulation/debug/local-link.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { entry, example, workspace } from '../support/debug-entry.ts'

type Send = Awaited<ReturnType<typeof entry>>['send']
async function localAgent() {
  const name = 'compare-' + randomUUID()
  const server = await startEditorServer(workspace(), { debugService: { name, access: 'edit' } })
  async function send<K extends DebugRequest['method']>(method: K, params: DebugParams<K>): Promise<DebugResult<K>> {
    const response = (await connectDebug(
      name,
      JSON.stringify({ apiVersion: 'perspectra/debug/v1', method, params, requestId: randomUUID() }),
    )) as DebugResponse
    if (!response.ok) throw new Error(JSON.stringify(response.error))
    return response.result as DebugResult<K>
  }
  return { server, send }
}

const cheng = 'character:cheng'
const text = '这边交给我。'

// Retain the original input bytes, action ids, proposal hashes, ordering, targets, roles
// and adjudication. Candidate and context hashes are bound to an instance's own prefix.
// The store separately verifies each bundle with all its original ids and hashes intact.
function proposal(row: WorldJsonObject) {
  if (!Array.isArray(row.actions)) return row
  const {
    roundId: _round,
    contextHash: _contextHash,
    finalCandidateHash: _final,
    playerProvisional,
    playerProvisionalGroup,
    participants,
    resolutions,
    ...other
  } = row
  function provisional({ hash: _hash, binding, ...rest }: WorldJsonObject) {
    const { baseHeadHash: _base, ...terms } = binding as WorldJsonObject
    return { ...rest, binding: terms }
  }
  return {
    ...other,
    playerProvisional: provisional(playerProvisional as WorldJsonObject),
    playerProvisionalGroup: (playerProvisionalGroup as WorldJsonObject[]).map(provisional),
    participants: (participants as WorldJsonObject[]).map(({ contextHash: _context, ...participant }) => participant),
    resolutions: (resolutions as WorldJsonObject[]).map(
      ({ candidateHashBefore: _before, candidateHashAfter: _after, ...result }) => result,
    ),
  }
}

function committed({ seq, eventType, eventOrdinal, eventVersion, data }: StoredWorldEvent, roundId: string) {
  if (!isJsonObject(data)) throw new Error('Expected a structured event')
  const payload = { ...data }
  if (eventType === 'action.resolved' || eventType === 'world.tick-advanced') {
    expect(payload.roundId).toBe(roundId)
    delete payload.roundId
  }
  if (eventType === 'observation.upsert' && String(payload.id).startsWith('observation:scene-result:'))
    delete payload.id
  return { seq, eventType, eventOrdinal, eventVersion, payload }
}

// Read the same independent SQLite evidence in all three worlds. Do not reconstruct
// the control from a debug trace, or use a reported decision count as the request count.
async function collect(
  sim: LensSimulation,
  before: number,
  dual: boolean,
  trace?: RunTrace,
  native?: readonly { characterId: string; input: unknown }[],
) {
  const { address, dataDirectory } = sim.previewRuntime
  const db = new WorldStore(join(dataDirectory, 'world.sqlite'))
  try {
    const prefix = sim.events()
    expect(db.verifyBranchIntegrity(address).headSeq).toBe(prefix.length)
    const ids = [...new Set(prefix.slice(before).map(e => e.transactionId))]
    expect(ids).toHaveLength(2)
    const transactions = ids.map((id, i) => {
      const { baseHeadSeq, headSeq, tick, events, roundId } = db.committedRound(address, id)!
      const authority = db.readRoundAuthority(address, id)!
      expect(authority.roundId).toBe(roundId)
      if (trace) {
        expect(trace.frames[i]).toMatchObject({
          transactionId: id,
          roundId,
          baseHeadSeq,
          headSeq,
          tick,
          events: events.map(({ seq, eventType, eventHash, data }) => ({
            seq,
            eventType,
            eventHash,
            detail: { availability: 'captured', value: data },
          })),
        })
        const receipts = trace.deliveries.filter(d => d.source === 'authorized' && d.asOfWorldSeq === headSeq)
        expect(receipts.map(({ actorId, evidence }) => ({ actorId, evidence }))).toEqual(
          sim
            .authorizedAt(db, prefix, baseHeadSeq, headSeq)
            .map(({ actorId, lines }) => ({ actorId, evidence: { availability: 'captured', value: lines } })),
        )
      }
      return {
        baseHeadSeq,
        headSeq,
        tick,
        proposal: proposal(authority.authority),
        events: events.map(e => committed(e, roundId)),
      }
    })
    const inputs = native ?? sim.modelInputs()
    const requests = inputs.map(i => i.characterId)
    expect(requests).toEqual(dual ? [cheng, cheng] : [cheng])
    if (dual) {
      const follow = inputs[1]!.input as { messages: Array<{ role: string; toolName?: string }> }
      expect(follow.messages.filter(m => m.role === 'toolResult').map(m => m.toolName)).toEqual([
        'recall_observations',
        'recall_messages',
      ])
      expect(JSON.stringify(follow)).not.toContain('clue:letter')
    }
    expect(JSON.stringify(inputs[0]!.input)).toContain('翻找')
    expect(JSON.stringify(inputs[0]!.input)).not.toContain('clue:letter')
    return {
      dataDirectory,
      actual: {
        packHash: sim.packHash,
        transactions,
        truth: await sim.statusTruth(),
        perceived: sim.perceived(before),
        requests,
      },
    }
  } finally {
    db.close()
  }
}

async function run(send: Send, unit: 'round' | 'frame', scenario: CaseV1) {
  const { project } = await send('describe', {})
  const ref = { projectId: project!.projectId, caseId: 'comparison' }
  const { base } = await send('case.put', { ref, scenario, base: null })
  let status = await send('create', { ref, base, route: 'main', policy: 'strict' })
  const before = status.handle.headSeq
  // A call-through spy obtains only the test-owned instance for readback.
  const spy = vi.spyOn(LensSimulation.prototype, 'step')
  try {
    const start = performance.now()
    for (const expected of unit === 'frame' ? [[1], [2], []] : [[1, 2]]) {
      const step = await send('advance', { expected: status.handle, to: { unit } })
      expect(step.diagnostics).toEqual([])
      expect(step.committed).toEqual(expected)
      status = step.status
    }
    const ms = performance.now() - start
    expect(status.drained).toBe(true)
    const { report, trace } = await send('result', { handle: status.handle, includeTrace: true })
    expect(report.status, JSON.stringify(report.routes)).toBe('passed')
    expect(trace?.complete).toBe(true)
    const dual = scenario.steps[0]!.decisions!.length === 2
    expect(trace!.decisions).toMatchObject([
      ...(dual
        ? [
            {
              prepared: { at: { actorId: cheng } },
              calls: queries.map(q => ({ name: q.name, status: 'accepted', frames: [] })),
            },
          ]
        : []),
      { prepared: { at: { actorId: cheng } }, calls: [{ name: 'express', status: 'accepted' }] },
    ])
    expect(trace!.frames).toHaveLength(2)
    expect(spy).toHaveBeenCalledTimes(1)
    const sim = spy.mock.contexts[0]
    if (!(sim instanceof LensSimulation)) throw new Error('Missing live debug world')
    return { trace: trace!, ms, ...(await collect(sim, before, dual, trace)) }
  } finally {
    spy.mockRestore()
  }
}

const queries = [
  { kind: 'query' as const, name: 'recall_observations', arguments: { limit: 2 } },
  { kind: 'query' as const, name: 'recall_messages', arguments: { limit: 1 } },
]
const expression = {
  kind: 'tool' as const,
  name: 'express',
  arguments: { segments: [{ type: 'speech', text }], endTurn: true },
}
async function control(dual: boolean) {
  // An ordinary Lens host has no admission gate, debugger, recorder or virtual clock.
  // For the native control only the model transport is scripted. Count its real peer requests.
  const inputs: { characterId: string; input: unknown }[] = []
  const completions: { calls: number; invalidated: boolean; formatError: boolean }[] = []
  const windows: { protocol: string; missing: string[] }[] = []
  const scriptedPeer: ScriptedPeer = async window => {
    inputs.push({ characterId: window.actorId, input: { messages: structuredClone(window.messages) } })
    const calls = inputs.length === 1 ? queries : [expression]
    windows.push({
      protocol: window.protocol,
      missing: calls.filter(call => !window.tools.some(t => t.name === call.name)).map(c => c.name),
    })
    return {
      calls,
      settle(receipts, invalidated, formatError) {
        completions.push({ calls: receipts.length, invalidated, formatError })
      },
    }
  }
  async function openNative() {
    // A transport without an explicit model mode is treated as a legacy peer.
    // Here set only the actual connection mode the debugger uses in this case.
    const create = WorldHostRuntime.create.bind(WorldHostRuntime)
    const setup = vi.spyOn(WorldHostRuntime, 'create').mockImplementationOnce(options => {
      const { models } = options
      return create({
        ...options,
        models: {
          ...models,
          default: { ...models.default, decision: { ...models.default.decision, toolProtocolMode: 'native_multi' } },
        },
      })
    })
    try {
      return await LensSimulation.open(
        workspace(),
        {},
        {
          ...assembleRoleplay(),
          modelChannel: (options, replacement) => composeModelChannel({ ...options, scriptedPeer }, replacement),
        },
      )
    } finally {
      setup.mockRestore()
    }
  }
  const ordinary = dual ? await openNative() : await LensSimulation.open(workspace())
  try {
    expect(ordinary.previewRuntime.experiment).toBeUndefined()
    const before = ordinary.events().length
    if (!dual) ordinary.setNpcPlans({ [cheng]: [{ kind: 'say', text }] })
    // Select the real player option. Reassembling a shorthand action changes
    // key order in the /act sourceText that reaches the other character.
    const actions = projectPlayerView(await ordinary.state()).actions.filter(a => a.label === '搜查房间')
    expect(actions).toHaveLength(1)
    const start = performance.now()
    const trace = await ordinary.step({ kind: 'action', action: actions[0]!.action })
    const ms = performance.now() - start
    expect(trace.error).toBeUndefined()
    expect(ordinary.leftoverPlans()).toEqual({})
    if (dual) {
      expect(windows, JSON.stringify({ windows, completions, defaultCalls: ordinary.modelInputs().length })).toEqual(
        [1, 2].map(() => ({ protocol: 'native_multi', missing: [] })),
      )
      expect(completions).toEqual([2, 1].map(calls => ({ calls, invalidated: false, formatError: false })))
    }
    return { ms, ...(await collect(ordinary, before, dual, undefined, dual ? inputs : undefined)) }
  } finally {
    await ordinary.close()
  }
}

it.each([false, true])(
  'keeps the same search authority and delivery through web rounds, local Agent frames and ordinary Host (two native queries = %s)',
  async dual => {
    const web = await entry(workspace())
    try {
      const { scenario } = await example(web.send)
      scenario.unmatched = 'fail'
      const first = { actorId: cheng, activation: 1, window: 1, attempt: 1 }
      scenario.steps[0]!.decisions = [
        ...(dual ? [{ at: first, reply: { protocol: 'native_multi' as const, calls: queries } }] : []),
        {
          at: { ...first, window: dual ? 2 : 1 },
          reply: {
            protocol: 'native_multi',
            calls: [expression],
          },
        },
      ]
      const a = await run(web.send, 'round', scenario)
      const agent = await localAgent()
      try {
        const b = await run(agent.send, 'frame', scenario)
        const c = await control(dual)
        expect(new Set([a.dataDirectory, b.dataDirectory, c.dataDirectory]).size).toBe(3)
        expect(a.trace.runId).not.toBe(b.trace.runId)
        expect(a.trace.normalizedDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
        expect(a.trace.normalizedDigest).toBe(b.trace.normalizedDigest)
        expect(c.actual.transactions).toMatchObject([
          {
            proposal: {
              actions: [
                {
                  actorId: 'character:player',
                  parameters: {
                    definitionRef: { id: 'investigation:search', version: 1 },
                    targetRef: { kind: 'location', id: 'location:living-room' },
                  },
                },
              ],
              resolutions: [{ status: 'accepted' }],
            },
          },
          {
            proposal: {
              actorId: cheng,
              action: { actionType: 'speak', parameters: { segments: [{ type: 'speech', text }] } },
              status: 'accepted',
            },
          },
        ])
        expect(c.actual.truth).toMatchObject({
          characters: { 'character:player': { energy: 1, clues: ['clue:letter'] }, [cheng]: { energy: 2, clues: [] } },
        })
        expect(c.actual.perceived['character:aru']).toEqual([])
        expect(c.actual.perceived[cheng]!.join('')).not.toContain('clue:letter')
        expect(c.actual.perceived['character:player']!.join('')).toContain('clue:letter')
        expect(a.actual).toEqual(c.actual)
        expect(b.actual).toEqual(c.actual)
        console.info(
          'Investigation turn (ms, excluding setup and readback)',
          JSON.stringify({
            dual,
            web: a.ms,
            agent: b.ms,
            ordinary: c.ms,
            requests: [a, b, c].map(w => w.actual.requests.length),
            events: c.actual.transactions.map(t => [t.baseHeadSeq + 1, t.headSeq]),
            digest: a.trace.normalizedDigest,
          }),
        )
      } finally {
        await agent.server.close()
      }
    } finally {
      await web.server.close()
    }
  },
  90000,
)
