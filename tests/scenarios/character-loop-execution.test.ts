import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { brandId, hashWorldJson, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { createCoreRulebookRegistry, currentEntityState } from '@perspectra/core/kernel'
import { RoundInbox, CharacterRuntimeAvailabilityService, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import {
  executeWorldRound,
  RoundCoordinator,
  CharacterTurn,
  type CharacterTurnRequest,
  type DecisionInvocation,
} from '@perspectra/core'
import { officialCharacterLoop } from '@perspectra/providers/character-loop'
import type { CharacterLoopActivation, CharacterLoopInstance } from '@perspectra/sdk'
import { frozenInteractionWorld, basicInteractionPackage } from '../fixtures/frozen-interaction-world.ts'

const cleanup: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) close()
})
const npc = brandId('character:npc', 'CharacterId')
const bob = brandId('character:bob', 'CharacterId')
const speech = { decision: 'publish', segments: [{ type: 'speech', text: '收到。' }] }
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

function fixture(
  loop: CharacterLoopInstance,
  decide: (request: CharacterTurnRequest) => Promise<unknown> = async () => speech,
  extra: readonly WorldEventDraft[] = [],
) {
  const directory = mkdtempSync(join(tmpdir(), 'character-loop-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path),
    availability = new CharacterRuntimeAvailabilityService(path)
  cleanup.push(() => {
    availability.close()
    leases.close()
    store.close()
  })
  const world = frozenInteractionWorld(),
    address = world.manifest.address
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
  const options = {
    address,
    store,
    leases,
    availability,
    rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
    decide: ({ request }: DecisionInvocation) => decide(request),
  }
  return { path, world, store, address, options, turn: new CharacterTurn({ ...options, loop }) }
}

it('keeps actor, request and result authority inside the activation', async () => {
  const decide = vi.fn(async (request: CharacterTurnRequest) => {
    expect((request.context.character as WorldJsonObject).characterId).toBe(npc)
    return take
  })
  const f = fixture(
    {
      async run(a) {
        expect(Object.keys(a)).not.toContain('store')
        const exposed = a.prepare({ canPerform: true, continuation: false })
        Object.assign(exposed.context.character as WorldJsonObject, { characterId: bob })
        const result = await a.submit(await a.decide())
        expect(result).toMatchObject({ decision: 'perform', status: 'accepted', controlledCommitted: true })
        Object.assign(a.performResult!, { status: 'forged' })
        a.prepare({ canPerform: false, continuation: true })
        const published = await a.submit(speech)
        expect(published.status).toBe('accepted')
        return 'published'
      },
    },
    decide,
  )
  expect(await f.turn.run(npc)).toMatchObject({ status: 'published', calls: 1, performResult: { status: 'accepted' } })
  expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBe(npc)
})

it('stops offering controlled actions when a replacement loop requests more than the activation permits', async () => {
  const f = fixture({
    async run(a) {
      expect(a.prepare({ canPerform: true, continuation: false }).canPerform).toBe(true)
      expect((await a.submit(take)).controlledCommitted).toBe(true)
      const last = a.prepare({ canPerform: true, continuation: true })
      expect(last.canPerform).toBe(false)
      expect(last.result).toMatchObject({ status: 'accepted' })
      expect((await a.submit(speech)).status).toBe('accepted')
      return 'published'
    },
  })
  expect(await f.turn.run(npc, { maxCalls: 2 })).toMatchObject({ status: 'published' })
})

it('consumes each prepared request once and invalidates capabilities after run', async () => {
  let saved!: CharacterLoopActivation
  const f = fixture({
    async run(a) {
      saved = a
      a.prepare({ canPerform: false, continuation: false })
      await a.submit(speech)
      await expect(a.submit(speech)).rejects.toThrow('prepare')
      return 'published'
    },
  })
  await f.turn.run(npc)
  expect(() => saved.prepare({ canPerform: true, continuation: true })).toThrow('ended')
  expect(() => saved.submit(speech)).toThrow('ended')
  expect(() => saved.decide()).toThrow('ended')
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'character.speak')).toHaveLength(1)
})

it('does not turn a plugin success claim into a published world fact', async () => {
  const f = fixture({ run: async () => 'published' })
  const before = f.store.head(f.address)
  await expect(f.turn.run(npc)).resolves.toMatchObject({ status: 'failed', calls: 0 })
  expect(f.store.head(f.address)).toEqual(before)
})

