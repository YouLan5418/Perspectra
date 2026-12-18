import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { cpus, release, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { createCausalLod } from '@perspectra/core'
import { createCoreRulebookRegistry, currentLocation, readRuntimeManifest } from '@perspectra/core/kernel'
import {
  CharacterRuntimeAvailabilityService,
  CharacterViewBuilder,
  WorldStore,
  WriterLeaseService,
} from '@perspectra/core/store'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { evaluateHabit, moveFootprint } from '@perspectra/providers/mind'
import { observationSource } from '../../packages/core/src/application/deferred-work.ts'
import { settleHabits, suspendedHabits } from '../../packages/core/src/application/habit-execution.ts'
import { upsertHabit } from '../../packages/core/src/application/mind-policy.ts'
import {
  advanceLogicalTime,
  beforeObservation,
  executeWorldRound,
  registerDueEffect,
} from '../../packages/core/src/application/world-round-execution.ts'
import { fakeModels } from '../support/fake-provider.ts'
import { createRoleplayCore } from '../support/roleplay-runtime.ts'

const now = () => performance.now()
const round = (n: number) => Number(n.toFixed(3))
function distribution(samples: number[]) {
  assert(samples.length)
  const sorted = samples.toSorted((a, b) => a - b)
  const p = (q: number) => round(sorted[Math.ceil(samples.length * q) - 1]!)
  return { n: samples.length, p50: p(0.5), p95: p(0.95) }
}

const root = mkdtempSync(join(tmpdir(), 'perspectra-3b-'))
const home = (i: number) => 'location:home-' + i
const away = (i: number) => 'location:away-' + i
function pack(size: number) {
  const path = join(root, 'pack-' + size)
  cpSync('examples/world-packs/prototype-g1', path, { recursive: true })
  const file = (name: string) => join(path, name + '.json')
  const chars = JSON.parse(readFileSync(file('characters'), 'utf8'))
  const places = JSON.parse(readFileSync(file('locations'), 'utf8'))
  const actors = Array.from({ length: size - 3 }, (_, i) => brandId('character:far-' + i, 'CharacterId'))
  for (const [i, characterId] of actors.entries()) {
    chars.characters.push({ ...chars.characters[1], characterId, displayName: '远场' + i, initialLocationId: home(i) })
    for (const locationId of [home(i), away(i)]) places.locations.push({ locationId, name: locationId })
  }
  writeFileSync(file('characters'), JSON.stringify(chars))
  writeFileSync(file('locations'), JSON.stringify(places))
  return { path, actors, size }
}

let requests = 0
let received = Promise.withResolvers<void>()
const reply = () => '收到第' + requests + '次问候。'
const server = createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    requests++
    received.resolve()
    const content = JSON.stringify({ decision: 'publish', segments: [{ type: 'speech', text: reply() }] })
    const frames = [
      { delta: { role: 'assistant', content }, finish_reason: null },
      { delta: {}, finish_reason: 'stop' },
    ]
    res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' })
    res.end(
      frames
        .map(choice => 'data: ' + JSON.stringify({ id: 'bench', choices: [{ index: 0, ...choice }] }) + '\n\n')
        .join('') + 'data: [DONE]\n\n',
    )
  })
})

