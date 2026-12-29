import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { RulebookRegistry } from '@perspectra/core/kernel'
import { isCommittedPrefix, WorldStore } from '@perspectra/core/store'
import { brandId, type StoredWorldEvent, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { StatusRuntime } from '../../apps/host/src/runtime/status-runtime.ts'
import { WorldAdapters } from '../../apps/host/src/runtime/world-adapters.ts'
import { frozenInteractionWorld } from '../fixtures/frozen-interaction-world.ts'

const mia = 'character:npc',
  bob = 'character:bob',
  room = 'location:room',
  away = 'location:next'
const move = (characterId: string, locationId = room): WorldEventDraft => ({
  eventType: 'character.upsert',
  eventVersion: 1,
  data: { characterId, locationId },
})
const act = (actorId: string): WorldEventDraft => ({
  eventType: 'action.resolved',
  eventVersion: 1,
  data: { actorId, actionType: 'speak' },
})
function status(
  key: string,
  value: number | boolean,
  seen: string[] = [],
  mode: 'initial' | 'change' | 'reveal' = 'change',
): WorldEventDraft {
  const row = { key, value, holderId: key === 'ticket' ? mia : null }
  return {
    eventType: 'status.updated',
    eventVersion: 1,
    data: {
      source: mode === 'initial' ? { kind: 'initial' } : { kind: 'cycle', cycleId: 'fair' },
      changes: mode === 'reveal' ? [] : [row],
      reveals: seen.map(observerId => ({ ...row, observerId })),
    },
  }
}
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'status-context-'))
  const worldPath = join(dir, 'world.sqlite')
  const store = new WorldStore(worldPath)
  onTestFinished(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const { manifest } = frozenInteractionWorld()
  const address = manifest.address
  store.createBranch(address)
  const service = new StatusRuntime(
    {
      definition: {
        statuses: [
          { key: 'day', label: '日期', owner: 'public', type: 'number', alwaysKnown: true },
          { key: 'bell', label: '开幕', owner: 'public', type: 'boolean', locations: [room] },
          { key: 'ticket', label: '票数', owner: 'character', type: 'number' },
          { key: 'sealed', label: '底价', owner: 'public', type: 'number' },
        ],
        operations: [],
      },
      initialize: () => ({}),
      hasRoundHook: false,
      moduleDefinitions: [],
      policy: () => ({ operations: [] }),
      resolve: () => undefined,
      endRound: () => undefined,
      prepareModule: () => undefined,
    },
    manifest.characters.map(c => c.characterId),
    [],
    [room, away],
  )
  let pinned: readonly StoredWorldEvent[] | undefined
  const world = {
    manifest,
    address,
    playerId: brandId('character:player', 'CharacterId'),
    worldPath,
    statusHistory: () => pinned ?? store.readEventPrefix(address),
    coreRules: () => new RulebookRegistry(),
  }
  const adapters = new WorldAdapters(world)
  adapters.status = service
  const read = (id = mia, history?: readonly StoredWorldEvent[]) => {
    pinned = history
    const request = { context: { actor: id } as WorldJsonObject }
    const view = adapters.statusContext(request, id)
    expect(request).toEqual({ context: { actor: id } })
    return view.context
  }
  let n = 0
  async function append(events: WorldEventDraft[], target = address) {
    const { headSeq, tick } = store.head(target),
      id = String(++n)
    await store.commitRound({
      address: target,
      transactionId: brandId('tx:' + id, 'TransactionId'),
      roundId: brandId('round:' + id, 'InteractionRoundId'),
      expectedHeadSeq: headSeq,
      expectedTick: tick,
      nextTick: tick + 1,
      events,
      outbox: [],
      correlationId: id,
    })
  }
  const init = () =>
    append([
      move(mia),
      move(bob),
      status('day', 1, [], 'initial'),
      status('bell', false, [mia, bob], 'initial'),
      status('ticket', 2, [mia], 'initial'),
    ])
  return { store, address, service, read, append, init }
}
const day = (from: number, to: number) => ({ key: 'day', label: '日期', from, to })
const opened = { key: 'bell', label: '开幕', from: false, to: true }