it.each([speech, take])('keeps the last model call expression-only even if it returns $decision', async output => {
  const decide = vi.fn(async (request: CharacterTurnRequest) => {
    expect(request.canPerform).toBe(false)
    return output
  })
  const f = fixture(officialCharacterLoop, decide)
  const result = await f.turn.run(npc, { maxCalls: 1, maxModelCalls: 1 })
  expect(result.calls).toBe(1)
  expect(decide).toHaveBeenCalledTimes(1)
  expect(f.store.readEvents(f.address).filter(event => event.eventType === 'entity.transferred')).toEqual([])
  expect(f.store.readEvents(f.address).filter(event => event.eventType === 'character.speak')).toHaveLength(
    output.decision === 'publish' ? 1 : 0,
  )
})

it('cancels and settles a decision the loop abandoned without blaming the model', async () => {
  let settled = false
  const onLoopFailure = vi.fn()
  const onTrace = vi.fn()
  const f = fixture(officialCharacterLoop)
  const turn = new CharacterTurn({
    ...f.options,
    onLoopFailure,
    onTrace,
    loop: {
      async run(a) {
        a.prepare({ canPerform: false, continuation: false })
        void a.decide()
        return 'abstained'
      },
    },
    decide: async ({ signal }) => {
      await new Promise<void>(done => signal.addEventListener('abort', () => done(), { once: true }))
      settled = true
      return speech
    },
  })
  expect(await turn.run(npc)).toMatchObject({ status: 'failed', calls: 1 })
  expect(onLoopFailure).toHaveBeenCalledWith(
    npc,
    expect.objectContaining({ message: expect.stringContaining('unfinished') }),
  )
  expect(settled).toBe(true)
  expect(onTrace).toHaveBeenCalledWith('turn', npc, expect.any(String), { status: 'failed', calls: 1 })
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'character.speak')).toEqual([])
})

it('does not mask a context storage fault after a loop catches an earlier model failure', async () => {
  const f = fixture(
    {
      async run(a) {
        a.prepare({ canPerform: false, continuation: false })
        await expect(a.decide()).rejects.toThrow('model offline')
        vi.spyOn(f.store, 'readEventPrefix').mockImplementationOnce(() => {
          throw new Error('context storage failed')
        })
        a.prepare({ canPerform: false, continuation: true })
        return 'abstained'
      },
    },
    async () => {
      throw new Error('model offline')
    },
  )
  await expect(f.turn.run(npc)).rejects.toThrow('context storage failed')
})

it.each([
  { ...speech, actorId: 'character:bob' },
  { decision: 'perform', actionType: 'action.resolved', parameters: {} },
  { ...speech, recipientIds: ['character:bob'] },
])('rejects forged actors, events and observation recipients (%j)', async raw => {
  const f = fixture({
    async run(a) {
      a.prepare({ canPerform: true, continuation: false })
      await a.submit(raw)
      return 'published'
    },
  })
  const before = f.store.head(f.address)
  expect(await f.turn.run(npc)).toMatchObject({ status: 'failed', failure: 'invalid_output' })
  expect(f.store.head(f.address)).toEqual(before)
})

it.each([true, false])('admits a real early commit only for disjoint scenes (disjoint=%s)', async disjoint => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const submitted = Promise.withResolvers<void>()
  const f = fixture(
    officialCharacterLoop,
    undefined,
    disjoint
      ? [
          {
            eventType: 'character.moved',
            eventVersion: 1,
            data: { characterId: bob, fromLocationId: 'location:room', toLocationId: 'location:next' },
          },
          { eventType: 'scene.member_left', eventVersion: 1, data: { sceneId: 'scene:room', characterId: bob } },
          {
            eventType: 'scene.upsert',
            eventVersion: 1,
            data: {
              sceneId: 'scene:next',
              value: { lifecycle: 'active', locationId: 'location:next', participantIds: [bob] },
            },
          },
        ]
      : [],
  )
  const reader = new WorldStore(f.path)
  cleanup.push(() => reader.close())
  const before = reader.head(f.address)
  const acquire = vi.spyOn(f.options.leases, 'acquire')
  const turn = new CharacterTurn({
    ...f.options,
    allowUnrelatedCommits: true,
    localItemOffer: () => true,
    loop: {
      async run(a) {
        // Neither actor may move into the other scene during this reservation.
        a.prepare({ canPerform: false, continuation: false })
        const pending = a.submit(await a.decide())
        if (a.characterId === npc) submitted.resolve()
        const result = await pending
        return result.decision === 'publish' ? 'published' : 'abstained'
      },
    },
    decide: async ({ request }) => {
      if ((request.context.character as WorldJsonObject).characterId === npc) return speech
      entered.resolve()
      await release.promise
      return { decision: 'abstain' }
    },
  })
  const slow = turn.run(bob)
  await entered.promise
  const fast = turn.run(npc)
  await submitted.promise
  try {
    if (disjoint) {
      await vi.waitFor(() => expect(reader.head(f.address).tick).toBe(before.tick + 1))
      const events = reader.readEvents(f.address).slice(before.headSeq)
      const spoken = events.filter(event => event.eventType === 'character.speak')
      expect(spoken).toMatchObject([{ data: { characterId: npc } }])
      expect(reader.committedRound(f.address, spoken[0]!.transactionId)?.headSeq).toBe(reader.head(f.address).headSeq)
    } else {
      expect(acquire).not.toHaveBeenCalled()
      expect(reader.head(f.address)).toEqual(before)
    }
  } finally {
    release.resolve()
    await Promise.all([slow, fast])
  }
  expect(await slow).toMatchObject({ status: 'abstained' })
  expect(await fast).toMatchObject({ status: 'published' })
  expect(reader.head(f.address).tick).toBe(before.tick + 1)
})