const observation = (id: string, observerId: string) => ({
  eventType: 'observation.upsert',
  eventVersion: 1,
  data: { id, value: { observerId, content: { text: id } } },
})
type Input = Parameters<typeof createCausalLod>[0]
type Fixture = {
  input: Input
  host: Awaited<ReturnType<typeof createRoleplayCore>>
  actors: ReturnType<typeof pack>['actors']
  visible: number[]
}
async function run<T>(world: ReturnType<typeof pack>, label: string, work: (f: Fixture) => Promise<T>) {
  const { actors, size } = world
  const dataDirectory = join(root, label + size)
  const visible: number[] = []
  const open = (dataDirectory: string) =>
    createRoleplayCore({
      dataDirectory,
      packPath: world.path,
      models: fakeModels('http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1/chat/completions'),
      serialScheduling: true,
      executionBudget: { maxActivations: 1 },
      playerFeed: {
        publish(lines) {
          if (visible.length < requests && lines.some(line => line.text.includes(reply()))) visible.push(now())
        },
      },
    })
  const seed = join(root, 'seed' + size)
  if (label === 'FullTick') await (await open(seed)).close()
  if (label !== 'Concurrent') cpSync(seed, dataDirectory, { recursive: true })
  const host = await open(dataDirectory)
  const path = join(dataDirectory, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  const availability = new CharacterRuntimeAvailabilityService(path)
  const { address } = host
  const input: Input = {
    store,
    address,
    leases,
    availability,
    evaluateHabit,
    footprint: moveFootprint,
    enabled: true,
    rulebooks: createCoreRulebookRegistry(),
  }
  try {
    const manifest = readRuntimeManifest(store, address)!.manifest
    assert.equal(manifest.characters.length, size)
    assert.equal(manifest.playerBindings.length, 1)
    await WorldStore.withEventReadCache(async () => {
      await executeWorldRound({ ...input, owner: 'schedule' }, () => ({
        authority: { source: 'bench' },
        events: actors.map(id => observation(id, id)),
      }))
      const sources = new Map(
        store
          .readEvents(address)
          .filter(e => e.eventType === 'observation.upsert')
          .map(e => [(e.data as WorldJsonObject).id, observationSource(e)]),
      )
      for (const [i, actorId] of actors.entries()) {
        for (const [locationId, from, until] of [
          [away(i), 22, 6],
          [home(i), 10, 12],
        ] as const)
          await upsertHabit(input, {
            actorId,
            habitId: locationId,
            version: 1,
            summary: 'walk',
            trigger: { period: 24, from, until },
            actionTemplate: { kind: 'move', locationId },
            sourceRefs: [sources.get(actorId)!],
          })
      }
    })
    registerDueEffect(input, {
      dueAt: 24,
      resolve: prefix => {
        assert.equal(currentLocation(prefix, actors[0]!), away(0))
        return [observation('midnight', actors[0]!)]
      },
    })
    const initial = store.head(address).tick
    commits.length = 0
    acquisitions = 0
    const result = await work({ input, host, actors, visible })
    assert.equal(store.verifyBranchIntegrity(address).tick - initial, commits.length)
    assert.equal(busy, 0)
    const rows = store.readEvents(address)
    assert.equal(rows.filter(row => (row.data as WorldJsonObject).id === 'midnight').length, 1)
    const receipts = rows.filter(row => (row.data as WorldJsonObject).op === 'habit_result')
    assert.equal(receipts.length, actors.length * 5)
    assert(receipts.every(row => (row.data as WorldJsonObject).outcome === 'completed'))
    console.log(JSON.stringify({ label, size, ...result, commitMs: distribution(commits), acquisitions, busy }))
    return result
  } finally {
    availability.close()
    leases.close()
    store.close()
    await host.close()
  }
}

// Ignore only physical checkpoints and rename generated identifiers bijectively.
// Preserve transaction grouping, logical time, payloads (including source hashes) and order.
function snapshot(input: Input) {
  const { address, store } = input
  const events = store.readEvents(address)
  const ids = new Map<string, number>()
  function id(value: string) {
    if (!ids.has(value)) ids.set(value, ids.size)
    return ids.get(value)
  }
  const times = new Map(
    events
      .filter(e => e.eventType === 'world.tick-advanced')
      .map(e => [e.transactionId, store.logicalTime(address, e.seq)]),
  )
  const facts = events
    .filter(e => !['world.tick-advanced', 'world.logical-time-advanced'].includes(e.eventType))
    .map(({ transactionId, eventType, eventVersion, data }) => ({
      tx: id(transactionId),
      time: times.get(transactionId) ?? 0,
      eventType,
      eventVersion,
      data,
    }))
  const history = JSON.stringify(facts, (key, value) =>
    typeof value === 'string' &&
    (['roundId', 'participantId', 'actionId'].includes(key) ||
      (key === 'id' && value.startsWith('observation:scene-result:')))
      ? id(value)
      : value,
  )
  return {
    history: JSON.parse(history) as unknown[],
    time: store.logicalTime(address),
    suspended: suspendedHabits(input),
    positions: readRuntimeManifest(store, address)!.manifest.characters.map(c =>
      currentLocation(events, c.characterId),
    ),
  }
}
const observations = [0, 6, 10, 21, 22, 24, 30, 34, 46, 48]
async function compare(world: ReturnType<typeof pack>) {
  const expected: ReturnType<typeof snapshot>[] = []
  const measure = async ({ input, actors }: Fixture, sparse: boolean) => {
    const lod = createCausalLod(input)
    let next = 0,
      elapsed = 0
    for (const [index, t] of observations.entries()) {
      const i = index % actors.length
      const out = t % 24 < 10 || t % 24 >= 22
      const place = out ? away(i) : home(i)
      const vacant = out ? home(i) : away(i)
      const start = now()
      await WorldStore.withEventReadCache(async () => {
        if (sparse) await lod.advanceTo(t)
        else
          while (next <= t) {
            await advanceLogicalTime(input, next++)
            await beforeObservation(input)
            await settleHabits(input)
          }
        if (sparse) {
          assert.deepEqual(await lod.occupantsAt(place, t), [actors[i]])
          assert(await lod.absentAt(vacant, t))
          assert(!(await lod.absentAt(place, t, actors[i])))
        } else {
          const events = input.store.readEventPrefix(input.address)
          const ids = readRuntimeManifest(input.store, input.address)!.manifest.characters.map(c => c.characterId)
          const occupants = (p: string) => ids.filter(id => currentLocation(events, id) === p)
          assert.deepEqual(occupants(place), [actors[i]])
          assert.deepEqual(occupants(vacant), [])
          assert(occupants(place).includes(actors[i]!))
        }
      })
      elapsed += now() - start
      const state = snapshot(input)
      assert.equal(state.time, t)
      if (sparse) {
        state.history.forEach((row, j) =>
          assert.deepEqual(row, expected[index]!.history[j], 'mismatch at ' + t + ' event ' + j),
        )
        assert.deepEqual(state, expected[index])
      } else expected.push(state)
    }
    return { steps: sparse ? lod.stats.steps : next, elapsedMs: round(elapsed), observations: observations.length }
  }
  const full = await run(world, 'FullTick', f => measure(f, false))
  const lod = await run(world, 'CausalLOD', f => measure(f, true))
  assert(lod.steps < full.steps)
  console.log(JSON.stringify({ size: world.size, speedup: round(full.elapsedMs / lod.elapsedMs) }))
}

let queuedAt = 0
const waits: number[] = []
async function concurrent({ input, host, visible, actors }: Fixture) {
  const { store, address } = input
  const lod = createCausalLod(input)
  const builder = new CharacterViewBuilder(store)
  const ids = readRuntimeManifest(store, address)!.manifest.characters.map(c => c.characterId)
  const turns: number[] = [],
    feeds: number[] = [],
    curve: object[] = []
  for (let t = 1; t <= 50; t++) {
    received = Promise.withResolvers<void>()
    const start = now()
    const player = host.submit('第' + t + '次问候。').then(state => {
      assert(!state.error, JSON.stringify({ t, requests, notice: state.notice, execution: state.debug.execution }))
      turns.push(now() - start)
    })
    // Dispatch while the Host is waiting for the HTTP reply. Never block SSE on a reserved slot.
    await Promise.race([received.promise, player])
    assert.equal(requests, t)
    const projections: number[] = []
    await Promise.all([
      player,
      WorldStore.withEventReadCache(async () => {
        const i = t % actors.length
        const out = t % 24 < 10 || t % 24 >= 22
        const settlement = lod.materializeAt(t)
        queuedAt = now()
        const write = executeWorldRound({ ...input, owner: 'probe-' + t }, () => ({
          authority: { source: 'bench' },
          events: [observation('probe-' + t, actors[i]!)],
        }))
        const present = lod.occupantsAt(out ? away(i) : home(i), t)
        const absent = lod.absentAt(out ? home(i) : away(i), t)
        const events = store.readEventPrefix(address)
        for (const id of ids) {
          const before = now()
          const view = builder.readFieldsFromEvents(address, id, events.length, events)
          projections.push(now() - before)
          assert.equal(view.characterId, id)
        }
        const [, , occupants, empty] = await Promise.all([settlement, write, present, absent])
        assert.deepEqual(occupants, [actors[i]])
        assert(empty)
      }),
    ])
    assert.equal(visible.length, t)
    assert.equal(requests, t)
    assert.equal(waits.length, t)
    feeds.push(visible[t - 1]! - start)
    if ([1, 10, 25, 50].includes(t)) {
      const { rss, heapUsed } = process.memoryUsage()
      curve.push({
        t,
        projectionMs: distribution(projections),
        rssMiB: round(rss / 2 ** 20),
        heapMiB: round(heapUsed / 2 ** 20),
      })
      console.log(JSON.stringify(curve.at(-1)))
    }
  }
  return {
    submitMs: distribution(turns),
    visibleMs: distribution(feeds),
    writerWaitMs: distribution(waits),
    curve,
    requests,
  }
}
const commits: number[] = []
let busy = 0,
  acquisitions = 0
const commit = WorldStore.prototype.commitRound
const acquire = WriterLeaseService.prototype.acquire
try {
  await new Promise<void>((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done))
  console.log(
    JSON.stringify({
      node: process.version,
      platform: process.platform,
      release: release(),
      cpu: cpus()[0]!.model,
      threads: cpus().length,
      ramGiB: round(totalmem() / 2 ** 30),
    }),
  )
  WorldStore.prototype.commitRound = async function (...args) {
    const start = now()
    const result = await commit.apply(this, args)
    assert.equal(result.status, 'committed')
    commits.push(now() - start)
    return result
  }
  WriterLeaseService.prototype.acquire = function (...args) {
    acquisitions++
    try {
      const lease = acquire.apply(this, args)
      if (args[1].startsWith('probe-')) waits.push(now() - queuedAt)
      return lease
    } catch (error) {
      if ((error as { envelope?: { errorCode: string } }).envelope?.errorCode === 'WORLDSTORE_BUSY') busy++
      throw error
    }
  }
  const hundred = pack(100)

  for (const world of [pack(30), pack(60), hundred]) await compare(world)
  await run(hundred, 'Concurrent', concurrent)
} finally {
  WorldStore.prototype.commitRound = commit
  WriterLeaseService.prototype.acquire = acquire
  server.closeAllConnections()
  await new Promise<void>(done => server.close(() => done()))
  rmSync(root, { recursive: true, force: true })
}
