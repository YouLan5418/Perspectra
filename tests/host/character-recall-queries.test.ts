import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { observationSource } from '@perspectra/core'
import { WorldStore } from '@perspectra/core/store'
import { brandId, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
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
