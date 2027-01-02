import { useModelInput } from '../support/decision-inputs.ts'
import { Context } from '@deepseek-ai/cordis'
import { executeWorldRound } from '@perspectra/core'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, matchesGlob } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { HostCapabilities, type CapabilityWorld } from '../../apps/host/src/host-capabilities.ts'
import type { WorldHostOptions, WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import type { CoreRunner } from '../../packages/memory-core/src/node/worker-client.ts'
import regression from '../../vitest.regression.config.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { createRuntimeWithCore } from '../support/core-memory-options.ts'
import { fakeModels, startFakeProvider, type FakeProviderCall } from '../support/fake-provider.ts'
import { packFixture } from '../support/pack-fixture.ts'

const inputFromWire = useModelInput()

const companion = 'character:companion'
const friend = 'character:friend'
const privateText = '门牌暗号绿松石'

function tools(call: FakeProviderCall) {
  return (call.body.tools as { function: { name: string } }[]).map(tool => tool.function.name)
}

async function world(
  packPath: string,
  answer: Parameters<typeof startFakeProvider>[1],
  capabilities?: HostCapabilities,
  queries?: WorldHostOptions['queries'],
) {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'official-matrix-'))
  onTestFinished(() => rmSync(dataDirectory, { recursive: true, force: true }))
  const provider = await startFakeProvider('openai', answer)
  onTestFinished(provider.close)
  // Let the production provider pick its default protocol across ordinary and activity steps.
  const models = fakeModels(provider.endpoint, 'openai', 'fixture', 'fixture-key', 'official')
  const recall = vi.fn<CoreRunner>(async () => ({
    delivery: [],
    deliveryTrace: { delivered: [], activityCoverage: [] },
  }))
  const build = vi.fn<CoreRunner>(async input => ({
    archive: { scope: input.scope!, sources: input.sources!, facts: [], episodes: [], observations: [] },
    index: { scope: input.scope!, units: [], vectors: [] },
  }))
  const runners = vi.fn(() => ({ recall, build }))
  const open = () =>
    createRuntimeWithCore({
      dataDirectory,
      packPath,
      ...(capabilities ? { capabilities } : {}),
      ...(queries && { queries }),
      models: { ...models, characters: { [companion]: models.default } },
      memoryCore: true,
      memoryCoreRunners: runners,
    })
  let runtime = await open()
  onTestFinished(() => runtime.close())
  return {
    get runtime() {
      return runtime
    },
    async reopen() {
      await runtime.close()
      runtime = await open()
    },
    calls: provider.calls,
    recall,
    build,
    runners,
  }
}

