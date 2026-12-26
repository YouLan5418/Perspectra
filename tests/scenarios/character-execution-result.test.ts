import { expect, it } from 'vitest'
import { characterVisibleItems } from '@perspectra/core'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { characterExecutionResult } from '../../apps/host/src/runtime/execution-feedback.ts'
import { frozenInteractionWorld } from '../fixtures/frozen-interaction-world.ts'

const world = frozenInteractionWorld()
const actorId = brandId('character:npc', 'CharacterId')
const input = {
  manifest: world.manifest,
  events: world.genesisEvents,
  actorId,
  action: { actionType: 'interact', parameters: { targetRef: { kind: 'entity', id: 'entity:cup' } } },
  status: 'rejected',
  reason: 'PARTICIPANT_NOT_AUTHORIZED',
}
const transfer = {
  eventType: 'entity.transferred',
  eventVersion: 1,
  data: {
    characterId: 'character:player',
    entityId: 'entity:cup',
    interactionId: 'base:take',
    fromHolderId: null,
    fromLocationId: 'location:room',
    toHolderId: 'character:player',
    toLocationId: null,
  },
}

it('names the known holder without exposing the diagnostic code', () => {
  const result = characterExecutionResult({
    ...input,
    events: [
      ...input.events,
      transfer,
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'visible-transfer',
          value: {
            observerId: actorId,
            content: { interaction: transfer.data },
          },
        },
      },
    ],
  })
  expect(result.description).toContain('Player')
  expect(result.description).toContain('没有成功取得它的保管')
  expect(JSON.stringify(result)).not.toContain('PARTICIPANT_NOT_AUTHORIZED')
})

it('accepts a directly witnessed transfer as feedback only, never a rejected, fabricated or withdrawn claim', () => {
  const witness = (content: WorldJsonObject) => ({
    eventType: 'observation.upsert',
    eventVersion: 1,
    data: { id: 'saw-cup', value: { observerId: actorId, content } },
  })
  const seen = witness({ interaction: transfer.data })
  const prefix = [...input.events, transfer]
  const read = (...suffix: (typeof seen)[]) =>
    characterExecutionResult({ ...input, events: [...prefix, ...suffix] }).description
  expect(read(seen)).toContain('Player')
  expect(read(witness({ status: 'rejected', interaction: transfer.data }))).not.toContain('Player')
  expect(read(witness({ interaction: { ...transfer.data, fromLocationId: 'location:elsewhere' } }))).not.toContain(
    'Player',
  )
  expect(read(seen, witness({ text: 'irrelevant replacement' }))).not.toContain('Player')
  expect(
    characterExecutionResult({
      ...input,
      events: [...prefix, seen, { eventType: 'observation.remove', eventVersion: 1, data: { id: 'saw-cup' } }],
    }).description,
  ).not.toContain('Player')
  const items = characterVisibleItems(input.manifest, [...prefix, seen], actorId, [
    actorId,
    brandId('character:player', 'CharacterId'),
  ])
  expect(JSON.stringify(items)).not.toContain('entity:cup')
})

it('does not reveal an unobserved holder or invent a refusal of consent', () => {
  const result = characterExecutionResult({ ...input, events: [...input.events, transfer] })
  expect(result.description).not.toMatch(/Player|同意|权限/)
})

it('ignores another observer and an own observation that predates the latest transfer', () => {
  const observed = (observerId: string) => ({
    eventType: 'observation.upsert',
    eventVersion: 1,
    data: { id: 'seen:' + observerId, value: { observerId, content: { interaction: transfer.data } } },
  })
  const events = [...input.events, observed(actorId), transfer, observed('character:bob')]
  expect(characterExecutionResult({ ...input, events }).description).not.toContain('Player')
})

it.each([
  ['NOT_CO_LOCATED', '不在同一个地方'],
  ['ITEM_NOT_HELD', '不由你保管'],
  ['CONSENT_REQUIRED', '尚未获得同意'],
  ['CONSENT_DENIED', '没有同意'],
])('keeps the concrete meaning of %s', (reason, expected) => {
  expect(characterExecutionResult({ ...input, reason }).description).toContain(expected)
})

it('describes an absent target without claiming omniscient knowledge of hidden locations', () => {
  expect(
    characterExecutionResult({
      ...input,
      action: { ...input.action, parameters: { targetRef: { kind: 'entity', id: 'entity:absent' } } },
    }).description,
  ).toContain('你面前找不到')
})

it('uses the author-declared Entity label instead of the runtime identity when one exists', () => {
  const named = {
    ...world.manifest,
    entities: world.manifest.entities.map(entity =>
      entity.entityId === 'entity:cup' ? { ...entity, name: '茶杯' } : entity,
    ),
  }
  const description = characterExecutionResult({
    ...input,
    manifest: named,
    status: 'accepted',
    reason: null,
    action: {
      actionType: 'interact',
      parameters: { targetRef: { kind: 'entity', id: 'entity:cup' }, definitionRef: { id: 'pack:use', version: 1 } },
    },
  }).description
  expect(description).toBe('茶杯现在是：cup。')
  expect(description).not.toContain('entity:cup')
})

it('reports a pack-defined state change by its new kind, in wording that also reads well for observers', () => {
  const cooked = {
    eventType: 'entity.upsert',
    eventVersion: 1,
    data: { entityId: 'entity:cup', locationId: 'location:room', kind: '一杯热可可' },
  }
  const result = characterExecutionResult({
    ...input,
    events: [...input.events, cooked],
    status: 'accepted',
    reason: null,
    action: {
      actionType: 'interact',
      parameters: {
        targetRef: { kind: 'entity', id: 'entity:cup' },
        definitionRef: { id: 'pack:cook', version: 1 },
      },
    },
  })
  expect(result.description).toMatch(/现在是：一杯热可可。$/u)
  expect(result.description).not.toMatch(/你|执行交互/u)
})
