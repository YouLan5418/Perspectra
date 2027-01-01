import { useDecisionInputs } from '../support/decision-inputs.ts'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { statusData } from '../../apps/host/src/gameplay/status-state.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels, startFakeProvider, type FakeProviderCall } from '../support/fake-provider.ts'

const stamp = 'campus:stamp'
const helper = 'character:companion'
const player = 'character:player'
const toolNames = (call: FakeProviderCall) =>
  (call.body.tools as { function: { name: string } }[]).map(t => t.function.name)
const inputFor = useDecisionInputs()
const contextOf = (call: FakeProviderCall) =>
  inputFor(call).context as {
    character: { characterId: string }
    actionRules: WorldJsonObject[]
    affordances: { rule?: number; options?: [number, unknown, string][] }[]
    autonomy?: unknown
    statusChanges?: unknown
  }
function action(view: ReturnType<typeof projectPlayerView>, id: string) {
  return view.actions.find(a => (a.action.parameters.definitionRef as WorldJsonObject | undefined)?.id === id)?.action
}
let root: string, packPath: string
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'perspectra-campus-native-'))
  packPath = join(root, 'pack')
  execFileSync(process.execPath, ['--import', 'tsx', 'examples/gameplay/build-campus-fair.mjs', packPath], {
    stdio: 'pipe',
    timeout: 60000,
  })
}, 90000)
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 3 })
})

it.each(['native', 'booth'] as const)(
  'commits the %s stamp exactly once and reopens it through the real Host',
  async mode => {
    let selected = 0
    const stub = await startFakeProvider('openai', call => {
      const names = toolNames(call)
      if (names.includes('submit_actions')) return { tool: { decision: 'abstain' } }
      if (mode !== 'native' || selected || !names.includes('stamp_card')) return { text: 'abstain' }
      const context = contextOf(call)
      const rule = (context.actionRules as WorldJsonObject[]).findIndex(r => r.tool === 'stamp_card') + 1
      const option = context.affordances.find(r => r.rule === rule)?.options?.[0]
      if (!option || option[2] !== helper) return { text: 'abstain' }
      selected++
      return { calls: [{ name: 'stamp_card', args: { choice: option[0], arguments: {} } }] }
    })
    const model = fakeModels(stub.endpoint).default
    const dataDirectory = join(root, mode)
    const open = () =>
      WorldHostRuntime.create({
        packPath,
        dataDirectory,
        timeoutMs: 5000,
        serialScheduling: true,
        models: {
          default: { ...model, decision: { ...model.decision, toolProtocolMode: 'native_multi' } },
          characters: {},
        },
      })
    let host: WorldHostRuntime | undefined
    try {
      host = await open()
      const events = () => {
        const store = new WorldStore(join(dataDirectory, 'world.sqlite'))
        try {
          const rows = store.readEvents(host!.address)
          expect(store.verifyBranchIntegrity(host!.address).headSeq).toBe(rows.length)
          return rows
        } finally {
          store.close()
        }
      }
      const initial = projectPlayerView(await host.state())
      expect(action(initial, stamp)).toBeUndefined()
      const before = events()
      const wait = initial.actions.find(a => a.id === 'wait')!.action
      const opening = await host.perform(wait, undefined, 'open')
      expect(opening.error).toBe(false)
      expect(selected).toBe(Number(mode === 'native'))
      const trigger = stub.calls.find(call => toolNames(call).includes('stamp_card'))!
      const first = contextOf(trigger)
      expect(first.character.characterId).toBe(helper)
      expect(first.autonomy).toBeDefined()
      expect(first.statusChanges).toEqual([expect.objectContaining({ key: 'campus-open', from: false, to: true })])
      expect(first.actionRules).toContainEqual(expect.objectContaining({ definition: stamp, tool: 'stamp_card' }))
      expect(stub.calls.map(c => contextOf(c).character.characterId)).not.toContain('character:archivist')
      expect(JSON.stringify(trigger.body)).not.toMatch(/"stamps"|activityBinding|stateReferences/)
      const view = projectPlayerView(opening)
      expect(action(view, stamp)).toBeDefined()
      if (mode === 'native') {
        const messages = stub.calls.flatMap(c =>
          (c.body.messages as WorldJsonObject[]).filter(row => row.role === 'tool'),
        )
        expect(messages).toHaveLength(1)
        expect(messages[0]!.tool_call_id).toBe('call_0')
        expect(JSON.parse(String(messages[0]!.content))).toMatchObject({
          callId: 'call_0',
          kind: 'world_action',
          status: 'accepted',
        })
      } else {
        expect(host.creatorInspection().statusTruth?.public.stamped).toBe(false)
        const entry = await host.perform(action(view, 'host:activity-start')!, undefined, 'enter')
        expect(entry.error).toBe(false)
        const booth = projectPlayerView(entry)
        expect(booth.activity?.private).toMatchObject({ variables: { stamps: 0 } })
        const proposed = action(booth, stamp)!
        const accepted = await host.perform(proposed, undefined, 'apply')
        expect(accepted.error).toBe(false)
        expect(projectPlayerView(accepted).activity?.private).toMatchObject({ variables: { stamps: 1 } })
        const once = events()
        await host.perform(proposed, undefined, 'apply')
        expect(events()).toEqual(once)
      }
      const rows = events()
      expect(rows.slice(0, before.length)).toEqual(before)
      const delta = rows.slice(before.length)
      const writes = (key: string) =>
        delta.filter(e => e.eventType === 'status.updated' && statusData(e).changes.some(c => c.key === key))
      expect(writes('campus-open')).toHaveLength(1)
      const base = writes('stamped')
      expect(base).toHaveLength(1)
      const actorId = mode === 'native' ? helper : player
      expect(base[0]!.data).toMatchObject({
        changes: [{ holderId: null, key: 'stamped', value: true }],
        source: { kind: 'operation', actorId, operation: stamp },
      })
      const observations = delta.filter(
        e => e.eventType === 'observation.upsert' && JSON.stringify(e.data).includes('纸卡上多了一枚银杏叶印。'),
      )
      expect(observations).toHaveLength(1)
      expect(observations[0]!.data).toMatchObject({ value: { observerId: actorId } })
      const settlements = delta.filter(
        e => e.eventType === 'activity.updated' && (e.data as WorldJsonObject).operation === 'stamp',
      )
      expect(settlements).toHaveLength(Number(mode === 'booth'))
      const tx = base[0]!.transactionId
      for (const e of [...observations, ...settlements]) expect(e.transactionId).toBe(tx)
      expect(delta.filter(e => e.eventType === 'action.resolved' && e.transactionId === tx).map(e => e.data)).toEqual([
        expect.objectContaining({ accepted: true, actorId, sourceRole: mode === 'native' ? 'agent' : 'player' }),
      ])
      const requests = stub.calls.length
      await host.close()
      host = undefined
      host = await open()
      const restored = projectPlayerView(await host.state())
      expect(events()).toEqual(rows)
      expect(stub.calls).toHaveLength(requests)
      expect(host.creatorInspection().statusTruth?.public).toEqual({ 'campus-open': true, stamped: true })
      if (mode === 'booth') expect(restored.activity?.private).toMatchObject({ variables: { stamps: 1 } })
    } finally {
      try {
        await host?.close()
      } finally {
        await stub.close()
      }
    }
  },
  90000,
)