async function observation(runtime: WorldHostRuntime, remove: boolean) {
  const path = join(runtime.dataDirectory, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  try {
    await executeWorldRound(
      { store, leases, address: runtime.address, owner: remove ? 'matrix-revoke' : 'matrix-seed' },
      () => ({
        authority: { source: 'test' },
        events: [
          {
            eventType: remove ? 'observation.remove' : 'observation.upsert',
            eventVersion: 1,
            data: {
              id: 'obs:matrix',
              ...(remove ? {} : { value: { observerId: companion, content: { text: privateText } } }),
            },
          },
        ],
      }),
    )
  } finally {
    leases.close()
    store.close()
  }
}

it('uses native recall and expression with shared Core archives, then drops a withdrawn source across reopen', async () => {
  const seen: FakeProviderCall[] = []
  const messages: string[] = []
  const f = await world(packFixture('prototype-g1'), call => {
    if (tools(call).includes('submit_actions')) return { tool: { decision: 'abstain' } }
    const actor = inputFromWire(call.body).context.character.characterId
    if (actor !== companion) return { text: 'abstain' }
    seen.push(call)
    const receipts = (call.body.messages as { role: string; content: string }[]).filter(m => m.role === 'tool')
    if (!receipts.length) return { calls: [{ name: 'recall_observations', args: { keyword: '门牌暗号' } }] }
    const text = JSON.parse(receipts[0]!.content).value.items.length ? '我记得。' : '我不记得了。'
    messages.push(text)
    return { calls: [{ name: 'express', args: { segments: [{ type: 'speech', text }], endTurn: true } }] }
  })
  await observation(f.runtime, false)
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory()
  const before = await f.runtime.submit('还记得吗？')
  expect(tools(f.calls[0]!)).toEqual(expect.arrayContaining(['recall_observations', 'express']))
  expect(f.runners).toHaveBeenCalledTimes(1)
  const archives = f.recall.mock.calls.map(([input]) => input.archive as WorldJsonObject)
  const byActor = (id: string) => archives.find(a => (a.scope as WorldJsonObject).characterId === id)
  expect(JSON.stringify(byActor(companion))).toContain(privateText)
  expect(byActor(friend)).toBeDefined()
  expect(JSON.stringify(byActor(friend))).not.toContain(privateText)
  expect(seen).toHaveLength(2)
  expect(messages).toEqual(['我记得。'])
  expect(before.transcript.filter(line => line.text === '我记得。')).toHaveLength(1)
  expect(JSON.stringify(before.transcript)).not.toContain(privateText)
  for (const call of f.calls.filter(c => !seen.includes(c)))
    expect(JSON.stringify(call.body)).not.toContain(privateText)

  await observation(f.runtime, true)
  await f.reopen()
  f.recall.mockClear()
  const offset = f.calls.length
  const after = await f.runtime.submit('现在呢？')
  expect(seen).toHaveLength(4)
  expect(messages).toEqual(['我记得。', '我不记得了。'])
  expect(after.transcript.filter(line => line.text === '我记得。')).toHaveLength(1)
  expect(after.transcript.filter(line => line.text === '我不记得了。')).toHaveLength(1)
  expect(JSON.stringify(f.calls.slice(offset).map(call => call.body))).not.toContain(privateText)
  expect(JSON.stringify(f.recall.mock.calls)).not.toContain(privateText)
})

it.each(['read_secret', 'recall_messages'])(
  'isolates plugin query %s from activity declarations and grants',
  async name => {
    const read = vi.fn(async () => ({ value: 0, sourceRefs: [] }))
    const f = await world(
      packFixture('cross-scene-activity'),
      () => ({ text: 'abstain' }),
      undefined,
      new Map([[name, { description: 'PLUGIN_QUERY_DETAIL', schema: { type: 'object' }, read }]]),
    )
    await f.runtime.submit('开始前打声招呼。')
    expect(tools(f.calls[0]!)).toContain(name)
    expect(JSON.stringify(f.calls[0]!.body.tools)).toContain('PLUGIN_QUERY_DETAIL')
    expect(inputFromWire(f.calls[0]!.body).context.turnQueries).toContainEqual(expect.objectContaining({ name }))
    const { activity } = await f.runtime.activityAction({
      activityKey: 'guess',
      activityId: null,
      revision: 0,
      operation: 'start',
      parameters: {},
      requestId: 'start',
    })
    const offset = f.calls.length
    await f.runtime.activityAction({
      activityKey: 'guess',
      activityId: String(activity!.id),
      revision: Number(activity!.revision),
      operation: 'guess',
      parameters: { value: 20 },
      requestId: 'guess',
    })
    expect(f.calls.length).toBeGreaterThan(offset)
    for (const call of f.calls.slice(offset)) {
      const context = inputFromWire(call.body).context
      expect(context.activity).toBeDefined()
      expect.soft(context.turnQueries).toBeUndefined()
      expect.soft(tools(call)).not.toContain(name)
      expect.soft(JSON.stringify(call.body)).not.toContain('PLUGIN_QUERY_DETAIL')
      expect(tools(call)).toContain('recall_observations')
      if (name !== 'recall_messages') expect(tools(call)).toContain('recall_messages')
    }
    expect(read).not.toHaveBeenCalled()
  },
)

it('keeps the native channel during single-action play and recovers the activity at the committed revision', async () => {
  const f = await world(packFixture('cross-scene-activity'), call => {
    if (!tools(call).includes('interact')) return { text: 'abstain' }
    const { activity, actionRules, affordances } = inputFromWire(call.body).context
    if (!activity) return { text: 'abstain' }
    const rule = actionRules.findIndex((row: WorldJsonObject) => row.definition === 'activity:pass') + 1
    const choice = affordances.find((row: WorldJsonObject) => row.rule === rule)?.options?.[0]?.[0]
    return choice ? { calls: [{ name: 'interact', args: { choice } }] } : { text: 'abstain' }
  })
  await f.runtime.submit('开始前打声招呼。')
  expect(tools(f.calls[0]!)).toContain('express')
  const started = await f.runtime.activityAction({
    activityKey: 'guess',
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: 'start',
  })
  const activity = started.activity!
  const offset = f.calls.length
  const played = await f.runtime.activityAction({
    activityKey: 'guess',
    activityId: String(activity.id),
    revision: Number(activity.revision),
    operation: 'guess',
    parameters: { value: 20 },
    requestId: 'guess',
  })
  expect(f.calls.length).toBeGreaterThan(offset)
  for (const call of f.calls.slice(offset)) {
    expect(tools(call)).toEqual([
      'express',
      'move',
      'interact',
      'retire_habit',
      'recall_observations',
      'recall_messages',
    ])
    expect(call.body.tools).toEqual(f.calls[0]!.body.tools)
    expect(call.body.tool_choice).toEqual(f.calls[0]!.body.tool_choice)
    expect(inputFromWire(call.body).context.turnQueries).toBeUndefined()
    expect(JSON.stringify(call.body.tools)).not.toMatch(/activityId|revision/u)
    expect(
      inputFromWire(call.body).context.actionRules.some((row: WorldJsonObject) => row.definition === 'activity:pass'),
    ).toBe(call === f.calls[offset])
    expect(call.userText).not.toMatch(/"answer"\s*:\s*73\b/u)
    expect(JSON.stringify(call.body)).not.toContain('"answer":73')
  }
  expect(played.activity).toMatchObject({
    id: activity.id,
    revision: Number(activity.revision) + 2,
    game: { turn: 'character:player', public: { guesses: 1 } },
  })
  const next = await f.runtime.activityAction({
    activityKey: 'guess',
    activityId: String(activity.id),
    revision: Number(played.activity!.revision),
    operation: 'guess',
    parameters: { value: 50 },
    requestId: 'guess-again',
  })
  expect(next.activity).toMatchObject({ revision: Number(activity.revision) + 4, game: { public: { guesses: 2 } } })
  expect(
    f.calls.slice(offset).every(c => JSON.stringify(c.body.tools) === JSON.stringify(f.calls[0]!.body.tools)),
  ).toBe(true)
  const count = f.calls.length
  await f.reopen()
  expect((await f.runtime.state()).activity).toEqual(next.activity)
  expect(f.calls).toHaveLength(count)
  await f.runtime.activityAction({
    activityKey: 'guess',
    activityId: String(activity.id),
    revision: Number(next.activity!.revision),
    operation: 'quit',
    parameters: {},
    requestId: 'quit',
  })
  await f.runtime.submit('活动结束了。')
  expect(f.calls.length).toBeGreaterThan(count)
  expect(f.calls.at(-1)!.body.tools).toEqual(f.calls[0]!.body.tools)
  expect(inputFromWire(f.calls.at(-1)!.body).context.activity).toBeUndefined()
})

it('applies a terminal receipt once to the initiating native actor after reopening the queued world', async () => {
  const root = mkdtempSync(join(tmpdir(), 'official-device-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  writeFixture(root, 'plugin-capabilities-demo')
  const path = join(root, 'plugins.json')
  const declaration = JSON.parse(readFileSync(path, 'utf8'))
  declaration.modules[0].capabilities[0].asyncReceipts = [{ method: 'queue', wakeCharacter: true }]
  writeFileSync(path, JSON.stringify(declaration))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
  })
  const capabilities = new HostCapabilities(ctx)
  const method = { arguments: { type: 'object' }, result: { type: 'object' }, effect: 'external' } as const
  let device!: CapabilityWorld
  const actions: string[] = []
  capabilities.register({
    id: 'demo-device',
    version: '0.1.0',
    methods: { confirm: method, queue: method },
    open: async instance => {
      device = instance
      return {
        invoke: async (_name, _args, _actor, _signal, actionId) => {
          actions.push(actionId!)
          return { completion: 'queued', data: {} }
        },
        close: async () => {},
      }
    },
  })
  let requested = false
  const f = await world(
    root,
    call => {
      if (tools(call).includes('submit_actions')) return { tool: { decision: 'abstain' } }
      if (requested) return { text: 'abstain' }
      requested = true
      const { actionRules, affordances } = inputFromWire(call.body).context as {
        actionRules: WorldJsonObject[]
        affordances: { rule?: number; options?: [number, string, string][] }[]
      }
      const rule = actionRules.findIndex(row => row.definition === 'status:greetings-queue') + 1
      const group = affordances.find(row => row.rule === rule)
      const choice = group?.options?.find(row => row[2] === companion)?.[0]
      expect(choice).toBeDefined()
      expect(call.userText).toContain(JSON.stringify(group))
      return { calls: [{ name: 'interact', args: { choice } }] }
    },
    capabilities,
  )
  await device.requestCharacter(companion)
  expect(tools(f.calls[0]!)).toContain('interact')
  expect(actions).toEqual([expect.any(String)])
  await f.reopen()
  const receipt = { actionId: actions[0]!, outcome: 'applied', wakeCharacter: true, text: '蓝灯已亮' } as const
  const offset = f.calls.length
  await expect(device.submitActionReceipt!(receipt)).resolves.toMatchObject({ admission: 'accepted' })
  await expect(device.submitActionReceipt!(receipt)).resolves.toMatchObject({ admission: 'duplicate' })
  expect(f.calls).toHaveLength(offset)
  const wait = { actionType: 'interact', parameters: { definitionRef: { id: 'host:wait', version: 1 } } } as const
  await f.runtime.perform(wait)
  await f.runtime.perform(wait)
  expect(f.calls).toHaveLength(offset + 1)
  const wake = f.calls[offset]!
  expect(inputFromWire(wake.body).context.character.characterId).toBe(companion)
  expect(wake.userText).toContain(receipt.text)
  expect(tools(wake)).toContain('express')
  expect(actions).toHaveLength(1)
})

it('includes the production decision, scheduling and memory entry points in regression coverage', () => {
  const coverage = regression.test!.coverage!
  const paths = [
    'packages/providers/src/llm/index.ts',
    'packages/providers/src/character-loop/index.ts',
    'packages/providers/src/scheduler/index.ts',
    'packages/memory-core/src/core-memory.ts',
    'apps/host/src/runtime/world-runtime.ts',
  ]
  const measured = (file: string) =>
    coverage.include!.some(pattern => matchesGlob(file, pattern)) &&
    !coverage.exclude!.some(pattern => matchesGlob(file, pattern))
  expect(paths.filter(measured)).toEqual(paths)
  expect(measured('packages/core/src/store/cognition-projection.test.ts')).toBe(false)
})
