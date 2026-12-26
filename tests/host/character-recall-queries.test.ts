import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { observationSource } from '@perspectra/core'
import { WorldStore } from '@perspectra/core/store'
import { brandId, canonicalizeWorldJson, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { expect, it, onTestFinished } from 'vitest'
import { createCharacterRecallQueries } from '../../apps/host/src/runtime/character-recall-queries.ts'

const alice = brandId('character:alice', 'CharacterId')
const bob = brandId('character:bob', 'CharacterId')
const tools = ['recall_observations', 'recall_messages'] as const

function observation(id: string, content: WorldJsonObject, observerId = alice): WorldEventDraft {
  return { eventType: 'observation.upsert', eventVersion: 1, data: { id, value: { observerId, content } } }
}

function message(id: string, text: string, observerId = alice) {
  return observation(
    id,
    {
      actionType: 'speak',
      status: 'accepted',
      speech: { characterId: 'character:sender', scope: 'private', addresseeIds: [observerId], text },
    },
    observerId,
  )
}

async function fixture(...events: WorldEventDraft[]) {
  const directory = mkdtempSync(join(tmpdir(), 'perspectra-recall-'))
  const store = new WorldStore(join(directory, 'world.sqlite'))
  onTestFinished(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const address = {
    tenantId: brandId('tenant:recall', 'TenantId'),
    worldId: brandId('world:recall', 'WorldId'),
    branchId: brandId('branch:main', 'BranchId'),
  }
  store.createBranch(address)
  await store.commitRound({
    address,
    transactionId: brandId('transaction:recall', 'TransactionId'),
    roundId: brandId('round:recall', 'InteractionRoundId'),
    expectedHeadSeq: 0,
    expectedTick: 0,
    nextTick: 1,
    events,
    outbox: [],
    correlationId: 'recall',
  })
  const queries = createCharacterRecallQueries(store, address)
  const history = store.readEvents(address)
  const runtimeEpoch = store.runtimeEpoch(address)
  if (runtimeEpoch === undefined) throw new Error('missing recall fixture runtime')
  const refs = (...seqs: number[]) => seqs.map(seq => observationSource(history[seq - 1]!))
  const read = (
    tool: (typeof tools)[number],
    args: WorldJsonObject = {},
    asOfWorldSeq = history.length,
    actorId = alice,
  ) =>
    queries.get(tool)!.read({
      actorId,
      branchId: address.branchId,
      asOfWorldSeq,
      runtimeEpoch,
      signal: new AbortController().signal,
      args,
    })
  return { read, refs }
}

it('filters observations by exact participants, never an ID prefix, text or metadata', async () => {
  const { read, refs } = await fixture(
    observation('obs:actor', { actorId: bob, resultDescription: 'picked up a parcel' }),
    observation('obs:sent', {
      actorId: alice,
      speech: { characterId: alice, scope: 'private', addresseeIds: [bob], text: 'a note for Bob' },
    }),
    observation('obs:received', {
      speech: { characterId: bob, scope: 'direct', addresseeIds: [alice], text: 'from Bob' },
    }),
    observation('obs:other', {
      actorId: bob + '-extra',
      speech: { characterId: bob + '-extra', scope: 'scene_public', text: 'from someone else' },
    }),
    observation('obs:other-recipient', {
      speech: { characterId: alice, scope: 'direct', addresseeIds: [bob + '-extra'], text: 'another conversation' },
    }),
    observation('obs:raw', { text: bob, label: bob }),
    observation('obs:notice', { actorId: bob, contentVisibility: 'occurrence_only', text: 'notice' }),
  )
  const selected = await read('recall_observations', { fromCharacterId: bob })
  expect(selected.value).toMatchObject({
    items: [
      { seq: 3, actorId: bob },
      { seq: 2, actorId: alice },
      { seq: 1, actorId: bob },
    ],
  })
  expect(selected.sourceRefs).toEqual(refs(3, 2, 1))
  expect((await read('recall_observations', { keyword: bob })).sourceRefs).toEqual(refs(6))
})

it.each(tools)('%s keeps authorized player narration and equivalent NPC narration searchable', async tool => {
  const speech = { characterId: bob, scope: 'private', addresseeIds: [alice] }
  const narration = '轻轻敲了两下门'
  const { read, refs } = await fixture(
    observation('obs:player', { actorId: bob, speech: { ...speech, text: '', narration } }),
    observation('obs:npc', { actorId: bob, speech: { ...speech, segments: [{ type: 'narration', text: narration }] } }),
    observation('obs:occurrence', {
      actorId: bob,
      contentVisibility: 'occurrence_only',
      speech: { ...speech, text: '', narration },
    }),
    observation('obs:foreign', { actorId: bob, speech: { ...speech, text: '', narration } }, bob),
  )
  const result = await read(tool, {
    keyword: '敲了',
    ...(tool === 'recall_messages' ? { withCharacterId: bob } : { fromCharacterId: bob }),
  })
  expect(result.value).toMatchObject({
    items: [
      { seq: 2, text: narration },
      { seq: 1, text: narration },
    ],
  })
  expect(result.sourceRefs).toEqual(refs(2, 1))
})

it.each(tools)('%s searches mixed speech and narration in publication order before clipping', async tool => {
  const narration = '轻轻敲了两下门'
  const text = '我回来了'
  const speech = { characterId: bob, scope: 'private', addresseeIds: [alice] }
  const player = { ...speech, text, narration }
  const segments = [
    { type: 'speech', text },
    { type: 'narration', text: narration },
  ]
  const prefix = '门'.repeat(237)
  const { read, refs } = await fixture(
    observation('obs:player', { speech: player }),
    observation('obs:npc', { speech: { ...speech, segments } }),
    observation('obs:long', { speech: { ...speech, narration: prefix, text: '🗝门锁' } }),
    observation('obs:occurrence', { contentVisibility: 'occurrence_only', speech: player }),
    observation('obs:foreign', { speech: player }, bob),
  )
  for (const keyword of ['敲了', '回来']) {
    const result = await read(tool, { keyword })
    expect(result.sourceRefs).toEqual(refs(2, 1))
    expect(result.value).toMatchObject({
      items: [
        { seq: 2, text: text + ' ' + narration },
        { seq: 1, text: narration + ' ' + text },
      ],
    })
  }
  const clipped = await read(tool, { keyword: '门锁' })
  expect(clipped.sourceRefs).toEqual(refs(3))
  expect(clipped.value).toMatchObject({ items: [{ seq: 3, text: prefix + ' 🗝…' }] })
})

it.each(tools)('%s applies the limit to the newest matching source regardless of observation ID', async tool => {
  const { read, refs } = await fixture(
    message('obs:z', 'rehearsal at six'),
    message('obs:a', 'rehearsal at seven'),
    message('obs:m', 'see you later'),
    message('obs:other', 'rehearsal at eight', bob),
  )
  const result = await read(tool, { keyword: 'rehearsal', limit: 1 })
  expect(result.value).toMatchObject({ items: [{ seq: 2, text: 'rehearsal at seven' }] })
  expect(result.sourceRefs).toEqual(refs(2))
})

it.each(tools)('%s keeps sources aligned across replacement, withdrawal and historical reads', async tool => {
  const { read, refs } = await fixture(
    message('obs:z', 'first'),
    message('obs:m', 'original'),
    message('obs:a', 'withdrawn'),
    message('obs:m', 'replacement'),
    { eventType: 'observation.remove', eventVersion: 1, data: { id: 'obs:a' } },
    observation('obs:notice', { contentVisibility: 'occurrence_only', text: 'notice' }),
    message('obs:other', 'private to Bob', bob),
  )
  const current = await read(tool)
  expect(current.value).toMatchObject({
    items: [
      { seq: 4, text: 'replacement' },
      { seq: 1, text: 'first' },
    ],
  })
  expect(current.sourceRefs).toEqual(refs(4, 1))
  const earlier = await read(tool, {}, 3)
  expect(earlier.value).toMatchObject({ items: [{ seq: 3 }, { seq: 2 }, { seq: 1 }] })
  expect(earlier.sourceRefs).toEqual(refs(3, 2, 1))
})

it.each([
  { prefixLength: 237, tail: '🗝门钥匙', visible: '🗝门…' },
  { prefixLength: 238, tail: '🗝门锁', visible: '🗝…' },
  { prefixLength: 239, tail: '🗝', visible: '🗝' },
  { prefixLength: 239, tail: '🗝A', visible: '…' },
])('keeps recall text valid within 240 code points after $prefixLength characters and $tail', async row => {
  const prefix = '中A'.repeat(120).slice(0, row.prefixLength)
  const text = prefix + row.tail
  const excerpt = prefix + row.visible
  const { read, refs } = await fixture(
    message('obs:private', text),
    observation('obs:public', {
      actionType: 'speak',
      status: 'accepted',
      speech: { characterId: 'character:sender', scope: 'scene_public', segments: [{ type: 'speech', text }] },
    }),
    message('obs:other', text, bob),
    observation('obs:notice', { contentVisibility: 'occurrence_only', text }),
  )
  const observations = await read('recall_observations')
  const messages = await read('recall_messages')
  expect(observations.sourceRefs).toEqual(refs(2, 1))
  expect(messages.sourceRefs).toEqual(refs(1))
  expect.soft(() => canonicalizeWorldJson(observations.value)).not.toThrow()
  expect.soft(() => canonicalizeWorldJson(messages.value)).not.toThrow()
  const whisper = { seq: 1, scope: 'private', text: excerpt }
  expect.soft(observations.value).toMatchObject({ items: [{ seq: 2, scope: 'scene_public', text: excerpt }, whisper] })
  expect.soft(messages.value).toMatchObject({ items: [whisper] })
})
