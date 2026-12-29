import { expect, it } from 'vitest'
import {
  brandId,
  describeState,
  readState,
  stateId,
  type ActivityState,
  type CharacterCognitionView,
  type KnownStatus,
} from './index.ts'

const mia = brandId('character:mia', 'CharacterId')
const wen = brandId('character:wen', 'CharacterId')
it('keeps the definition identity independent of a particular holder, instance, UI label or provider version', () => {
  expect(stateId({ scope: 'world', key: 'day' })).toBe('world.day')
  expect(stateId({ scope: 'character', key: 'day' })).toBe('character.day')
  expect(stateId({ scope: 'activity', activity: 'booth', area: 'private', key: 'day' })).toBe(
    'activity.booth.private.day',
  )
  expect(stateId({ scope: 'relationship', key: 'attitude' })).toBe('relationship.attitude')
  expect(() => stateId({ scope: 'world', key: 'other.day' })).toThrow()
  expect(() => stateId({ scope: 'activity', activity: '', area: 'shared', key: 'other' })).toThrow()
})
it('derives metadata from existing declarations without inventing defaults, wakeups or new lifetimes', () => {
  const status = {
    key: 'day',
    type: 'number',
    owner: 'public',
    label: '营业日',
    alwaysKnown: false,
    bar: true,
    playerTruth: true,
    locations: ['harbour'],
    activities: ['booth'],
    schema: { type: 'number', minimum: 0 },
  } as const
  const definition = describeState({ kind: 'status', owner: 'festival', status })
  expect(definition).toMatchObject({
    id: 'world.day',
    version: 1,
    owner: 'festival',
    lifecycle: 'world',
    initial: { kind: 'initializer' },
    read: { audience: 'revealed', locations: ['harbour'], bar: true, playerTruth: true },
    write: { via: 'status', activities: ['booth'], proposers: [] },
    notice: { observation: 'explicit', wake: 'trigger' },
  })
  expect(
    describeState({
      kind: 'local',
      activity: 'booth',
      variable: { key: 'day', label: '盖章', initial: 0, type: 'number', scope: 'private' },
    }),
  ).toMatchObject({
    id: 'activity.booth.private.day',
    lifecycle: 'instance',
    initial: { kind: 'literal', value: 0 },
    read: { audience: 'self' },
    write: { via: 'activity' },
  })
  expect(describeState({ kind: 'relationship' })).toMatchObject({
    id: 'relationship.attitude',
    initial: { kind: 'absent' },
    write: { via: 'reflection' },
  })
})
it('reads only current knowledge of the addressed slot and detaches structured values', () => {
  const known: KnownStatus[] = [
    { key: 'stock', label: '库存', holderId: mia, current: true, value: [1] },
    { key: 'stock', label: '库存', holderId: wen, current: false, value: [2] },
    { key: 'stock', label: '库存', holderId: null, current: true, value: false },
  ]
  const value = readState({ scope: 'character', key: 'stock', holderId: mia, known })
  expect(value).toEqual([1])
  expect(value).not.toBe(known[0]!.value)
  expect(readState({ scope: 'character', key: 'stock', holderId: wen, known })).toBeUndefined()
  expect(readState({ scope: 'world', key: 'stock', known })).toBe(false)
  expect(readState({ scope: 'world', key: 'stock', known: [] })).toBeUndefined()
})
it('binds graph locals to a live instance and participant at one revision; never reads internal or another actor’s private values', () => {
  const state: ActivityState = {
    id: 'fair-one',
    revision: 2,
    participants: [mia, wen],
    game: {
      active: true,
      phase: 'open',
      turn: wen,
      round: 1,
      public: { variables: { stamps: 3 } },
      private: { [mia]: { variables: { stamps: 1 } }, [wen]: { variables: { stamps: 2 } } },
      internal: { variables: { stamps: 4 } },
    },
  }
  const input = {
    scope: 'activity',
    area: 'private',
    key: 'stamps',
    activity: 'booth',
    instanceId: state.id,
    revision: 2,
    actorId: mia,
    instances: new Map([['booth', state]]),
  } as const
  expect(readState(input)).toBe(1)
  expect(readState({ ...input, actorId: wen })).toBe(2)
  expect(readState({ ...input, area: 'shared' })).toBe(3)
  expect(readState({ ...input, area: 'internal' })).toBeUndefined()
  expect(readState({ ...input, actorId: 'bystander' })).toBeUndefined()
  expect(readState({ ...input, activity: 'child' })).toBeUndefined()
  expect(readState({ ...input, instanceId: 'fair-two' })).toBeUndefined()
  expect(readState({ ...input, revision: 1 })).toBeUndefined()
  state.waitingFor = { id: 'child-one', key: 'child' }
  expect(readState(input)).toBeUndefined()
  delete state.waitingFor
  state.suspendedTurn = mia
  expect(readState(input)).toBeUndefined()
  delete state.suspendedTurn
  state.game.active = false
  expect(readState(input)).toBeUndefined()
})
it('uses directed cognition records at the selected waterline rather than a global relationship score', () => {
  const attitude = { target: wen, facet: 'market', type: 'trust', intensityPermille: 500 }
  const record = {
    kind: 'relationship-attitude',
    id: 'tie-1',
    characterId: mia,
    value: attitude,
    validFromSeq: 3,
    validToSeq: null,
  }
  const view = { characterId: mia, asOfWorldSeq: 5, relationships: [record] } as unknown as CharacterCognitionView
  const input = {
    scope: 'relationship',
    key: 'attitude',
    actorId: mia,
    targetId: wen,
    recordId: 'tie-1',
    facet: 'market',
    view,
  } as const
  expect(readState(input)).toEqual(attitude)
  expect(readState(input)).not.toBe(attitude)
  expect(readState({ ...input, actorId: wen, targetId: mia })).toBeUndefined()
  expect(readState({ ...input, facet: 'school' })).toBeUndefined()
  expect(readState({ ...input, recordId: 'tie-2' })).toBeUndefined()
  expect(readState({ ...input, view: { ...view, asOfWorldSeq: 2 } })).toBeUndefined()
})
