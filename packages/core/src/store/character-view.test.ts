import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandId, type WorldAddress, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import * as contracts from '@perspectra/sdk/contracts'
import { ProjectionRebuilder } from './projection.ts'
import { CharacterViewBuilder } from './character-view.ts'
import { WorldStore } from './world-store.ts'

const directories: string[] = []

function database(name: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'hcw-character-view-'))
  directories.push(directory)
  return join(directory, name)
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function address(branch = 'main'): WorldAddress {
  return {
    tenantId: brandId('tenant:view', 'TenantId'),
    worldId: brandId('world:view', 'WorldId'),
    branchId: brandId(`branch:${branch}`, 'BranchId'),
  }
}

async function commit(
  store: WorldStore,
  worldAddress: WorldAddress,
  suffix: string,
  events: readonly WorldEventDraft[],
) {
  const head = store.head(worldAddress)
  return store.commitRound({
    address: worldAddress,
    transactionId: brandId(`transaction:${suffix}`, 'TransactionId'),
    roundId: brandId(`round:${suffix}`, 'InteractionRoundId'),
    expectedHeadSeq: head.headSeq,
    expectedTick: head.tick,
    nextTick: head.tick + 1,
    events,
    outbox: [],
    correlationId: suffix,
  })
}

describe('CharacterViewBuilder', () => {
  it('skips only the disposable bundle on exact scoped reads, not on replay or supplied drafts', async () => {
    const file = database('projection-prefix.sqlite')
    const target = address('fast'),
      child = address('sibling')
    const a = brandId('character:a', 'CharacterId'),
      b = brandId('character:b', 'CharacterId')
    const note = (content: string): WorldEventDraft => ({
      eventType: 'observation.upsert',
      eventVersion: 1,
      data: { id: 'note:b', value: { observerId: b, content } },
    })
    const store = new WorldStore(file)
    try {
      store.createBranch(target)
      await commit(store, target, 'create', [
        ...[a, b].map(characterId => ({ eventType: 'character.created', eventVersion: 1, data: { characterId } })),
        note('old'),
      ])
      const cut = store.head(target).headSeq
      store.forkBranch(target, child, cut)
      await commit(store, target, 'left', [note('left')])
      await commit(store, child, 'right', [note('right')])
      const head = store.head(target).headSeq
      expect(store.head(child).headSeq).toBe(head)
      const builder = new CharacterViewBuilder(store)
      const old = builder.rebuildAt(target, b, cut)
      const left = builder.rebuildAt(target, b, head)
      const right = builder.rebuildAt(child, b, head)
      const other = builder.rebuildAt(target, a, head)
      const projection = new ProjectionRebuilder(store)
      const audit = projection.rebuildAt(target, head)
      const hash = vi.spyOn(contracts, 'hashWorldJson')
      const count = (kind: string) => hash.mock.calls.filter(([key]) => key === kind).length
      const { bundleHash: _digest, ...fields } = left
      expect(builder.readFieldsAt(target, b, head)).toStrictEqual(fields)
      expect(count('world-character-view')).toBe(0)
      const global = 'world-projection-bundle'
      try {
        await WorldStore.withEventReadCache(async () => {
          const rows = store.readEvents(target)
          expect(builder.rebuildFromEvents(target, b, cut, rows)).toStrictEqual(old)
          const view = builder.rebuildFromEvents(target, b, head, rows)
          expect(view).toStrictEqual(left)
          Object.assign(view.observations[0]!.value as WorldJsonObject, { content: 'mutated' })
          expect(builder.rebuildAt(target, b, head)).toStrictEqual(left)
          expect(builder.rebuildAt(child, b, head)).toStrictEqual(right)
          expect(builder.rebuildAt(target, a, head)).toStrictEqual(other)
          expect(other.observations).toEqual([])
          expect(count(global)).toBe(0)
          expect(count('world-character-view')).toBe(5)
          expect(projection.rebuildAt(target, head)).toStrictEqual(audit)
          expect(count(global)).toBe(1)

          const staged = rows.map(event =>
            event.seq === head ? Object.freeze({ ...event, data: note('staged').data }) : event,
          )
          expect(JSON.stringify(builder.rebuildFromEvents(target, b, head, staged))).toContain('staged')
          expect(count(global)).toBe(2)
          const invalid = rows.map(event =>
            event.seq === head ? Object.freeze({ ...event, data: note('\ud800').data }) : event,
          )
          // The invalid row is invisible to A, so the final character hash alone would miss it.
          expect(() => builder.rebuildFromEvents(target, a, head, invalid)).toThrow('unpaired')
          expect(count(global)).toBe(3)

          // Same cutoff on a sibling is not provenance for this branch.
          expect(builder.rebuildFromEvents(child, b, head, rows).observations).toStrictEqual(left.observations)
          expect(count(global)).toBe(4)
          const heartbeat = vi.fn()
          expect(builder.rebuildFromEvents(target, b, cut, rows, heartbeat)).toStrictEqual(old)
          // Fenced reads still pulse at each replay stage and propagate loss of ownership.
          expect(heartbeat).toHaveBeenCalledTimes(5)
          expect(count(global)).toBe(4)
          const lost = vi
            .fn()
            .mockImplementationOnce(() => {})
            .mockImplementationOnce(() => {
              throw new Error('lease lost during replay')
            })
          expect(() => builder.rebuildFromEvents(target, b, cut, rows, lost)).toThrow('lease lost during replay')
          expect(lost).toHaveBeenCalledTimes(2)
        })
      } finally {
        hash.mockRestore()
      }
    } finally {
      store.close()
    }
    const reopened = new WorldStore(file)
    try {
      await WorldStore.withEventReadCache(async () => {
        const builder = new CharacterViewBuilder(reopened)
        for (const [branch, content] of [
          [target, 'left'],
          [child, 'right'],
        ] as const) {
          const view = builder.rebuildAt(branch, b, reopened.head(branch).headSeq)
          expect(view.observations[0]!.value).toEqual({ observerId: b, content })
        }
      })
    } finally {
      reopened.close()
    }
  })

  it('reuses immutable scoped prefixes across builders without sharing mutable or private views', async () => {
    const store = new WorldStore(database('scoped-view.sqlite')),
      target = address('scoped-view'),
      character = brandId('character:a', 'CharacterId'),
      other = brandId('character:b', 'CharacterId')
    try {
      store.createBranch(target)
      await commit(store, target, 'scoped-view', [
        ...[character, other].map(characterId => ({
          eventType: 'character.created',
          eventVersion: 1,
          data: { characterId, locationId: 'location:home' },
        })),
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'observation:private', value: { observerId: character, content: 'PRIVATE' } },
        },
      ])
      const head = store.head(target).headSeq,
        expected = new CharacterViewBuilder(store).rebuildAt(target, character, head)
      await WorldStore.withEventReadCache(async () => {
        const supplied = { ...target }
        const first = new CharacterViewBuilder(store).rebuildAt(supplied, character, head)
        supplied.branchId = brandId('branch:changed-after-read', 'BranchId')
        Object.assign(first.observations[0]!.value as WorldJsonObject, { content: 'caller mutation' })
        expect(new CharacterViewBuilder(store).rebuildAt(target, character, head)).toEqual(expected)
        const additional = { ...target, tag: 'different input' }
        expect(new CharacterViewBuilder(store).rebuildAt(additional, character, head).address).toEqual(additional)
        expect(() => new CharacterViewBuilder(store).rebuildAt({ ...target, tag: -0 }, character, head)).toThrow(
          'negative zero',
        )
        expect(
          new CharacterViewBuilder(store).rebuildFromEvents(target, character, head, store.readEvents(target)),
        ).toEqual(expected)
        expect(new CharacterViewBuilder(store).rebuildAt(target, other, head).observations).toEqual([])
      })
    } finally {
      store.close()
    }
  })

  it('reads one prefix for self-state and projections, applies removals, and returns independent views', async () => {
    const store = new WorldStore(database('single-prefix.sqlite'))
    try {
      const target = address('single-prefix'),
        character = brandId('character:a', 'CharacterId')
      const other = brandId('character:b', 'CharacterId')
      store.createBranch(target)
      await commit(store, target, 'single-prefix-created', [
        {
          eventType: 'character.created',
          eventVersion: 1,
          data: { characterId: character, locationId: 'location:home' },
        },
        {
          eventType: 'scene.upsert',
          eventVersion: 1,
          data: { sceneId: 'scene:shared', value: { participantIds: [character, other] } },
        },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'observation:old', value: { observerId: character, content: 'removed' } },
        },
        {
          eventType: 'claim.upsert',
          eventVersion: 1,
          data: { id: 'claim:old', value: { characterId: character, proposition: 'removed' } },
        },
        {
          eventType: 'goal.upsert',
          eventVersion: 1,
          data: { id: 'goal:old', value: { characterId: character, goal: 'removed' } },
        },
        {
          eventType: 'visibility.upsert',
          eventVersion: 1,
          data: { id: 'visibility:old', value: { observerId: character, sceneId: 'scene:shared', visible: false } },
        },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'observation:other', value: { observerId: other, content: 'OTHER_PRIVATE' } },
        },
      ])
      const oldSeq = store.head(target).headSeq
      await commit(store, target, 'single-prefix-removed', [
        { eventType: 'observation.remove', eventVersion: 1, data: { id: 'observation:old' } },
        { eventType: 'claim.remove', eventVersion: 1, data: { id: 'claim:old' } },
        { eventType: 'goal.remove', eventVersion: 1, data: { id: 'goal:old' } },
        { eventType: 'visibility.remove', eventVersion: 1, data: { id: 'visibility:old' } },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'observation:new', value: { observerId: character, content: 'new' } },
        },
      ])
      const head = store.head(target).headSeq,
        builder = new CharacterViewBuilder(store)
      const reads = vi.spyOn(store, 'readEventsRange')
      const view = builder.rebuildAt(target, character, head)
      expect(reads).toHaveBeenCalledTimes(1)
      expect(view.locationId).toBe('location:home')
      expect(view.observations.map(record => record.id)).toEqual(['observation:new'])
      expect(view.claims).toEqual([])
      expect(view.goals).toEqual([])
      expect(view.visibility).toEqual([])
      expect(view.scenes.map(scene => scene.sceneId)).toEqual(['scene:shared'])
      expect(JSON.stringify(view)).not.toContain('OTHER_PRIVATE')
      const hash = view.bundleHash
      Object.assign(view.observations[0]!.value as WorldJsonObject, { content: 'caller mutation' })
      expect(builder.rebuildAt(target, character, head).bundleHash).toBe(hash)
      const old = builder.rebuildAt(target, character, oldSeq)
      expect(old.observations.map(record => record.id)).toEqual(['observation:old'])
      expect(old.claims.map(record => record.id)).toEqual(['claim:old'])
      expect(old.goals.map(record => record.id)).toEqual(['goal:old'])
      expect(old.scenes).toEqual([])
      const history = store.readEvents(target)
      reads.mockClear()
      const reused = builder.rebuildFromEvents(target, character, head, history)
      expect(reused.bundleHash).toBe(hash)
      expect(builder.rebuildFromEvents(target, character, oldSeq, history)).toEqual(old)
      expect(JSON.stringify(reused)).not.toContain('OTHER_PRIVATE')
      Object.assign(reused.observations[0]!.value as WorldJsonObject, { content: 'reused view mutation' })
      expect(builder.rebuildFromEvents(target, character, head, history).bundleHash).toBe(hash)
      expect(reads).not.toHaveBeenCalled()
      expect(() => builder.rebuildFromEvents(target, character, head + 1, history)).toThrow('branch head')
    } finally {
      store.close()
    }
  })

  it('does not treat projection removal metadata as character creation evidence', async () => {
    const store = new WorldStore(database('remove-only.sqlite'))
    try {
      const target = address('remove-only'),
        character = brandId('character:absent', 'CharacterId')
      store.createBranch(target)
      await commit(store, target, 'remove-only', [
        { eventType: 'claim.remove', eventVersion: 1, data: { id: 'claim:absent', value: { characterId: character } } },
      ])
      expect(() => new CharacterViewBuilder(store).rebuildAt(target, character, 1)).toThrow('no creation event')
    } finally {
      store.close()
    }
  })

  it('combines only one character owner scope and excludes parent future canaries', async () => {
    const store = new WorldStore(database('views.sqlite'))
    const parent = address('parent')
    const child = address('child')
    const characterA = brandId('character:a', 'CharacterId')
    const characterB = brandId('character:b', 'CharacterId')
    store.createBranch(parent)
    await commit(store, parent, 'base', [
      { eventType: 'character.upsert', eventVersion: 1, data: { characterId: characterA, locationId: 'location:a' } },
      { eventType: 'character.upsert', eventVersion: 1, data: { characterId: characterB, locationId: 'location:b' } },
      {
        eventType: 'scene.upsert',
        eventVersion: 1,
        data: { sceneId: 'scene:shared', value: { participantIds: [characterA, characterB] } },
      },
      {
        eventType: 'scene.upsert',
        eventVersion: 1,
        data: { sceneId: 'scene:a', value: { participantIds: [characterA] } },
      },
      {
        eventType: 'scene.upsert',
        eventVersion: 1,
        data: { sceneId: 'scene:none', value: { participantIds: 'invalid' } },
      },
      { eventType: 'scene.upsert', eventVersion: 1, data: { sceneId: 'scene:array', value: [] } },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: { id: 'observation:a', value: { observerId: characterA, content: 'A_ONLY' } },
      },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: { id: 'observation:b', value: { observerId: characterB, content: 'B_ONLY' } },
      },
      {
        eventType: 'claim.upsert',
        eventVersion: 1,
        data: { id: 'claim:a', value: { characterId: characterA, proposition: 'A_CLAIM' } },
      },
      {
        eventType: 'claim.upsert',
        eventVersion: 1,
        data: { id: 'claim:b', value: { characterId: characterB, proposition: 'B_CLAIM' } },
      },
      {
        eventType: 'goal.upsert',
        eventVersion: 1,
        data: { id: 'goal:a', value: { characterId: characterA, goal: 'A_GOAL' } },
      },
      {
        eventType: 'goal.upsert',
        eventVersion: 1,
        data: { id: 'goal:b', value: { characterId: characterB, goal: 'B_GOAL' } },
      },
      {
        eventType: 'visibility.upsert',
        eventVersion: 1,
        data: { id: 'visibility:a:shared', value: { observerId: characterA, sceneId: 'scene:shared', visible: true } },
      },
      {
        eventType: 'visibility.upsert',
        eventVersion: 1,
        data: { id: 'visibility:b:shared', value: { observerId: characterB, sceneId: 'scene:shared', visible: false } },
      },
      {
        eventType: 'character.speak',
        eventVersion: 1,
        data: { characterId: characterA, text: 'hello', narration: 'A_EXPRESSION' },
      },
      {
        eventType: 'action.rejected',
        eventVersion: 1,
        data: { characterId: characterA, actionType: 'move', reason: 'HIDDEN_REASON' },
      },
      { eventType: 'character.moved', eventVersion: 1, data: { characterId: characterA, toLocationId: 'location:b' } },
    ])
    const forkSeq = store.head(parent).headSeq
    store.forkBranch(parent, child, forkSeq)
    await commit(store, parent, 'future', [
      {
        eventType: 'character.lifecycle-changed',
        eventVersion: 1,
        data: { characterId: characterA, lifecycleState: 'dead' },
      },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: { id: 'observation:future', value: { observerId: characterA, content: 'FUTURE_CANARY' } },
      },
      {
        eventType: 'claim.upsert',
        eventVersion: 1,
        data: { id: 'claim:future', value: { characterId: characterB, proposition: 'B_FUTURE' } },
      },
      { eventType: 'scene.remove', eventVersion: 1, data: { sceneId: 'scene:a' } },
    ])

    const builder = new CharacterViewBuilder(store)
    const fullHistoryRead = vi.spyOn(store, 'readEvents').mockImplementation(() => {
      throw new Error('CharacterView must use typed Event range reads')
    })
    const viewA = builder.rebuildAt(child, characterA, forkSeq)
    expect(viewA.lifecycleState).toBe('active')
    expect(viewA.locationId).toBe('location:b')
    expect(viewA.scenes.map(scene => scene.sceneId)).toEqual(['scene:a', 'scene:shared'])
    expect(viewA.observations.map(record => record.id)).toEqual(['observation:a'])
    expect(viewA.claims.map(record => record.id)).toEqual(['claim:a'])
    expect(viewA.goals.map(record => record.id)).toEqual(['goal:a'])
    expect(viewA.visibility.map(record => record.id)).toEqual(['visibility:a:shared'])
    expect(viewA.selfObservations.map(value => value.content)).toEqual([
      { actionType: 'speak', text: 'hello', narration: 'A_EXPRESSION' },
      { actionType: 'move', status: 'rejected' },
      { actionType: 'move', locationId: 'location:b' },
    ])
    const serializedA = JSON.stringify(viewA)
    expect(serializedA).not.toContain('B_ONLY')
    expect(serializedA).not.toContain('B_CLAIM')
    expect(serializedA).not.toContain('HIDDEN_REASON')
    expect(serializedA).not.toContain('FUTURE_CANARY')

    const viewB = builder.rebuildAt(child, characterB, forkSeq)
    expect(viewB.scenes).toEqual([])
    expect(viewB.observations.map(record => record.id)).toEqual(['observation:b'])
    expect(viewB.claims.map(record => record.id)).toEqual(['claim:b'])
    expect(viewB.goals.map(record => record.id)).toEqual(['goal:b'])
    expect(viewB.bundleHash).not.toBe(viewA.bundleHash)

    const parentNow = builder.rebuildAt(parent, characterA, store.head(parent).headSeq)
    expect(parentNow.lifecycleState).toBe('dead')
    expect(JSON.stringify(parentNow)).toContain('FUTURE_CANARY')
    expect(parentNow.scenes.map(scene => scene.sceneId)).toEqual(['scene:shared'])
    expect(fullHistoryRead).not.toHaveBeenCalled()
    fullHistoryRead.mockRestore()
    await WorldStore.withEventReadCache(async () => {
      expect(builder.rebuildAt(child, characterA, forkSeq)).toStrictEqual(viewA)
      expect(builder.rebuildFromEvents(child, characterB, forkSeq, store.readEvents(child))).toStrictEqual(viewB)
      expect(builder.rebuildAt(parent, characterA, store.head(parent).headSeq)).toStrictEqual(parentNow)
    })
    expect(() => builder.rebuildAt(parent, characterA, -1)).toThrow(RangeError)
    expect(() => builder.rebuildAt(parent, characterA, store.head(parent).headSeq + 1)).toThrow(
      'later than the branch head',
    )
    store.close()
  })

  it('replays every lifecycle state and retains the character after death, revival, and departure', async () => {
    const store = new WorldStore(database('lifecycle.sqlite'))
    const target = address('lifecycle')
    const character = brandId('character:lifecycle', 'CharacterId')
    store.createBranch(target)
    await commit(store, target, 'lifecycle', [
      {
        eventType: 'character.created',
        eventVersion: 1,
        data: { characterId: character, locationId: 'location:home', lifecycleState: 'active' },
      },
      {
        eventType: 'character.lifecycle-changed',
        eventVersion: 1,
        data: { characterId: character, lifecycleState: 'incapacitated' },
      },
      {
        eventType: 'character.lifecycle-changed',
        eventVersion: 1,
        data: { characterId: character, lifecycleState: 'dead' },
      },
      {
        eventType: 'character.lifecycle-changed',
        eventVersion: 1,
        data: { characterId: character, lifecycleState: 'active', transition: 'revived' },
      },
      {
        eventType: 'character.lifecycle-changed',
        eventVersion: 1,
        data: { characterId: character, lifecycleState: 'departed' },
      },
    ])
    const builder = new CharacterViewBuilder(store)
    expect([1, 2, 3, 4, 5].map(seq => builder.rebuildAt(target, character, seq).lifecycleState)).toEqual([
      'active',
      'incapacitated',
      'dead',
      'active',
      'departed',
    ])
    expect(builder.rebuildAt(target, character, 5).locationId).toBe('location:home')
    store.close()
  })

  it('fails closed for malformed Scene events and ignores incomplete self-state events', async () => {
    const character = brandId('character:test', 'CharacterId')
    for (const [suffix, event] of [
      ['missing-id', { eventType: 'scene.upsert', eventVersion: 1, data: { value: {} } }],
      ['missing-value', { eventType: 'scene.upsert', eventVersion: 1, data: { sceneId: 'scene:test' } }],
    ] as const) {
      const store = new WorldStore(database(`${suffix}.sqlite`))
      const worldAddress = address(suffix)
      store.createBranch(worldAddress)
      await commit(store, worldAddress, suffix, [event])
      expect(() => new CharacterViewBuilder(store).rebuildAt(worldAddress, character, 1)).toThrow()
      store.close()
    }

    const store = new WorldStore(database('incomplete-self.sqlite'))
    const worldAddress = address('incomplete-self')
    store.createBranch(worldAddress)
    await commit(store, worldAddress, 'incomplete-self', [
      { eventType: 'ignored', eventVersion: 1, data: null },
      { eventType: 'character.upsert', eventVersion: 1, data: { characterId: character, locationId: 1 } },
      { eventType: 'character.moved', eventVersion: 1, data: { characterId: character, toLocationId: 1 } },
      { eventType: 'character.speak', eventVersion: 1, data: { characterId: character, text: 1 } },
      { eventType: 'action.rejected', eventVersion: 1, data: { characterId: character, actionType: 1 } },
      { eventType: 'scene.remove', eventVersion: 1, data: { sceneId: 'scene:absent' } },
    ])
    const view = new CharacterViewBuilder(store).rebuildAt(worldAddress, character, store.head(worldAddress).headSeq)
    expect(view.locationId).toBeNull()
    expect(view.selfObservations).toEqual([])
    const missing = address('missing-character')
    store.createBranch(missing)
    await commit(store, missing, 'missing-character', [{ eventType: 'ignored', eventVersion: 1, data: null }])
    expect(() => new CharacterViewBuilder(store).rebuildAt(missing, character, 1)).toThrow('no creation event')
    store.close()
  })
})

