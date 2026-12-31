import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  brandId,
  hashWorldJson,
  worldAddressKey,
  type CharacterId,
  type WorldAddress,
  type WorldEventDraft,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import { WorldStore } from '@perspectra/core/store'
import { CharacterViewBuilder } from '../store/character-view.ts'
import { AuthorizedSourceStore } from './authorized-sources.ts'
import { MEMORY_MIGRATIONS, MEMORY_APPLICATION_ID } from './memory-schema.ts'
import { openMigratedDatabase } from '@perspectra/core/store'

const directories: string[] = []
let lastMemoryPath = ''

/** The captured rows mentioning `text`, as the columns a memory implementation can rely on. */
function entries(characterId: CharacterId, text: string, asOfWorldSeq = 8, scope = address()) {
  const db = new DatabaseSync(lastMemoryPath, { readOnly: true })
  try {
    const rows = db
      .prepare(
        'SELECT memory_kind, epistemic_kind, text_value, metadata_json FROM cognitive_memory_v2_sources WHERE namespace_key = ? AND source_seq <= ? ORDER BY source_seq, source_id',
      )
      .all(`${worldAddressKey(scope)}\u001f${characterId}`, asOfWorldSeq) as {
      memory_kind: string
      epistemic_kind: string
      text_value: string
      metadata_json: string
    }[]
    return rows
      .filter(row => text.trim() !== '' && row.text_value.includes(text))
      .map(row => ({
        memoryKind: row.memory_kind,
        epistemicKind: row.epistemic_kind,
        text: row.text_value,
        metadata: JSON.parse(row.metadata_json),
      }))
  } finally {
    db.close()
  }
}

