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

const PLAYER = 'character:player',
  ALLY = 'character:companion',
  FRIEND = 'character:friend',
  REMOTE = 'character:remote'
const TYPE = 'external.report@1'
const wait = { actionType: 'interact', parameters: { definitionRef: { id: 'host:wait', version: 1 } } } as const
const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
})

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'external-observation-test-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  const packPath = join(root, 'pack')
  cpSync(packFixture('plugin-capabilities-demo'), packPath, { recursive: true })
  const modify = <T>(file: string, change: (data: T) => void) => {
    const path = join(packPath, file)
    const data = JSON.parse(readFileSync(path, 'utf8'))
    change(data)
    writeFileSync(path, JSON.stringify(data))
  }
  modify<{ characters: { characterId: string; displayName: string; initialLocationId: string }[] }>(
    'characters.json',
    data =>
      data.characters.push({
        ...data.characters.find(c => c.characterId === ALLY)!,
        characterId: REMOTE,
        displayName: 'Remote',
        initialLocationId: 'location:back-room',
      }),
  )
  modify<{ scenes: { participantIds: string[] }[] }>('scenes.json', data => data.scenes[1]!.participantIds.push(REMOTE))
  modify<{ modules: { characters: string[]; capabilities: { observations?: unknown[] }[] }[] }>(
    'plugins.json',
    data => {
      data.modules[0]!.characters.push(FRIEND, REMOTE)
      data.modules[0]!.capabilities[0]!.observations = [
        {
          type: TYPE,
          location: 'location:front-room',
          audience: 'scene',
          wakeCharacters: [ALLY, REMOTE],
        },
      ]
    },
  )
  const ctx = new Context()
  cleanup.push(async () => {
    await ctx.fiber.dispose()
  })
  const capabilities = new HostCapabilities(ctx)
  let binding: CapabilityWorld | undefined
  const empty = { type: 'object', additionalProperties: false, properties: {} }
  const unregister = capabilities.register({
    id: 'demo-device',
    version: '0.1.0',
    methods: {
      confirm: { arguments: { type: 'object' }, result: { type: 'object' }, effect: 'read' },
      queue: { arguments: empty, result: empty, effect: 'read' },
    },
    open: async world => {
      binding = world
      return { invoke: async () => ({ completion: 'completed', data: {} }), close: async () => {} }
    },
  })
  const model = await startDecisionStub()
  cleanup.push(() => model.close())
  const calls: { actor: string; context: WorldJsonObject }[] = []
  model.decide = (actor, input) => {
    calls.push({ actor, context: input.context as WorldJsonObject })
    return { decision: 'abstain' }
  }
  const dataDirectory = join(root, 'data')
  async function open() {
    const runtime = await WorldHostRuntime.create({ packPath, dataDirectory, capabilities, models: model.models })
    cleanup.push(() => runtime.close())
    return runtime
  }
  const runtime = await open()
  const submit = (entry: { id: string; type: string; text: string; stimulateCharacterIds?: string[] }) =>
    binding!.submitObservation!(entry)
  function rows(text: string) {
    const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address).flatMap(event => {
        if (event.eventType !== 'observation.upsert') return []
        const value = (event.data as WorldJsonObject).value as WorldJsonObject
        return (value.content as WorldJsonObject).eventNotice === '收到外部转述：' + text
          ? [{ observer: value.observerId, transaction: event.transactionId }]
          : []
      })
    } finally {
      store.close()
    }
  }
  return { runtime, open, calls, rows, submit, unregister, requestAlly: () => binding!.requestCharacter(ALLY) }
}

