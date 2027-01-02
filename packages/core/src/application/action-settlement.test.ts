import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  brandId,
  hashWorldJson,
  type PlayerSubmissionV2,
  type WorldEventDraft,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import {
  createCoreRulebookRegistry,
  FrozenInteractionRulebook,
  resolveManifestation,
  WorldBootstrap,
  type RulebookResolution,
} from '@perspectra/core/kernel'
import {
  CharacterRuntimeAvailabilityService,
  PlayerInputJobs,
  RoundInbox,
  WorldStore,
  WriterLeaseService,
} from '@perspectra/core/store'
import { basicInteractionPackage } from '../../../../tests/fixtures/frozen-interaction-world.ts'
import { frozenIntentWorld } from '../../../../tests/fixtures/player-intent-world.ts'
import { foldEvents } from '../store/event-read-scope.ts'
import { classifyWorldEventDraft, settleActionEffects } from './action-settlement.ts'
import { characterActionEffects } from './character-action-effects.ts'
import { immediateActionDrafts } from './immediate-action.ts'
import { bindPlayerProvisional } from './player-provisional.ts'
import { RoundCoordinator } from './round-coordinator.ts'
import { SceneDecisionService } from './scene-decision.ts'

const actorId = brandId('character:player', 'CharacterId')
const npc = brandId('character:npc', 'CharacterId')
const bob = brandId('character:bob', 'CharacterId')
const actionId = 'action:test'
const roundId = brandId('round:test', 'InteractionRoundId')
const draft = (eventType: string, data: WorldJsonObject = {}): WorldEventDraft => ({ eventType, eventVersion: 1, data })
const move = (characterId: string) =>
  draft('character.moved', { characterId, fromLocationId: 'location:room', toLocationId: 'location:next' })
const speech = draft('character.speak', { characterId: actorId, text: '你好' })

function observations(events: readonly WorldEventDraft[], observerId: string) {
  return events
    .filter(event => event.eventType === 'observation.upsert')
    .map(event => {
      const data = event.data as WorldJsonObject
      const value = data.value as WorldJsonObject
      return {
        id: data.id,
        observerId: value.observerId,
        content: value.content as WorldJsonObject,
        sceneReaction: data.sceneReaction,
      }
    })
    .filter(row => row.observerId === observerId)
}

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'settlement-'))
  const path = join(directory, 'world.sqlite')
  const store = new WorldStore(path)
  const availability = new CharacterRuntimeAvailabilityService(path)
  const world = frozenIntentWorld()
  const { manifest, manifestHash } = world
  const { address } = manifest
  const scene = new SceneDecisionService(store, availability)
  const cleanup: { close(): void }[] = [store, availability]
  onTestFinished(() => {
    for (const resource of cleanup.reverse()) resource.close()
    rmSync(directory, { recursive: true, force: true })
  })
  new WorldBootstrap(store, true, new FrozenInteractionRulebook([basicInteractionPackage])).activate(world)
  const headSeq = store.head(address).headSeq
  // Bob 先到终点，NPC 留在起点。
  const history = [
    ...store.readEvents(address),
    move(bob),
    draft('scene.member_left', { sceneId: 'scene:room', characterId: bob }),
    draft('scene.upsert', {
      sceneId: 'scene:next',
      value: { lifecycle: 'active', locationId: 'location:next', participantIds: [bob] },
    }),
  ]
  function both(actionType: string, resolution: RulebookResolution) {
    const common = {
      scene,
      address,
      manifest,
      headSeq: history.length,
      actionId,
      action: { actionType, parameters: {} },
    }
    const immediate = immediateActionDrafts({
      ...common,
      actorId,
      events: history,
      result: resolution,
      description: '你行动了',
      playerTurnId: 'turn:1',
    })
    const character = characterActionEffects({
      ...common,
      characterId: actorId,
      history,
      roundId,
      participantId: 'npc',
      resolution,
      executionResult: ({ events }) => {
        expect(events).toEqual([...history, ...resolution.events])
        return { description: '你行动了', observationMetadata: { source: 'test' } }
      },
    })
    return { immediate, character }
  }
  async function round(steps: readonly { actionType: string; parameters: WorldJsonObject }[]) {
    const jobs = new PlayerInputJobs(path)
    const inbox = new RoundInbox(path)
    const leases = new WriterLeaseService(path)
    cleanup.push(jobs, inbox, leases)
    const coordinator = new RoundCoordinator({
      store,
      inbox,
      leases,
      availability,
      sceneDecision: scene,
      ownerId: 'settlement',
      runtimeLane: { address, manifestHash, enqueueRound: work => work() },
      rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
    })
    cleanup.push(coordinator)
    const principalId = 'principal:player'
    const idempotencyKey = 'settlement'
    const sourceText = '你好，秘密'
    const job = jobs.receive(address, principalId, idempotencyKey, { text: sourceText }, 4)
    const submission: PlayerSubmissionV2 = {
      version: 'player-submission/v2',
      sourceText,
      sourceTextHash: hashWorldJson('player-source-text/v1', sourceText),
      actions: steps.map((step, index) => ({ ...step, actionId: 'step:' + index, actorId, actionVersion: 1 })),
      sourceSpans: [{ actionId: 'step:0', startUtf16: 0, endUtf16: 2, kind: 'speech', text: '你好' }],
      interpretationProfile: 'fixture',
      interpretationReceiptHash: hashWorldJson('fixture', steps),
    }
    jobs.claim(address, coordinator.writerLease)
    jobs.advance(job, coordinator.writerLease, 'validated', submission)
    inbox.enqueue(
      {
        address,
        principalId,
        idempotencyKey,
        correlationId: 'test',
        playerInputId: job.inputId,
        input: { playerInputId: job.inputId },
      },
      4,
    )
    const commit = vi.spyOn(store, 'commitRound')
    const decide = vi.spyOn(scene, 'decideFromEvents')
    await WorldStore.withEventReadCache(() => coordinator.processNextAccepted('test'))
    const { events, outbox, authority } = commit.mock.calls[0]![0]
    if (authority === undefined) throw new Error('回合缺少权威记录')
    const suffixStart = foldEvents<number>((_, _rows, start) => start)
    return {
      events,
      outbox,
      authority,
      headSeq,
      decisions: decide.mock.calls.map(([, , rows, seq]) => [rows.length, seq, suffixStart(rows)]),
    }
  }
  return { both, round, store, scene, address, manifest, headSeq }
}

