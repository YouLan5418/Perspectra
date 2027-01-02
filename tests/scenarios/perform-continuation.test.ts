import { executionInstruction } from '@perspectra/providers/chat'
import { characterExecutionResult } from '../../apps/host/src/runtime/execution-feedback.ts'
import { officialCharacterLoop } from '@perspectra/providers/character-loop'
import { coreAdapter } from '../support/core-adapter.ts'
import Ajv from 'ajv'
import { prepareToolCall } from '../../packages/providers/src/chat/character-turn-call.ts'
import { DatabaseSync } from 'node:sqlite'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { withTestBoundaries, type TestBoundaries } from '@perspectra/core'
import { CharacterViewBuilder } from '@perspectra/core/store'
import {
  publicationSourceText,
  checkExpressionPolicy,
  parseExpressionSegments,
  type ExpressionSegment,
} from '@perspectra/sdk/contracts'
import { DeterministicPresenter } from '@perspectra/providers/presentation'
import { playerTranscript } from '../../apps/host/src/runtime/player-transcript.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import type { HostState } from '../../apps/host/src/runtime/http-server.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { brandId, hashWorldJson, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { createCoreRulebookRegistry, currentEntityState, currentLocation } from '@perspectra/core/kernel'
import { CharacterRuntimeAvailabilityService, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { startFakeProvider } from '../support/fake-provider.ts'
import { executeWorldRound } from '../../packages/core/src/application/world-round-execution.ts'
import { observationSource } from '../../packages/core/src/application/deferred-work.ts'
import { characterTurnCall, completeTurnTools, createChatProvider } from '@perspectra/providers/chat'
import { CharacterTurn, type CharacterTurnRequest } from '../../packages/core/src/application/character-turn.ts'
import { frozenInteractionWorld, basicInteractionPackage } from '../fixtures/frozen-interaction-world.ts'
import { decideWithFormatRetry } from '../../apps/host/src/runtime/decision-format.ts'

const cleanup: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) close()
})
const npc = brandId('character:npc', 'CharacterId')
const repairedSpeech = { decision: 'publish', segments: [{ type: 'speech', text: '修正后的回应' }] }
const take = {
  decision: 'perform',
  actionType: 'interact',
  parameters: {
    targetRef: { kind: 'entity', id: 'entity:cup' },
    bindingId: 'binding:entity:cup:base:take',
    definitionRef: { id: 'base:take', version: 1 },
    arguments: {},
  },
}

it.each([true, false])('uses the publication choice for this activation only (batch=%s)', async batch => {
  let calls = 0
  const f = fixture(
    async ({ request }) => {
      calls++
      if (request.afterPublication) return { decision: 'abstain' }
      const endTurn = calls === 1
      return batch
        ? { ops: [{ kind: 'express', segments: repairedSpeech.segments, endTurn }] }
        : { ...repairedSpeech, endTurn }
    },
    [],
    { continueAfterPublish: true },
  )
  expect(await f.turn.run(npc, { maxModelCalls: 3 })).toMatchObject({ status: 'published', calls: 1 })
  expect(JSON.stringify(f.store.readEvents(f.address))).not.toContain('endTurn')
  expect(await f.turn.run(npc, { maxModelCalls: 3 })).toMatchObject({ status: 'abstained', calls: 2 })
  expect(calls).toBe(3)
})

it('continues from a committed expression to one action and its result within three calls', async () => {
  let calls = 0
  const f = fixture(
    async ({ request }) => {
      calls++
      if (calls === 1) {
        expect(request.canContinueAfterPublish).toBe(true)
        return repairedSpeech
      }
      if (calls === 2) {
        expect(request.afterPublication).toBe(true)
        expect(request.result).toBeUndefined()
        expect(f.store.readEvents(f.address).filter(e => e.eventType === 'character.speak')).toHaveLength(1)
        expect(JSON.stringify(request.context.selfObservations)).toContain('修正后的回应')
        return take
      }
      expect(request.afterPublication).toBeUndefined()
      expect(request.canPerform).toBe(false)
      expect(request.result?.status).toBe('accepted')
      return { decision: 'abstain' }
    },
    [],
    { continueAfterPublish: true },
  )
  expect(await f.turn.run(npc, { maxModelCalls: 3 })).toMatchObject({
    status: 'abstained',
    calls: 3,
    performResult: { status: 'accepted' },
  })
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'entity.transferred')).toHaveLength(1)
})

it.each([false, true])('ends after publication with less than three calls available (enabled=%s)', async enabled => {
  let calls = 0
  const f = fixture(
    async ({ request }) => {
      calls++
      expect(request.canContinueAfterPublish ?? false).toBe(false)
      return repairedSpeech
    },
    [],
    { continueAfterPublish: enabled },
  )
  expect(await f.turn.run(npc, { maxModelCalls: 2 })).toMatchObject({ status: 'published', calls: 1 })
  expect(calls).toBe(1)
})

it('shows its own accepted speech once, as self history, not again as an observed action result', async () => {
  let second: CharacterTurnRequest | undefined
  let calls = 0
  const f = fixture(
    async ({ request }) => {
      calls++
      if (calls === 1) return repairedSpeech
      second = request
      return { decision: 'abstain' }
    },
    [],
    { continueAfterPublish: true },
  )
  await f.turn.run(npc, { maxModelCalls: 3 })
  expect(JSON.stringify(second!.context.selfObservations)).toContain('修正后的回应')
  expect(JSON.stringify(second!.context.observations)).not.toContain('修正后的回应')
})

it('ends on the second publication and never loops endlessly', async () => {
  const f = fixture(async () => repairedSpeech, [], { continueAfterPublish: true })
  expect(await f.turn.run(npc, { maxModelCalls: 8 })).toMatchObject({ status: 'published', calls: 2 })
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'character.speak')).toHaveLength(2)
})

it('keeps the first expression and discards a cancelled post-publication action', async () => {
  const controller = new AbortController()
  const f = fixture(
    async ({ request }) => {
      if (!request.afterPublication) return repairedSpeech
      controller.abort()
      return take
    },
    [],
    { continueAfterPublish: true },
  )
  expect(await f.turn.run(npc, { maxModelCalls: 3, signal: controller.signal })).toMatchObject({
    status: 'interrupted',
    calls: 2,
  })
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'character.speak')).toHaveLength(1)
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'entity.transferred')).toHaveLength(0)
})

it('does not continue when formatting the first publication consumes its remaining action budget', async () => {
  let requests = 0
  const f = fixture(
    async ({ request, signal, reserveFormatRetry: reserve }) =>
      decideWithFormatRetry(
        characterTurnCall(request),
        async () => (++requests === 1 ? { ...repairedSpeech, scope: 'private' } : repairedSpeech),
        signal,
        reserve,
      ),
    [],
    { continueAfterPublish: true },
  )
  expect(await f.turn.run(npc, { maxModelCalls: 3 })).toMatchObject({ status: 'published', calls: 2 })
  expect(requests).toBe(2)
})

it('preserves publication and action when the third output is malformed and there is no repair margin', async () => {
  let calls = 0
  const f = fixture(
    async ({ request, signal, reserveFormatRetry: reserve }) =>
      decideWithFormatRetry(
        characterTurnCall(request),
        async () => {
          calls++
          if (calls === 1) return repairedSpeech
          if (calls === 2) return take
          return { decision: 'publish', segments: ['speech:非法片段形状'] }
        },
        signal,
        reserve,
      ),
    [],
    { continueAfterPublish: true },
  )
  expect(await f.turn.run(npc, { maxModelCalls: 3 })).toMatchObject({
    status: 'failed',
    failure: 'invalid_output',
    calls: 3,
    performResult: { status: 'accepted' },
  })
  expect(calls).toBe(3)
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'character.speak')).toHaveLength(1)
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'entity.transferred')).toHaveLength(1)
  expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBe(npc)
})

function fixture(
  decide: ConstructorParameters<typeof CharacterTurn>[0]['decide'],
  extra: WorldEventDraft[] = [],
  limits: {
    publicationCharacters?: number
    activationTimeoutMs?: number
    continueAfterPublish?: boolean
    beforeActionExpression?: boolean
    allowUnrelatedCommits?: boolean
    onCommitted?: () => Promise<void>
    loop?: ConstructorParameters<typeof CharacterTurn>[0]['loop']
    batchEnabled?: () => boolean
    projectContext?: NonNullable<ConstructorParameters<typeof CharacterTurn>[0]['projectContext']>
    queries?: NonNullable<ConstructorParameters<typeof CharacterTurn>[0]['queries']>
    onReceipts?: NonNullable<ConstructorParameters<typeof CharacterTurn>[0]['onReceipts']>
    resolveAction?: NonNullable<ConstructorParameters<typeof CharacterTurn>[0]['resolveAction']>
  } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), 'perform-prototype-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  const availability = new CharacterRuntimeAvailabilityService(path)
  cleanup.push(() => {
    availability.close()
    leases.close()
    store.close()
  })
  const world = frozenInteractionWorld()
  const address = world.manifest.address
  const genesisEvents = [...world.genesisEvents, ...extra]
  store.activateBranch({
    ...world,
    genesisEvents,
    genesisHash: hashWorldJson('world-genesis-plan', genesisEvents),
    address,
    transactionId: brandId('transaction:genesis', 'TransactionId'),
    roundId: brandId('round:genesis', 'InteractionRoundId'),
    correlationId: 'test',
  })
  const turn = new CharacterTurn({
    executionInstruction,
    executionResult: characterExecutionResult,
    loop: officialCharacterLoop,
    ...limits,
    address,
    store,
    leases,
    availability,
    rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
    decide,
  })
  return { turn, store, address, directory, leases }
}

