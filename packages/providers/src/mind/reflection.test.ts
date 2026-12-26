import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { expect, it } from 'vitest'
import { reflectionPolicy } from './reflection.ts'

const actor = brandId('character:alice', 'CharacterId')
const bob = brandId('character:bob', 'CharacterId')
const dusk = brandId('character:dusk', 'CharacterId')
const keeper = brandId('character:keeper', 'CharacterId')
const extra = brandId('character:bob-extra', 'CharacterId')

const policy = reflectionPolicy({ triggers: [], maxCallsPerCycle: 1 })
const input = {
  id: actor,
  characters: [
    { characterId: actor, name: '我', locationId: null },
    { characterId: bob, name: '明天', locationId: null },
    { characterId: dusk, name: '晚霞', locationId: null },
    { characterId: keeper, name: '留守者', locationId: null },
    { characterId: extra, name: '来访者', locationId: null },
  ],
  name: '我',
  locationId: null,
  knownStatus: [],
  anchors: [],
  records: [],
  activeHabits: [],
  retiredHabitIds: [],
  automaticHabits: false,
}
function observation(seq: number, content: WorldJsonObject) {
  return { seq, id: 'obs:' + seq, kind: 'observation', value: { observerId: actor, content } }
}
function attitude(target: string, evidenceSeq = 1) {
  return {
    updates: [
      {
        kind: 'relationship-attitude',
        target,
        attitude: 'respect',
        status: 'active',
        text: '认可他守门时的担当。',
        evidenceSeq,
      },
    ],
  }
}

it('grounds new relationship targets in the selected observation instead of words, labels or ID-shaped speech', () => {
  const prepared = policy.prepare({
    ...input,
    rows: [
      observation(1, {
        actorId: extra,
        speech: { characterId: extra, scope: 'scene_public', text: '明天我们去看晚霞。' },
      }),
      observation(2, {
        actorId: extra,
        speech: { characterId: extra, scope: 'scene_public', text: bob },
        label: '留守者',
      }),
      observation(3, {
        actorId: extra,
        speech: { characterId: extra, scope: 'scene_public', text: '天色不错。' },
        metadata: { id: dusk },
      }),
    ],
  })!
  for (const row of prepared.context.evidence) expect(row.people).toEqual([{ id: extra, name: '来访者' }])
  expect(prepared.propose(attitude(bob))?.operations).toEqual([])
  expect(prepared.propose(attitude(dusk, 3))?.operations).toEqual([])
  expect(prepared.propose(attitude(extra))?.operations).toHaveLength(1)
})

it('rejects invented relationship targets even if the proposer guessed an ambiguous name', () => {
  const prepared = policy.prepare({
    ...input,
    rows: [observation(1, { speech: { characterId: actor, text: '明天去看晚霞。' } })],
  })!
  for (const target of [bob, dusk]) expect(prepared.propose(attitude(target))?.operations).toEqual([])
})

it('keeps exact senders, participants and clear name references, scoped per evidence row', () => {
  const prepared = policy.prepare({
    ...input,
    rows: [
      observation(1, {
        actorId: actor,
        speech: { characterId: actor, scope: 'private', addresseeIds: [bob], text: '听得见吗？' },
      }),
      observation(2, {
        actorId: dusk,
        speech: { characterId: dusk, segments: [{ type: 'speech', text: '留守者替我们守住了入口。' }] },
      }),
      observation(3, { actorId: actor, speech: { characterId: actor, text: '@明天，你怎么看？' } }),
      observation(4, { actorId: actor, speech: { characterId: actor, text: '雨'.repeat(1000), addresseeIds: [dusk] } }),
    ],
  })!
  expect(prepared.context.evidence.map(row => row.people.map(person => person.id))).toEqual([
    [bob],
    [dusk, keeper],
    [bob],
    [],
  ])
  expect(prepared.propose(attitude(bob, 1))?.operations).toHaveLength(1)
  expect(prepared.propose(attitude(keeper, 2))?.operations).toHaveLength(1)
  expect(prepared.propose(attitude(bob, 2))?.operations).toEqual([])
})