it('classifies only known drafts without interpreting their data or rewriting their version', () => {
  const entries = [
    ['entity.transferred', 'object'],
    ['entity.upsert', 'object'],
    ['entity.created', 'object'],
    ['entity.reparented', 'object'],
    ['entity.access-changed', 'object'],
    ['entity.removed', 'object'],
    ['component.updated', 'component'],
    ['status.updated', 'component'],
    ['character.moved', 'movement'],
    ['scene.member_joined', 'movement'],
    ['activity.updated', 'activity'],
    ['character.speak', 'expression'],
    ['character.manifested', 'expression'],
    ['observation.upsert', 'observation'],
    ['action.resolved', 'other'],
    ['entity.unknown', 'other'],
    ['constructor', 'other'],
  ] as const
  for (const [eventType, expected] of entries) {
    const event = Object.freeze({ eventType, eventVersion: 7, data: Object.freeze({ value: '保留' }) })
    expect(classifyWorldEventDraft(event)).toBe(expected)
  }
})

it('reuses the committed history for immediate arrival and emits no outbox', async () => {
  const { store, scene, address, headSeq } = fixture()
  await WorldStore.withEventReadCache(async () => {
    const history = store.readEventPrefix(address)
    const decide = vi.spyOn(scene, 'decideFromEvents')
    const result = settleActionEffects({
      mode: 'immediate',
      scene,
      address,
      headSeq,
      history,
      action: { actorId, actionId, actionType: 'move' },
      resolution: { status: 'accepted', events: [move(actorId)] },
      perObserver: () => ({}),
    })
    expect(result.outbox).toEqual([])
    const arrival = decide.mock.calls.at(-1)![2]
    expect(arrival.slice(history.length).map(event => event.eventType)).toEqual([
      'character.moved',
      'scene.member_left',
    ])
    expect(foldEvents<number>((_, _rows, start) => start)(arrival)).toBe(history.length)
  })
})