const playerElsewhere: WorldEventDraft[] = [
  {
    eventType: 'character.moved',
    eventVersion: 1,
    data: { characterId: 'character:player', fromLocationId: 'location:room', toLocationId: 'location:next' },
  },
  { eventType: 'scene.member_left', eventVersion: 1, data: { sceneId: 'scene:room', characterId: 'character:player' } },
]
const unreachableSpeech = {
  decision: 'publish',
  scope: 'private',
  addresseeIds: ['character:player'],
  segments: [{ type: 'speech', text: '场外秘密不能传播' }],
}

it('returns failed delivery to the NPC and permits its own movement and result-based expression', async () => {
  let calls = 0
  const f = fixture(async ({ request }) => {
    if (++calls === 1) return unreachableSpeech
    expect(request.continuation).toBe(true)
    if (calls === 2) {
      expect(request.result).toMatchObject({ status: 'rejected', action: { actionType: 'speak' } })
      expect(request.result?.description).toContain('没有传达给任何收件人')
      expect(JSON.stringify(request.result)).not.toContain('SPEECH_RECIPIENT_UNREACHABLE')
      expect(request.canPerform).toBe(true)
      return { decision: 'perform', actionType: 'move', parameters: { locationId: 'location:next' } }
    }
    expect(request.result).toMatchObject({ status: 'accepted', action: { actionType: 'move' } })
    return { decision: 'publish', segments: [{ type: 'speech', text: '我到下一间房了。' }] }
  }, playerElsewhere)
  expect(await f.turn.run(npc, { maxModelCalls: 3 })).toMatchObject({ status: 'published', calls: 3 })
  const events = f.store.readEvents(f.address)
  expect(events.filter(event => event.eventType === 'action.rejected')).toHaveLength(1)
  expect(
    events.filter(
      event => event.eventType === 'character.moved' && (event.data as WorldJsonObject).characterId === npc,
    ),
  ).toHaveLength(1)
  expect(events.filter(event => event.eventType === 'character.speak')).toHaveLength(1)
  expect(JSON.stringify(events.filter(event => event.eventType === 'observation.upsert'))).not.toContain(
    '场外秘密不能传播',
  )
  const rejected = events.find(event => event.eventType === 'action.rejected')!
  expect(
    events
      .filter(event => event.transactionId === rejected.transactionId && event.eventType === 'observation.upsert')
      .map(event => ((event.data as WorldJsonObject).value as WorldJsonObject).observerId),
  ).toEqual([npc])
})

it.each([1, 2, 8])('bounds rejected speech recovery by its call budget and one retry (budget=%s)', async budget => {
  const f = fixture(async () => unreachableSpeech, playerElsewhere)
  expect(await f.turn.run(npc, { maxModelCalls: budget })).toMatchObject({
    status: 'failed',
    calls: Math.min(budget, 2),
  })
  const events = f.store.readEvents(f.address)
  expect(events.filter(event => event.eventType === 'character.speak')).toHaveLength(0)
  expect(events.filter(event => event.eventType === 'action.rejected')).toHaveLength(Math.min(budget, 2))
})

it('does not execute the attached operation after its pre-action speech fails delivery', async () => {
  let calls = 0
  const { decision: _decision, ...before } = unreachableSpeech
  const f = fixture(
    async ({ request }) => {
      if (++calls === 1) return { ...take, before }
      expect(request.result).toMatchObject({ status: 'rejected', action: { actionType: 'speak' } })
      return { decision: 'abstain' }
    },
    playerElsewhere,
    { beforeActionExpression: true },
  )
  expect(await f.turn.run(npc, { maxModelCalls: 2 })).toMatchObject({ status: 'abstained', calls: 2 })
  expect(f.store.readEvents(f.address).some(event => event.eventType === 'entity.transferred')).toBe(false)
})

it('preserves a committed operation while recovering from an unreachable result expression', async () => {
  let calls = 0
  const f = fixture(async ({ request }) => {
    if (++calls === 1) return take
    if (calls === 2) return unreachableSpeech
    expect(request.canPerform).toBe(false)
    expect(request.result).toMatchObject({ status: 'rejected', action: { actionType: 'speak' } })
    return { decision: 'abstain' }
  }, playerElsewhere)
  expect(await f.turn.run(npc, { maxModelCalls: 3 })).toMatchObject({
    status: 'abstained',
    calls: 3,
    performResult: { status: 'accepted' },
  })
  expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBe(npc)
})

it('stops a cancelled recovery and does not expand the implicit call budget', async () => {
  const controller = new AbortController()
  const cancelled = fixture(async () => unreachableSpeech, playerElsewhere, {
    onCommitted: async () => {
      controller.abort()
    },
  })
  expect(await cancelled.turn.run(npc, { maxModelCalls: 3, signal: controller.signal })).toMatchObject({
    status: 'interrupted',
    calls: 1,
  })
  let calls = 0
  const bounded = fixture(async ({ request }) => {
    if (++calls === 1) return unreachableSpeech
    expect(request.canPerform).toBe(false)
    return { decision: 'abstain' }
  }, playerElsewhere)
  expect(await bounded.turn.run(npc)).toMatchObject({ status: 'abstained', calls: 2 })
})

// The tool no longer lists who is present (it must stay the same across steps), so the host refuses the delivery and
// the next call explains it, instead of a schema repair.
it('explains an out-of-scene recipient on the next call without publishing the rejected words', async () => {
  let requests = 0
  const f = fixture(
    async ({ request, signal, reserveFormatRetry: reserve }) =>
      decideWithFormatRetry(
        characterTurnCall(request),
        async () => {
          if (++requests === 1) return unreachableSpeech
          expect(request.result).toMatchObject({ status: 'rejected', action: { actionType: 'speak' } })
          expect(String(request.result?.instruction)).toContain('没有传达给收件人')
          return repairedSpeech
        },
        signal,
        reserve,
      ),
    playerElsewhere,
  )
  expect(await f.turn.run(npc, { maxModelCalls: 2 })).toMatchObject({ status: 'published', calls: 2 })
  expect(
    f.store
      .readEvents(f.address)
      .filter(event => event.eventType === 'character.speak')
      .map(event => event.data),
  ).toEqual([expect.objectContaining({ segments: repairedSpeech.segments })])
})

it('commits a private pre-action expression, one action and a result-based expression in two model calls', async () => {
  let calls = 0
  const before = {
    segments: [{ type: 'speech', text: '敏感开场：我现在拿起杯子。' }],
    scope: 'private',
    addresseeIds: ['character:player'],
  }
  const f = fixture(
    async ({ request }) => {
      if (++calls === 1) {
        expect(request.canExpressBeforeAction).toBe(true)
        for (const call of [characterTurnCall(request), prepareToolCall(request)]) {
          expect(new Ajv({ strict: false }).compile(call.schema)({ ...take, before })).toBe(true)
          expect(
            new Ajv({ strict: false }).compile(call.schema)({ ...take, before: { ...before, scope: 'scene_public' } }),
          ).toBe(false)
        }
        return { ...take, before }
      }
      // Still offered so the tool stays the same; the step cannot perform, so a `before` would be refused.
      expect(request.canPerform).toBe(false)
      expect(request.result?.status).toBe('accepted')
      expect(JSON.stringify(request.context.selfObservations)).toContain('敏感开场')
      expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBe(npc)
      return { decision: 'publish', segments: [{ type: 'speech', text: '现在已经拿到了。' }] }
    },
    [],
    { beforeActionExpression: true },
  )
  expect(await f.turn.run(npc, { maxModelCalls: 2 })).toMatchObject({
    status: 'published',
    calls: 2,
    performResult: { status: 'accepted' },
  })
  const events = f.store.readEvents(f.address)
  const first = events.findIndex(e => e.eventType === 'character.speak'),
    transfer = events.findIndex(e => e.eventType === 'entity.transferred')
  expect(first).toBeLessThan(transfer)
  expect(transfer).toBeLessThan(events.findLastIndex(e => e.eventType === 'character.speak'))
  expect(events.filter(e => e.eventType === 'entity.transferred')).toHaveLength(1)
  const bob = new CharacterViewBuilder(f.store).rebuildAt(
    f.address,
    brandId('character:bob', 'CharacterId'),
    f.store.head(f.address).headSeq,
  )
  expect(JSON.stringify(bob.observations)).not.toContain('敏感开场')
})

it('keeps the pre-action expression when the controlled action is rejected and returns the actual failure', async () => {
  const f = fixture(
    async ({ request }) => {
      if (!request.continuation)
        return {
          ...take,
          parameters: { ...take.parameters, bindingId: 'missing' },
          before: { segments: [{ type: 'speech', text: '我试试看。' }] },
        }
      expect(request.result?.status).toBe('rejected')
      return { decision: 'publish', segments: [{ type: 'speech', text: '没能拿到。' }] }
    },
    [],
    { beforeActionExpression: true },
  )
  expect(await f.turn.run(npc, { maxModelCalls: 2 })).toMatchObject({
    status: 'published',
    calls: 2,
    performResult: { status: 'rejected' },
  })
  const events = f.store.readEvents(f.address)
  expect(events.filter(e => e.eventType === 'character.speak')).toHaveLength(2)
  expect(events.filter(e => e.eventType === 'entity.transferred')).toHaveLength(0)
})

it('retains the pre-action expression and committed operation when result expression fails', async () => {
  const f = fixture(
    async ({ request }) =>
      request.continuation
        ? { decision: 'publish', segments: [] }
        : { ...take, before: { segments: [{ type: 'speech', text: '我现在试试。' }] } },
    [],
    { beforeActionExpression: true },
  )
  expect(await f.turn.run(npc, { maxModelCalls: 2 })).toMatchObject({
    status: 'failed',
    failure: 'invalid_output',
    calls: 2,
    performResult: { status: 'accepted' },
  })
  const events = f.store.readEvents(f.address)
  expect(events.filter(e => e.eventType === 'character.speak')).toHaveLength(1)
  expect(events.filter(e => e.eventType === 'entity.transferred')).toHaveLength(1)
  expect(currentEntityState(events, 'entity:cup')?.holderId).toBe(npc)
})