it('shares the committed prefix and sends only prior public evidence to the baseline projection', async () => {
  const { store, address, service, read, append, init } = fixture()
  await init()
  await append(Array.from({ length: 128 }, (_, i) => [status('day', i + 2), act(bob)]).flat())
  await append([act(mia), status('day', 130)])
  const known = vi.spyOn(service, 'known')
  await WorldStore.withEventReadCache(async () => {
    const history = store.readEventPrefix(address)
    expect(isCommittedPrefix(history)).toBe(true)
    const view = read()
    expect(view.statusChanges).toEqual([day(129, 130)])
    expect(view.knownStatus).toMatchObject([{ value: 130 }, { value: false }, { holderId: mia, value: 2 }])
    expect(known.mock.calls.map(([rows]) => [rows === history, rows.length])).toEqual([
      [true, history.length],
      [false, 3],
    ])
    expect(Reflect.set((view.knownStatus as WorldJsonObject[])[0]!, 'value', -1)).toBe(true)
    expect(read().knownStatus).toMatchObject([{ value: 130 }, { value: false }, { value: 2 }])
    expect(store.readEventPrefix(address)).toBe(history)
  })
})
it('uses every initial commit, then the observer’s own last action, even when the value was stale', async () => {
  const { read, append } = fixture()
  await WorldStore.withEventReadCache(async () => {
    await append([move(mia), move(bob), status('day', 1, [], 'initial')])
    await append([status('bell', false, [mia, bob], 'initial'), status('ticket', 2, [mia], 'initial')])
    expect(read().statusChanges).toBeUndefined()
    await append([status('day', 2), status('bell', true)])
    expect(read().statusChanges).toEqual([day(1, 2)])
    await append([act(mia), status('ticket', 3, [mia]), status('bell', true, [mia], 'reveal')])
    expect(read().statusChanges).toEqual([opened])
    expect(read(bob).statusChanges).toEqual([day(1, 2)])
    expect(read(bob).knownStatus).toMatchObject([{ value: 2 }, { value: false, current: false }])
    await append([move(bob, away), act(bob), move(bob), status('bell', true, [bob], 'reveal')])
    expect(read(bob).statusChanges).toBeUndefined()
    expect(read().statusChanges).toEqual([opened])
    await append([move(mia, away)])
    expect(read().statusChanges).toBeUndefined()
    expect(read().knownStatus).toMatchObject([{ value: 2 }, { value: 3 }])
  })
})
it('keeps old as-of views, inherited histories and unmarked arrays independent', async () => {
  const { store, address, read, append, init } = fixture()
  await init()
  await append([act(mia), status('day', 2)])
  await WorldStore.withEventReadCache(async () => {
    const cut = store.readEventPrefix(address)
    expect(read(mia, cut).statusChanges).toEqual([day(1, 2)])
    const fork = { ...address, branchId: brandId('branch:fork', 'BranchId') }
    store.forkBranch(address, fork, cut.length)
    await append([act(mia), status('day', 3), status('bell', true, [mia])])
    await append([status('day', 4)], fork)
    const main = store.readEventPrefix(address),
      child = store.readEventPrefix(fork)
    expect(read(mia, main).statusChanges).toEqual([day(2, 3), opened])
    expect(read(mia, child).statusChanges).toEqual([day(1, 4)])
    expect(read(mia, cut).statusChanges).toEqual([day(1, 2)])
    expect(read(mia, [...child])).toEqual(read(mia, child))
    expect(read(mia, [...main])).toEqual(read(mia, main))
  })
})

it('matches full replay across two actions in one append, movement and another role’s private evidence', async () => {
  const { store, address, service, read, append, init } = fixture()
  await init()
  // Independent reference for this fixture: use the unindexed known() path and the old full history cutoff.
  function compare(actor: string) {
    const rows = store.readEvents(address)
    const own = rows.findLastIndex(
      e => e.eventType === 'action.resolved' && (e.data as WorldJsonObject).actorId === actor,
    )
    const changed = rows.findIndex(
      e =>
        e.eventType === 'status.updated' && ((e.data as WorldJsonObject).source as WorldJsonObject).kind !== 'initial',
    )
    const prior = service.known(rows.slice(0, own >= 0 ? own + 1 : changed < 0 ? rows.length : changed), actor)
    const known = service.known(rows, actor)
    const differences = known.flatMap(row => {
      const old = prior.find(p => p.key === row.key && p.holderId === null)
      if (!old || row.holderId !== null || !row.current || JSON.stringify(old.value) === JSON.stringify(row.value))
        return []
      return [{ key: row.key, label: row.label, from: old.value, to: row.value }]
    })
    const view = read(actor)
    expect(view.knownStatus).toEqual(known)
    expect(view.statusChanges).toEqual(differences.length ? differences : undefined)
    return view
  }
  await WorldStore.withEventReadCache(async () => {
    compare(mia)
    compare(bob)
    await append([
      act(mia),
      status('bell', true, [mia]),
      status('day', 2),
      move(mia, away),
      status('sealed', 7, [bob]),
      act(mia),
      move(mia),
      status('bell', false, [mia]),
      status('day', 3),
      act(bob),
      status('sealed', 8, [bob]),
    ])
    const view = compare(mia)
    expect(view.statusChanges).toEqual([day(2, 3)])
    expect(view.knownStatus).not.toContainEqual(expect.objectContaining({ key: 'sealed' }))
    expect(compare(bob).statusChanges).toEqual([{ key: 'sealed', label: '底价', from: 7, to: 8 }])
  })
})