it('binds an adjudicated manifestation once and respects the precomputed round audience', () => {
  const { store, scene, address, manifest, headSeq } = fixture()
  const history = store.readEventPrefix(address)
  const action = { actorId, actionId, actionType: 'interact', actionVersion: 2, parameters: {} }
  const proposal = {
    cues: [{ cueId: 'cue:0', channel: 'gesture', persistence: 'event_only', description: '点头' }],
  } as const
  const expression = resolveManifestation({ roundId, actionId, actorId, manifestation: proposal, events: history })
  const resolution: RulebookResolution = {
    status: 'accepted',
    events: expression.events,
    manifestation: { proposal, resolution: expression },
    sceneReaction: false,
  }
  const result = settleActionEffects({
    mode: 'round',
    scene,
    address,
    history,
    headSeq,
    priorEvents: [],
    action,
    roundId,
    participantId: 'player',
    order: 0,
    playerBindings: manifest.playerBindings,
    playerTurnId: undefined,
    resolution,
    performance: undefined,
    skipped: false,
    provisional: bindPlayerProvisional(address, headSeq, store.head(address).eventHash, action, resolution),
    audience: { fullContentCharacterIds: [actorId], occurrenceOnlyCharacterIds: [npc] },
    perObserver: () => ({}),
  })
  expect(result.events.map(event => event.eventType)).toEqual([
    'character.manifested',
    'action.resolved',
    'observation.upsert',
    'observation.upsert',
  ])
  expect(result.events[1]?.data).toMatchObject({ manifestationStatus: 'accepted' })
  expect(observations(result.events, actorId)[0]).toMatchObject({
    sceneReaction: false,
    content: { manifestation: expression.events[0]!.data },
  })
  expect(observations(result.events, npc)[0]?.content).not.toHaveProperty('manifestation')
  expect(observations(result.events, bob)).toEqual([])
})

it('preserves speech, observation IDs, delivery and the distinct action record positions', () => {
  const { immediate, character } = fixture().both('speak', { status: 'accepted', events: [speech] })
  expect(immediate.map(e => e.eventType)).toEqual([
    'character.speak',
    'observation.upsert',
    'observation.upsert',
    'action.resolved',
  ])
  expect(immediate.at(-1)?.data).toEqual({
    actorId,
    actionId,
    actionType: 'speak',
    accepted: true,
    sourceRole: 'player',
    playerTurnId: 'turn:1',
  })
  expect(observations(immediate, npc)[0]).toMatchObject({
    id: actionId + ':' + npc,
    content: { speech: speech.data, resultDescription: '行动者行动了' },
  })
  expect(character.events.map(e => e.eventType)).toEqual([
    'character.speak',
    'action.resolved',
    'observation.upsert',
    'observation.upsert',
  ])
  expect(character.outbox).toHaveLength(1)
  expect(character.outbox[0]?.payload).toMatchObject({
    observationId: observations(character.events, actorId)[0]?.id,
    value: {
      observerId: actorId,
      content: { speech: speech.data, resultDescription: '你行动了', resultMetadata: { source: 'test' } },
    },
  })
})

it('discloses only each end of a move to its witnesses', () => {
  const { immediate, character } = fixture().both('move', { status: 'accepted', events: [move(actorId)] })
  for (const events of [immediate, character.events]) {
    expect(observations(events, npc)[0]?.content.movement).toEqual({
      characterId: actorId,
      fromLocationId: 'location:room',
    })
    expect(observations(events, bob)[0]?.content.movement).toEqual({
      characterId: actorId,
      toLocationId: 'location:next',
    })
    expect(observations(events, actorId)[0]?.content.movement).toEqual(move(actorId).data)
  }
})

it('preserves rejection evidence without transitions, a route or arrival observations', () => {
  const { both, scene } = fixture()
  const transition = vi.spyOn(scene, 'transitionForMove')
  const rejection = { code: 'LOCKED', message: '门锁着。' }
  const rejected = draft('action.rejected', { characterId: actorId, actionType: 'move', reason: 'LOCKED' })
  const { immediate, character } = both('move', { status: 'rejected', events: [rejected], reason: 'LOCKED', rejection })
  expect(transition).not.toHaveBeenCalled()
  for (const events of [immediate, character.events]) {
    expect(events[0]).toEqual(rejected)
    expect(observations(events, bob)).toEqual([])
    const witness = observations(events, npc)[0]!
    expect(witness.content.status).toBe('rejected')
    expect(witness.content).not.toHaveProperty('movement')
  }
  expect(character.events[1]?.data).toMatchObject({ accepted: false, reason: 'LOCKED', rejection })
  expect(immediate.at(-1)?.data).not.toHaveProperty('rejection')
})