it('allows a loop to replace a preparation and decide twice but consume it only once', async () => {
  const requests: CharacterTurnRequest[] = []
  const f = fixture(
    {
      async run(a) {
        a.prepare({ canPerform: true, continuation: false })
        a.prepare({ canPerform: false, continuation: true })
        const first = a.decide()
        expect(() => a.prepare({ canPerform: true, continuation: false })).toThrow('busy')
        expect(() => a.decide()).toThrow('busy')
        expect(() => a.submit(take)).toThrow('busy')
        await first
        await a.submit(await a.decide())
        await expect(a.decide()).rejects.toThrow('prepare')
        return 'published'
      },
    },
    async request => {
      requests.push(request)
      return requests.length === 1 ? { decision: 'abstain' } : speech
    },
  )
  const before = f.store.head(f.address)
  expect(await f.turn.run(npc, { maxModelCalls: 2 })).toMatchObject({ status: 'published', calls: 2 })
  expect(requests.map(r => [r.canPerform, r.continuation])).toEqual([
    [false, true],
    [false, true],
  ])
  expect(new Set(requests.map(r => r.decisionId)).size).toBe(2)
  expect(f.store.head(f.address).tick).toBe(before.tick + 1)
})

it('rejects concurrent activations of the same actor even from separate execution objects', async () => {
  let release!: () => void, started!: () => void
  const ready = new Promise<void>(done => {
    started = done
  })
  const wait = new Promise<void>(done => {
    release = done
  })
  const f = fixture({
    async run() {
      started()
      await wait
      return 'abstained'
    },
  })
  const first = f.turn.run(npc)
  await ready
  try {
    const other = new CharacterTurn({ ...f.options, loop: officialCharacterLoop })
    await expect(other.run(npc)).rejects.toThrow('busy')
    await expect(other.run(brandId('character:player', 'CharacterId'))).rejects.toThrow('declared NPC')
    await expect(other.run(brandId('character:missing', 'CharacterId'))).rejects.toThrow('declared NPC')
  } finally {
    release()
  }
  await first
})

it('rejects stale proposals after another actor changes the prepared prefix', async () => {
  const f = fixture({
    async run(a) {
      a.prepare({ canPerform: true, continuation: false })
      await new CharacterTurn({ ...f.options, loop: officialCharacterLoop }).run(bob)
      await a.submit(take)
      return 'published'
    },
  })
  expect(await f.turn.run(npc)).toMatchObject({ status: 'stale' })
  expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).not.toBe(npc)
})

it('refuses a canceled submission and permits a later activation', async () => {
  const controller = new AbortController()
  const f = fixture({
    async run(a) {
      a.prepare({ canPerform: true, continuation: false })
      controller.abort()
      await a.submit(take)
      return 'published'
    },
  })
  const before = f.store.head(f.address)
  expect(await f.turn.run(npc, { signal: controller.signal })).toMatchObject({ status: 'interrupted' })
  expect(f.store.head(f.address)).toEqual(before)
  await expect(new CharacterTurn({ ...f.options, loop: officialCharacterLoop }).run(npc)).resolves.toMatchObject({
    status: 'published',
  })
})