it('rejects a pre-generated post-action expression before any commit', async () => {
  const decision = {
    ...take,
    before: { segments: [{ type: 'speech', text: '我试试看。' }] },
    after: { segments: [{ type: 'speech', text: '拿到了。' }] },
  }
  const f = fixture(
    async ({ request }) => {
      for (const call of [characterTurnCall(request), prepareToolCall(request)])
        expect(new Ajv({ strict: false }).compile(call.schema)(decision)).toBe(false)
      return decision
    },
    [],
    { beforeActionExpression: true },
  )
  const head = f.store.head(f.address)
  expect(await f.turn.run(npc)).toMatchObject({ status: 'failed', failure: 'invalid_output' })
  expect(f.store.head(f.address)).toEqual(head)
})

it.each([false, true])('rejects malformed pre-action expressions before any commit (enabled=%s)', async enabled => {
  const f = fixture(
    async () => ({
      ...take,
      before: {
        segments: [{ type: 'speech', text: '不应提交' }],
        scope: 'private',
        addresseeIds: ['character:hidden'],
      },
    }),
    [],
    { beforeActionExpression: enabled },
  )
  const head = f.store.head(f.address)
  expect(await f.turn.run(npc)).toMatchObject({ status: 'failed', failure: 'invalid_output' })
  expect(f.store.head(f.address)).toEqual(head)
})

it('cannot pre-publish and act without a reserved result call', async () => {
  const f = fixture(
    async ({ request }) => {
      expect(request.canPerform).toBe(false)
      return { ...take, before: { segments: [{ type: 'speech', text: '预算不足不应发布' }] } }
    },
    [],
    { beforeActionExpression: true },
  )
  const head = f.store.head(f.address)
  expect(await f.turn.run(npc, { maxModelCalls: 1 })).toMatchObject({ status: 'failed', failure: 'invalid_output' })
  expect(f.store.head(f.address)).toEqual(head)
})

it('stops after the committed pre-action expression when interrupted before execution', async () => {
  const controller = new AbortController()
  const f = fixture(async () => ({ ...take, before: { segments: [{ type: 'speech', text: '即将尝试。' }] } }), [], {
    beforeActionExpression: true,
    onCommitted: async () => {
      controller.abort()
    },
  })
  expect(await f.turn.run(npc, { maxModelCalls: 2, signal: controller.signal })).toMatchObject({
    status: 'interrupted',
    calls: 1,
  })
  const events = f.store.readEvents(f.address)
  expect(events.filter(e => e.eventType === 'character.speak')).toHaveLength(1)
  expect(events.filter(e => e.eventType === 'entity.transferred')).toHaveLength(0)
})

it.each([characterTurnCall, prepareToolCall])(
  'rejects audience contradictions and missing interaction arguments before execution',
  async call => {
    const f = fixture(async ({ request }) => {
      const validate = new Ajv({ strict: false }).compile(call(request).schema)
      for (const value of [
        { ...repairedSpeech, scope: 'direct' },
        { ...repairedSpeech, scope: 'private', addresseeIds: [] },
        { ...repairedSpeech, scope: 'scene_public', addresseeIds: ['character:player'] },
        {
          ...take,
          parameters: {
            targetRef: take.parameters.targetRef,
            bindingId: take.parameters.bindingId,
            definitionRef: take.parameters.definitionRef,
          },
        },
      ])
        expect(validate(value)).toBe(false)
      expect(validate({ ...repairedSpeech, scope: 'private', addresseeIds: ['character:player'] })).toBe(true)
      expect(validate({ ...repairedSpeech, addresseeIds: ['character:player'] })).toBe(true)
      return { decision: 'abstain' }
    })
    expect(await f.turn.run(npc)).toMatchObject({ status: 'abstained', calls: 1 })
  },
)

it('repairs ordinary output once, counts the call and never publishes the invalid expression', async () => {
  let requests = 0
  const f = fixture(async ({ request, signal, reserveFormatRetry: reserve }) =>
    decideWithFormatRetry(
      characterTurnCall(request),
      async () => (++requests === 1 ? { ...repairedSpeech, scope: 'direct' } : repairedSpeech),
      signal,
      reserve,
    ),
  )
  expect(await f.turn.run(npc, { maxModelCalls: 2 })).toMatchObject({ status: 'published', calls: 2 })
  expect(requests).toBe(2)
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'character.speak')).toHaveLength(1)
})

it('does not call a format repair beyond the activation budget', async () => {
  let requests = 0
  const f = fixture(async ({ request, signal, reserveFormatRetry: reserve }) =>
    decideWithFormatRetry(
      characterTurnCall(request),
      async () => {
        requests++
        return { ...repairedSpeech, scope: 'direct' }
      },
      signal,
      reserve,
    ),
  )
  expect(await f.turn.run(npc, { maxModelCalls: 1 })).toMatchObject({
    status: 'failed',
    failure: 'invalid_output',
    calls: 1,
  })
  expect(requests).toBe(1)
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'character.speak')).toHaveLength(0)
})

it('reserves a result continuation after repairing an action, or leaves it uncommitted', async () => {
  for (const budget of [2, 3]) {
    let requests = 0
    const f = fixture(async ({ request, signal, reserveFormatRetry: reserve }) =>
      decideWithFormatRetry(
        characterTurnCall(request),
        async () => {
          requests++
          if (request.continuation) return repairedSpeech
          return requests === 1
            ? { ...take, parameters: { ...take.parameters, arguments: undefined } as unknown as WorldJsonObject }
            : take
        },
        signal,
        reserve,
      ),
    )
    const result = await f.turn.run(npc, { maxModelCalls: budget })
    expect(result).toMatchObject({ status: budget === 2 ? 'budget_exhausted' : 'published', calls: budget })
    expect(requests).toBe(budget)
    expect(f.store.readEvents(f.address).filter(e => e.eventType === 'entity.transferred')).toHaveLength(
      budget === 2 ? 0 : 1,
    )
  }
})

it('keeps a committed action when both continuation outputs have invalid audiences', async () => {
  let requests = 0
  const f = fixture(async ({ request, signal, reserveFormatRetry: reserve }) =>
    decideWithFormatRetry(
      characterTurnCall(request),
      async () => {
        requests++
        return request.continuation ? { ...repairedSpeech, scope: 'direct' } : take
      },
      signal,
      reserve,
    ),
  )
  expect(await f.turn.run(npc, { maxModelCalls: 3 })).toMatchObject({
    status: 'failed',
    failure: 'invalid_output',
    calls: 3,
    performResult: { status: 'accepted' },
  })
  expect(requests).toBe(3)
  expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBe(npc)
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'entity.transferred')).toHaveLength(1)
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'character.speak')).toHaveLength(0)
})

it('commits perform before continuation, then publishes the result-aware expression', async () => {
  let calls = 0
  const f = fixture(async ({ request }) => {
    if (++calls === 1) return take
    expect(request.result?.status).toBe('accepted')
    expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBe(npc)
    expect(f.store.readEvents(f.address).filter(event => event.eventType === 'character.speak')).toHaveLength(0)
    expect(JSON.stringify(characterTurnCall(request).schema)).not.toContain('"const":"perform"')
    return {
      decision: 'publish',
      segments: [
        { type: 'narration', text: '低头看了看手里的杯子。' },
        { type: 'speech', text: '拿到了。' },
      ],
    }
  })
  expect(await f.turn.run(npc)).toMatchObject({ status: 'published', calls: 2, performResult: { status: 'accepted' } })
  const events = f.store.readEvents(f.address)
  expect(events.filter(event => event.eventType === 'entity.transferred')).toHaveLength(1)
  expect(events.find(event => event.eventType === 'entity.transferred')!.seq).toBeLessThan(
    events.find(event => event.eventType === 'character.speak')!.seq,
  )
})

it('can execute a second bounded operation after seeing the first result, then publish after the second', async () => {
  let calls = 0
  const drop = {
    decision: 'perform',
    actionType: 'interact',
    parameters: {
      targetRef: { kind: 'entity', id: 'entity:cup' },
      bindingId: 'binding:entity:cup:base:drop',
      definitionRef: { id: 'base:drop', version: 1 },
      arguments: {},
    },
  }
  const f = fixture(async ({ request }) => {
    calls++
    if (calls === 1) {
      expect(request.canPerform).toBe(true)
      return take
    }
    if (calls === 2) {
      expect(request.result?.status).toBe('accepted')
      expect(request.canPerform).toBe(true)
      expect(JSON.stringify(characterTurnCall(request).schema)).toContain('"const":"perform"')
      expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBe(npc)
      return drop
    }
    expect(request.result?.status).toBe('accepted')
    expect(request.canPerform).toBe(false)
    expect(JSON.stringify(characterTurnCall(request).schema)).not.toContain('"const":"perform"')
    expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBeNull()
    return { decision: 'publish', segments: [{ type: 'speech', text: '拿起来看了看，又放回原处。' }] }
  })
  expect(await f.turn.run(npc, { maxCalls: 3 })).toMatchObject({
    status: 'published',
    calls: 3,
    performResult: { status: 'accepted', action: { parameters: { definitionRef: { id: 'base:drop' } } } },
  })
  const events = f.store.readEvents(f.address)
  const transfers = events.filter(event => event.eventType === 'entity.transferred')
  expect(transfers).toHaveLength(2)
  expect(transfers[1]!.seq).toBeLessThan(events.find(event => event.eventType === 'character.speak')!.seq)
})

it('returns a real rejection before the character reacts, without changing possession', async () => {
  let calls = 0
  const f = fixture(async ({ request }) => {
    if (++calls === 1)
      return {
        ...take,
        parameters: {
          ...take.parameters,
          definitionRef: { id: 'base:give', version: 1 },
          bindingId: 'binding:entity:cup:base:give',
          arguments: { recipientId: 'character:player' },
        },
      }
    expect(request.result?.status).toBe('rejected')
    expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBeNull()
    return { decision: 'publish', segments: [{ type: 'speech', text: '我还没拿到它呢。' }] }
  })
  expect(await f.turn.run(npc)).toMatchObject({ status: 'published', performResult: { status: 'rejected' } })
  expect(f.store.readEvents(f.address).some(event => event.eventType === 'entity.transferred')).toBe(false)
})