it('matches full replay after reassignment, removal, fork and reopen without retaining former owners', async () => {
  const file = database('actor-fold.sqlite')
  const parent = address(),
    child = address('child')
  const a = brandId('character:a', 'CharacterId'),
    b = brandId('character:b', 'CharacterId')
  const note = (actor: string, id: string): WorldEventDraft => ({
    eventType: 'observation.upsert',
    eventVersion: 1,
    data: { id, value: { observerId: actor, content: actor } },
  })
  const verify = async (db: WorldStore, branch: WorldAddress) => {
    const builder = new CharacterViewBuilder(db)
    const seq = db.head(branch).headSeq
    const oracle = [a, b].map(actor => builder.rebuildAt(branch, actor, seq))
    await WorldStore.withEventReadCache(async () => {
      for (const [i, actor] of [a, b].entries()) {
        const { bundleHash, ...fields } = oracle[i]!
        const actual = builder.readFieldsAt(branch, actor, seq)
        expect(actual).toStrictEqual(fields)
        expect(contracts.hashWorldJson('world-character-view', actual)).toEqual(bundleHash)
      }
    })
  }
  const db = new WorldStore(file)
  try {
    db.createBranch(parent)
    await commit(db, parent, 'start', [
      ...[a, b].map(characterId => ({ eventType: 'character.created', eventVersion: 1, data: { characterId } })),
      note(a, 'z'),
      note(a, 'a'),
    ])
    await verify(db, parent)
    db.forkBranch(parent, child, 4)
    await commit(db, parent, 'transfer', [note(b, 'a'), note(a, 'z')])
    await verify(db, parent)
    await commit(db, parent, 'remove', [{ eventType: 'observation.remove', eventVersion: 1, data: { id: 'a' } }])
    await verify(db, parent)
    await verify(db, child)
  } finally {
    db.close()
  }
  const reopened = new WorldStore(file)
  try {
    await verify(reopened, parent)
    await verify(reopened, child)
  } finally {
    reopened.close()
  }
})
