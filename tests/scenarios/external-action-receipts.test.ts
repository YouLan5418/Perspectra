import { packFixture } from '../support/pack-fixture.ts'
import { Context } from '@deepseek-ai/cordis'
import { WorldStore } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { HostCapabilities, type CapabilityWorld } from '../../apps/host/src/host-capabilities.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { startDecisionStub } from '../support/decision-inputs.ts'

const friend = 'character:friend'
const player = 'character:player',
  ally = 'character:companion'
const wait = { actionType: 'interact', parameters: { definitionRef: { id: 'host:wait', version: 1 } } } as const
const interaction = (actor: string, id: string) => ({
  actionType: 'interact' as const,
  parameters: {
    bindingId: 'status',
    definitionRef: { id: 'status:greetings-' + id, version: 1 },
    targetRef: { kind: 'character', id: actor },
    arguments: {},
  },
})
const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
})

async function fixture(authorWake = true) {
  const root = mkdtempSync(join(tmpdir(), 'external-receipt-test-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  const packPath = join(root, 'pack')
  cpSync(packFixture('plugin-capabilities-demo'), packPath, { recursive: true })
  const path = join(packPath, 'plugins.json')
  const declaration = JSON.parse(readFileSync(path, 'utf8'))
  declaration.modules[0].characters.push(friend)
  declaration.modules[0].capabilities[0].asyncReceipts = [
    { method: 'queue', ...(authorWake ? { wakeCharacter: true } : {}) },
  ]
  declaration.modules[0].capabilities.push({
    id: 'other-device',
    version: '0.1.0',
    required: true,
    config: {},
    asyncReceipts: [{ method: 'queue' }],
  })
  writeFileSync(path, JSON.stringify(declaration))
  const context = new Context()
  cleanup.push(async () => {
    await context.fiber.dispose()
  })
  const capabilities = new HostCapabilities(context)
  const worlds = new Map<string, CapabilityWorld>()
  const invocations: { actor: string; method: string; actionId: string | undefined }[] = []
  const inFlightResults: unknown[] = []
  let mode: 'queued' | 'lost' | 'unlisted' = 'queued'
  for (const id of ['demo-device', 'other-device']) {
    const method = { arguments: { type: 'object' }, result: { type: 'object' }, effect: 'external' } as const
    capabilities.register({
      id,
      version: '0.1.0',
      methods: { confirm: method, queue: method },
      open: async world => {
        worlds.set(id, world)
        return {
          invoke: async (method, _args, actor, _signal, actionId) => {
            invocations.push({ actor, method, actionId })
            if (mode === 'lost') throw new Error('test transport lost acknowledgement')
            if (method === 'confirm') {
              if (mode === 'unlisted')
                return {
                  completion: 'queued',
                  data: {},
                  // Extra provider data is not a Host-created queue marker.
                  queueStamp: {
                    kind: 'host.queued-external-action/v1',
                    actionId: actionId ?? '',
                    branchId: world.address.branchId,
                    capability: id,
                    version: '0.1.0',
                    method: 'queue',
                    allowWake: true,
                  },
                }
              return { completion: 'completed', data: { confirmed: true, actorId: actor } }
            }
            if (actionId) inFlightResults.push(await world.submitActionReceipt!({ actionId, outcome: 'applied' }))
            return { completion: 'queued', data: {} }
          },
          close: async () => {},
        }
      },
    })
  }
  const model = await startDecisionStub()
  cleanup.push(() => model.close())
  const calls: { actor: string; context: WorldJsonObject }[] = []
  let nextQueue = false
  model.decide = (actor, input) => {
    calls.push({ actor, context: input.context as WorldJsonObject })
    if (nextQueue && actor === ally) {
      nextQueue = false
      return { decision: 'perform', ...interaction(ally, 'queue') }
    }
    return { decision: 'abstain' }
  }
  const dataDirectory = join(root, 'data')
  async function open() {
    const runtime = await WorldHostRuntime.create({ packPath, dataDirectory, capabilities, models: model.models })
    cleanup.push(() => runtime.close())
    return runtime
  }
  const runtime = await open()
  function events() {
    const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address)
    } finally {
      store.close()
    }
  }
  function rows(marker: string) {
    return events().flatMap(event => {
      if (event.eventType !== 'observation.upsert') return []
      const value = (event.data as WorldJsonObject).value as WorldJsonObject
      return JSON.stringify(value.content).includes(marker) ? [value.observerId] : []
    })
  }
  const submit = (
    actionId: string,
    outcome: 'applied' | 'not-executed',
    text: string,
    wakeCharacter?: boolean,
    source = 'demo-device',
  ) =>
    worlds.get(source)!.submitActionReceipt!({
      actionId,
      outcome,
      text,
      ...(wakeCharacter === undefined ? {} : { wakeCharacter }),
    })
  const lastId = () => {
    const id = invocations.at(-1)?.actionId
    expect(id).toEqual(expect.any(String))
    return id!
  }
  return {
    runtime,
    open,
    calls,
    invocations,
    inFlightResults,
    rows,
    submit,
    lastId,
    events,
    askFriend: () => worlds.get('demo-device')!.requestCharacter(friend),
    loseNextReceipt: () => {
      mode = 'lost'
    },
    queueUnlistedMethod: async () => {
      mode = 'unlisted'
      await runtime.perform(interaction(player, 'confirm'))
      return lastId()
    },
    queueAlly: async () => {
      nextQueue = true
      await worlds.get('demo-device')!.requestCharacter(ally)
      return lastId()
    },
  }
}