it('retains a committed operation after the continuation model fails and never repeats it', async () => {
  const decide = vi.fn(async () => {
    throw new Error('offline')
  })
  const f = fixture(
    {
      async run(a) {
        a.prepare({ canPerform: true, continuation: false })
        await a.submit(take)
        a.prepare({ canPerform: false, continuation: true })
        await a.decide()
        return 'published'
      },
    },
    decide,
  )
  const first = await f.turn.run(npc)
  expect(first).toMatchObject({ status: 'failed', failure: 'provider_failed', performResult: { status: 'accepted' } })
  const actionId = String(first.performResult!.operationId)
  const resumed = new CharacterTurn({
    ...f.options,
    loop: {
      async run(a) {
        const request = a.prepare({ canPerform: true, continuation: false })
        expect(request.canPerform).toBe(false)
        expect(request.result?.status).toBe('accepted')
        await a.submit(speech)
        return 'published'
      },
    },
  })
  expect(
    await resumed.run(npc, {
      continuationOf: { actionId, action: { actionType: 'interact', parameters: take.parameters } },
    }),
  ).toMatchObject({ status: 'published', calls: 0 })
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'entity.transferred')).toHaveLength(1)
})

it.each([
  { label: 'an Error', failure: new Error('host storage failure') },
  { label: 'a rejection without a reason', failure: undefined },
])('propagates $label identified by the host without committing or retaining its lease', async ({ failure }) => {
  const f = fixture(officialCharacterLoop, async () => {
    throw failure
  })
  const turn = new CharacterTurn({
    ...f.options,
    loop: officialCharacterLoop,
    propagateDecisionError: error => error === failure,
  })
  const before = f.store.head(f.address)

  await expect(turn.run(npc)).rejects.toBe(failure)
  expect(f.store.head(f.address)).toEqual(before)
  await expect(
    new CharacterTurn({ ...f.options, loop: officialCharacterLoop, decide: async () => speech }).run(npc),
  ).resolves.toMatchObject({ status: 'published' })
})

it('preserves an identified host error when cancellation happens during the same decision', async () => {
  const controller = new AbortController()
  const failure = new Error('host callback failed before cancellation settled')
  const f = fixture(officialCharacterLoop, async () => {
    controller.abort()
    throw failure
  })
  const turn = new CharacterTurn({
    ...f.options,
    loop: officialCharacterLoop,
    propagateDecisionError: error => error === failure,
  })
  const before = f.store.head(f.address)

  await expect(turn.run(npc, { signal: controller.signal })).rejects.toBe(failure)
  expect(f.store.head(f.address)).toEqual(before)
})

it('adjudicates unreachable private recipients without delivering their content', async () => {
  const f = fixture(
    {
      async run(a) {
        a.prepare({ canPerform: false, continuation: false })
        const result = await a.submit({ ...speech, scope: 'private', addresseeIds: ['character:player'] })
        expect(result).toMatchObject({ status: 'rejected', publicationRejected: true })
        const next = a.prepare({ canPerform: false, continuation: true })
        expect(next.result?.status).toBe('rejected')
        return 'failed'
      },
    },
    undefined,
    [
      {
        eventType: 'character.moved',
        eventVersion: 1,
        data: { characterId: 'character:player', fromLocationId: 'location:room', toLocationId: 'location:next' },
      },
      {
        eventType: 'scene.member_left',
        eventVersion: 1,
        data: { sceneId: 'scene:room', characterId: 'character:player' },
      },
    ],
  )
  expect(await f.turn.run(npc)).toMatchObject({ status: 'failed' })
  expect(f.store.readEvents(f.address).filter(e => e.eventType === 'character.speak')).toEqual([])
})

it('reports a real committed perform when cancellation prevents the following publication', async () => {
  const controller = new AbortController()
  let performed!: () => void
  const ready = new Promise<void>(resolve => {
    performed = resolve
  })
  const progress: unknown[] = []
  const f = fixture({
    async run(a) {
      a.prepare({ canPerform: true, continuation: false })
      await a.submit(take)
      performed()
      await new Promise((_resolve, reject) =>
        a.signal.addEventListener('abort', () => reject(a.signal.reason), { once: true }),
      )
      return 'published'
    },
  })
  const pending = f.turn.run(npc, {
    signal: controller.signal,
    onProgress: value => progress.push(structuredClone(value)),
  })
  await ready
  controller.abort()
  expect(await pending).toMatchObject({
    status: 'interrupted',
    controlledCommitted: true,
    publicationCommitted: false,
    lastDecision: { decision: 'perform', status: 'accepted' },
  })
  expect(progress).toContainEqual(expect.objectContaining({ controlledCommitted: true, publicationCommitted: false }))
  expect(currentEntityState(f.store.readEvents(f.address), 'entity:cup')?.holderId).toBe(npc)
})