it('rechecks a stale item proposal against the latest possession before execution', async () => {
  let calls = 0
  const f = fixture(async ({ request }) => {
    calls++
    if (request.continuation) return { decision: 'abstain' }
    return take
  })
  expect(await f.turn.run(npc)).toMatchObject({ status: 'abstained', performResult: { status: 'accepted' } })
  expect(await f.turn.run(npc)).toMatchObject({ status: 'abstained', performResult: { status: 'rejected' } })
  expect(calls).toBe(4)
  const events = f.store.readEvents(f.address)
  expect(events.filter(event => event.eventType === 'entity.transferred')).toHaveLength(1)
  expect(currentEntityState(events, 'entity:cup')?.holderId).toBe(npc)
})

it('prepares and commits a dynamic decision with one history read and one authorized view build', async () => {
  const f = fixture(
    async ({ request }) => {
      expect(history).toHaveBeenCalledTimes(1)
      expect(views).toHaveBeenCalledTimes(1)
      expect(request.context.character).toMatchObject({ characterId: npc, locationId: 'location:room' })
      expect(request.context.affordances).not.toEqual([])
      return repairedSpeech
    },
    [],
    { allowUnrelatedCommits: true },
  )
  const history = vi.spyOn(f.store, 'readEventPrefix')
  const views = vi.spyOn(CharacterViewBuilder.prototype, 'readFieldsFromEvents')
  const bundles = vi.spyOn(CharacterViewBuilder.prototype, 'rebuildFromEvents')
  expect(await f.turn.run(npc)).toMatchObject({ status: 'published', calls: 1 })
  expect(history).toHaveBeenCalledTimes(1)
  expect(views).toHaveBeenCalledTimes(1)
  expect(views.mock.calls[0]![3]).toBe(history.mock.results[0]!.value)
  expect(bundles).not.toHaveBeenCalled()
})

it.each([
  [false, false],
  [true, false],
  [false, true],
] as const)(
  'rechecks the authorized view after acquiring the writer lease (dynamic=%s, revision change=%s)',
  async (allowUnrelatedCommits, revision) => {
    const update = (revision: number) => ({
      eventType: 'activity.updated',
      eventVersion: 1,
      data: {
        activityKey: 'test',
        operation: 'update',
        actorId: npc,
        state: { id: 'instance', revision, game: { active: true } },
      },
    })
    let encoded = false
    const f = fixture(
      async ({ request, signal }) => {
        if (!revision) return { decision: 'publish', segments: [{ type: 'speech', text: '基于旧观察的答复' }] }
        const checked = await decideWithFormatRetry(characterTurnCall(request), async () => take, signal)
        encoded = true
        return checked
      },
      revision ? [update(1)] : [],
      { allowUnrelatedCommits },
    )
    const acquire = f.leases.acquire.bind(f.leases)
    let injected = false
    let injectedCommit: Promise<unknown> | undefined
    f.leases.acquire = (address, ownerId, ttlMs) => {
      if (!injected && ownerId.startsWith('character-turn:')) {
        injected = true
        const external = acquire(address, 'external-writer-before-lease-check')
        const head = f.store.head(address)
        injectedCommit = f.store.commitRound({
          address,
          transactionId: brandId('transaction:lease-race', 'TransactionId'),
          roundId: brandId('round:lease-race', 'InteractionRoundId'),
          expectedHeadSeq: head.headSeq,
          expectedTick: head.tick,
          nextTick: head.tick + 1,
          events: [
            revision
              ? update(2)
              : {
                  eventType: 'observation.upsert',
                  eventVersion: 1,
                  data: {
                    id: 'observation:lease-race',
                    value: {
                      observerId: npc,
                      actionId: 'external:action',
                      content: {
                        actorId: 'character:player',
                        actionType: 'speak',
                        status: 'accepted',
                        speech: { characterId: 'character:player', text: '新的可见信息' },
                      },
                    },
                  },
                },
            {
              eventType: 'world.tick-advanced',
              eventVersion: 1,
              data: { tick: head.tick + 1, roundId: 'round:lease-race' },
            },
          ],
          outbox: [],
          writerFencingToken: external.fencingToken,
          correlationId: 'lease-race',
        })
        f.leases.release(address, external.ownerId, external.fencingToken)
      }
      return acquire(address, ownerId, ttlMs)
    }

    const result = await f.turn.run(npc)
    await injectedCommit
    expect(injected).toBe(true)
    expect(encoded).toBe(revision)
    if (revision) {
      const events = f.store.readEvents(f.address)
      expect(events.filter(e => e.eventType === 'activity.updated').map(e => e.data)).toMatchObject([
        { state: { revision: 1 } },
        { state: { revision: 2 } },
      ])
      expect(events.filter(e => e.eventType === 'entity.transferred' || e.eventType === 'action.resolved')).toEqual([])
    }
    expect(result.status).toBe('stale')
    expect(f.store.readEvents(f.address).filter(event => event.eventType === 'character.speak')).toHaveLength(0)
    const next = acquire(f.address, 'writer-after-stale-result')
    expect(f.leases.release(f.address, next.ownerId, next.fencingToken)).toBe(true)
  },
)

it.each(['throw', 'second-operation', 'mixed-draft', 'abstain', 'cancel'] as const)(
  'keeps the committed operation when continuation is %s',
  async mode => {
    const controller = new AbortController()
    let calls = 0
    const f = fixture(async () => {
      if (++calls === 1) return take
      if (mode === 'throw') throw new Error('provider unavailable')
      if (mode === 'cancel') {
        controller.abort()
        return { decision: 'publish', segments: [{ type: 'speech', text: 'late' }] }
      }
      if (mode === 'second-operation') return take
      if (mode === 'mixed-draft')
        return { decision: 'publish', parameters: take.parameters, segments: [{ type: 'speech', text: 'done' }] }
      return { decision: 'abstain' }
    })
    const result = await f.turn.run(npc, { signal: controller.signal })
    expect(result.status).toBe(mode === 'abstain' ? 'abstained' : mode === 'cancel' ? 'interrupted' : 'failed')
    const events = f.store.readEvents(f.address)
    expect(currentEntityState(events, 'entity:cup')?.holderId).toBe(npc)
    expect(events.filter(event => event.eventType === 'entity.transferred')).toHaveLength(1)
    expect(events.some(event => event.eventType === 'character.speak')).toBe(false)
  },
)

it('does not dispatch a continuation beyond the call budget', async () => {
  const f = fixture(async () => take)
  expect(await f.turn.run(npc, { maxCalls: 1 })).toMatchObject({
    status: 'budget_exhausted',
    calls: 1,
    performResult: { status: 'accepted' },
  })
})

it('discards an unexecuted operation together with its prewritten success narrative', async () => {
  const f = fixture(async () => ({ ...take, narration: '已经把杯子拿稳了。' }))
  expect(await f.turn.run(npc)).toMatchObject({ status: 'failed', calls: 1 })
  expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBeNull()
})

it('does not accept a legacy performance payload inside perform parameters', async () => {
  const f = fixture(async () => ({
    ...take,
    parameters: { ...take.parameters, performance: { independent: ['smile'], onSuccess: [] } },
  }))
  const before = f.store.head(f.address).headSeq
  expect(await f.turn.run(npc)).toMatchObject({ status: 'failed' })
  expect(f.store.head(f.address).headSeq).toBe(before)
})

it('refreshes character and scene locations after moving, including the next activation, and uses only the new audience', async () => {
  let calls = 0
  const requests: CharacterTurnRequest[] = []
  const f = fixture(async ({ request }) => {
    requests.push(request)
    if (++calls === 1) return { decision: 'perform', actionType: 'move', parameters: { locationId: 'location:next' } }
    expect(currentLocation(f.store.readEvents(f.address), npc)).toBe('location:next')
    expect((request.context.scene as WorldJsonObject).locationId).toBe('location:next')
    // The new audience reaches the model through the scene; the tool stays the same.
    const people = ((request.context.scene as WorldJsonObject).people as WorldJsonObject[]).map(p => p.characterId)
    expect(people).not.toContain('character:player')
    return { decision: 'publish', segments: [{ type: 'narration', text: '环顾四周。' }] }
  })
  expect(await f.turn.run(npc)).toMatchObject({ status: 'published', calls: 2 })
  expect(await f.turn.run(npc)).toMatchObject({ status: 'published', calls: 1 })
  expect(requests.map(request => (request.context.character as WorldJsonObject).locationId)).toEqual([
    'location:room',
    'location:next',
    'location:next',
  ])
  expect(requests.map(request => (request.context.scene as WorldJsonObject).locationId)).toEqual([
    'location:room',
    'location:next',
    'location:next',
  ])
  const observations = f.store.readEvents(f.address).filter(event => event.eventType === 'observation.upsert')
  const expressions = observations
    .map(event => (event.data as WorldJsonObject).value as WorldJsonObject)
    .filter(value => (value.content as WorldJsonObject).actionType === 'speak')
  expect(expressions.map(value => value.observerId)).not.toContain('character:player')
})

it('keeps another character private observations out of both model calls', async () => {
  let calls = 0
  const f = fixture(
    async ({ request }) => {
      expect(JSON.stringify(request)).not.toContain('PLAYER_ONLY_SECRET')
      expect(JSON.stringify(request)).toContain('NPC_VISIBLE_REQUEST')
      return ++calls === 1 ? take : { decision: 'abstain' }
    },
    [
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'secret',
          value: {
            observerId: 'character:player',
            content: 'PLAYER_ONLY_SECRET',
          },
        },
      },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'visible',
          value: {
            observerId: npc,
            content: 'NPC_VISIBLE_REQUEST',
          },
        },
      },
    ],
  )
  expect(await f.turn.run(npc)).toMatchObject({ status: 'abstained', calls: 2 })
})

