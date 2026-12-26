import { expect, it } from 'vitest'
import { StatusScripts } from '@perspectra/providers/status'
import { parseStatusOffers, statusOperationChoices } from '../../apps/host/src/gameplay/status-operations.ts'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type { CapabilityContextActivity, CapabilityWorld } from '@perspectra/sdk'
import { CarrierContext } from '../../apps/host/src/runtime/carrier-context.ts'

const player = 'character:player'
const actor = 'character:actor'
const activityId = 'activity:fixture'
const schema = {
  type: 'object',
  required: ['skills'],
  additionalProperties: false,
  properties: { skills: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 20000 } } },
}
const frame = (revision: number, characterId = player, skills = ['echo']) => ({
  type: 'capability.context',
  key: 'menu',
  characterId,
  revision,
  value: { skills },
})

it('enforces exact scope, bytes, revision high-water, epoch and expiry without changing world state', () => {
  let time = 100
  let current: CapabilityContextActivity | undefined = { id: activityId, epoch: 1, participants: [player, actor] }
  const create = () =>
    new CarrierContext(
      {
        address: {
          tenantId: brandId('tenant:test', 'TenantId'),
          worldId: brandId('world:test', 'WorldId'),
          branchId: brandId('branch:test', 'BranchId'),
        },
        worldVersion: 'fixture',
        requestCharacter: async () => {
          throw new Error('menu storage must not wake a character')
        },
        contextActivity: () => current,
        contextSlots: [
          { key: 'menu', scope: 'character', characters: [player, actor], maxAgeMs: 200, schema },
          { key: 'shared', scope: 'public', characters: [actor], maxAgeMs: 200, schema },
        ],
      } satisfies CapabilityWorld,
      () => time,
    )
  const table = create()
  const publish = (input: Record<string, unknown>) =>
    table.put({ ...input, contextGeneration: table.contextGeneration })
  expect(publish(frame(1, 'character:unauthorized'))).toBe('unavailable')
  expect(publish(frame(1, player, ['x'.repeat(16500)]))).toBe('unavailable')
  expect(publish({ ...frame(1), value: { skills: ['echo'], arbitrary: 'not in schema' } })).toBe('unavailable')
  expect(publish({ ...frame(1), activityId: 'choose-my-own-scope' })).toBe('unavailable')
  expect(publish({ key: 'shared', value: { skills: ['shield'] }, revision: 1 })).toBe('accepted')
  expect(table.read('shared', actor, activityId)?.value).toEqual({ skills: ['shield'] })
  expect(table.read('shared', player, activityId)).toBeUndefined()
  expect(publish(frame(1))).toBe('accepted')
  expect(publish(frame(1, actor, ['strike']))).toBe('accepted')
  expect(publish(frame(1))).toBe('stale')
  const snapshot = table.read('menu', player, activityId)!
  expect(snapshot.proof.generation).not.toBe(table.contextGeneration)
  expect(table.read('menu', actor, activityId)?.value).toEqual({ skills: ['strike'] })
  expect(table.read('menu', player, 'activity:other')).toBeUndefined()
  ;(snapshot.value.skills as string[])[0] = 'not-written'
  expect(table.read('menu', player, activityId)?.value).toEqual({ skills: ['echo'] })
  time += 200
  expect(table.remaining(snapshot.proof)).toBe(0)
  expect(table.read('menu', player, activityId)).toBeUndefined()
  expect(publish(frame(1))).toBe('stale')
  expect(publish(frame(2))).toBe('accepted')
  const previous = table.read('menu', player, activityId)!.proof
  current = { id: activityId, epoch: 3, participants: [actor] }
  expect(table.read('menu', player, activityId)).toBeUndefined()
  expect(publish(frame(3))).toBe('unavailable')
  current = { ...current, epoch: 4, participants: [player, actor] }
  expect(publish(frame(2))).toBe('accepted')
  expect(table.remaining(previous)).toBe(0)
  const replacement = create()
  expect(replacement.put({ ...frame(2), contextGeneration: replacement.contextGeneration })).toBe('accepted')
  expect(replacement.remaining(table.read('menu', player, activityId)!.proof)).toBe(0)
})

it('hands only one module or prepare hook its scoped data; public projection can only narrow declared enums', () => {
  const finite = {
    type: 'object',
    required: ['skill'],
    additionalProperties: false,
    properties: { skill: { type: 'string', enum: ['echo', 'strike'] } },
  }
  const implementation = (id: string, hook: string) => ({
    id,
    characters: [player, actor],
    unavailableCapabilities: [],
    source:
      "globalThis.packPlugin={definition:{statuses:[],actions:[{id:'cast',label:'Cast',schema:" +
      JSON.stringify(finite) +
      '}]}, initialize(){return {public:{},characters:{}}},' +
      hook +
      ', prepare(_known,_actor,_op,_args,world){return world.externalContext || {}}};',
  })
  const provider = new StatusScripts({
    modules: [
      implementation(
        'private',
        "policy(_known,_actor,place){const value=place.externalContext?.unit?.menu;if(!value)return {operations:[]};return {operations:['cast'],argumentChoices:{cast:{skill:value.skills}}}}",
      ),
      implementation(
        'other',
        "policy(_known,_actor,place){if(place.externalContext)throw new Error('another module received context');return {operations:[]}}",
      ),
    ],
  })
  const copy: WorldJsonObject = { unit: { menu: { skills: ['echo'], secret: 'private-fixture' } } }
  const output = provider.policy({}, player, {}, { private: copy })
  expect(JSON.stringify(output)).not.toContain('private-fixture')
  expect(provider.policy({}, actor, {}, {})).toEqual({ operations: [] })
  expect(provider.prepareModule('other', {}, player, 'cast', {}, {})).toEqual({})
  expect(provider.prepareModule('private', {}, player, 'cast', {}, {}, copy)).toEqual(copy)
  const operation = {
    id: 'private-cast',
    label: 'Cast',
    actors: 'any' as const,
    characterParameters: [],
    schema: finite,
  }
  const offers = parseStatusOffers(output, [operation])
  expect(
    statusOperationChoices({
      operations: [operation],
      offers,
      activityKey: undefined,
      actorId: player,
      playerId: player,
      isReachable: () => true,
      entityName: () => undefined,
    })[0],
  ).toMatchObject({ argumentSchema: { properties: { skill: { enum: ['echo'] } } } })
  expect(() =>
    parseStatusOffers({ operations: [operation.id], argumentChoices: { [operation.id]: { skill: ['undeclared'] } } }, [
      operation,
    ]),
  ).toThrow()
  expect(() => parseStatusOffers(output, [{ ...operation, schema: { ...finite, required: [] } }])).toThrow()
})