it('admits only the correct queued action, persists a private terminal result across reopen and deduplicates', async () => {
  const f = await fixture()
  const marker = 'player-private-result'
  await f.runtime.perform(interaction(player, 'confirm'))
  const completed = f.lastId()
  const counterWrites = () =>
    f
      .events()
      .filter(event => event.eventType === 'status.updated' && JSON.stringify(event.data).includes('greetings-count'))
  const beforeQueue = counterWrites()
  expect(beforeQueue.length).toBeGreaterThan(0)
  await f.runtime.perform(interaction(player, 'queue'))
  const queued = f.lastId()
  expect(queued).not.toBe(completed)
  const action = f
    .events()
    .find(event => event.eventType === 'action.resolved' && (event.data as WorldJsonObject).actionId === queued)
  expect(action?.data).toMatchObject({ accepted: true, actorId: player })
  const records = f.events().filter(event => event.eventType === 'external-action.recorded')
  const common = { branchId: f.runtime.address.branchId, actorId: player, capability: 'demo-device', version: '0.1.0' }
  expect(records.map(event => event.data)).toEqual([
    { ...common, kind: 'completed', actionId: completed, operation: 'greetings-confirm', method: 'confirm' },
    { ...common, kind: 'queued', actionId: queued, operation: 'greetings-queue', method: 'queue', allowWake: true },
  ])
  expect(records[1]?.transactionId).toBe(action?.transactionId)
  const statuses = f.events().filter(event => event.eventType === 'status.updated')
  expect(statuses.find(event => event.transactionId === action?.transactionId)?.data).toMatchObject({ changes: [] })
  for (const event of statuses) {
    expect(event.data).not.toHaveProperty('externalQueue')
    expect(event.data).not.toHaveProperty('externalCompletion')
  }
  expect(f.runtime.externalActionLedger()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ actionId: completed, settlement: 'settled' }),
      expect.objectContaining({ actionId: queued, dispatch: 'queued' }),
    ]),
  )
  expect(f.runtime.creatorInspection().pendingExternalActions).toEqual([
    expect.objectContaining({
      actionId: queued,
      actorId: player,
      operation: 'greetings-queue',
      capability: 'demo-device',
      dispatch: 'queued',
      settlement: 'none',
    }),
  ])
  expect(f.inFlightResults).toEqual([{ admission: 'busy' }])
  expect(counterWrites()).toEqual(beforeQueue)
  await expect(f.submit(completed, 'applied', marker)).resolves.toEqual({ admission: 'unavailable' })
  await expect(f.submit(queued, 'applied', marker, true, 'other-device')).resolves.toEqual({ admission: 'unavailable' })
  await f.runtime.close()
  const reopened = await f.open()
  const beforeCalls = f.calls.length
  await expect(f.submit(queued, 'applied', marker, true)).resolves.toEqual({
    admission: 'accepted',
    processing: 'recorded',
  })
  expect(reopened.creatorInspection().pendingExternalActions).toEqual([])
  await expect(f.submit(queued, 'applied', marker, true)).resolves.toEqual({
    admission: 'duplicate',
    processing: 'recorded',
  })
  await expect(f.submit(queued, 'not-executed', marker, true)).rejects.toThrow()
  expect(f.rows(marker)).toEqual([player])
  expect(f.calls).toHaveLength(beforeCalls)
  await reopened.perform(wait)
  expect(f.calls).toHaveLength(beforeCalls)
  await reopened.close()
  await f.open()
  await expect(f.submit(queued, 'applied', marker, true)).resolves.toEqual({
    admission: 'duplicate',
    processing: 'recorded',
  })
  expect(f.rows(marker)).toEqual([player])
  await f.askFriend()
  expect(f.calls.at(-1)?.actor).toBe(friend)
  expect(JSON.stringify(f.calls.at(-1)?.context)).not.toContain(marker)
  expect(f.invocations).toHaveLength(2)
}, 60_000)