it('records an author-scoped observation once without ordinary or extra model activation', async () => {
  const f = await fixture()
  const entry = { id: 'report-silent', type: TYPE, text: 'Author-scoped report: silent marker.' }
  await expect(f.submit(entry)).resolves.toEqual({ admission: 'accepted', processing: 'recorded' })
  const rows = f.rows(entry.text)
  expect(f.runtime.supportsHistoryRestore()).toBe(false)
  expect((await f.runtime.state()).transcript).toContainEqual(
    expect.objectContaining({
      speaker: '外部消息',
      text: '收到外部转述：' + entry.text,
    }),
  )
  expect(rows.map(row => row.observer).sort()).toEqual([ALLY, FRIEND, PLAYER].sort())
  expect(new Set(rows.map(row => row.transaction)).size).toBe(1)
  await expect(f.submit(entry)).resolves.toEqual({ admission: 'duplicate', processing: 'recorded' })
  await expect(f.submit({ ...entry, text: entry.text + ' Changed.' })).rejects.toThrow()
  await expect(f.submit({ ...entry, type: 'unlisted.report@1' })).rejects.toThrow()
  expect(f.rows(entry.text)).toEqual(rows)
  expect(f.calls).toEqual([])
  await f.runtime.perform(wait)
  expect(f.calls).toEqual([])
  await f.runtime.close()
  await f.open()
  await expect(f.submit(entry)).resolves.toEqual({ admission: 'duplicate', processing: 'recorded' })
  expect(f.rows(entry.text)).toEqual(rows)
  await f.unregister()
  await expect(f.submit(entry)).resolves.toEqual({ admission: 'unavailable' })
}, 60_000)

it('stimulates only requested author-approved visible NPCs exactly once, with their own observation', async () => {
  const f = await fixture()
  const entry = {
    id: 'report-directed',
    type: TYPE,
    text: 'Author-scoped report: decisive marker.',
    stimulateCharacterIds: [ALLY, FRIEND, REMOTE, PLAYER],
  }
  await expect(f.submit(entry)).resolves.toEqual({ admission: 'accepted', processing: 'recorded' })
  expect(f.calls).toEqual([])
  await f.runtime.close()
  const reopened = await f.open()
  await reopened.perform(wait)
  expect(f.calls.map(call => call.actor)).toEqual([ALLY])
  expect(f.calls[0]!.context.stimulus).toEqual([
    { content: { eventNotice: '收到外部转述：' + entry.text, externalObservationType: TYPE } },
  ])
  expect(
    Object.entries(f.calls[0]!.context)
      .filter(([, value]) => JSON.stringify(value)?.includes(entry.text))
      .map(([key]) => key),
  ).toEqual(['history', 'stimulus'])
  await expect(f.submit(entry)).resolves.toEqual({ admission: 'duplicate', processing: 'recorded' })
  await reopened.perform(wait)
  expect(f.calls.map(call => call.actor)).toEqual([ALLY])
  await f.requestAlly()
  expect(f.calls.map(call => call.actor)).toEqual([ALLY, ALLY])
  expect(JSON.stringify(f.calls[1]!.context.stimulus ?? [])).not.toMatch(/decisive marker|context\.history/)
  expect(JSON.stringify(f.calls[1]!.context.history)).toContain(entry.text)
  expect(
    f
      .rows(entry.text)
      .map(row => row.observer)
      .sort(),
  ).toEqual([ALLY, FRIEND, PLAYER].sort())
}, 60_000)

it('reports concurrent busy intake without claiming delivery and allows explicit retry', async () => {
  const f = await fixture()
  const first = { id: 'report-first', type: TYPE, text: 'Writer occupancy: first marker.' }
  const waiting = { id: 'report-waiting', type: TYPE, text: 'Writer occupancy: retry marker.' }
  const one = f.submit(first)
  const two = f.submit(waiting)
  await expect(two).resolves.toEqual({ admission: 'busy' })
  await expect(one).resolves.toEqual({ admission: 'accepted', processing: 'recorded' })
  expect(f.rows(waiting.text)).toEqual([])
  await expect(f.submit(waiting)).resolves.toEqual({ admission: 'accepted', processing: 'recorded' })
  expect(f.rows(waiting.text)).toHaveLength(3)
}, 60_000)