it('does not record an invalid abstain as a legal last decision', async () => {
  const f = fixture({
    async run(a) {
      a.prepare({ canPerform: true, continuation: false })
      await a.submit({ decision: 'abstain', illegal: 'extra' })
      return 'abstained'
    },
  })
  const result = await f.turn.run(npc)
  expect(result.status).toBe('failed')
  expect(result.lastDecision).toBeUndefined()
  expect(result.controlledCommitted).toBe(false)
  expect(result.publicationCommitted).toBe(false)
})

it.each(['abstain', 'failed', 'cancelled', 'timeout', 'invalid'])(
  'releases the next connection on %s even if an aborted provider ignores cancellation',
  async outcome => {
    const response = Promise.withResolvers<unknown>()
    const f = fixture(officialCharacterLoop, () => response.promise)
    const other = new WorldStore(f.path)
    cleanup.push(() => other.close())
    const controller = new AbortController()
    const first = f.turn.run(npc, { signal: outcome === 'timeout' ? AbortSignal.timeout(100) : controller.signal })
    const second = new CharacterTurn({
      ...f.options,
      store: other,
      loop: officialCharacterLoop,
      decide: async () => speech,
    }).run(bob)
    await new Promise<void>(done => setImmediate(done))
    expect(f.store.head(f.address).tick).toBe(0)
    const probe = f.options.leases.acquire(f.address, 'no-inference-lease')
    f.options.leases.release(f.address, probe.ownerId, probe.fencingToken)
    if (outcome === 'abstain') response.resolve({ decision: 'abstain' })
    if (outcome === 'failed') response.reject(new Error('offline'))
    if (outcome === 'invalid') response.resolve({ decision: 'invalid' })
    if (outcome === 'cancelled') controller.abort()
    expect(await second).toMatchObject({ status: 'published' })
    response.resolve(speech)
    const result = await first
    expect(result.status).toBe(
      outcome === 'abstain' ? 'abstained' : outcome === 'failed' || outcome === 'invalid' ? 'failed' : 'interrupted',
    )
    expect(other.head(f.address).tick).toBe(1)
    expect(other.logicalTime(f.address)).toBe(0)
  },
)

it('orders NPC, player inbox and async world work across two connections before taking any write lease', async () => {
  const response = Promise.withResolvers<unknown>()
  const f = fixture(officialCharacterLoop, () => response.promise)
  const other = new WorldStore(f.path)
  const leases = new WriterLeaseService(f.path)
  const inbox = new RoundInbox(f.path)
  const { address } = f
  f.options.availability.initialize(
    address,
    f.world.manifest.characters.map(row => ({ characterId: row.characterId, state: 'ready' })),
  )
  const coordinator = new RoundCoordinator({
    ...f.options,
    store: other,
    leases,
    inbox,
    ownerId: 'player:inbox',
    runtimeLane: { address, manifestHash: f.world.manifestHash, enqueueRound: async work => work() },
  })
  cleanup.push(() => {
    coordinator.close()
    inbox.close()
    leases.close()
    other.close()
  })
  const npcWork = f.turn.run(npc)
  const probe = leases.acquire(address, 'model-probe')
  leases.release(address, probe.ownerId, probe.fencingToken)
  const player = coordinator.submit({
    idempotencyKey: 'player:line',
    principalId: 'principal:player',
    correlationId: 'player:line',
    action: { actionType: 'speak', parameters: { text: 'hello' } },
  })
  const world = executeWorldRound({ ...f.options, owner: 'system:one' }, snapshot => {
    expect(snapshot.head.tick).toBe(2)
    return { events: [], authority: { source: 'system' } }
  })
  await new Promise<void>(done => setImmediate(done))
  expect(other.head(address).tick).toBe(0)
  response.resolve(speech)
  await expect(npcWork).resolves.toMatchObject({ status: 'published' })
  await expect(player).resolves.toMatchObject({ tick: 2 })
  await world
  expect(other.head(address).tick).toBe(3)
  expect(
    other
      .readEvents(address)
      .filter(row => row.eventType === 'action.resolved')
      .map(row => (row.data as WorldJsonObject).actorId),
  ).toEqual([npc, 'character:player'])
  expect(other.logicalTime(address)).toBe(0)
})