it('supports a pure expression without invoking perform or a continuation', async () => {
  const f = fixture(async () => ({ decision: 'publish', segments: [{ type: 'narration', text: '轻轻笑了笑。' }] }))
  expect(await f.turn.run(npc)).toMatchObject({ status: 'published', calls: 1 })
  const events = f.store.readEvents(f.address)
  expect(currentEntityState(events, 'entity:cup')?.holderId).toBeNull()
  expect(
    events.filter(event =>
      ['entity.transferred', 'character.moved', 'character.relation-started'].includes(event.eventType),
    ),
  ).toHaveLength(0)
})

it('ignores a late first decision when activation has been cancelled', async () => {
  const controller = new AbortController()
  const f = fixture(async () => {
    controller.abort()
    return take
  })
  const before = f.store.head(f.address).headSeq
  expect(await f.turn.run(npc, { signal: controller.signal })).toMatchObject({ status: 'interrupted', calls: 1 })
  expect(f.store.head(f.address).headSeq).toBe(before)
})

it.each(['before-perform', 'after-perform'] as const)(
  'drops a late provider answer on timeout %s without undoing committed effects',
  async stage => {
    const f = fixture(async ({ signal }) => {
      if (
        stage === 'after-perform' &&
        f.store.readEvents(f.address).some(event => event.eventType === 'entity.transferred')
      ) {
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
        return { decision: 'publish', segments: [{ type: 'speech', text: '迟到的回答。' }] }
      }
      if (stage === 'before-perform') {
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
      }
      return take
    })
    const before = f.store.head(f.address).headSeq
    const result = await f.turn.run(npc, { signal: AbortSignal.timeout(25) })
    expect(result).toMatchObject({ status: 'interrupted', calls: stage === 'before-perform' ? 1 : 2 })
    const events = f.store.readEvents(f.address)
    expect(events.filter(event => event.eventType === 'entity.transferred')).toHaveLength(
      stage === 'before-perform' ? 0 : 1,
    )
    expect(events.some(event => event.eventType === 'character.speak')).toBe(false)
    if (stage === 'before-perform') expect(f.store.head(f.address).headSeq).toBe(before)
    else expect(result.performResult).toMatchObject({ status: 'accepted' })
  },
)

it('publishes a directed continuation to a visible addressee after an executed operation', async () => {
  const f = fixture(async ({ request }) => {
    if (!request.continuation) return take
    const people = ((request.context.scene as WorldJsonObject).people as WorldJsonObject[]).map(p => p.characterId)
    expect(people).toContain('character:player')
    return { decision: 'publish', addresseeIds: ['character:player'], segments: [{ type: 'speech', text: '我到了。' }] }
  })
  const result = await f.turn.run(npc)
  expect(result).toMatchObject({ status: 'published', calls: 2, performResult: { status: 'accepted' } })
  const speech = f.store.readEvents(f.address).findLast(event => event.eventType === 'character.speak')!
  expect(speech.data).toMatchObject({ addresseeIds: ['character:player'], scope: 'direct' })
})

it('temporary tabletop handling keeps custody and later transfer authority with the custodian', async () => {
  let stage = 'acquire'
  const f = fixture(async ({ request }) => {
    if (stage === 'acquire') return request.continuation ? { decision: 'abstain' } : take
    if (stage === 'inspect')
      return {
        decision: 'publish',
        segments: [{ type: 'narration', text: '把杯子暂放桌上，松开手，让对方托起看一眼后放回；仍由自己保管。' }],
      }
    if (request.continuation) return { decision: 'abstain' }
    return {
      ...take,
      parameters: {
        ...take.parameters,
        definitionRef: { id: 'base:give', version: 1 },
        bindingId: 'binding:entity:cup:base:give',
        arguments: { recipientId: 'character:player' },
      },
    }
  })
  await f.turn.run(npc)
  stage = 'inspect'
  await f.turn.run(npc)
  let events = f.store.readEvents(f.address)
  expect(currentEntityState(events, 'entity:cup')?.holderId).toBe(npc)
  expect(events.filter(event => event.eventType === 'entity.transferred')).toHaveLength(1)
  // An observer's temporary physical handling grants no right to give/drop the object.
  stage = 'give'
  expect(await f.turn.run(brandId('character:bob', 'CharacterId'))).toMatchObject({
    performResult: { status: 'rejected' },
  })
  expect(await f.turn.run(npc)).toMatchObject({ performResult: { status: 'accepted' } })
  events = f.store.readEvents(f.address)
  expect(currentEntityState(events, 'entity:cup')?.holderId).toBe('character:player')
  expect(events.filter(event => event.eventType === 'entity.transferred')).toHaveLength(2)
})

it('preserves speech/narration alternation in one atomic publication, authorized views, memory and public UI', async () => {
  const segments: ExpressionSegment[] = [
    { type: 'speech', text: '先说一句。' },
    { type: 'narration', text: '轻轻点头。' },
    { type: 'speech', text: '再补一句（这是对白中的括号）。' },
    { type: 'narration', text: '目光停在杯子上。' },
  ]
  const player = brandId('character:player', 'CharacterId'),
    bob = brandId('character:bob', 'CharacterId')
  let calls = 0
  const f = fixture(async ({ request }) => {
    calls++
    const decision = { decision: 'publish', segments, addresseeIds: [player] }
    for (const call of [characterTurnCall(request), prepareToolCall(request)]) {
      const validate = new Ajv({ strict: false }).compile(call.schema)
      expect(validate(decision)).toBe(true)
    }
    return decision
  })
  const before = f.store.head(f.address)
  expect(await f.turn.run(npc)).toMatchObject({ status: 'published', calls: 1 })
  expect(calls).toBe(1)
  const events = f.store.readEvents(f.address)
  const publication = events.findLast(e => e.eventType === 'character.speak')!
  expect(publication.data).toMatchObject({ segments, scope: 'direct', addresseeIds: [player] })
  expect(publication.data).not.toHaveProperty('text')
  expect(events.filter(e => e.seq > before.headSeq && e.eventType === 'character.speak')).toHaveLength(1)
  expect(f.store.head(f.address).tick).toBe(before.tick + 1)
  expect(currentLocation(events, npc)).toBe('location:room')
  expect(currentEntityState(events, 'entity:cup')?.holderId).toBeNull()
  const builder = new CharacterViewBuilder(f.store)
  const playerView = builder.rebuildAt(f.address, player, f.store.head(f.address).headSeq)
  const npcView = builder.rebuildAt(f.address, npc, f.store.head(f.address).headSeq)
  expect(npcView.selfObservations.at(-1)?.content).toMatchObject({ segments })
  const observed = playerView.observations.find(o => JSON.stringify(o.value).includes('先说一句'))!
  expect((observed.value as WorldJsonObject).content).toMatchObject({ speech: { segments } })
  expect(JSON.stringify(builder.rebuildAt(f.address, bob, f.store.head(f.address).headSeq))).not.toContain('先说一句')
  const transcript = playerTranscript(playerView, new Map([[npc, 'NPC']]), player)
  expect(transcript.at(-1)).toMatchObject({
    segments,
    text: '先说一句。\n（轻轻点头。）\n再补一句（这是对白中的括号）。\n（目光停在杯子上。）',
  })
  const state = {
    transcript,
    world: { title: 'test', playerName: 'Player', npcNames: [] },
    busy: false,
    paused: false,
    error: false,
  } as unknown as HostState
  expect(projectPlayerView(state).history.at(-1)?.segments).toEqual(segments)
  const rendered = new DeterministicPresenter().render(
    { observationId: String(observed.id), value: observed.value },
    { locale: 'zh-CN' },
  )
  expect(rendered.text).toContain(transcript.at(-1)!.text)
  const memory = new AuthorizedSourceStore(join(f.directory, 'memory.sqlite'), f.store)
  try {
    for (const actor of [npc, player, bob])
      memory.catchUp(f.address, actor, f.store.head(f.address).headSeq, 'ordered-expression-test')
    const db = new DatabaseSync(join(f.directory, 'memory.sqlite'), { readOnly: true })
    try {
      const rows = db
        .prepare(
          'SELECT namespace_key,text_value,metadata_json,epistemic_kind FROM cognitive_memory_v2_sources WHERE text_value LIKE ?',
        )
        .all('%先说一句%')
      expect(rows).toHaveLength(2)
      for (const row of rows) {
        expect(row.epistemic_kind).toBe('reported_speech')
        expect(row.text_value).toBe(publicationSourceText(publication.data as WorldJsonObject))
        expect(JSON.parse(String(row.metadata_json)).segments).toEqual(segments)
        expect(String(row.namespace_key).endsWith(bob)).toBe(false)
      }
    } finally {
      db.close()
    }
  } finally {
    memory.close()
  }
  // Core receives the same authorized Source text, including the alternating order.
  const inputs: WorldJsonObject[] = []
  const core = coreAdapter(f.directory, f.address, async input => {
    inputs.push(input)
    if (input.operation === 'build')
      return {
        archive: { scope: input.scope!, sources: input.sources!, facts: [], episodes: [], observations: [] },
        index: { scope: input.scope!, units: [], vectors: [] },
      }
    return { delivery: [], deliveryTrace: { delivered: [], activityCoverage: [] } }
  })
  try {
    await core.refresh([player], new AbortController().signal, () => {})
    expect(JSON.stringify(inputs)).toContain(publicationSourceText(publication.data as WorldJsonObject))
  } finally {
    await core.close()
  }
})