it.each([
  [true, true, true],
  [true, false, false],
  [true, undefined, false],
  [false, true, false],
] as const)(
  'requires both author and sender approval for one NPC wake (author=%s, sender=%s)',
  async (authorWake, senderWake, shouldWake) => {
    const f = await fixture(authorWake)
    const queued = await f.queueAlly()
    const beforeCalls = f.calls.length
    const marker = 'npc-private-result'
    await expect(f.submit(queued, 'not-executed', marker, senderWake)).resolves.toEqual({
      admission: 'accepted',
      processing: 'recorded',
    })
    expect(f.rows(marker)).toEqual([ally])
    expect(f.calls).toHaveLength(beforeCalls)
    await f.runtime.perform(wait)
    expect(f.calls.slice(beforeCalls).map(call => call.actor)).toEqual(shouldWake ? [ally] : [])
    if (shouldWake) {
      const context = f.calls.at(-1)!.context
      expect(JSON.stringify(context.history)).toContain(marker)
      expect(context.stimulus).toEqual([
        {
          content: {
            eventNotice: expect.stringContaining(marker),
            externalObservationType: 'perspectra.action-receipt@1',
          },
        },
      ])
    }
    await expect(f.submit(queued, 'not-executed', marker, senderWake)).resolves.toEqual({
      admission: 'duplicate',
      processing: 'recorded',
    })
    await f.runtime.perform(wait)
    expect(f.calls).toHaveLength(beforeCalls + (shouldWake ? 1 : 0))
    expect(f.invocations).toHaveLength(1)
  },
  60_000,
)

it('does not enroll a queued method that the author did not allow', async () => {
  const f = await fixture()
  const id = await f.queueUnlistedMethod()
  await expect(f.submit(id, 'applied', 'unlisted-method', true)).resolves.toEqual({ admission: 'unavailable' })
  expect(f.rows('unlisted-method')).toEqual([])
  expect(
    f
      .events()
      .find(event => event.eventType === 'external-action.recorded' && (event.data as WorldJsonObject).actionId === id),
  ).toMatchObject({ data: { kind: 'queued', actionId: id, method: 'confirm', allowWake: false } })
  expect(f.runtime.externalActionLedger().find(action => action.actionId === id)).toMatchObject({
    dispatch: 'queued',
    asyncReceipt: false,
    settlement: 'none',
  })
}, 60_000)

it('keeps an ambiguous failure unknown until the correct authority submits a terminal', async () => {
  const f = await fixture()
  f.loseNextReceipt()
  const failure = f.runtime.perform(interaction(player, 'queue'))
  // Keep the provider diagnosis local. Only the safe message is retained in the player journal.
  await expect(failure).rejects.toThrow('EXTERNAL_RESULT_UNKNOWN')
  await expect(failure).rejects.not.toThrow('test transport lost acknowledgement')
  await expect(failure).rejects.toMatchObject({ cause: { message: 'test transport lost acknowledgement' } })
  const id = f.lastId()
  const marker = 'verified-original-terminal'
  expect(f.runtime.externalActionLedger().find(action => action.actionId === id)).toMatchObject({
    dispatch: 'intent',
    settlement: 'none',
  })
  await expect(f.submit(id, 'not-executed', marker, true, 'other-device')).resolves.toEqual({
    admission: 'unavailable',
  })
  expect(f.rows(marker)).toEqual([])
  await expect(f.runtime.perform(interaction(player, 'queue'))).rejects.toThrow('外部执行结果尚未确认')
  await expect(f.submit(id, 'not-executed', marker)).resolves.toEqual({ admission: 'accepted', processing: 'recorded' })
  expect(f.rows(marker)).toEqual([player])
  expect(f.invocations).toHaveLength(1)
}, 60_000)