function paths(): { readonly world: string; readonly memory: string } {
  const directory = mkdtempSync(join(tmpdir(), 'hcw-memory-v2-'))
  directories.push(directory)
  lastMemoryPath = join(directory, 'memory.sqlite')
  return { world: join(directory, 'world.sqlite'), memory: lastMemoryPath }
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function address(branch = 'main'): WorldAddress {
  return {
    tenantId: brandId('tenant:memory-v2', 'TenantId'),
    worldId: brandId('world:memory-v2', 'WorldId'),
    branchId: brandId(`branch:${branch}`, 'BranchId'),
  }
}

const alice = brandId('character:alice', 'CharacterId')
const bob = brandId('character:bob', 'CharacterId')
const charlie = brandId('character:charlie', 'CharacterId')

function authorSource(id: string): WorldJsonObject {
  return { sourceKind: 'worldpack-test/v2', sourceId: id, sourceHash: hashWorldJson('memory-v2-author-source', id) }
}

function claimValue(): WorldJsonObject {
  return {
    proposition: { text: 'The north road is blocked' },
    stance: 'believed',
    confidencePermille: 700,
    saliencePermille: 600,
    awareness: 'conscious',
    status: 'active',
    basisRefs: [],
    source: authorSource('claim:road'),
  }
}

function goalValue(): WorldJsonObject {
  return {
    objective: { kind: 'narrative', value: 'Reach the station' },
    priorityPermille: 700,
    awareness: 'conscious',
    status: 'active',
    parentGoalKey: null,
    targetKeys: ['location:station'],
    blockerKeys: [],
    basisRefs: [],
    source: authorSource('goal:station'),
  }
}

async function commit(
  store: WorldStore,
  suffix: string,
  events: readonly WorldEventDraft[],
  target = address(),
): Promise<void> {
  const head = store.head(target)
  await store.commitRound({
    address: target,
    transactionId: brandId(`transaction:memory-v2:${suffix}`, 'TransactionId'),
    roundId: brandId(`round:memory-v2:${suffix}`, 'InteractionRoundId'),
    expectedHeadSeq: head.headSeq,
    expectedTick: head.tick,
    nextTick: head.tick + 1,
    events,
    outbox: [],
    correlationId: `memory-v2:${suffix}`,
  })
}

async function fixture() {
  const path = paths()
  const world = new WorldStore(path.world)
  world.createBranch(address())
  await commit(world, 'genesis', [
    { eventType: 'character.created', eventVersion: 1, data: { characterId: alice, locationId: 'location:road' } },
    { eventType: 'character.created', eventVersion: 1, data: { characterId: bob, locationId: 'location:road' } },
    { eventType: 'character.created', eventVersion: 1, data: { characterId: charlie, locationId: 'location:road' } },
    {
      eventType: 'observation.upsert',
      eventVersion: 1,
      data: {
        id: 'observation:rain',
        value: { observerId: alice, content: 'cold rain at the station', epistemicKind: 'direct_observation' },
      },
    },
    {
      eventType: 'observation.upsert',
      eventVersion: 1,
      data: {
        id: 'observation:speech',
        value: {
          observerId: alice,
          content: {
            actionType: 'speak',
            actorId: bob,
            speech: { characterId: bob, text: 'the bridge is closed' },
          },
        },
      },
    },
    {
      eventType: 'observation.upsert',
      eventVersion: 1,
      data: {
        id: 'observation:bob',
        value: { observerId: bob, content: { actionType: 'take', entityId: 'entity:ticket' } },
      },
    },
    {
      eventType: 'subjective-claim.upsert',
      eventVersion: 1,
      data: { id: 'claim:road', characterId: alice, value: claimValue() },
    },
    {
      eventType: 'character-goal.upsert',
      eventVersion: 1,
      data: { id: 'goal:station', characterId: alice, value: goalValue() },
    },
  ])
  return { path, world, memory: new AuthorizedSourceStore(path.memory, world) }
}

describe('Cognitive Memory v2', () => {
  const remove = (id: string): WorldEventDraft => ({
    eventType: 'observation.remove',
    eventVersion: 1,
    data: { id: 'observation:' + id },
  })

  it('matches clean replay for a historical first read on a longer replacement chain', async () => {
    const live = await fixture()
    const replay = await fixture()
    const at = address()
    const snapshot = ({ world, memory }: typeof live, seq: number) => {
      const events = world.readEventPrefix(at, seq)
      const revoked = [...world.revokedSources(at, seq)]
      const view = new CharacterViewBuilder(world).rebuildAt(at, alice, seq)
      memory.synchronize(at, alice, seq, 'capture')
      return { events, revoked, view, sources: memory.sources(at, alice, seq) }
    }
    try {
      await commit(live.world, 'old', [remove('rain')])
      const old = await WorldStore.withEventReadCache(async () => snapshot(live, 9))
      expect(old.revoked).toEqual([4])
      const db = new DatabaseSync(live.path.world)
      try {
        db.exec(`BEGIN IMMEDIATE;
          DELETE FROM events WHERE seq > 8;
          DELETE FROM round_commits WHERE head_seq > 8;
          UPDATE heads SET head_seq = 8, tick = 1, event_hash = (SELECT event_hash FROM events WHERE seq = 8);
          COMMIT`)
      } finally {
        db.close()
      }
      for (const { world } of [live, replay]) {
        await commit(world, 'new', [remove('speech'), remove('bob'), remove('missing')])
        expect(world.verifyBranchIntegrity(at).headSeq).toBe(11)
      }
      for (const seq of [9, 10, 11]) {
        const expected = snapshot(replay, seq)
        const actual = await WorldStore.withEventReadCache(async () => snapshot(live, seq))
        expect(actual).toEqual(expected)
        expect(actual.sources.map(row => row.sourceSeq)).toContain(4)
        expect(actual.sources.map(row => row.sourceSeq)).not.toContain(5)
      }
    } finally {
      for (const { memory, world } of [live, replay]) {
        memory.close()
        world.close()
      }
    }
  })

  it('never publishes transaction-local withdrawals or rows after rollback and a longer commit', async () => {
    const { path, world, memory } = await fixture()
    const at = address()
    const committed = world.revokedSources(at)
    const writer = new WorldStore(path.world, {
      hit(point) {
        if (point === 'store.after-event-insert') {
          expect(writer.head(at).headSeq).toBe(8)
          expect(writer.revokedSources(at)).not.toBe(committed)
        }
        if (point !== 'store.before-commit') return
        expect(writer.readEventPrefix(at)).toHaveLength(9)
        expect([...writer.revokedSources(at)]).toEqual([4])
        expect(world.head(at).headSeq).toBe(8)
        throw new Error('rollback')
      },
    })
    try {
      await WorldStore.withEventReadCache(async () => {
        expect([...world.revokedSources(at)]).toEqual([])
        await expect(commit(writer, 'uncommitted', [remove('rain')])).rejects.toThrow('rollback')
        expect(world.revokedSources(at)).toBe(committed)
        await commit(world, 'committed', [remove('speech'), remove('bob')])
        expect([...writer.revokedSources(at)]).toEqual([5, 6])
        expect(writer.readEventPrefix(at)[8]?.data).toEqual(remove('speech').data)
      })
      expect([...world.revokedSources(at)]).toEqual([5, 6])
      memory.synchronize(at, alice, 10, 'after rollback')
      expect(memory.sources(at, alice, 10).map(row => row.sourceSeq)).toEqual([4, 7, 8])
    } finally {
      writer.close()
      memory.close()
      world.close()
    }
  })

  it('keeps silent narration as attributed communication and only in the recipient memory', async () => {
    const path = paths()
    const world = new WorldStore(path.world)
    world.createBranch(address())
    await commit(world, 'narration', [
      { eventType: 'character.created', eventVersion: 1, data: { characterId: alice, locationId: 'location:road' } },
      { eventType: 'character.created', eventVersion: 1, data: { characterId: bob, locationId: 'location:road' } },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'observation:narration',
          value: {
            observerId: alice,
            content: {
              actionType: 'speak',
              actorId: bob,
              speech: { characterId: bob, text: '', narration: '铜钥匙已经在我口袋里。' },
            },
          },
        },
      },
    ])
    const memory = new AuthorizedSourceStore(path.memory, world)
    try {
      memory.catchUp(address(), alice, 3, 'narration:alice')
      const memories = entries(alice, '铜钥匙已经在我口袋里', 3)
      expect(memories).toMatchObject([
        {
          memoryKind: 'communication',
          epistemicKind: 'reported_speech',
          text: 'character:bob published narration (not an adjudicated outcome): 铜钥匙已经在我口袋里。',
          metadata: { speakerId: bob, narration: '铜钥匙已经在我口袋里。' },
        },
      ])
      memory.catchUp(address(), bob, 3, 'narration:bob')
      expect(entries(bob, '铜钥匙已经在我口袋里', 3)).toEqual([])
      expect(world.readEvents(address()).some(event => event.eventType === 'entity.transferred')).toBe(false)
    } finally {
      memory.close()
      world.close()
    }
  })

  it('captures only committed, observer-scoped manifestation content without promoting private affect', async () => {
    const path = paths()
    const world = new WorldStore(path.world)
    world.createBranch(address())
    await commit(world, 'manifestation-observations', [
      { eventType: 'character.created', eventVersion: 1, data: { characterId: alice, locationId: 'location:road' } },
      { eventType: 'character.created', eventVersion: 1, data: { characterId: bob, locationId: 'location:road' } },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'observation:alice:manifested-speech',
          value: {
            observerId: alice,
            content: {
              actionType: 'speak',
              actorId: bob,
              speech: { characterId: bob, text: '我没事。' },
              manifestation: {
                characterId: bob,
                description: 'Bob 避开视线，声音发颤。',
                cues: [
                  { cueId: 'cue:gaze', channel: 'gaze', description: '避开视线', persistence: 'event_only' },
                  { cueId: 'cue:voice', channel: 'voice', description: '声音发颤', persistence: 'event_only' },
                ],
              },
            },
          },
        },
      },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'observation:alice:manifested-only',
          value: {
            observerId: alice,
            content: {
              actionType: 'move',
              actorId: bob,
              manifestation: {
                characterId: bob,
                description: null,
                cues: [
                  { cueId: 'cue:posture', channel: 'posture', description: '抱起双臂', persistence: 'event_only' },
                ],
              },
            },
          },
        },
      },
    ])
    const memory = new AuthorizedSourceStore(path.memory, world)
    memory.catchUp(address(), alice, 4, 'catchup:manifestation:alice')
    expect(entries(alice, '声音发颤', 4)).toMatchObject([
      {
        memoryKind: 'communication',
        epistemicKind: 'reported_speech',
        text: 'character:bob said: 我没事。; character:bob appeared: Bob 避开视线，声音发颤。',
        metadata: { manifestation: { characterId: bob } },
      },
    ])
    expect(entries(alice, '抱起双臂', 4)).toMatchObject([
      {
        memoryKind: 'episodic',
        epistemicKind: 'direct_observation',
        text: 'character:bob appeared: 抱起双臂',
      },
    ])
    memory.catchUp(address(), bob, 4, 'catchup:manifestation:bob')
    expect(entries(bob, '声音发颤', 4)).toEqual([])
    expect(JSON.stringify(entries(alice, '声音发颤', 4))).not.toContain('jealousy')
    memory.close()
    world.close()
  })

  it.each([
    ['missing-character', { description: 'visible', cues: [{ description: 'visible' }] }, 'requires characterId'],
    [
      'invalid-description',
      { characterId: bob, description: 1, cues: [{ description: 'visible' }] },
      'description must be string',
    ],
    ['missing-cues', { characterId: bob, description: 'visible', cues: [] }, 'requires accepted cues'],
    ['invalid-cue', { characterId: bob, description: null, cues: [{}] }, 'cue requires description'],
  ] as const)(
    'fails closed for malformed committed manifestation observations: %s',
    async (suffix, manifestation, message) => {
      const path = paths()
      const world = new WorldStore(path.world)
      world.createBranch(address())
      await commit(world, `malformed-manifestation:${suffix}`, [
        { eventType: 'character.created', eventVersion: 1, data: { characterId: alice, locationId: 'location:road' } },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: {
            id: `observation:alice:${suffix}`,
            value: { observerId: alice, content: { manifestation } },
          },
        },
      ])
      const memory = new AuthorizedSourceStore(path.memory, world)
      expect(() => memory.catchUp(address(), alice, 2, `catchup:${suffix}`)).toThrow(message)
      memory.close()
      world.close()
    },
  )

  it('captures the frozen subjective inference and self intention observation kinds', async () => {
    const path = paths()
    const world = new WorldStore(path.world)
    world.createBranch(address())
    await commit(world, 'subjective-observations', [
      { eventType: 'character.created', eventVersion: 1, data: { characterId: alice, locationId: 'location:road' } },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'observation:alice:inference',
          value: { observerId: alice, content: 'Bob may be hiding something', epistemicKind: 'subjective_inference' },
        },
      },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'observation:alice:intention',
          value: { observerId: alice, content: 'I will reach the station', epistemicKind: 'self_intention' },
        },
      },
    ])
    const memory = new AuthorizedSourceStore(path.memory, world)
    memory.catchUp(address(), alice, 3, 'catchup:subjective-observations')
    expect(entries(alice, 'Bob', 3)).toMatchObject([
      {
        memoryKind: 'episodic',
        epistemicKind: 'subjective_inference',
      },
    ])
    expect(entries(alice, 'station', 3)).toMatchObject([
      {
        memoryKind: 'episodic',
        epistemicKind: 'self_intention',
      },
    ])
    memory.close()
    world.close()
  })

  it('remembers an author stimulus as noticed or as a thought, never one for the other', async () => {
    const path = paths()
    const world = new WorldStore(path.world)
    world.createBranch(address())
    await commit(world, 'beat-stimuli', [
      { eventType: 'character.created', eventVersion: 1, data: { characterId: alice, locationId: 'location:road' } },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'beat:1:rent:stimulus:0',
          value: {
            observerId: alice,
            actionId: 'beat:1:rent',
            epistemicKind: 'direct_observation',
            content: { status: 'accepted', perceived: 'a rent notice under the door' },
          },
        },
      },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'beat:1:rent:stimulus:1',
          value: {
            observerId: alice,
            actionId: 'beat:1:rent',
            epistemicKind: 'subjective_inference',
            content: { status: 'accepted', innerThought: 'maybe the rent was mine to pay' },
          },
        },
      },
    ])
    const memory = new AuthorizedSourceStore(path.memory, world)
    memory.catchUp(address(), alice, 3, 'catchup:beat-stimuli')
    expect(entries(alice, 'under the door', 3)).toMatchObject([{ epistemicKind: 'direct_observation' }])
    expect(entries(alice, 'mine to pay', 3)).toMatchObject([{ epistemicKind: 'subjective_inference' }])
    memory.close()
    world.close()
  })

  it('captures four source kinds, keeps reported speech subjective, and persists stable receipts', async () => {
    const { world, memory } = await fixture()
    const fullHistoryRead = vi.spyOn(world, 'readEvents').mockImplementation(() => {
      throw new Error('Cognitive Memory must use typed Event range reads')
    })
    const first = memory.catchUp(address(), alice, 8)
    const replay = memory.catchUp(address(), alice, 8, 'catchup:alice:replay')
    expect(replay).toEqual(first)
    expect(first.watermark).toMatchObject({
      verifiedThroughSeq: 8,
      capturedThroughSeq: 8,
      memoryEpoch: 1,
    })
    expect(first.capturedMemoryIds).toHaveLength(4)
    expect(entries(alice, 'bridge')).toMatchObject([
      {
        memoryKind: 'communication',
        epistemicKind: 'reported_speech',
        text: 'character:bob said: the bridge is closed',
      },
    ])
    expect(entries(alice, 'north')[0]).toMatchObject({
      memoryKind: 'belief',
      epistemicKind: 'subjective_inference',
    })
    expect(entries(alice, 'station').some(value => value.memoryKind === 'intention')).toBe(true)
    expect(entries(alice, '   ')).toEqual([])
    memory.catchUp(address(), bob, 8, 'catchup:bob')
    expect(entries(bob, 'bridge')).toEqual([])
    expect(entries(bob, 'ticket')).toMatchObject([
      {
        memoryKind: 'episodic',
        epistemicKind: 'observed_action',
      },
    ])
    expect(fullHistoryRead).not.toHaveBeenCalled()
    memory.close()
    world.close()
  })

  it('synchronizes only the suffix without producing receipts, with identical explicit audit results', async () => {
    const { world, memory, path } = await fixture()
    const reference = new AuthorizedSourceStore(join(path.memory, '..', 'reference.sqlite'), world)
    const db = new DatabaseSync(path.memory)
    const ranges = vi.spyOn(world, 'readEventsRange')
    try {
      memory.synchronize(address(), alice, 4, 'first')
      memory.synchronize(address(), alice, 8, 'cognition')
      const expected = reference.catchUp(address(), alice, 8)
      expect(memory.sources(address(), alice, 8)).toEqual(reference.sources(address(), alice, 8))
      expect(memory.sources(address(), bob, 8)).toEqual([])
      expect(memory.watermark(address(), alice)).toMatchObject({ capturedThroughSeq: 8, verifiedThroughSeq: 0 })
      expect(db.prepare('SELECT count(*) AS n FROM cognitive_memory_v2_receipts').get()?.n).toBe(0)
      expect(memory.catchUp(address(), alice, 8)).toStrictEqual(expected)
      await commit(world, 'incremental', [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'private', value: { observerId: bob, content: 'private' } },
        },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'fresh', value: { observerId: alice, content: 'fresh' } },
        },
      ])
      ranges.mockClear()
      memory.synchronize(address(), alice, 10, 'next')
      expect(ranges.mock.calls.every(([, after]) => after === 8)).toBe(true)
      expect(ranges).toHaveBeenCalledWith(address(), 8, 10, ['observation.upsert'])
      ranges.mockClear()
      memory.synchronize(address(), alice, 10, 'retry')
      expect(ranges).not.toHaveBeenCalled()
      expect(memory.watermark(address(), alice)).toEqual({ ...expected.watermark, capturedThroughSeq: 10 })
      expect(db.prepare('SELECT count(*) AS n FROM cognitive_memory_v2_receipts').get()?.n).toBe(1)
      expect(memory.sources(address(), alice, 10).map(s => s.text)).not.toContain('private')
      expect(() => memory.catchUp(address(), alice, 8)).toThrow('cannot move backward')
      expect(memory.catchUp(address(), alice, 10)).toEqual(reference.catchUp(address(), alice, 10))
      memory.verifyIntegrity(address(), alice)
    } finally {
      ranges.mockRestore()
      db.close()
      reference.close()
      memory.close()
      world.close()
    }
  })

  it('rejects a malformed new source and an intervening namespace reset without advancing the watermark', async () => {
    const { world, memory } = await fixture()
    try {
      memory.synchronize(address(), alice, 5, 'first')
      expect(() => memory.synchronize(address(), alice, 8, 'reset', () => memory.reset(address(), alice))).toThrow(
        'watermark changed',
      )
      expect(memory.watermark(address(), alice)?.capturedThroughSeq).toBe(0)
      memory.synchronize(address(), alice, 8, 'rebuild')
      await commit(world, 'malformed-new', [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'good', value: { observerId: alice, content: 'pending' } },
        },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'bad', value: { observerId: alice, content: { speech: {} } } },
        },
      ])
      expect(() => memory.synchronize(address(), alice, 10, 'bad')).toThrow('requires characterId')
      expect(memory.watermark(address(), alice)?.capturedThroughSeq).toBe(8)
      expect(memory.sources(address(), alice, 10).map(s => s.text)).not.toContain('pending')
    } finally {
      memory.close()
      world.close()
    }
  })

  it('audits old metadata on demand and preserves rollback for explicit full receipts', async () => {
    const { world, memory, path } = await fixture()
    const db = new DatabaseSync(path.memory)
    try {
      const first = memory.catchUp(address(), alice, 8)
      db.exec(`
        CREATE TRIGGER no_reinsert BEFORE INSERT ON cognitive_memory_v2_sources
        WHEN EXISTS (SELECT 1 FROM cognitive_memory_v2_sources
          WHERE namespace_key=NEW.namespace_key AND source_id=NEW.source_id)
        BEGIN SELECT RAISE(ABORT, 'redundant insert'); END
      `)
      expect(memory.catchUp(address(), alice, 8)).toStrictEqual(first)
      const id = first.capturedMemoryIds[0]!
      const metadata = db
        .prepare('SELECT metadata_json FROM cognitive_memory_v2_sources WHERE memory_id=?')
        .get(id)!.metadata_json
      const write = db.prepare('UPDATE cognitive_memory_v2_sources SET metadata_json=? WHERE memory_id=?')
      write.run('{"n":1}', id)
      expect(() => memory.verifyIntegrity(address(), alice)).toThrow('divergent content')
      write.run('{"n":-0}', id)
      expect(() => memory.verifyIntegrity(address(), alice)).toThrow('negative zero')
      await commit(world, 'new-observation', [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'observation:new', value: { observerId: alice, content: 'new evidence' } },
        },
      ])
      expect(() => memory.catchUp(address(), alice, 9)).toThrow('negative zero')
      expect(memory.watermark(address(), alice)).toStrictEqual(first.watermark)
      expect(entries(alice, 'new evidence', 9)).toEqual([])
      memory.synchronize(address(), alice, 9, 'incremental')
      expect(memory.watermark(address(), alice)).toEqual({ ...first.watermark, capturedThroughSeq: 9 })
      expect(() => memory.verifyIntegrity(address(), alice)).toThrow('negative zero')
      write.run(metadata as string, id)
      memory.verifyIntegrity(address(), alice)
      const next = memory.catchUp(address(), alice, 9)
      expect(next.capturedMemoryIds.slice(0, -1)).toEqual(first.capturedMemoryIds)
      expect(entries(alice, 'new evidence', 9)).toHaveLength(1)
    } finally {
      db.close()
      memory.close()
      world.close()
    }
  })

  it('rejects a memory ID retained under a different source ID before issuing a receipt', async () => {
    const { world, memory, path } = await fixture()
    const db = new DatabaseSync(path.memory)
    try {
      const receipt = memory.catchUp(address(), alice, 8)
      db.prepare("UPDATE cognitive_memory_v2_sources SET source_id='changed' WHERE memory_id=?").run(
        receipt.capturedMemoryIds[0]!,
      )
      expect(() => memory.catchUp(address(), alice, 8)).toThrow('divergent content')
    } finally {
      db.close()
      memory.close()
      world.close()
    }
  })

  it('keeps fork, character, and future sources outside the selected namespace', async () => {
    const { world, memory } = await fixture()
    const child = address('child')
    world.forkBranch(address(), child, 8)
    await commit(world, 'future', [
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: { id: 'observation:future', value: { observerId: alice, content: 'FUTURE_CANARY' } },
      },
    ])
    memory.catchUp(address(), alice, 9, 'catchup:parent')
    memory.catchUp(child, alice, 8, 'catchup:child')
    memory.catchUp(address(), bob, 9, 'catchup:bob')
    expect(entries(alice, 'FUTURE_CANARY', 9)).toHaveLength(1)
    expect(entries(alice, 'FUTURE_CANARY', 8, child)).toEqual([])
    expect(entries(bob, 'cold', 9)).toEqual([])
    memory.close()
    world.close()
  })

  it('keeps a matching ancestral anchor across a nested fork without recapturing prior sources', async () => {
    const { world, memory } = await fixture()
    const child = address('child')
    const nested = address('nested')
    const note = (id: string) => ({
      eventType: 'observation.upsert',
      eventVersion: 1,
      data: { id, value: { observerId: alice, content: id } },
    })
    try {
      world.forkBranch(address(), child, 8)
      world.forkBranch(child, nested, 8)
      const first = memory.catchUp(nested, alice, 8)
      await commit(world, 'child', [note('child-private')], child)
      await commit(world, 'parent', [note('parent-private')])
      await commit(world, 'nested', [note('nested-first'), note('nested-visible')], nested)
      expect(world.eventHashAt(nested, 8)).toBe(world.eventHashAt(address(), 8))
      const ranges = vi.spyOn(world, 'readEventsRange')
      try {
        memory.synchronize(nested, alice, 10, 'nested')
        expect(ranges.mock.calls.every(([, after]) => after === 8)).toBe(true)
        expect(memory.watermark(nested, alice)).toEqual({ ...first.watermark, capturedThroughSeq: 10 })
        expect(memory.sources(nested, alice, 10, 8).map(s => s.text)).toEqual(['nested-first', 'nested-visible'])
      } finally {
        ranges.mockRestore()
      }
    } finally {
      memory.close()
      world.close()
    }
  })

  it('fails closed on backward, divergent, malformed, unverified, and conflicting derived state', async () => {
    const { path, world, memory } = await fixture()
    expect(() => memory.catchUp(address(), alice, -1, 'negative')).toThrow(RangeError)
    memory.catchUp(address(), alice, 8, 'catchup:base')
    expect(() => memory.catchUp(address(), alice, 7, 'backward')).toThrow('cannot move backward')
    const raw = new DatabaseSync(path.memory)
    raw.prepare(`UPDATE cognitive_memory_v2_namespaces SET source_map_hash = 'sha256:corrupt'`).run()
    raw.close()
    expect(() => memory.catchUp(address(), alice, 8, 'watermark-diverged')).toThrow('source map diverged')
    memory.close()

    const repaired = new AuthorizedSourceStore(path.memory, world)
    repaired.reset(address(), alice)
    repaired.catchUp(address(), alice, 8, 'recaptured')
    const sourceDamage = new DatabaseSync(path.memory)
    sourceDamage
      .prepare(`UPDATE cognitive_memory_v2_sources SET source_hash = 'sha256:corrupt' WHERE namespace_key LIKE ?`)
      .run(`%${alice}`)
    sourceDamage.close()
    expect(() => repaired.catchUp(address(), alice, 8, 'source-diverged')).toThrow('divergent content')

    const receiptDamage = new DatabaseSync(path.memory)
    receiptDamage.prepare(`UPDATE cognitive_memory_v2_receipts SET receipt_hash = 'sha256:corrupt'`).run()
    receiptDamage.close()
    repaired.reset(address(), alice)
    const receipt = repaired.catchUp(address(), alice, 8, 'receipt-base')
    const conflicting = new DatabaseSync(path.memory)
    conflicting
      .prepare(`UPDATE cognitive_memory_v2_receipts SET receipt_hash = 'sha256:corrupt' WHERE receipt_id = ?`)
      .run(receipt.receiptId)
    conflicting.close()
    expect(() => repaired.catchUp(address(), alice, 8, 'receipt-diverged')).toThrow('receipt diverged')
    repaired.close()
    world.close()
  })

  it('rejects malformed communication and episodic vocabularies and rolls back a damaged reset', async () => {
    {
      const path = paths()
      const world = new WorldStore(path.world)
      world.createBranch(address())
      await commit(world, 'content-fallback', [
        { eventType: 'character.created', eventVersion: 1, data: { characterId: alice, locationId: 'location:a' } },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'observation:self', value: { observerId: alice } },
        },
      ])
      const memory = new AuthorizedSourceStore(path.memory, world)
      expect(memory.catchUp(address(), alice, 2, 'content-fallback').capturedMemoryIds).toHaveLength(1)
      memory.close()
      world.close()
    }
    for (const [suffix, value, message] of [
      ['speech', { observerId: alice, content: { speech: { characterId: bob } } }, 'publication requires'],
      ['epistemic', { observerId: alice, content: 'text', epistemicKind: 'omniscient' }, 'epistemicKind'],
      ['value', null, 'must be an object'],
      ['id', { observerId: alice, content: 'text' }, 'observation id'],
    ] as const) {
      const path = paths()
      const world = new WorldStore(path.world)
      world.createBranch(address())
      await commit(world, `malformed:${suffix}`, [
        { eventType: 'character.created', eventVersion: 1, data: { characterId: alice, locationId: 'location:a' } },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: suffix === 'id' ? '' : `observation:${suffix}`, value },
        },
      ])
      const memory = new AuthorizedSourceStore(path.memory, world)
      expect(() => memory.catchUp(address(), alice, 2, `malformed:${suffix}`)).toThrow(message)
      memory.close()
      world.close()
    }

    const fixtureValue = await fixture()
    fixtureValue.memory.catchUp(address(), alice, 8, 'reset:base')
    const raw = new DatabaseSync(fixtureValue.path.memory)
    raw.exec('DROP TABLE cognitive_memory_v2_receipts')
    raw.close()
    expect(() => fixtureValue.memory.reset(address(), alice)).toThrow()
    fixtureValue.memory.close()
    fixtureValue.world.close()
  })

  it('increments memoryEpoch on rebuild', async () => {
    const { path, world, memory } = await fixture()
    memory.catchUp(address(), alice, 8, 'epoch:first')
    expect(memory.reset(address(), alice)).toBe(2)
    const second = memory.catchUp(address(), alice, 8, 'epoch:second')
    expect(second.watermark.memoryEpoch).toBe(2)
    memory.close()

    const unopened = new AuthorizedSourceStore(path.memory, world)
    expect(unopened.reset(address(), bob)).toBe(1)
    expect(unopened.watermark(address(), bob)).toMatchObject({ memoryEpoch: 1, verifiedThroughSeq: 0 })
    unopened.close()
    world.close()
  })

  it('exports only authorized stance, goal status and structured communication attribution to long-term memory', async () => {
    const { world, memory } = await fixture()
    const segments = [
      { type: 'speech', text: '来车站。' },
      { type: 'narration', text: '指向车票。' },
    ]
    try {
      await commit(world, 'private', [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: {
            id: 'message',
            value: {
              observerId: alice,
              content: {
                speech: { characterId: bob, scope: 'private', medium: 'whisper', addresseeIds: [alice], segments },
              },
            },
          },
        },
      ])
      const through = world.head(address()).headSeq
      memory.catchUp(address(), alice, through, 'sources:personal')
      memory.catchUp(address(), charlie, through, 'sources:other')
      const all = memory.sources(address(), alice, through)
      expect(all.find(row => row.sourceSeq === 7)).toMatchObject({ attribution: { stance: 'believed' } })
      expect(all.find(row => row.sourceSeq === 8)).toMatchObject({ attribution: { status: 'active' } })
      expect(memory.sources(address(), alice, through, 8)).toMatchObject([
        {
          attribution: { speakerId: bob, scope: 'private', medium: 'whisper', addresseeIds: [alice], segments },
        },
      ])
      expect(memory.sources(address(), charlie, through)).toEqual([])
      await commit(world, 'withdraw', [{ eventType: 'observation.remove', eventVersion: 1, data: { id: 'message' } }])
      expect(memory.sources(address(), alice, through, 8)).toEqual([])
    } finally {
      memory.close()
      world.close()
    }
  })

  it('isolated A15/A19: populated v9 read is gated until rebind, then long private speech and cognition survive v10', async () => {
    const { path, world, memory } = await fixture()
    const file = path.memory + '.v9'
    try {
      try {
        memory.catchUp(address(), alice, 8, 'seed')
      } finally {
        memory.close()
      }
      const legacy = openMigratedDatabase(
        file,
        MEMORY_APPLICATION_ID,
        MEMORY_MIGRATIONS.filter(m => m.version <= 9),
      )
      try {
        expect(legacy.prepare('PRAGMA user_version').get()!.user_version).toBe(9)
        expect(
          legacy
            .prepare('PRAGMA table_info(cognitive_memory_v2_namespaces)')
            .all()
            .map(x => x.name),
        ).not.toContain('captured_event_hash')
        legacy.prepare('ATTACH DATABASE ? AS seed').run(path.memory)
        const cols =
          'namespace_key, verified_through_seq, captured_through_seq, memory_epoch, source_map_hash, source_bundle_hash'
        legacy.exec(
          'INSERT INTO cognitive_memory_v2_namespaces (' +
            cols +
            ') SELECT ' +
            cols +
            ' FROM seed.cognitive_memory_v2_namespaces',
        )
        legacy.exec('INSERT INTO cognitive_memory_v2_sources SELECT * FROM seed.cognitive_memory_v2_sources')
        legacy.exec('INSERT INTO cognitive_memory_v2_receipts SELECT * FROM seed.cognitive_memory_v2_receipts')
        expect(legacy.prepare('SELECT count(*) AS n FROM cognitive_memory_v2_sources').get()!.n).toBe(4)
      } finally {
        legacy.close()
      }
      // An interrupted v10 capture must not reset the legacy namespace before committing its replacement.
      const interrupted = new AuthorizedSourceStore(file, world, {
        hit(point) {
          if (point === 'memory.before-catchup') throw new Error('stop before rebind')
        },
      })
      try {
        const db = new DatabaseSync(file, { readOnly: true })
        const snapshot = (handle: DatabaseSync) =>
          ['cognitive_memory_v2_namespaces', 'cognitive_memory_v2_sources', 'cognitive_memory_v2_receipts'].map(table =>
            handle.prepare('SELECT * FROM ' + table).all(),
          )
        const before = (() => {
          try {
            return snapshot(db)
          } finally {
            db.close()
          }
        })()
        expect(before[2]!.length).toBeGreaterThan(0)
        for (const method of ['catchUp', 'synchronize'] as const) {
          expect(() => interrupted[method](address(), alice, 8, 'interruption')).toThrow('stop before rebind')
          expect(interrupted.watermark(address(), alice)).toBeUndefined()
          const pending = new DatabaseSync(file, { readOnly: true })
          try {
            expect(snapshot(pending)).toEqual(before)
            expect(pending.prepare('SELECT count(*) AS n FROM cognitive_memory_v2_sources').get()!.n).toBe(4)
            expect(pending.prepare('SELECT memory_epoch FROM cognitive_memory_v2_namespaces').get()!.memory_epoch).toBe(
              1,
            )
          } finally {
            pending.close()
          }
        }
      } finally {
        interrupted.close()
      }
      const next = new AuthorizedSourceStore(file, world)
      try {
        expect(next.watermark(address(), alice)).toBeUndefined()
        expect(next.sources(address(), alice, 8)).toEqual([])
        expect(() =>
          next.synchronize(address(), alice, 8, 'lost-lease', () => {
            throw new Error('lost lease')
          }),
        ).toThrow('lost lease')
        expect(next.watermark(address(), alice)).toBeUndefined()
        expect(next.catchUp(address(), alice, 8, 'rebind').watermark.memoryEpoch).toBe(2)
        const rows = next.sources(address(), alice, 8)
        expect(rows.map(x => x.sourceSeq)).toEqual([4, 5, 7, 8])
        expect(rows[2]).toMatchObject({ attribution: { stance: 'believed' } })
        expect(rows[3]).toMatchObject({ attribution: { status: 'active' } })
        const check = new DatabaseSync(file, { readOnly: true })
        try {
          expect(check.prepare('PRAGMA user_version').get()!.user_version).toBe(10)
          expect(check.prepare('SELECT captured_event_hash AS h FROM cognitive_memory_v2_namespaces').get()!.h).toBe(
            world.eventHashAt(address(), 8),
          )
        } finally {
          check.close()
        }
        const segments = [
          { type: 'speech', text: '雨'.repeat(15999) },
          { type: 'narration', text: '停' },
        ]
        await commit(world, 'private-long', [
          {
            eventType: 'observation.upsert',
            eventVersion: 1,
            data: {
              id: 'private-long',
              value: {
                observerId: alice,
                content: {
                  speech: { characterId: bob, scope: 'private', medium: 'whisper', addresseeIds: [alice], segments },
                },
              },
            },
          },
        ])
        next.catchUp(address(), alice, 9, 'long:alice')
        next.catchUp(address(), charlie, 9, 'long:charlie')
        expect(next.sources(address(), alice, 9, 8)).toMatchObject([
          { attribution: { speakerId: bob, scope: 'private', medium: 'whisper', addresseeIds: [alice], segments } },
        ])
        expect(next.sources(address(), charlie, 9)).toEqual([])
      } finally {
        next.close()
      }
      const again = new AuthorizedSourceStore(file, world)
      try {
        expect(again.watermark(address(), alice)?.capturedThroughSeq).toBe(9)
        expect(again.sources(address(), alice, 9).length).toBe(5)
      } finally {
        again.close()
      }
      const alternate = new WorldStore(path.world + '.alternate')
      try {
        alternate.createBranch(address())
        await commit(alternate, 'other', [
          {
            eventType: 'character.created',
            eventVersion: 1,
            data: { characterId: alice, locationId: 'location:road' },
          },
          ...Array.from({ length: 8 }, (_, i) => ({
            eventType: 'observation.upsert' as const,
            eventVersion: 1,
            data: {
              id: 'new:' + i,
              value: { observerId: alice, content: 'other ' + i, epistemicKind: 'direct_observation' },
            },
          })),
        ])
        expect(alternate.head(address()).headSeq).toBe(9)
        expect(alternate.eventHashAt(address(), 9)).not.toBe(world.eventHashAt(address(), 9))
        const foreign = new AuthorizedSourceStore(file, alternate)
        try {
          expect(foreign.watermark(address(), alice)).toBeUndefined()
          expect(foreign.sources(address(), alice, 9)).toEqual([])
          foreign.catchUp(address(), alice, 9, 'other-rebind')
          expect(foreign.sources(address(), alice, 9).map(x => x.text)).toEqual(
            Array.from({ length: 8 }, (_, i) => 'other ' + i),
          )
        } finally {
          foreign.close()
        }
      } finally {
        alternate.close()
      }
    } finally {
      world.close()
    }
  })
  it('lists only this character, in order, up to the prefix asked for', async () => {
    const { world, memory } = await fixture()
    memory.catchUp(address(), alice, 8, 'sources:alice')
    const all = memory.sources(address(), alice, 8)
    const sequence = all.map(source => source.sourceSeq)
    expect(sequence).toEqual(sequence.toSorted((a, b) => a - b))
    expect(all.some(source => source.text.includes('the bridge is closed'))).toBe(true)
    expect(memory.sources(address(), bob, 8)).toEqual([])
    expect(memory.sources(address(), alice, 0)).toEqual([])
    memory.close()
    world.close()
  })

  it('reads a memory database written by v8 before the removal of legacy recall tables', async () => {
    const { path, world, memory } = await fixture()
    memory.close()
    // The previous schema with one row of everything the migration removes, plus a source and a receipt it keeps.
    rmSync(path.memory, { force: true })
    const old = openMigratedDatabase(
      path.memory,
      MEMORY_APPLICATION_ID,
      MEMORY_MIGRATIONS.filter(migration => migration.version <= 8),
    )
    const key = `${worldAddressKey(address())}\u001f${alice}`
    old
      .prepare('INSERT INTO cognitive_memory_v2_fts(namespace_key, memory_id, text_value) VALUES (?, ?, ?)')
      .run(key, 'm', 'old')
    old.close()
    const reopened = new AuthorizedSourceStore(path.memory, world)
    const receipt = reopened.catchUp(address(), alice, 8, 'after-migration')
    expect(receipt.capturedMemoryIds).toHaveLength(4)
    reopened.close()
    const raw = new DatabaseSync(path.memory, { readOnly: true })
    const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
      row => row.name,
    )
    raw.close()
    expect(tables).toEqual(
      expect.arrayContaining([
        'cognitive_memory_v2_sources',
        'cognitive_memory_v2_namespaces',
        'cognitive_memory_v2_receipts',
      ]),
    )
    for (const gone of [
      'cognitive_memory_v2_fts',
      'cognitive_memory_v2_terms',
      'cognitive_memory_v2_summaries',
      'cognitive_memory_v2_recall_receipts',
      'memory_entries',
      'cognitive_jobs',
    ])
      expect(tables).not.toContain(gone)
    world.close()
  })

  it('captures multiple cognitive operations from one character.reflect event without sourceId collision', async () => {
    const path = paths()
    const world = new WorldStore(path.world)
    world.createBranch(address())
    const contextReceiptId = 'context-receipt:alice-reflect'
    const sourceHash = hashWorldJson('reflect-ctx', contextReceiptId)
    const reflectSource = {
      sourceKind: 'context_receipt',
      sourceId: contextReceiptId,
      sourceSeq: 1,
      sourceHash,
    }
    await commit(world, 'multi-op-seed', [
      { eventType: 'character.created', eventVersion: 1, data: { characterId: alice, locationId: 'location:road' } },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'obs:seed',
          value: { observerId: alice, content: 'Rehearsal room check', epistemicKind: 'direct_observation' },
        },
      },
      {
        eventType: 'character.reflect',
        eventVersion: 1,
        data: {
          actorId: alice,
          contextReceiptId,
          policyReceiptHash: hashWorldJson('reflect-policy', contextReceiptId),
          operations: [
            {
              operationId: 'operation:0',
              kind: 'subjective-claim',
              recordId: 'claim:rehearsal-acoustic',
              expectedStateHash: null,
              basisRefs: [],
              value: { ...claimValue(), basisRefs: [], source: reflectSource },
            },
            {
              operationId: 'operation:1',
              kind: 'character-goal',
              recordId: 'goal:rehearsal-finish',
              expectedStateHash: null,
              basisRefs: [],
              value: { ...goalValue(), basisRefs: [], source: reflectSource },
            },
          ],
        },
      },
    ])
    const memory = new AuthorizedSourceStore(path.memory, world)
    const first = memory.catchUp(address(), alice, 3, 'reflect-multi-op:1')
    const second = memory.catchUp(address(), alice, 3, 'reflect-multi-op:2')
    expect(second.receiptHash).toBe(first.receiptHash)
    const sources = memory.sources(address(), alice, 3)
    expect(sources.some(s => s.text.includes('The north road is blocked'))).toBe(true)
    expect(sources.some(s => s.text.includes('Reach the station'))).toBe(true)
    memory.close()
    world.close()
  })
})