it('rejects malformed, mixed, oversized and unauthorized segmented publications before commit', async () => {
  const valid = [{ type: 'speech', text: '你好' }]
  const cases = [
    { decision: 'publish', speech: '旧模型字段' },
    { decision: 'publish', segments: valid, narration: '混合字段' },
    { decision: 'publish', segments: [] },
    { decision: 'publish', segments: [{ type: 'speech', text: '  ' }] },
    { decision: 'publish', segments: [{ type: 'move', text: '去后室' }] },
    { decision: 'publish', segments: [{ type: 'speech', text: '你好', actorId: 'other' }] },
    {
      decision: 'publish',
      segments: [
        { type: 'speech', text: '字'.repeat(1001) },
        { type: 'narration', text: '字'.repeat(1000) },
      ],
    },
    { decision: 'publish', segments: valid, addresseeIds: ['character:npc'] },
    { decision: 'publish', segments: valid, addresseeIds: ['character:player', 'character:player'] },
    { decision: 'publish', segments: valid, addresseeIds: ['character:hidden'] },
  ]
  for (const raw of cases) {
    const f = fixture(async () => raw),
      before = f.store.head(f.address)
    expect(await f.turn.run(npc)).toMatchObject({ status: 'failed', failure: 'invalid_output' })
    expect(f.store.head(f.address)).toEqual(before)
  }
  const segments = [
    { type: 'narration', text: '字'.repeat(1000) },
    { type: 'speech', text: '字'.repeat(1000) },
  ]
  const f = fixture(async () => ({ decision: 'publish', segments }))
  expect(await f.turn.run(npc)).toMatchObject({ status: 'published' })
})

it('keeps activity expression permissions when segments alternate or repeat', () => {
  const segments = parseExpressionSegments([
    { type: 'narration', text: '点头' },
    { type: 'speech', text: '甲' },
    { type: 'narration', text: '微笑' },
  ])
  expect(() =>
    checkExpressionPolicy(segments, { speech: 'choices', speechChoices: ['甲'], narration: true }),
  ).not.toThrow()
  expect(() => checkExpressionPolicy(segments, { speech: 'none', narration: true })).toThrow('禁止')
  expect(() => checkExpressionPolicy(segments, { speech: 'free', narration: false })).toThrow('禁止')
  expect(() =>
    checkExpressionPolicy([...segments, { type: 'speech', text: '甲' }], {
      speech: 'choices',
      speechChoices: ['甲'],
      narration: true,
    }),
  ).toThrow('最多选择一项')
})

it('enforces the configured aggregate publication ceiling before committing expressions', async () => {
  const segments = [
    { type: 'speech', text: 'a'.repeat(1500) },
    { type: 'narration', text: 'b'.repeat(1000) },
  ]
  const allowed = fixture(
    async ({ request }) => {
      expect(request.context.publicationCharacters).toBe(3000)
      return { decision: 'publish', segments }
    },
    [],
    { publicationCharacters: 3000 },
  )
  expect(await allowed.turn.run(npc)).toMatchObject({ status: 'published' })
  const rejected = fixture(async () => ({ decision: 'publish', segments }), [], { publicationCharacters: 2400 })
  const before = rejected.store.head(rejected.address).headSeq
  expect(await rejected.turn.run(npc)).toMatchObject({ status: 'failed', failure: 'invalid_output' })
  expect(rejected.store.head(rejected.address).headSeq).toBe(before)
})

it('bounds a configured activation without losing an already committed action', async () => {
  let calls = 0
  const f = fixture(
    async ({ signal }) => {
      if (++calls === 1) return take
      return new Promise((_done, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      )
    },
    [],
    { activationTimeoutMs: 1000 },
  )
  expect(await f.turn.run(npc)).toMatchObject({ status: 'interrupted', calls: 2 })
  expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBe(npc)
  expect(f.store.readEvents(f.address).filter(event => event.eventType === 'character.speak')).toHaveLength(0)
})

it.each(['scene_public', 'direct', 'private', 'self'])(
  'accepts NPC %s publication in both model schemas and host, including result continuation',
  async scope => {
    const addresseeIds = scope === 'direct' || scope === 'private' ? ['character:player'] : []
    const decision = {
      decision: 'publish',
      scope,
      addresseeIds,
      segments: [
        { type: 'speech', text: '明确范围的对白' },
        { type: 'narration', text: '轻轻点头' },
      ],
    }
    const f = fixture(async ({ request }) => {
      if (!request.continuation) return take
      for (const call of [characterTurnCall(request), prepareToolCall(request)]) {
        expect(new Ajv({ strict: false }).compile(call.schema)(decision)).toBe(true)
        expect(JSON.stringify(call.schema)).toContain('private')
      }
      return decision
    })
    expect(await f.turn.run(npc)).toMatchObject({ status: 'published', calls: 2 })
    expect(f.store.readEvents(f.address).findLast(e => e.eventType === 'character.speak')?.data).toMatchObject({
      scope,
      addresseeIds,
      segments: decision.segments,
    })
  },
)
it.each([
  { scope: 'direct' },
  { scope: 'private', addresseeIds: [] },
  { scope: 'scene_public', addresseeIds: ['character:player'] },
  { scope: 'self', addresseeIds: ['character:player'] },
  { scope: 'unknown' },
  { scope: 'private', addresseeIds: ['character:hidden'] },
])('rejects inconsistent or unauthorized NPC publication %j before commit', async audience => {
  const f = fixture(async () => ({
    decision: 'publish',
    segments: [{ type: 'speech', text: '不应发布' }],
    ...audience,
  }))
  const before = f.store.head(f.address)
  expect(await f.turn.run(npc)).toMatchObject({ status: 'failed', failure: 'invalid_output' })
  expect(f.store.head(f.address)).toEqual(before)
})

it('keeps local interaction versions numeric, and leaves a wrong version to the rules', async () => {
  const wrong = {
    ...take,
    parameters: { ...take.parameters, definitionRef: { ...take.parameters.definitionRef, version: 2 } },
  }
  let calls = 0
  const f = fixture(async ({ request }) => {
    if (++calls > 1) return { decision: 'abstain' }
    const tool = prepareToolCall({ ...request, toolProtocolMode: 'native_multi' }).tools!.find(
      t => t.name === 'interact',
    )!
    const check = new Ajv({ strict: false }).compile(tool.schema)
    const validate = (value: { parameters: unknown }) => check(value.parameters)
    expect(validate(take)).toBe(true)
    expect(
      validate({
        ...take,
        parameters: { ...take.parameters, definitionRef: { ...take.parameters.definitionRef, version: '1' } },
      }),
    ).toBe(false)
    return take
  })
  expect(await f.turn.run(npc)).toMatchObject({ performResult: { status: 'accepted' } })
  expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBe(npc)
  // The tool no longer lists the current versions, so it lets a stale one through and the rules refuse it.
  let tries = 0
  const stale = fixture(async () => (++tries === 1 ? wrong : { decision: 'abstain' }))
  expect(await stale.turn.run(npc)).toMatchObject({ performResult: { status: 'rejected' } })
  expect(currentEntityState(stale.store.readEvents(stale.address), 'entity:cup')?.holderId).not.toBe(npc)
})

const sayOp = { kind: 'express', segments: repairedSpeech.segments }
const takeOp = { kind: 'world_action', actionType: 'interact', parameters: take.parameters }
const moveOp = { kind: 'world_action', actionType: 'move', parameters: { locationId: 'location:next' } }

const look = { kind: 'query', tool: 'look', args: {} }
const end = { ...sayOp, endTurn: true }

it('withholds all queries from the activity request even for a custom decision channel', async () => {
  let active = false
  const read = vi.fn(async () => ({ value: [], sourceRefs: [] }))
  const requests: CharacterTurnRequest[] = []
  const f = fixture(
    async ({ request }) => {
      requests.push(request)
      return active ? { ops: [look] } : { decision: 'abstain' }
    },
    [],
    {
      batchEnabled: () => true,
      queries: new Map([['look', { description: 'PLUGIN_QUERY_DETAIL', schema: { type: 'object' }, read }]]),
      projectContext: context => (active ? { ...context, activity: { id: 'game', revision: 1 } } : context),
    },
  )
  expect(await f.turn.run(npc)).toMatchObject({ status: 'abstained' })
  expect(requests[0]!.context.turnQueries).toMatchObject([{ name: 'look', description: 'PLUGIN_QUERY_DETAIL' }])
  active = true
  const before = f.store.readEvents(f.address)
  expect(await f.turn.run(npc)).toMatchObject({ status: 'failed', calls: 1 })
  expect(requests[1]!.context.activity).toMatchObject({ id: 'game' })
  expect(requests[1]!.context).not.toHaveProperty('turnQueries')
  expect(requests[1]!.context).not.toHaveProperty('remainingReadSteps')
  expect(JSON.stringify(requests[1])).not.toContain('PLUGIN_QUERY_DETAIL')
  expect(read).not.toHaveBeenCalled()
  expect(f.store.readEvents(f.address)).toEqual(before)
})

it.each([
  { path: 'read twice', ops: [look, look, sayOp], reads: [2, 1, 0], actions: [1, 1, 1], ticks: 1 },
  { path: 'read then act', ops: [look, takeOp, sayOp], reads: [2, 1, 1], actions: [1, 1, 0], ticks: 2 },
  { path: 'publish then act', ops: [sayOp, takeOp, sayOp], reads: [2, 2, 2], actions: [1, 1, 0], ticks: 3 },
  {
    path: 'read after publication',
    ops: [sayOp, look, takeOp, sayOp],
    reads: [2, 2, 1, 1],
    actions: [1, 1, 1, 0],
    ticks: 3,
  },
])('accounts for each physical send and prepared opportunity: $path', async ({ ops, reads, actions, ticks }) => {
  const read = vi.fn(async () => ({ value: [], sourceRefs: [] }))
  const sends = vi.fn()
  const requests: CharacterTurnRequest[] = []
  const f = fixture(
    async ({ request, beforeModelCall: send }) => {
      send()
      requests.push(request)
      return { ops: [ops[requests.length - 1]] }
    },
    [],
    {
      continueAfterPublish: ops[0] === sayOp,
      batchEnabled: () => true,
      queries: new Map([['look', { description: 'look', schema: { type: 'object' }, read }]]),
    },
  )
  const before = f.store.head(f.address)
  const result = await f.turn.run(npc, { maxModelCalls: ops.length + 1, beforeModelCall: sends })
  expect(result).toMatchObject({ status: 'published', calls: ops.length, controlledCommitted: ops.includes(takeOp) })
  expect(sends).toHaveBeenCalledTimes(ops.length)
  expect(read).toHaveBeenCalledTimes(ops.filter(op => op === look).length)
  expect(requests.map(r => r.context.remainingReadSteps)).toEqual(reads)
  expect(requests.map(r => r.context.turnLimits)).toEqual(
    reads.map((readSteps, i) => ({ readSteps, mindOps: 4, worldActions: actions[i] })),
  )
  expect(requests.map(r => r.continuation)).toEqual(ops.map((_, i) => i > 0))
  expect(requests.map(r => !!r.afterPublication)).toEqual(
    ops.map((_, i) => ops[0] === sayOp && i > 0 && i <= ops.indexOf(takeOp)),
  )
  if (ops.includes(takeOp))
    expect(requests.at(-1)?.result).toMatchObject({ status: 'accepted', action: { actionType: 'interact' } })
  expect(f.store.head(f.address).tick).toBe(before.tick + ticks)
})

it.each([
  { ops: [end, sayOp], status: 'failed', calls: 1, ticks: 0 },
  { ops: [sayOp, end], status: 'published', calls: 1, ticks: 2 },
  { ops: [takeOp, end], status: 'published', calls: 2, ticks: 3 },
  { ops: [{ ...end, scope: 'private', addresseeIds: ['character:player'] }], status: 'published', calls: 2, ticks: 2 },
])(
  'honors endTurn only on a final successful publication with no action awaiting feedback ($ticks ticks)',
  async ({ ops, status, calls, ticks }) => {
    const requests: CharacterTurnRequest[] = []
    const f = fixture(
      async ({ request }) => {
        requests.push(request)
        return { ops: requests.length === 1 ? ops : [end] }
      },
      playerElsewhere,
      { continueAfterPublish: true },
    )
    const before = f.store.head(f.address)
    expect(await f.turn.run(npc, { maxModelCalls: 4 })).toMatchObject({ status, calls })
    if (calls === 2) expect(requests[1]?.result?.status).toBe(ticks === 3 ? 'accepted' : 'rejected')
    expect(f.store.head(f.address).tick).toBe(before.tick + ticks)
    expect(JSON.stringify(f.store.readEvents(f.address))).not.toContain('endTurn')
  },
)

it('keeps the implicit recovery ceiling when a repair would leave no action feedback', async () => {
  const f = fixture(async ({ request, reserveFormatRetry }) => {
    if (!request.continuation) return unreachableSpeech
    expect(request.canPerform).toBe(true)
    expect(reserveFormatRetry()).toBe(true)
    return take
  }, playerElsewhere)
  const before = f.store.head(f.address)
  expect(await f.turn.run(npc, { maxCalls: 3 })).toMatchObject({
    status: 'budget_exhausted',
    calls: 3,
    controlledCommitted: false,
  })
  expect(f.store.head(f.address).tick).toBe(before.tick + 1)
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'entity.transferred')).toEqual([])
})