it('separates rule-driven party movement from the private action that caused it', () => {
  const { immediate, character } = fixture().both('interact', {
    status: 'accepted',
    events: [move(actorId), move(npc)],
    observationScope: { scope: 'self' },
    sceneReaction: false,
  })
  for (const events of [immediate, character.events]) {
    expect(observations(events, bob).map(row => row.content)).toEqual(
      [actorId, npc].map(mover => ({
        actorId: mover,
        actionType: 'moved',
        status: 'accepted',
        movement: { characterId: mover, toLocationId: 'location:next' },
      })),
    )
    expect(observations(events, actorId)[0]?.content).not.toHaveProperty('movement')
  }
  expect(observations(immediate, bob).map(row => row.id)).toEqual(
    [actorId, npc].map(mover => actionId + ':moved:' + mover + ':' + bob),
  )
  expect(observations(immediate, actorId).map(row => row.sceneReaction)).toEqual([false, undefined, undefined])
  expect(observations(character.events, actorId)[0]?.sceneReaction).toBeUndefined()
  expect(character.outbox.map(row => (row.payload as WorldJsonObject).observationId)).toEqual(
    observations(character.events, actorId).map(row => row.id),
  )
})

it('distinguishes an actor transfer from a rule transfer and keeps scripted speech off immediate interactions', () => {
  const rule = draft('entity.transferred', { entityId: 'secret', interactionId: actionId })
  const transfer = draft('entity.transferred', { entityId: 'cup', interactionId: 'take' })
  const { immediate, character } = fixture().both('interact', { status: 'accepted', events: [rule, transfer, speech] })
  expect(observations(immediate, npc)[0]?.content.interaction).toEqual(transfer.data)
  expect(observations(immediate, npc)[0]?.content).not.toHaveProperty('speech')
  expect(observations(character.events, npc)[0]?.content).toMatchObject({
    interaction: transfer.data,
    speech: speech.data,
  })
})

it('主动换父只向行动者本人提供容器细节，旁观者看不到子项与来源模块', () => {
  const transfer = draft('entity.reparented', {
    characterId: actorId,
    interactionId: 'take',
    entityId: 'secret',
    sourceModuleId: 'private-module',
    fromParent: { kind: 'entity', id: 'box' },
    toParent: { kind: 'character', id: actorId },
  })
  const { immediate, character } = fixture().both('interact', { status: 'accepted', events: [transfer] })
  for (const events of [immediate, character.events]) {
    expect(observations(events, actorId)[0]?.content.interaction).toMatchObject({ entityId: 'secret' })
    expect(JSON.stringify(observations(events, actorId))).not.toContain('private-module')
    expect(JSON.stringify(observations(events, npc))).not.toMatch(/secret|box|private-module/)
  }
})

const hello = { actionType: 'speak', parameters: { text: '你好' } }
it('protects private sibling text in a partially visible group', async () => {
  const { events, outbox } = await fixture().round([
    hello,
    { actionType: 'speak', parameters: { text: '秘密', scope: 'private', addresseeIds: [npc] } },
  ])
  expect(observations(events, npc)[0]?.content.playerInput).toMatchObject({ sourceText: '你好，秘密' })
  const partial = observations(events, bob)
  expect(partial[0]?.content).not.toHaveProperty('playerInput')
  expect(partial[1]?.content).toMatchObject({ contentVisibility: 'occurrence_only' })
  expect(JSON.stringify(partial)).not.toContain('秘密')
  expect(outbox).toHaveLength(2)
})

it('preserves round authority, observation prefixes and delivery through move, refusal and skip', async () => {
  const next = { actionType: 'move', parameters: { locationId: 'location:next' } }
  const { events, outbox, authority, headSeq, decisions } = await fixture().round([hello, next, next, hello])
  expect(observations(events, actorId).map(row => row.content.status)).toEqual([
    'accepted',
    'accepted',
    'rejected',
    'skipped',
  ])
  expect(observations(events, actorId).map(row => row.sceneReaction)).toEqual([undefined, false, undefined, undefined])
  expect(observations(events, npc)[1]?.content).not.toHaveProperty('playerInput')
  expect(observations(events, npc)[1]?.content.movement).toEqual({
    characterId: actorId,
    fromLocationId: 'location:room',
  })
  expect(outbox).toHaveLength(4)
  const offset = events.findIndex(row => row.eventType === 'character.moved')
  const end = events.findIndex((row, index) => index > offset && row.eventType === 'action.resolved')
  expect(decisions).toContainEqual([headSeq + offset, headSeq + end + 1, headSeq])
  expect(decisions).toContainEqual([headSeq + end, headSeq + end + 1 + end - offset, headSeq])
  // 旧路径在同一固定输入上的完整提交摘要，覆盖候选哈希、各步裁定和投递顺序。
  expect(hashWorldJson('settlement-parity', { events, outbox, authority })).toBe(
    'sha256:f9a5e51f3f911f7fc42034a0f32dd5218f0312dda27144de4af34848d0f5ce27',
  )
})
