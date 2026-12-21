import { packFixture } from '../support/pack-fixture.ts'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { currentLocation } from '@perspectra/core/kernel'
import type { RulesInstance, SeamProvider } from '@perspectra/sdk'
import { WorldStore } from '@perspectra/core/store'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'

// What a witness learns of the player's action must not depend on whether an activity happens to be running.
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const obj = (value: unknown) => value as WorldJsonObject
const COMPANION = 'character:companion',
  FRIEND = 'character:friend',
  BACK = 'location:back-room',
  FRONT = 'location:front-room'

async function world(rules?: SeamProvider<RulesInstance>) {
  const root = mkdtempSync(join(tmpdir(), 'immediate-parity-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }))
  const packPath = join(root, 'pack')
  cpSync(packFixture('cross-scene-activity'), packPath, { recursive: true })
  const script = join(packPath, 'scripts/activities/guess.js')
  writeFileSync(script, readFileSync(script, 'utf8').replace('move: false', 'move: true'))
  const server = await startFakeProvider('openai', () => ({ tool: { decision: 'abstain' } }))
  cleanups.push(() => server.close())
  const runtime = await WorldHostRuntime.create({
    packPath,
    dataDirectory: join(root, 'data'),
    models: fakeModels(server.endpoint),
    timeoutMs: 5000,
    ...(rules ? { plugins: { rules: [rules] } } : {}),
  })
  cleanups.push(() => runtime.close())
  const events = () => {
    const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address)
    } finally {
      store.close()
    }
  }
  const seenBy = (observerId: string) =>
    events()
      .filter(e => e.eventType === 'observation.upsert')
      .map(e => obj(obj(e.data).value))
      .filter(v => v.observerId === observerId && obj(v.content).actionType === 'move')
      .map(v => obj(v.content))
      .at(-1)
  const lines = () =>
    events()
      .filter(e => e.eventType === 'character.speak')
      .map(e => e.data)
  const updates = () => events().filter(e => e.eventType === 'activity.updated').length
  return { runtime, events, seenBy, lines, updates }
}
const move = (locationId: string) => `/act move ${JSON.stringify({ locationId })}`

it('an ordinary move tells each witness the part of the route they saw', async () => {
  const f = await world()
  await f.runtime.submit(move(BACK))
  expect(f.seenBy(COMPANION)?.movement).toMatchObject({ fromLocationId: FRONT })
  expect(f.seenBy(FRIEND)?.movement).toMatchObject({ toLocationId: BACK })
})

it('a move during an activity tells witnesses the same route', async () => {
  const f = await world()
  await f.runtime.activityAction({
    activityKey: 'guess',
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: 'parity-start',
  })
  await f.runtime.submit(move(BACK))
  expect(f.seenBy(COMPANION)?.movement).toMatchObject({ fromLocationId: FRONT })
  expect(f.seenBy(FRIEND)?.movement).toMatchObject({ toLocationId: BACK })
})

/** A test-only follow rule, like the RPG party's: whoever stands with the player walks along when she moves. */
const companionFollows: SeamProvider<RulesInstance> = {
  id: 'test-follow',
  version: '1.0.0',
  open: async () => ({
    resolve: (context, next) => {
      const result = next(context)
      const from = currentLocation(context.events, COMPANION)
      if (result.status !== 'accepted' || context.action.actionType !== 'move') return result
      if (from !== currentLocation(context.events, String(context.characterId))) return result
      const to = (context.action.parameters as { locationId: string }).locationId
      const follow = { characterId: COMPANION, fromLocationId: from ?? null, toLocationId: to }
      return { ...result, events: [...result.events, { eventType: 'character.moved', eventVersion: 1, data: follow }] }
    },
  }),
}

it('a move during an activity that allows moving brings along whom the rules bring', async () => {
  const f = await world(companionFollows)
  await f.runtime.activityAction({
    activityKey: 'guess',
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: 'follow-start',
  })
  await f.runtime.submit(move(BACK))
  const moved = f.events().filter(e => e.eventType === 'character.moved')
  expect(moved.map(e => obj(e.data).characterId)).toEqual(['character:player', COMPANION])
  expect(moved[0]!.transactionId).toBe(moved[1]!.transactionId)
  expect(f.seenBy(FRIEND)?.movement).toMatchObject({ toLocationId: BACK })
})

it('a retried line during an activity is not said twice', async () => {
  const f = await world()
  await f.runtime.activityAction({
    activityKey: 'guess',
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: 'retry-start',
  })
  await f.runtime.submit('我猜五十。', 'retry-line')
  await f.runtime.submit('我猜五十。', 'retry-line')
  expect(f.lines().filter(line => obj(line).text === '我猜五十。')).toHaveLength(1)
})

it('a retried activity operation runs once, and the same request cannot change its content', async () => {
  const f = await world()
  await f.runtime.activityAction({
    activityKey: 'guess',
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: 'op-start',
  })
  const game = obj((await f.runtime.state()).activities!.find(a => a.activityKey === 'guess'))
  const request = {
    activityKey: 'guess',
    activityId: String(game.id),
    revision: Number(game.revision),
    operation: 'guess',
    parameters: { value: 50 },
    requestId: 'op-guess',
  }
  await f.runtime.activityAction(request)
  const after = f.updates()
  await f.runtime.activityAction(request)
  expect(f.updates()).toBe(after)
  await expect(f.runtime.activityAction({ ...request, parameters: { value: 60 } })).rejects.toThrow('不能改变内容')
  expect(f.updates()).toBe(after)
})