it('caps implicit delivery recovery even when the recovery itself reads before replying', async () => {
  const read = vi.fn(async () => ({ value: [], sourceRefs: [] }))
  const f = fixture(
    async ({ request }) => (request.continuation ? { ops: [look] } : unreachableSpeech),
    playerElsewhere,
    {
      queries: new Map([['look', { description: 'look', schema: { type: 'object' }, read }]]),
    },
  )
  expect(await f.turn.run(npc)).toMatchObject({ status: 'budget_exhausted', calls: 2 })
  expect(read).toHaveBeenCalledTimes(1)
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'action.rejected')).toHaveLength(1)
})

it.each(['abort', 'throw'])('preserves the committed action before projection can %s the batch', async mode => {
  const controller = new AbortController()
  const failure = new Error('projection failed')
  const prepared = vi.fn<NonNullable<TestBoundaries['decisionPrepared']>>()
  const intents = vi.fn<NonNullable<TestBoundaries['operationCommitIntent']>>()
  const outcomes = vi.fn<NonNullable<TestBoundaries['operationOutcome']>>()
  const settled = vi.fn<NonNullable<TestBoundaries['decisionSettled']>>()
  const control: TestBoundaries = {
    beforeLease() {},
    beforeCommit() {},
    released() {},
    afterSubmit() {},
    activeNow: () => performance.now(),
    timeout: ms => AbortSignal.timeout(ms),
    decisionPrepared: prepared,
    operationCommitIntent: intents,
    operationOutcome: outcomes,
    decisionSettled: settled,
  }
  const onCommitted = vi.fn(async () => {
    if (mode === 'throw') throw failure
    controller.abort(new Error('stop after one commit'))
  })
  const ops = [
    { ...takeOp, callId: 'take-1' },
    { ...sayOp, callId: 'speech-2' },
  ]
  const onReceipts = vi.fn()
  const { store, address, turn } = fixture(async () => ({ ops }), [], { onCommitted, onReceipts })
  const before = store.head(address)
  const run = withTestBoundaries(control, () => turn.run(npc, { maxModelCalls: 2, signal: controller.signal }))
  if (mode === 'throw') await expect(run).rejects.toBe(failure)
  else
    expect(await run).toMatchObject({
      status: 'interrupted',
      calls: 1,
      controlledCommitted: true,
      publicationCommitted: false,
      performResult: { status: 'accepted' },
    })
  const after = store.head(address)
  expect(after.tick - before.tick).toBe(1)
  expect(prepared).toHaveBeenCalledOnce()
  const { decisionId } = prepared.mock.calls[0]![0]
  const origin = { actorId: npc, decisionId, source: 'decision', opIndex: 0, opKind: 'world_action' }
  expect(intents.mock.calls.map(([event]) => event)).toMatchObject([origin])
  const tx = store.committedRound(address, brandId(intents.mock.calls[0]![0].transactionId, 'TransactionId'))
  expect(tx).toMatchObject({ baseHeadSeq: before.headSeq, headSeq: after.headSeq, tick: after.tick })
  expect(tx!.events.at(-1)!.eventHash).toBe(after.eventHash)
  const events = store.readEvents(address)
  const added = events.slice(before.headSeq)
  expect(added.filter(e => e.eventType === 'action.resolved')).toMatchObject([
    { data: { actorId: npc, actionType: 'interact', accepted: true } },
  ])
  expect(currentEntityState(events, 'entity:cup')?.holderId).toBe(npc)
  expect(added.some(e => e.eventType === 'character.speak')).toBe(false)
  expect(settled.mock.calls.map(([event]) => event)).toMatchObject([
    { decisionId, status: mode === 'throw' ? 'failed' : 'interrupted', submitted: true },
  ])
  expect(onCommitted).toHaveBeenCalledOnce()
  expect
    .soft(outcomes.mock.calls.map(([event]) => event))
    .toEqual([{ ...origin, callId: 'take-1', status: 'accepted' }])
  expect.soft(outcomes).toHaveBeenCalledBefore(onCommitted)
  expect(onReceipts).toHaveBeenCalledExactlyOnceWith(
    prepared.mock.calls[0]![0].activation,
    [{ kind: 'world_action', callId: 'take-1', status: 'accepted' }],
    true,
  )
})

it.each([false, true])(
  'does not commit an action when middleware used the last physical send (batch=%s)',
  async batch => {
    let sends = 0
    const f = fixture(async ({ beforeModelCall: send }) => {
      send()
      send()
      return batch ? { ops: [takeOp] } : take
    })
    const before = f.store.head(f.address)
    const result = await f.turn.run(npc, {
      maxModelCalls: 2,
      beforeModelCall: () => {
        sends++
      },
    })
    expect(sends).toBe(2)
    expect(result).toMatchObject({ status: 'budget_exhausted', controlledCommitted: false, calls: 1 })
    expect(f.store.head(f.address)).toEqual(before)
  },
)

it.each([
  {
    ops: [moveOp, moveOp, sayOp],
    statuses: ['rejected', 'rejected', 'skipped'],
    reason: 'conflicting_moves',
    ticks: 0,
  },
  { ops: [takeOp, takeOp, sayOp], statuses: ['accepted', 'rejected', 'skipped'], reason: 'budget_exceeded', ticks: 1 },
])('does not publish a dependent claim after preflight $reason', async ({ ops, statuses, reason, ticks }) => {
  const receipts: WorldJsonObject[] = []
  const f = fixture(async ({ request }) => (request.continuation ? { decision: 'abstain' } : { ops }), [], {
    onReceipts: (_, rows) => receipts.push(...rows),
  })
  const before = f.store.head(f.address)
  const result = await f.turn.run(npc, { maxModelCalls: 2 })
  expect(result).toMatchObject({ calls: 2, status: 'abstained', publicationCommitted: false })
  expect(receipts.map(row => row.status)).toEqual(statuses)
  expect(receipts.at(-1)).toMatchObject({ status: 'skipped', reason })
  expect(f.store.head(f.address).tick - before.tick).toBe(ticks)
  expect(f.store.readEvents(f.address).some(row => row.eventType === 'character.speak')).toBe(false)
})

it('distinguishes an exhausted batch after format repair from an explicit choice to abstain', async () => {
  const receipts: WorldJsonObject[] = []
  let attempts = 0
  const f = fixture(
    async ({ request, signal, reserveFormatRetry: reserve }) =>
      decideWithFormatRetry(
        prepareToolCall({ ...request, toolProtocolMode: 'batch_single' }),
        async () => (++attempts === 1 ? { ops: [{ kind: 'express', segments: [] }] } : { ops: [takeOp] }),
        signal,
        reserve,
      ),
    [],
    { onReceipts: (_, rows) => receipts.push(...rows) },
  )
  const before = f.store.head(f.address)
  expect(await f.turn.run(npc, { maxModelCalls: 2 })).toMatchObject({
    status: 'budget_exhausted',
    calls: 2,
    controlledCommitted: false,
    publicationCommitted: false,
  })
  expect(attempts).toBe(2)
  expect(receipts).toMatchObject([{ status: 'rejected', reason: 'budget_exceeded' }])
  expect(f.store.head(f.address)).toEqual(before)
  const quiet = fixture(async () => ({ abstain: true, ops: [] }))
  expect(await quiet.turn.run(npc, { maxModelCalls: 1 })).toMatchObject({ status: 'abstained', calls: 1 })
})

it.each([1, 2, 8])(
  'uses at most one additional decision for an unreachable batched whisper (budget=%s)',
  async budget => {
    const { decision: _decision, ...speech } = unreachableSpeech
    const f = fixture(async () => ({ ops: [{ kind: 'express', ...speech }] }), playerElsewhere)
    expect(await f.turn.run(npc, { maxModelCalls: budget })).toMatchObject({
      status: 'failed',
      calls: Math.min(2, budget),
    })
    const events = f.store.readEvents(f.address)
    expect(events.filter(row => row.eventType === 'action.rejected')).toHaveLength(Math.min(2, budget))
    expect(events.some(row => row.eventType === 'character.speak')).toBe(false)
  },
)

it.each([
  { ops: [sayOp, { ...sayOp, segments: [] }] },
  { ops: [sayOp], abstain: true },
  { ops: [sayOp, { kind: 'query', tool: 'look', args: {} }] },
])('preflights the whole batch before any write', async batch => {
  const f = fixture(async () => batch)
  const head = f.store.head(f.address)
  expect(await f.turn.run(npc)).toMatchObject({ status: 'failed', failure: 'invalid_output' })
  expect(f.store.head(f.address)).toEqual(head)
})

it.each([
  { ops: [moveOp, moveOp], ticks: 0, statuses: ['rejected', 'rejected'], reason: 'conflicting_moves' },
  { ops: [takeOp, takeOp], ticks: 1, statuses: ['accepted', 'rejected'], reason: 'budget_exceeded' },
  { ops: [sayOp, moveOp, sayOp], ticks: 2, statuses: ['accepted', 'accepted', 'skipped'], reason: 'scene_changed' },
  {
    ops: [sayOp, { ...takeOp, parameters: { ...take.parameters, bindingId: 'missing' } }, sayOp],
    ticks: 2,
    statuses: ['accepted', 'rejected', 'skipped'],
    reason: undefined,
  },
  {
    ops: [{ ...sayOp, scope: 'private', addresseeIds: ['character:player'] }, sayOp],
    ticks: 1,
    statuses: ['rejected', 'skipped'],
    reason: 'SPEECH_RECIPIENT_UNREACHABLE',
  },
])(
  'adjudicates a batch in order with $ticks committed rounds and $reason',
  async ({ ops, ticks, statuses, reason }) => {
    const receipts: WorldJsonObject[] = []
    const f = fixture(async ({ request: r }) => (r.continuation ? { decision: 'abstain' } : { ops }), playerElsewhere, {
      beforeActionExpression: true,
      onReceipts: (_, rows) => receipts.push(...rows),
    })
    const head = f.store.head(f.address)
    const result = await f.turn.run(npc, { maxModelCalls: 2 })
    expect(result).toMatchObject({ calls: 2, status: 'abstained' })
    expect(result.asOfWorldSeq).toBe(f.store.head(f.address).headSeq)
    expect(receipts.map(r => r.status)).toEqual(statuses)
    if (reason) expect(receipts.at(-1)?.reason).toBe(reason)
    expect(f.store.head(f.address).tick - head.tick).toBe(ticks)
    expect(f.store.readEvents(f.address).filter(e => e.eventType === 'action.resolved')).toHaveLength(ticks)
  },
)

it('stops after a publication commits an activity revision, without rolling back the publication', async () => {
  const receipts: WorldJsonObject[] = []
  const f = fixture(
    async ({ request: r }) => (r.continuation ? { decision: 'abstain' } : { ops: [sayOp, sayOp] }),
    [],
    {
      onReceipts: (_, rows) => receipts.push(...rows),
      resolveAction: async ({ actionId }, _, resolve) => {
        const accepted = resolve()
        return {
          ...accepted,
          events: [
            ...accepted.events,
            {
              eventType: 'activity.updated',
              eventVersion: 1,
              data: {
                activityKey: 'test',
                operation: 'onPublished',
                actionId: actionId!,
                actorId: npc,
                state: { id: 'instance', revision: 2, game: { active: true } },
              },
            },
          ],
        }
      },
    },
  )
  const head = f.store.head(f.address)
  await f.turn.run(npc)
  expect(receipts).toMatchObject([{ status: 'accepted' }, { status: 'skipped', reason: 'context_changed' }])
  expect(f.store.head(f.address).tick).toBe(head.tick + 1)
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'character.speak')).toHaveLength(1)
})

it.each([true, false])(
  'revalidates query sources before sending the next native step (withdrawn=%s)',
  async withdraw => {
    const source = {
      eventType: 'observation.upsert',
      eventVersion: 1,
      data: { id: 'query-input', value: { observerId: npc, content: { text: 'AUTHORIZED_SOURCE' } } },
    }
    let first = true
    const server = await startFakeProvider('openai', () => {
      if (!first) return { text: 'abstain' }
      first = false
      return { thinking: 'PRIVATE_CHAIN', calls: [{ name: 'look', args: {} }] }
    })
    const chat = createChatProvider({ protocol: 'openai', endpoint: new URL(server.endpoint), model: 'fixture' })
    const session = {}
    const f = fixture(
      async ({ request, signal }) =>
        chat.decide(prepareToolCall({ ...request, toolProtocolMode: 'native_multi' }), signal, {
          session,
          activation: signal,
          check: () => signal.throwIfAborted(),
          spend: () => {},
        }),
      [source],
      {
        onReceipts: (_, rows, invalid) => completeTurnTools(session, rows, invalid),
        queries: new Map([
          [
            'look',
            {
              schema: { type: 'object' },
              description: 'look',
              async read() {
                return { value: 'QUERY_DATA', sourceRefs: [observationSource(f.store.readEvents(f.address).at(-1)!)] }
              },
            },
          ],
        ]),
        loop: {
          async run(a) {
            a.prepare({ continuation: false, canPerform: false })
            await a.submit(await a.decide())
            await executeWorldRound({ ...f, owner: 'between-steps' }, () => ({
              authority: { source: 'test' },
              events: withdraw
                ? [{ eventType: 'observation.remove', eventVersion: 1, data: { id: 'query-input' } }]
                : [
                    {
                      ...source,
                      data: { id: 'later', value: { observerId: npc, content: { text: 'NEW_OBSERVATION' } } },
                    },
                  ],
            }))
            a.prepare({ continuation: true, canPerform: false })
            await a.submit(await a.decide())
            return 'abstained'
          },
        },
      },
    )
    try {
      const result = await f.turn.run(npc, { maxModelCalls: 2 })
      expect(result).toMatchObject({ calls: 2, status: 'abstained' })
      const body = JSON.stringify(server.calls[1]!.body)
      if (withdraw) expect(body).not.toMatch(/PRIVATE_CHAIN|QUERY_DATA|AUTHORIZED_SOURCE|tool_call_id/)
      else
        for (const text of ['PRIVATE_CHAIN', 'QUERY_DATA', 'AUTHORIZED_SOURCE', 'NEW_OBSERVATION', 'tool_call_id'])
          expect(body).toContain(text)
    } finally {
      await server.close()
    }
  },
)

it.each([false, true])('catalog routes abstain as a read through a real turn (named=%s)', async named => {
  const read = vi.fn(async () => ({ value: [], sourceRefs: [] }))
  const requests: CharacterTurnRequest[] = []
  const server = await startFakeProvider('openai', () =>
    requests.length === 1 ? { calls: [{ name: 'abstain', args: {} }] } : { text: 'abstain' },
  )
  const chat = createChatProvider({ protocol: 'openai', endpoint: new URL(server.endpoint), model: 'fixture' })
  const session = {}
  const f = fixture(
    async ({ request, signal }) => {
      requests.push(request)
      const context = { ...request.context }
      if (named)
        context.affordances = [
          {
            actionType: 'interact',
            interactions: [{ ...take.parameters, toolProjection: { presentation: 'native', name: 'take_cup' } }],
          },
        ]
      const call = prepareToolCall({ ...request, context, toolProtocolMode: 'native_multi' })
      expect(call.tools?.map(t => t.name)).toContain('abstain')
      expect(call.tools?.some(t => t.name === 'take_cup')).toBe(named)
      return decideWithFormatRetry(
        call,
        c =>
          chat.decide(c, signal, {
            session,
            activation: signal,
            check: () => signal.throwIfAborted(),
            spend: () => {},
          }),
        signal,
        () => false,
      )
    },
    [],
    {
      batchEnabled: () => true,
      onReceipts: (_, rows, invalid) => completeTurnTools(session, rows, invalid),
      queries: new Map([
        [
          'abstain',
          { description: '只读查询', schema: { type: 'object', additionalProperties: false, properties: {} }, read },
        ],
      ]),
    },
  )
  try {
    const before = f.store.head(f.address)
    const result = await f.turn.run(npc, { maxModelCalls: 3 })
    expect(result).toMatchObject({
      status: 'abstained',
      calls: 2,
      controlledCommitted: false,
      publicationCommitted: false,
    })
    expect(read).toHaveBeenCalledTimes(1)
    expect(requests.map(r => r.context.remainingReadSteps)).toEqual([2, 1])
    expect(requests[1]!.context.operationReceipts).toMatchObject([{ callId: 'call_0', status: 'accepted', value: [] }])
    expect(f.store.head(f.address)).toEqual(before)
  } finally {
    await server.close()
  }
})
