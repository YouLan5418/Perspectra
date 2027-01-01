import { evaluateHabit, reflectionPolicy } from '@perspectra/providers/mind'
import { officialCharacterLoop, withActorTrees } from '@perspectra/providers/character-loop'
import { withTestBoundaries, type TestBoundaries, type CommitIntent } from './experiment-boundaries.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { brandId, hashWorldJson, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  currentLocation,
  currentEntityState,
  RulebookRegistry,
  createCoreRulebookRegistry,
  FrozenInteractionRulebook,
  WorldBootstrap,
} from '@perspectra/core/kernel'
import {
  CharacterRuntimeAvailabilityService,
  CognitionProjectionRebuilder,
  WorldStore,
  WriterLeaseService,
} from '@perspectra/core/store'
import { basicInteractionPackage, frozenInteractionWorld } from '../../../../tests/fixtures/frozen-interaction-world.ts'
import { settleReflections } from './character-reflection.ts'
import { CharacterTurn } from './character-turn.ts'
import { settleHabits } from './habit-execution.ts'
import { ExecutionModelAccount, withExecutionObservation } from './execution-observation.ts'
import { actionHandles, finishAction, wakeEnvelopes, observationSource } from './deferred-work.ts'
import { inOrder, reserveOrder } from './logical-order.ts'
import { inspectMind, mindContext, mindProjection, retireSentinel, upsertHabit, upsertSentinel } from './mind-policy.ts'
import {
  advanceLogicalTime,
  commitMindPolicy,
  executeDeferredRound,
  executeWorldRound,
  registerDueEffect,
} from './world-round-execution.ts'

const actorId = brandId('character:npc', 'CharacterId')
const other = brandId('character:bob', 'CharacterId')
const retire = { decision: 'retire_habit', habitId: 'walk' }
const takeCup = {
  decision: 'perform',
  actionType: 'interact',
  parameters: {
    targetRef: { kind: 'entity', id: 'entity:cup' },
    bindingId: 'binding:entity:cup:base:take',
    definitionRef: { id: 'base:take', version: 1 },
    arguments: {},
  },
}
const observation = {
  eventType: 'observation.upsert',
  eventVersion: 1,
  data: { id: 'source', value: { observerId: actorId, content: { text: '雨停了。' } } },
}
const remove = { eventType: 'observation.remove', eventVersion: 1, data: { id: 'source' } }

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'policy-'))
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path),
    availability = new CharacterRuntimeAvailabilityService(path)
  onTestFinished(() => {
    availability.close()
    leases.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const world = frozenInteractionWorld()
  new WorldBootstrap(store, false, new FrozenInteractionRulebook([basicInteractionPackage])).activate(world)
  const address = world.manifest.address
  store.takeControl(address)
  const input = { store, leases, address }
  const publish = (...events: WorldEventDraft[]) =>
    executeWorldRound({ ...input, owner: 'test:' + store.head(address).headSeq }, () => ({
      events,
      authority: { source: 'test' },
    }))
  await publish(observation)
  const source = observationSource(store.readEvents(address).at(-2)!)
  const habit = {
    actorId,
    habitId: 'walk',
    version: 1,
    summary: '独自散步',
    trigger: { rain: false },
    actionTemplate: { target: 'private' },
    sourceRefs: [source],
  }
  const run = async (
    decision: WorldJsonObject,
    options: {
      expressionOnly?: boolean
      beforeActionExpression?: boolean
      activity?: boolean
      actor?: typeof actorId
      dispatched?: () => void
      beforeDispatch?: () => Promise<unknown>
    } = {},
  ) => {
    let submission, context
    const turn = new CharacterTurn({
      ...input,
      availability,
      allowUnrelatedCommits: true,
      beforeActionExpression: options.beforeActionExpression === true,
      rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
      projectContext: ctx => (options.activity ? { ...ctx, activity: {} } : ctx),
      loop: {
        async run(a) {
          context = a.prepare({ continuation: false, canPerform: true }).context
          await options.beforeDispatch?.()
          submission = await a.submit(await a.decide())
          return 'abstained'
        },
      },
      decide: async () => {
        options.dispatched?.()
        return decision
      },
    })
    const result = await turn.run(options.actor ?? actorId, { expressionOnly: !!options.expressionOnly })
    return { result, submission, context }
  }
  const proposal = {
    habitId: habit.habitId,
    version: 1,
    summary: habit.summary,
    trigger: habit.trigger,
    actionTemplate: habit.actionTemplate,
    evidenceSeq: source.sourceSeq,
  }
  const updates = [{ kind: 'open-loop', text: 'check rain', status: 'open', evidenceSeq: source.sourceSeq }]
  const reflect = (
    send: Parameters<typeof settleReflections>[0]['send'],
    seq = source.sourceSeq,
    afterSeq = 0,
    automaticHabits = false,
  ) =>
    settleReflections({
      ...input,
      afterSeq,
      automaticHabits,
      pending: new Map([[actorId, { triggerSeq: seq, afterSeq, anchors: [seq] }]]),
      lastAttempted: new Map(),
      remainingActivations: 1,
      policy: reflectionPolicy({ triggers: [], maxCallsPerCycle: 1 }),
      control: {
        cycleId: 'test',
        signal: new AbortController().signal,
        observe: () => {},
        activate: async (characterId, fn) => ({ characterId, ...(await fn(new AbortController().signal, () => {})) }),
      },
      send,
    })
  return { ...input, input, habit, source, publish, run, availability, reflect, proposal, updates, path }
}

function observeOperations() {
  const intents: CommitIntent[] = []
  const outcomes: Parameters<NonNullable<TestBoundaries['operationOutcome']>>[0][] = []
  const settled: Parameters<NonNullable<TestBoundaries['decisionSettled']>>[0][] = []
  const prepared: Parameters<NonNullable<TestBoundaries['decisionPrepared']>>[0][] = []
  const control: TestBoundaries = {
    beforeLease() {},
    beforeCommit() {},
    released() {},
    afterSubmit() {},
    activeNow: () => performance.now(),
    timeout: ms => AbortSignal.timeout(ms),
    decisionPrepared(event) {
      prepared.push(event)
    },
    operationCommitIntent(event) {
      intents.push(event)
      throw new Error('recorder unavailable')
    },
    operationOutcome(event) {
      outcomes.push(event)
    },
    decisionSettled(event) {
      settled.push(event)
    },
  }
  return { control, intents, outcomes, settled, prepared }
}

it('attributes normalized before + perform writes individually and direct actor-tree submissions without a model id', async () => {
  const { input, store, address, availability } = await fixture()
  const recorder = observeOperations()
  const options = {
    ...input,
    availability,
    beforeActionExpression: true,
    rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
  }
  const turn = new CharacterTurn({
    ...options,
    loop: officialCharacterLoop,
    decide: async ({ request, signal }) => {
      expect(recorder.prepared.at(-1)).toEqual({ actorId, activation: signal, decisionId: request.decisionId })
      return request.continuation
        ? { decision: 'abstain' }
        : { ...takeCup, before: { segments: [{ type: 'speech', text: '我拿一下。' }] } }
    },
  })
  const result = await withTestBoundaries(recorder.control, () => turn.run(actorId))
  expect(result).toMatchObject({ controlledCommitted: true, publicationCommitted: true })
  const decisionId = recorder.prepared[0]!.decisionId
  expect(recorder.intents).toMatchObject([
    { source: 'decision', decisionId, opIndex: 0, opKind: 'express' },
    { source: 'decision', decisionId, opIndex: 1, opKind: 'world_action' },
  ])
  const commits = recorder.intents.map(
    row => store.committedRound(address, brandId(row.transactionId, 'TransactionId'))!,
  )
  expect(commits[0]!.headSeq).toBeLessThan(commits[1]!.headSeq)
  expect(recorder.settled.at(-1)).toMatchObject({ status: 'abstained', submitted: true })
  const tree = new CharacterTurn({
    ...options,
    loop: withActorTrees(officialCharacterLoop, {
      characters: [
        {
          characterId: actorId,
          fallback: 'abstain',
          branches: [{ action: { kind: 'move', locationId: 'location:next' } }],
        },
      ],
    }),
    decide: async () => {
      throw new Error('unexpected model call')
    },
  })
  const before = store.head(address)
  const send = vi.fn()
  const direct = await withTestBoundaries(recorder.control, () => tree.run(actorId, { beforeModelCall: send }))
  expect(send).not.toHaveBeenCalled()
  expect(store.head(address).tick).toBe(before.tick + 1)
  const events = store.readEvents(address)
  expect(currentLocation(events, actorId)).toBe('location:next')
  const tx = events.slice(before.headSeq)
  expect(new Set(tx.map(row => row.transactionId))).toEqual(new Set([recorder.intents.at(-1)!.transactionId]))
  expect(tx.filter(row => row.eventType === 'character.moved')).toHaveLength(1)
  expect(recorder.outcomes.at(-1)).toMatchObject({ source: 'actor_tree', opIndex: 0, status: 'accepted' })
  expect(direct).toMatchObject({ calls: 0, controlledCommitted: true })
  expect(recorder.intents.at(-1)).toMatchObject({ source: 'actor_tree', opIndex: 0 })
  expect(recorder.intents.at(-1)).not.toHaveProperty('decisionId')
})

it('observes the final consumed reply when the official loop cannot afford to submit a repaired perform', async () => {
  const { input, store, address, availability } = await fixture()
  const recorder = observeOperations()
  const before = store.head(address)
  const turn = new CharacterTurn({
    ...input,
    availability,
    loop: officialCharacterLoop,
    rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
    decide: async ({ reserveFormatRetry: reserve }) => {
      expect(reserve!()).toBe(true)
      return { decision: 'perform', actionType: 'move', parameters: { locationId: 'location:next' } }
    },
  })
  const result = await withTestBoundaries(recorder.control, () => turn.run(actorId, { maxModelCalls: 2 }))
  expect(result).toMatchObject({ status: 'budget_exhausted', calls: 2 })
  expect(recorder.prepared).toHaveLength(1)
  expect(recorder.outcomes).toEqual([])
  expect(recorder.settled).toEqual([
    {
      actorId,
      decisionId: recorder.prepared[0]!.decisionId,
      source: 'decision',
      status: 'budget_exhausted',
      reason: 'budget_exhausted',
      submitted: false,
    },
  ])
  expect(recorder.intents).toEqual([])
  expect(store.head(address)).toEqual(before)
})

const speech = { kind: 'express', segments: [{ type: 'speech', text: '我来看看。' }] }
const move = { kind: 'world_action', actionType: 'move', parameters: { locationId: 'location:next' } }
const interact = { kind: 'world_action', actionType: 'interact', parameters: takeCup.parameters }

it('records the committed retirement before a projection failure interrupts the batch', async () => {
  const { input, store, address, habit, availability } = await fixture()
  await upsertHabit(input, habit)
  const recorder = observeOperations()
  const failure = new Error('mind projection failed')
  const atProjection: number[] = []
  const atRelease: number[] = []
  recorder.control.released = () => {
    atRelease.push(recorder.outcomes.length)
  }
  const onReceipts = vi.fn()
  const turn = new CharacterTurn({
    ...input,
    availability,
    onReceipts,
    loop: officialCharacterLoop,
    rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
    decide: async () => ({
      ops: [
        { kind: 'mind_op', op: 'retire_habit', habitId: 'walk', callId: 'retire-1' },
        { kind: 'express', callId: 'speech-2', segments: [{ type: 'speech', text: '不应送达' }] },
      ],
    }),
    onCommitted: async () => {
      atProjection.push(recorder.outcomes.length)
      throw failure
    },
  })
  const before = store.head(address)
  await expect(withTestBoundaries(recorder.control, () => turn.run(actorId))).rejects.toBe(failure)
  const rows = store.readEvents(address).slice(before.headSeq)
  expect(rows.map(e => e.eventType)).toEqual(['character.mind-policy', 'world.tick-advanced'])
  expect(store.head(address).tick - before.tick).toBe(1)
  expect(recorder.prepared).toHaveLength(1)
  const { decisionId } = recorder.prepared[0]!
  const origin = { actorId, decisionId, source: 'decision', opIndex: 0, opKind: 'mind_op' }
  expect(recorder.intents).toEqual([{ ...origin, transactionId: rows[0]!.transactionId }])
  expect(recorder.settled).toMatchObject([{ decisionId, status: 'failed', submitted: true }])
  expect.soft(recorder.outcomes).toEqual([{ ...origin, callId: 'retire-1', status: 'accepted' }])
  expect.soft(atRelease).toEqual([1])
  expect.soft(atProjection).toEqual([1])
  expect(onReceipts).toHaveBeenCalledExactlyOnceWith(
    recorder.prepared[0]!.activation,
    [{ kind: 'mind_op', callId: 'retire-1', status: 'accepted' }],
    true,
  )
})

it.each([
  {
    name: 'three accepted writes',
    ops: [speech, interact, speech],
    statuses: ['accepted', 'accepted', 'accepted'],
    ticks: 3,
    terminal: 'answered',
  },
  {
    name: 'conflicting moves',
    ops: [move, move, speech],
    statuses: ['rejected', 'rejected', 'skipped'],
    ticks: 0,
    terminal: 'rejected',
  },
  {
    name: 'rulebook rejection',
    ops: [{ ...interact, parameters: { ...takeCup.parameters, bindingId: 'missing' } }, speech],
    statuses: ['rejected', 'skipped'],
    ticks: 1,
    terminal: 'rejected',
  },
])('settles exactly one decision for $name', async ({ ops, statuses, ticks, terminal }) => {
  const { run, store, address } = await fixture()
  const recorder = observeOperations()
  const before = store.head(address)
  await withTestBoundaries(recorder.control, () => run({ ops }, { beforeActionExpression: true }))
  expect(recorder.prepared).toHaveLength(1)
  const { decisionId } = recorder.prepared[0]!
  expect(recorder.settled).toMatchObject([{ decisionId, status: terminal, submitted: true }])
  expect(recorder.outcomes).toMatchObject(
    statuses.map((status, opIndex) => ({ decisionId, opIndex, status, opKind: ops[opIndex]!.kind })),
  )
  expect(store.head(address).tick - before.tick).toBe(ticks)
  expect(recorder.intents).toHaveLength(ticks)
  for (const [opIndex, intent] of recorder.intents.entries()) {
    expect(intent).toMatchObject({ decisionId, opIndex })
    const tx = store.committedRound(address, brandId(intent.transactionId, 'TransactionId'))!
    expect(tx.tick).toBe(before.tick + opIndex + 1)
    expect(tx.events.filter(e => e.eventType === 'action.resolved')).toMatchObject([
      { data: { actorId, accepted: statuses[opIndex] === 'accepted' } },
    ])
  }
  expect(
    store
      .readEvents(address)
      .slice(before.headSeq)
      .filter(e => e.eventType === 'character.speak'),
  ).toHaveLength(ticks === 3 ? 2 : 0)
})

it('settles the superseded reply once and keeps the next decision independent', async () => {
  const { input, availability } = await fixture()
  const recorder = observeOperations()
  const turn = new CharacterTurn({
    ...input,
    availability,
    rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
    loop: {
      async run(a) {
        const options = { continuation: false, canPerform: true }
        a.prepare(options)
        await a.decide()
        a.prepare(options)
        await a.submit(await a.decide())
        return 'abstained'
      },
    },
    decide: async () => (recorder.prepared.length === 1 ? { ops: [speech] } : { decision: 'abstain' }),
  })
  const result = await withTestBoundaries(recorder.control, () => turn.run(actorId))
  expect(result).toMatchObject({ status: 'abstained', calls: 2 })
  const ids = recorder.prepared.map(row => row.decisionId)
  expect(new Set(ids).size).toBe(2)
  expect(recorder.settled).toMatchObject([
    { decisionId: ids[0], status: 'stale', submitted: false, reason: 'superseded' },
    { decisionId: ids[1], status: 'abstained', submitted: true },
  ])
  expect(recorder.intents).toEqual([])
  expect(recorder.outcomes).toEqual([])
})

it('never turns a failed commit intent into an accepted operation', async () => {
  const { store, address, run } = await fixture()
  const before = store.head(address)
  const recorder = observeOperations()
  const failure = new Error('commit refused')
  using commit = vi.spyOn(store, 'commitRound').mockRejectedValueOnce(failure)
  await expect(withTestBoundaries(recorder.control, () => run({ ops: [interact, speech] }))).rejects.toBe(failure)
  expect(commit).toHaveBeenCalledOnce()
  expect(recorder.prepared).toHaveLength(1)
  const { decisionId } = recorder.prepared[0]!
  expect(recorder.intents).toMatchObject([
    { decisionId, opIndex: 0, transactionId: commit.mock.calls[0]![0].transactionId },
  ])
  expect(store.committedRound(address, commit.mock.calls[0]![0].transactionId)).toBeUndefined()
  expect(store.head(address)).toEqual(before)
  expect(recorder.outcomes).toEqual([])
  expect(recorder.settled).toMatchObject([{ decisionId, status: 'failed', submitted: true }])
})

it('separates an intervening clock transaction from a retirement and observes preflight without a write', async () => {
  const { input, store, address, habit, run } = await fixture()
  await upsertHabit(input, habit)
  const recorder = observeOperations()
  const op = { kind: 'mind_op', op: 'retire_habit', habitId: 'walk' }
  const denied = await withTestBoundaries(recorder.control, () =>
    run({ ops: [op, op, { kind: 'express', segments: [{ type: 'speech', text: '不应发表' }] }] }),
  )
  expect(denied.result.publicationCommitted).toBe(false)
  expect(recorder.intents).toHaveLength(0)
  expect(recorder.outcomes).toMatchObject([
    { opIndex: 0, status: 'rejected', reason: 'conflicting_habit' },
    { opIndex: 1, status: 'rejected', reason: 'conflicting_habit' },
    { opIndex: 2, status: 'skipped', reason: 'conflicting_habit' },
  ])
  const before = store.head(address)
  const result = await withTestBoundaries(recorder.control, () =>
    run(retire, {
      dispatched: () => registerDueEffect(input, { dueAt: 0, resolve: () => [] }),
    }),
  )
  expect(result.result.mindOpsCommitted).toBe(1)
  const rows = store.readEvents(address).slice(before.headSeq)
  expect(rows.map(e => e.eventType)).toEqual(['world.tick-advanced', 'character.mind-policy', 'world.tick-advanced'])
  expect(recorder.intents).toEqual([
    {
      actorId,
      decisionId: recorder.prepared.at(-1)!.decisionId,
      source: 'decision',
      opIndex: 0,
      opKind: 'mind_op',
      transactionId: rows[1]!.transactionId,
    },
  ])
  expect(rows[0]!.transactionId).not.toBe(recorder.intents[0]!.transactionId)
})

it('reports only installed reflection record ids and habit versions in their single transaction', async () => {
  const { store, address, reflect, proposal, updates, source } = await fixture()
  const recorder = observeOperations()
  await withTestBoundaries(recorder.control, () =>
    reflect(async () => ({
      updates: [
        ...updates,
        { kind: 'character-goal', text: 'check rain', status: 'active', evidenceSeq: source.sourceSeq },
      ],
      habitProposals: [proposal, { ...proposal, habitId: 'bad', version: 7 }],
    })),
  )
  expect(recorder.intents).toHaveLength(1)
  const intent = recorder.intents[0]!
  const events = store.committedRound(address, brandId(intent.transactionId, 'TransactionId'))!.events
  expect(events.map(e => e.eventType)).toEqual(['character.reflect', 'character.mind-policy', 'world.tick-advanced'])
  const operations = (events[0]!.data as WorldJsonObject).operations as WorldJsonObject[]
  expect(operations).toHaveLength(2)
  expect(intent).toMatchObject({
    actorId,
    source: 'reflection',
    opKind: 'reflection',
    reflection: {
      operationIds: operations.map(op => op.operationId),
      recordIds: operations.map(op => op.recordId),
      habits: [{ habitId: 'walk', version: 1 }],
    },
  })
})

it('delivers the same authorized sentinel summaries in regular turns and frozen baselines', async () => {
  const { input, publish, run, source } = await fixture()
  const proposal = {
    actorId,
    sentinelId: 'rain',
    version: 1,
    summary: '留意天气变化',
    keywords: ['SCANNER_KEY'],
    queryText: 'SCANNER_QUERY',
    sourceRefs: [source],
  }
  const verify = async (version?: number, retired = false, owner = actorId) => {
    const history = input.store.readEvents(input.address)
    const scanner = inspectMind(input, history, owner).sentinels
    if (version)
      expect(scanner).toEqual([
        {
          sentinelId: 'rain',
          version,
          summary: version === 1 ? proposal.summary : '天气转晴',
          retired,
          keywords: proposal.keywords,
          queryText: proposal.queryText,
        },
      ])
    else expect(scanner).toEqual([])
    const { context } = await run({ decision: 'abstain' }, { actor: owner })
    expect(context).toBeDefined()
    expect(context).not.toHaveProperty('mindPolicies.activeSentinels')
    expect(JSON.stringify(context)).not.toMatch(/SCANNER_QUERY|SCANNER_KEY|留意天气变化|天气转晴/)
    const frozen = mindProjection(input, history, owner, 0)
    expect(frozen.activeSentinels).toEqual([])
    expect(frozen.changes).toEqual([])
  }
  await upsertSentinel(input, proposal)
  await verify(1)
  await verify(undefined, false, other)
  await upsertSentinel(input, { ...proposal, version: 2, summary: '天气转晴' })
  await verify(2)
  await retireSentinel(input, actorId, 'rain', 2)
  await verify(2, true)
  await upsertSentinel(input, { ...proposal, sentinelId: 'snow' })
  await publish(remove)
  await verify()
})

it('locks v1 in v10 and denies Genesis, direct and due-effect forgeries', async () => {
  const { input, store, address, publish } = await fixture()
  const locked = store.readManifest(address)!
  expect(locked.manifest).toMatchObject({
    schemaVersion: 10,
    registries: {
      events: {
        definitions: expect.arrayContaining([
          { name: 'character.mind-policy', version: 1, schemaHash: expect.stringMatching(/^sha256:/) },
        ]),
      },
    },
  })
  const forged = { eventType: 'character.mind-policy', eventVersion: 1, data: { op: 'retire_habit' } }
  const ids = {
    transactionId: brandId('forged', 'TransactionId'),
    roundId: brandId('forged', 'InteractionRoundId'),
    correlationId: 'forged',
  }
  const head = store.head(address)
  expect(() =>
    store.activateBranch({
      ...locked,
      ...ids,
      address,
      genesisEvents: [forged],
      genesisHash: hashWorldJson('world-genesis-plan', [forged]),
    }),
  ).toThrow('owned by the core')
  await expect(publish(forged)).rejects.toThrow('owned by the core')
  const direct = (eventVersion: number) =>
    store.commitRound({
      ...ids,
      address,
      events: [{ ...forged, eventVersion }],
      outbox: [],
      expectedTick: head.tick,
      nextTick: head.tick + 1,
      expectedHeadSeq: head.headSeq,
      authority: { source: 'character-reflection' },
    })
  await expect(direct(1)).rejects.toThrow('owned by the core')
  await expect(direct(2)).rejects.toThrow('is not locked')
  registerDueEffect(input, { dueAt: 1, resolve: () => [forged] })
  await expect(advanceLogicalTime(input, 1)).rejects.toThrow('owned by the core')
  expect(store.head(address)).toEqual(head)
})

it('binds versions and sources, retires silently and keeps independent fork histories', async () => {
  const { store, address, input, habit, source, run } = await fixture()
  await advanceLogicalTime(input, 5)
  for (const invalid of [
    { actorId: other },
    { sourceRefs: [] },
    { sourceRefs: [{ ...source, sourceId: 'other' }] },
    { version: 2 },
    { summary: '字'.repeat(241) },
  ]) {
    await expect(upsertHabit(input, { ...habit, ...invalid })).rejects.toThrow()
  }
  await upsertHabit(input, habit)
  await expect(upsertHabit(input, habit)).rejects.toThrow('version')
  await upsertHabit(input, { ...habit, version: 2 })
  const head = store.head(address)
  const child = { ...address, branchId: brandId('branch:fork', 'BranchId') }
  store.forkBranch(address, child, head.headSeq)
  for (const invalid of [{ habitId: 'unknown' }, { expectedVersion: 1 }, { reason: ' ' }, { actorId: other }]) {
    expect((await run({ ...retire, ...invalid })).result).toMatchObject({ status: 'failed', failure: 'invalid_output' })
  }
  for (const option of [{ expressionOnly: true }, { activity: true }, { actor: other }]) {
    const rejected = await run(retire, option)
    expect(rejected.result).toMatchObject({ failure: 'invalid_output' })
    if (option.actor) expect(rejected.context).not.toHaveProperty('mindPolicies')
  }
  expect(store.head(address)).toEqual(head)
  const accepted = await run({ ...retire, expectedVersion: 2 })
  const visible = { activeHabits: [{ habitId: 'walk', version: 2, summary: habit.summary }] }
  expect(accepted.context).toHaveProperty('mindPolicies', visible)
  expect(accepted.submission).toEqual({
    decision: 'abstain',
    status: 'accepted',
    controlledCommitted: false,
    publicationRejected: false,
    mindOpsCommitted: 1,
  })
  expect(accepted.result).toMatchObject({
    status: 'abstained',
    calls: 1,
    mindOpsCommitted: 1,
    lastDecision: { decision: 'abstain', mindOpsCommitted: 1 },
    publicationCommitted: false,
  })
  expect(store.logicalTime(address)).toBe(5)
  expect(store.readEvents(address).slice(head.headSeq)).toMatchObject([
    { eventType: 'character.mind-policy', data: { op: 'retire_habit', retiredAtLogicalTime: 5 } },
    { eventType: 'world.tick-advanced' },
  ])
  expect((await run({ decision: 'abstain' })).context).not.toHaveProperty('mindPolicies')
  for (const version of [1, 2, 3, 4]) await expect(upsertHabit(input, { ...habit, version })).rejects.toThrow('retired')
  expect(mindContext({ store, address: child }, store.readEvents(child), actorId)).toEqual({ mindPolicies: visible })
})

it.each([remove, observation])(
  'withdraws policy grants on $eventType before dispatch without undoing facts',
  async event => {
    const { input, store, address, habit, publish, run } = await fixture()
    await upsertHabit(input, habit)
    const history = store.readEvents(address)
    const pending = await run(retire, { beforeDispatch: () => publish(event) })
    expect(pending.context).toHaveProperty('mindPolicies')
    expect(pending.result).toMatchObject({ status: 'stale', calls: 0 })
    expect(store.revokedSources(address).has(history.at(-2)!.seq)).toBe(true)
    expect(store.readEvents(address).slice(0, history.length)).toEqual(history)
    const next = await run(retire)
    expect(next.context).not.toHaveProperty('mindPolicies')
    expect(next.result).toMatchObject({ failure: 'invalid_output' })
    await expect(upsertHabit(input, { ...habit, version: 2 })).rejects.toThrow('unauthorized')
  },
)

it('invalidates an otherwise unchanged prepared view on a policy update', async () => {
  const { input, habit, run } = await fixture()
  await upsertHabit(input, habit)
  expect(
    (await run(retire, { beforeDispatch: () => upsertHabit(input, { ...habit, version: 2 }) })).result,
  ).toMatchObject({ status: 'stale', calls: 0 })
})

it('rechecks the private grant after waiting for an earlier same-time commit', async () => {
  const { input, habit, run, publish, store, address } = await fixture()
  await upsertHabit(input, habit)
  const slot = reserveOrder(input)
  const dispatched = Promise.withResolvers<void>()
  const withdrawal = publish(remove)
  const pending = run(retire, { dispatched: dispatched.resolve })
  await dispatched.promise
  slot.release()
  await withdrawal
  expect((await pending).result).toMatchObject({ status: 'stale', calls: 1 })
  expect(store.readEvents(address).filter(event => event.eventType === 'character.mind-policy')).toHaveLength(1)
})

it('refuses pending proposals after runtime retirement', async () => {
  const { input, habit, store } = await fixture()
  const slot = reserveOrder(input)
  const pending = upsertHabit(input, habit)
  store.retireRuntime()
  slot.release()
  await expect(pending).rejects.toThrow('branch runtime expired')
})

it('rejects conflicting retirements, then accepts four independent ones alongside a publication', async () => {
  const { input, habit, run, store, address } = await fixture()
  const ops = Array.from({ length: 5 }, (_, i) => ({ kind: 'mind_op', op: 'retire_habit', habitId: 'walk' + i }))
  for (const op of ops) await upsertHabit(input, { ...habit, habitId: op.habitId })
  const head = store.head(address)
  expect((await run({ ops: [ops[0]!, ops[0]!] })).submission).toMatchObject({
    receipts: [{ reason: 'conflicting_habit' }, { reason: 'conflicting_habit' }],
  })
  expect(store.head(address)).toEqual(head)
  const speech = { kind: 'express', segments: [{ type: 'speech', text: '早。' }] }
  const { result, submission } = await run({ ops: [ops[0]!, speech, ...ops.slice(1)] })
  expect(submission).toMatchObject({
    decision: 'publish',
    mindOpsCommitted: 4,
    receipts: expect.arrayContaining([{ status: 'rejected', reason: 'budget_exceeded' }]),
  })
  expect(result).toMatchObject({ mindOpsCommitted: 4, publicationCommitted: true })
  expect(store.head(address).tick - head.tick).toBe(5)
})

it.each(['read', 'withdraw', 'budget'] as const)(
  'runs ordered concurrent queries outside the writer and rechecks grants (%s)',
  async mode => {
    const { input, availability, source, publish, store, address } = await fixture()
    const head = store.head(address)
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const calls: number[] = []
    const receipts: WorldJsonObject[] = []
    const ops = [1, 2, 3].map(i => ({ kind: 'query', tool: 'look', args: { i }, callId: 'id' + i }))
    const turn = new CharacterTurn({
      ...input,
      availability,
      rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
      queries: new Map([
        [
          'look',
          {
            schema: { type: 'object' },
            description: 'look',
            async read({ args, asOfWorldSeq, branchId, runtimeEpoch }) {
              expect([branchId, asOfWorldSeq, runtimeEpoch]).toEqual([
                address.branchId,
                head.headSeq,
                store.runtimeEpoch(address),
              ])
              calls.push(Number(args.i))
              if (args.i === 1) await finish.promise
              if (args.i === 2) throw new Error('private handler failure')
              if (args.i === 3) started.resolve()
              return { value: args.i!, sourceRefs: [source] }
            },
          },
        ],
      ]),
      onReceipts: (_, rows) => receipts.push(...rows),
      decide: async () => ({ ops }),
      loop: {
        async run(a) {
          for (let i = 0; i < (mode === 'budget' ? 1 : 3); i++) {
            a.prepare({ canPerform: false, continuation: i > 0 })
            await a.submit(await a.decide())
          }
          return 'abstained'
        },
      },
    })
    const pending = turn.run(actorId, { maxModelCalls: mode === 'budget' ? 1 : 4 })
    if (mode !== 'budget') {
      await started.promise
      const held = input.leases.acquire(address, 'probe', 1000)
      input.leases.release(address, 'probe', held.fencingToken)
      if (mode === 'withdraw') await publish(remove)
      finish.resolve()
    }
    const result = await pending
    if (mode === 'withdraw') {
      expect(result).toMatchObject({ status: 'stale', calls: 1 })
      expect(receipts).toEqual([])
      return
    }
    expect(store.head(address)).toEqual(head)
    expect(calls).toEqual(mode === 'budget' ? [] : [1, 2, 3, 1, 2, 3])
    expect(receipts.slice(-3).map(row => row.reason)).toEqual(Array(3).fill('budget_exceeded'))
    if (mode === 'read')
      expect(receipts.slice(0, 3)).toMatchObject([
        { callId: 'id1', value: 1 },
        { callId: 'id2', reason: 'query_failed' },
        { callId: 'id3', value: 3 },
      ])
  },
)

it.each(['legacy', 'habit', 'mixed'] as const)(
  'installs %s reflection in one round and returns its actual head',
  async mode => {
    const { input, store, address, reflect, proposal, updates, source } = await fixture()
    await advanceLogicalTime(input, 7)
    const before = store.head(address)
    const through = await reflect(async () => ({
      ...(mode === 'habit' ? {} : { updates }),
      ...(mode === 'legacy' ? {} : { habitProposals: [proposal] }),
    }))
    const events = store.readEvents(address).slice(before.headSeq)
    expect(events.map(e => e.eventType)).toEqual([
      ...(mode === 'habit' ? [] : ['character.reflect']),
      ...(mode === 'legacy' ? [] : ['character.mind-policy']),
      'world.tick-advanced',
    ])
    expect(new Set(events.map(e => e.transactionId)).size).toBe(1)
    expect(store.head(address)).toMatchObject({ headSeq: through, tick: before.tick + 1 })
    expect(store.logicalTime(address)).toBe(7)
    const authority = store.readRoundAuthority(address, events[0]!.transactionId)!
    expect(JSON.stringify(authority)).not.toContain(proposal.summary)
    if (mode !== 'legacy') {
      expect(events.at(-2)!.data).toMatchObject({
        actorId,
        sourceRefs: [source],
        op: 'upsert_habit',
        contextThroughSeq: before.headSeq,
      })
      expect(JSON.stringify(authority)).toContain('habitHashes')
      expect(mindContext(input, store.readEvents(address), actorId)).toHaveProperty('mindPolicies')
    }
    let duplicate = false
    await reflect(async () => {
      duplicate = true
      return { updates: [] }
    })
    expect(duplicate).toBe(false)
  },
)

it.each(['retire', 'revise'] as const)('keeps independent L3 edits across a concurrent %s', async mode => {
  const { input, store, address, habit, reflect, run, proposal, updates } = await fixture()
  await upsertHabit(input, habit)
  const started = Promise.withResolvers<string>()
  const resume = Promise.withResolvers<void>()
  const pending = reflect(async (_, call) => {
    started.resolve(call.messages[1]!.content)
    await resume.promise
    return {
      updates,
      habitProposals: [
        { ...proposal, version: 2, summary: 'stale' },
        { ...proposal, habitId: 'new' },
      ],
    }
  })
  const context = JSON.parse(await started.promise)
  expect(context.activeHabits).toEqual([{ habitId: 'walk', version: 1, summary: habit.summary }])
  const probe = input.leases.acquire(address, 'probe', 1000)
  input.leases.release(address, 'probe', probe.fencingToken)
  if (mode === 'retire') expect((await run(retire)).result.mindOpsCommitted).toBe(1)
  else await upsertHabit(input, { ...habit, version: 2, summary: 'revision' })
  const before = store.head(address)
  resume.resolve()
  const through = await pending
  expect(through).toBe(store.head(address).headSeq)
  const history = store.readEvents(address)
  expect(history.slice(before.headSeq)).toMatchObject([
    { eventType: 'character.reflect' },
    { eventType: 'character.mind-policy', data: { habitId: 'new' } },
    { eventType: 'world.tick-advanced' },
  ])
  expect(mindContext(input, history, actorId).mindPolicies?.activeHabits).toEqual([
    ...(mode === 'retire' ? [] : [{ habitId: 'walk', version: 2, summary: 'revision' }]),
    { habitId: 'new', version: 1, summary: habit.summary },
  ])
})

it.each(['remove', 'replace', 'takeover', 'seal'] as const)('drops the entire pending L3 result on %s', async mode => {
  const { store, address, path, publish, reflect, proposal, updates } = await fixture()
  const started = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>()
  const pending = reflect(async () => {
    started.resolve()
    await resume.promise
    return { updates, habitProposals: [proposal] }
  })
  await started.promise
  const otherStore = new WorldStore(path)
  try {
    if (mode === 'takeover') {
      const epoch = store.runtimeEpoch(address)!
      otherStore.takeControl(address)
      expect(store.runtimeEpoch(address)).toBe(epoch + 1)
    } else if (mode === 'seal') otherStore.settlementBoundary(address)(true)
    else await publish(mode === 'remove' ? remove : observation)
    const head = store.head(address)
    resume.resolve()
    await pending
    expect(store.head(address)).toEqual(head)
  } finally {
    otherStore.close()
  }
})

it('rejects foreign, revoked and omitted evidence, forged identity and malformed habits independently', async () => {
  const { store, address, publish, reflect, proposal, updates } = await fixture()
  await publish(
    remove,
    { ...observation, data: { id: 'foreign', value: { observerId: other, content: { text: 'SECRET' } } } },
    { ...observation, data: { ...observation.data, id: 'earlier' } },
    { ...observation, data: { ...observation.data, id: 'current' } },
  )
  const before = store.head(address)
  const seq = before.headSeq - 1
  const valid = { ...proposal, evidenceSeq: seq }
  const seen: string[] = []
  for (const row of [
    proposal,
    { ...valid, evidenceSeq: seq - 2 },
    { ...valid, evidenceSeq: seq - 1 },
    { ...valid, actorId: other },
    { ...valid, automatic: true },
    { ...valid, sourceRefs: [] },
    { ...valid, version: 2 },
    { ...valid, summary: ' ' },
    { ...valid, habitId: '' },
    { ...valid, actionTemplate: [] },
    { ...valid, trigger: {} },
  ]) {
    await reflect(
      async (_, call) => {
        seen.push(call.messages[1]!.content)
        return { habitProposals: [row] }
      },
      seq,
      seq - 1,
    )
  }
  expect(seen).toHaveLength(11)
  for (const text of seen) expect(JSON.parse(text).evidence.map((row: { seq: number }) => row.seq)).toEqual([seq])
  expect(store.head(address)).toEqual(before)
  await reflect(
    async () => ({ updates, habitProposals: [valid, { ...valid, habitId: 'forged', actorId: other }] }),
    seq,
    seq - 1,
  )
  expect(store.readEvents(address).slice(before.headSeq)).toMatchObject([
    { eventType: 'character.mind-policy', data: { habitId: 'walk', actorId } },
    { eventType: 'world.tick-advanced' },
  ])
})

it.each(['remove', 'replace'] as const)(
  'replays renewed goals and open loops after an observation %s for every actor and fork',
  async change => {
    const { store, address, path, reflect, run, publish, source } = await fixture()
    const renew = (seq: number) =>
      reflect(
        async () => ({
          updates: [
            { kind: 'character-goal', text: 'check rain', status: 'active', evidenceSeq: seq },
            { kind: 'open-loop', text: 'check rain', status: 'open', evidenceSeq: seq },
          ],
        }),
        seq,
      )
    const history = (branch = address) =>
      new CognitionProjectionRebuilder(store).historyAt(branch, store.head(branch).headSeq)
    await renew(source.sourceSeq)
    const first = history()
    expect(first).toHaveLength(2)
    const before = { ...address, branchId: brandId('branch:before-renewal', 'BranchId') }
    const prefix = store.readEvents(address)
    store.forkBranch(address, before, store.head(address).headSeq)
    if (change === 'remove') await publish(remove)
    await publish({ ...observation, data: { ...observation.data, id: change === 'remove' ? 'fresh' : 'source' } })
    expect(history()).toEqual([])
    const seq = store.head(address).headSeq - 1
    await renew(seq)
    let dispatched = false
    await run({ decision: 'abstain' }, { actor: other, dispatched: () => (dispatched = true) })
    expect(dispatched).toBe(true)
    const next = history()
    expect(next).toHaveLength(2)
    expect(next.map(row => row.kind)).toEqual(first.map(row => row.kind))
    for (const row of next) {
      expect(first.some(old => old.id === row.id)).toBe(false)
      expect(row.value).toMatchObject({ basisRefs: [{ sourceSeq: seq }] })
    }
    expect(history(before)).toEqual(first)
    expect(store.readEvents(address).slice(0, prefix.length)).toEqual(prefix)
    const after = { ...address, branchId: brandId('branch:after-renewal', 'BranchId') }
    store.forkBranch(address, after, store.head(address).headSeq)
    expect(history(after)).toEqual(next)
    await publish({ ...observation, data: { ...observation.data, id: 'unrelated' } })
    await renew(store.head(address).headSeq - 1)
    expect(history()).toEqual(next)
    const reopened = new WorldStore(path)
    try {
      expect(new CognitionProjectionRebuilder(reopened).historyAt(address, reopened.head(address).headSeq)).toEqual(
        next,
      )
    } finally {
      reopened.close()
    }
  },
)

it.each([
  { count: 21, goal: 0, topic: '取回铜制钥匙', content: { text: '我已经帮你取回铜制钥匙。' } },
  {
    count: 42,
    goal: 5,
    topic: '到达车站',
    content: { movement: { characterId: actorId, toLocationId: 'location:station' } },
  },
])(
  'keeps an evidentially relevant old goal revisable in a bounded $count-goal reflection',
  async ({ count, goal, topic, content }) => {
    const { store, address, source, publish, reflect } = await fixture()
    const targetId = 'goal:' + goal
    const targetSeq = store.head(address).headSeq + 1 + goal
    await publish(
      ...Array.from({ length: count }, (_, i) => ({
        eventType: 'character-goal.upsert',
        eventVersion: 1,
        data: {
          id: 'goal:' + i,
          characterId: actorId,
          value: {
            objective: { kind: 'narrative', value: i === goal ? topic : '整理第' + i + '份登记表' },
            priorityPermille: 500,
            awareness: 'conscious',
            status: i === goal && count > 21 ? 'blocked' : 'active',
            targetKeys: i === goal && count > 21 ? ['location:station'] : [],
            blockerKeys: [],
            parentGoalKey: null,
            source,
            basisRefs: [source],
          },
        },
      })),
    )
    await publish({
      eventType: 'observation.upsert',
      eventVersion: 1,
      data: { id: 'fresh', value: { observerId: actorId, content } },
    })
    const seq = store.head(address).headSeq - 1
    let ids: string[] = []
    await reflect(
      async (_, call) => {
        const prompt = JSON.parse(call.messages[1]!.content)
        ids = prompt.cognition.map((row: { id: string }) => row.id)
        return {
          updates: [{ kind: 'character-goal', recordId: targetId, text: topic, status: 'completed', evidenceSeq: seq }],
        }
      },
      seq,
      seq - 1,
    )
    expect(ids).toHaveLength(20)
    expect(new Set(ids).size).toBe(20)
    expect(ids).toContain('goal:' + (count - 1))
    expect(ids).toContain(targetId)
    const commit = store.readEvents(address).findLast(event => event.eventType === 'character.reflect')
    expect(commit?.data).toMatchObject({
      operations: [{ recordId: targetId, value: { status: 'completed' } }],
      contextSources: expect.arrayContaining([expect.objectContaining({ sourceSeq: targetSeq })]),
    })
    const history = (through = store.head(address).headSeq) =>
      new CognitionProjectionRebuilder(store).historyAt(address, through).filter(record => record.id === targetId)
    const initialStatus = count > 21 ? 'blocked' : 'active'
    expect(history()).toMatchObject([
      { validFromSeq: targetSeq, validToSeq: commit!.seq, value: { status: initialStatus } },
      { validFromSeq: commit!.seq, validToSeq: null, value: { status: 'completed' } },
    ])
    await publish({ eventType: 'observation.remove', eventVersion: 1, data: { id: 'fresh' } })
    // A withdrawn revision does not reopen a superseded goal. Its old prefix remains readable.
    expect(history()).toMatchObject([
      { validFromSeq: targetSeq, validToSeq: commit!.seq, value: { status: initialStatus } },
    ])
    expect(history(seq)).toMatchObject([
      { validFromSeq: targetSeq, validToSeq: null, value: { status: initialStatus } },
    ])
    expect(store.revokedSources(address)).toContain(commit!.seq)
    store.verifyBranchIntegrity(address)
  },
)

it('renews a withdrawn latest revision without reopening or overwriting its closed predecessor', async () => {
  const { store, address, source, publish, reflect, run } = await fixture()
  const cognition = new CognitionProjectionRebuilder(store)
  const history = (seq = store.head(address).headSeq) => cognition.historyAt(address, seq)
  const goal = { kind: 'character-goal', text: 'check rain', status: 'active' }
  await reflect(async () => ({ updates: [{ ...goal, evidenceSeq: source.sourceSeq }] }))
  const created = store.head(address).headSeq
  const original = history()[0]!
  const observe = async (id: string) => {
    await publish({ ...observation, data: { ...observation.data, id } })
    return store.head(address).headSeq - 1
  }
  const second = await observe('second')
  await reflect(
    async () => ({ updates: [{ ...goal, recordId: original.id, status: 'blocked', evidenceSeq: second }] }),
    second,
    second - 1,
  )
  const revised = store.head(address).headSeq
  const before = history()
  expect(before).toMatchObject([
    { validToSeq: revised - 1 },
    { id: original.id, validToSeq: null, value: { status: 'blocked' } },
  ])
  await publish({ ...remove, data: { id: 'second' } })
  const closed = history()
  expect(closed).toEqual([before[0]])
  const third = await observe('third')
  const prefix = store.readEvents(address)
  await reflect(
    async (_, call) => {
      expect(JSON.parse(call.messages[1]!.content).cognition).toEqual([])
      return {
        updates: [
          { ...goal, evidenceSeq: third },
          { kind: 'open-loop', text: 'visit library', status: 'open', evidenceSeq: third },
        ],
      }
    },
    third,
    third - 1,
  )
  const current = history().filter(row => row.validToSeq === null)
  expect(current.map(row => row.kind)).toEqual(['character-goal', 'open-loop'])
  expect(current[0]?.id).not.toBe(original.id)
  expect(current[0]?.value).toMatchObject({ basisRefs: [{ sourceSeq: third }] })
  expect(history(created)).toEqual([original])
  expect(history(revised)).toEqual(before)
  expect(history().filter(row => row.id === original.id)).toEqual(closed)
  expect(store.readEvents(address).slice(0, prefix.length)).toEqual(prefix)
  let called = false
  await run({ decision: 'abstain' }, { actor: other, dispatched: () => (called = true) })
  expect(called).toBe(true)
  store.verifyBranchIntegrity(address)
})

type HabitPrompt = { activeHabits: { habitId: string; version: number }[]; retiredHabitIds: string[] }

it('keeps the habit window and its grants bounded while carrying early withdrawals across revisions and forks', async () => {
  const { reflect, proposal, store, address, publish, path } = await fixture()
  const grants = new Map<string, WorldJsonObject>()
  const sizes: number[] = []
  const count = 42
  for (let i = 0; i < count; i++) {
    if (i) await publish({ ...observation, data: { ...observation.data, id: 'basis:' + i } })
    const seq = store.head(address).headSeq - 1
    const habitId = 'walk:' + i
    let shown: string[] = []
    await reflect(
      async (_, call) => {
        const prompt: HabitPrompt = JSON.parse(call.messages[1]!.content)
        shown = prompt.activeHabits.map(row => row.habitId)
        return {
          habitProposals: [{ ...proposal, habitId, evidenceSeq: seq }],
          updates: i === count - 1 ? [{ kind: 'open-loop', text: 'check rain', status: 'open', evidenceSeq: seq }] : [],
        }
      },
      seq,
      seq - 1,
    )
    const events = store.readEventPrefix(address)
    const grant = events.at(-2)!
    const data = grant.data as WorldJsonObject
    expect(data).toMatchObject({ habitId, sourceRefs: [observationSource(events[seq - 1]!)] })
    const refs = (data.contextSources as WorldJsonObject[]).filter(row => row.sourceKind === 'world_event')
    expect(refs).toEqual(shown.map(id => grants.get(id)))
    if (i) expect(shown).toContain('walk:' + (i - 1))
    // The original grant can disappear from the prompt while intervening grants still depend on it.
    if (i === count - 1) expect(shown).not.toContain('walk:0')
    sizes.push(refs.length)
    grants.set(habitId, {
      sourceKind: 'world_event',
      sourceId: 'event:' + grant.seq,
      sourceSeq: grant.seq,
      sourceHash: grant.eventHash,
    })
  }
  expect(sizes).toEqual(Array.from({ length: count }, (_, i) => Math.min(i, 20)))
  const cutoff = store.head(address).headSeq
  const before = { ...address, branchId: brandId('branch:early', 'BranchId') }
  const after = { ...address, branchId: brandId('branch:late', 'BranchId') }
  store.forkBranch(address, before, cutoff)
  await publish(remove)
  store.forkBranch(address, after, store.head(address).headSeq)
  const reopened = new WorldStore(path)
  try {
    const verify = (branch: typeof address, expected: number, through = reopened.head(branch).headSeq) => {
      const context = mindContext({ store: reopened, address: branch }, reopened.readEvents(branch, through), actorId)
      expect(context.mindPolicies?.activeHabits ?? []).toHaveLength(expected)
      expect(new CognitionProjectionRebuilder(reopened).historyAt(branch, through)).toHaveLength(expected ? 1 : 0)
    }
    verify(address, 0)
    verify(address, count, cutoff)
    verify(before, count)
    verify(after, 0)
  } finally {
    reopened.close()
  }
})

it('rotates old entries in a full habit window, keeps revisions recent and lends spare slots', async () => {
  const { input, store, address, publish, habit, reflect, run } = await fixture()
  const ids = Array.from({ length: 24 }, (_, i) => 'walk:' + i)
  const install = async (habitId: string, version = 1) => upsertHabit(input, { ...habit, habitId, version })
  const review = async () => {
    const topic = 'visit:' + store.head(address).headSeq
    await publish({ ...observation, data: { ...observation.data, id: topic } })
    const seq = store.head(address).headSeq - 1
    let prompt!: HabitPrompt
    await reflect(
      async (_, call) => {
        prompt = JSON.parse(call.messages[1]!.content)
        return { updates: [{ kind: 'open-loop', text: topic, status: 'open', evidenceSeq: seq }] }
      },
      seq,
      seq - 1,
    )
    return prompt
  }
  for (const id of ids.slice(0, 3)) await install(id)
  await install(ids[0]!, 2)
  expect((await review()).activeHabits.map(row => row.habitId)).toEqual(ids.slice(0, 3))
  for (const id of ids.slice(3)) await install(id)
  // Updating an existing ID leaves Map insertion order unchanged.
  await install(ids[0]!, 3)
  const seen = new Set<string>()
  for (let pass = 0; pass < 8; pass++) {
    const { activeHabits } = await review()
    expect(activeHabits).toHaveLength(20)
    expect(activeHabits).toContainEqual(expect.objectContaining({ habitId: ids[0], version: 3 }))
    for (const { habitId } of activeHabits) seen.add(habitId)
  }
  expect(seen).toEqual(new Set(ids))
  for (let i = 1; i <= 10; i++) {
    expect((await run({ ...retire, habitId: ids[i]! })).result.mindOpsCommitted).toBe(1)
    if (i === 2 || i === 10) {
      const prompt = await review()
      expect(prompt.activeHabits).toHaveLength(i === 2 ? 18 : 14)
      expect(prompt.retiredHabitIds).toHaveLength(i === 2 ? 2 : 6)
    }
  }
})

it('rotates the older grants in the habit window when every reflection adds a full batch', async () => {
  const { store, address, publish, reflect, proposal } = await fixture()
  const rotated: string[][] = []
  for (let round = 0; round < 11; round++) {
    await publish({ ...observation, data: { ...observation.data, id: 'anchor:' + round } })
    const seq = store.head(address).headSeq - 1
    let active: string[] = []
    await reflect(
      async (_, call) => {
        const prompt: HabitPrompt = JSON.parse(call.messages[1]!.content)
        active = prompt.activeHabits.map(row => row.habitId)
        return {
          habitProposals: Array.from({ length: 4 }, (_, i) => ({
            ...proposal,
            habitId: String(round * 4 + i),
            evidenceSeq: seq,
          })),
        }
      },
      seq,
      seq - 1,
    )
    // Once the old pool is larger than the recent allocation, the four extra grants
    // must keep changing even though each reflection also grows that pool by four.
    if (round >= 9) rotated.push(active.filter(id => Number(id) < round * 4 - 16))
  }
  expect(rotated.map(ids => ids.length)).toEqual([4, 4])
  expect(new Set(rotated.flat()).size).toBe(8)
})

it.each(['full', 'unchanged'])('reviews pre-existing habits and goals across repeated %s reflections', async mode => {
  const { store, address, input, habit, proposal, reflect, source, publish } = await fixture()
  const habits = Array.from({ length: 24 }, (_, i) => 'initial:' + i)
  for (const habitId of habits) await upsertHabit(input, { ...habit, habitId })
  const goals = Array.from({ length: 27 }, (_, i) => 'old-goal:' + i)
  await publish(
    ...goals.map((id, i) => ({
      eventType: 'character-goal.upsert',
      eventVersion: 1,
      data: {
        id,
        characterId: actorId,
        value: {
          objective: { kind: 'narrative', value: '翻查第' + i + '张卡片' },
          priorityPermille: 500,
          awareness: 'conscious',
          status: 'active',
          targetKeys: [],
          blockerKeys: [],
          parentGoalKey: null,
          source,
          basisRefs: [source],
        },
      },
    })),
  )
  const seenHabits = new Set<string>()
  const seenGoals = new Set<string>()
  for (let round = 0; round < 11; round++) {
    await publish({ ...observation, data: { ...observation.data, id: 'sky:' + round } })
    const head = store.head(address).headSeq
    const seq = head - 1
    await reflect(
      async (_, call) => {
        const prompt: HabitPrompt & { cognition: { id: string }[] } = JSON.parse(call.messages[1]!.content)
        expect(prompt.activeHabits).toHaveLength(20)
        expect(prompt.cognition).toHaveLength(20)
        for (const row of prompt.activeHabits) seenHabits.add(row.habitId)
        for (const row of prompt.cognition) seenGoals.add(row.id)
        return {
          updates: [],
          habitProposals:
            mode === 'full'
              ? Array.from({ length: 4 }, (_, i) => ({
                  ...proposal,
                  habitId: 'new:' + round + ':' + i,
                  evidenceSeq: seq,
                }))
              : [],
        }
      },
      seq,
      seq - 1,
    )
    if (mode === 'unchanged') expect(store.head(address).headSeq).toBe(head)
    else expect(store.head(address).headSeq).toBeGreaterThan(head)
  }
  expect.soft(habits.filter(id => !seenHabits.has(id))).toEqual([])
  expect(goals.filter(id => !seenGoals.has(id))).toEqual([])
  store.verifyBranchIntegrity(address)
})

it('binds both lists in the habit window to exactly the displayed grants and keeps omitted IDs reserved', async () => {
  const { store, address, input, habit, reflect, proposal, publish, run } = await fixture()
  const ids = Array.from({ length: 28 }, (_, i) => 'walk:' + i)
  const evidence = (id: string) => ({ ...observation, data: { ...observation.data, id } })
  await publish(...ids.map(evidence))
  const observations = store.readEvents(address).slice(-ids.length - 1, -1)
  for (const [index, habitId] of ids.entries())
    await upsertHabit(input, { ...habit, habitId, sourceRefs: [observationSource(observations[index]!)] })
  const retired = ids.slice(0, 6)
  for (const habitId of retired) await run({ ...retire, habitId })
  const active = ids.slice(6)
  await publish(evidence('fresh'))
  const seq = store.head(address).headSeq - 1
  let shown: string[] = []
  let tombstones: string[] = []
  await reflect(
    async (_, call) => {
      const prompt: HabitPrompt = JSON.parse(call.messages[1]!.content)
      shown = prompt.activeHabits.map(row => row.habitId)
      tombstones = prompt.retiredHabitIds
      const omitted = [
        ...active.filter(id => !shown.includes(id)).slice(0, 1),
        ...retired.filter(id => !tombstones.includes(id)).slice(0, 1),
      ]
      return {
        updates: [{ kind: 'open-loop', text: 'check rain', status: 'open', evidenceSeq: seq }],
        habitProposals: [...omitted, 'fresh'].map(habitId => ({ ...proposal, habitId, evidenceSeq: seq })),
      }
    },
    seq,
    seq - 1,
  )
  expect(shown).toHaveLength(16)
  expect(tombstones).toHaveLength(4)
  const events = store.readEvents(address)
  const committed = events.slice(seq + 1, -1)
  expect(committed).toMatchObject([
    { eventType: 'character.reflect' },
    { eventType: 'character.mind-policy', data: { habitId: 'fresh' } },
  ])
  const displayed = [...shown, ...tombstones]
  const expected = events
    .filter(event => {
      const data = event.data as WorldJsonObject
      return data.op === 'upsert_habit' && displayed.includes(String(data.habitId))
    })
    .map(row => ({
      sourceKind: 'world_event',
      sourceId: 'event:' + row.seq,
      sourceSeq: row.seq,
      sourceHash: row.eventHash,
    }))
  expect(expected).toHaveLength(20)
  for (const event of committed) {
    const refs = (event.data as WorldJsonObject).contextSources as WorldJsonObject[]
    expect(refs.filter(ref => ref.sourceKind === 'world_event')).toEqual(expected)
  }
  const live = () =>
    mindContext(input, store.readEvents(address), actorId).mindPolicies!.activeHabits.map(row => row.habitId)
  const records = () => new CognitionProjectionRebuilder(store).historyAt(address, store.head(address).headSeq)
  expect(live()).toEqual([...active, 'fresh'])
  await publish(evidence(active.find(id => !shown.includes(id))!))
  expect(live()).toContain('fresh')
  expect(records()).toHaveLength(1)
  await publish(evidence(tombstones[0]!))
  expect(live()).not.toContain('fresh')
  expect(records()).toHaveLength(0)
  store.verifyBranchIntegrity(address)
})

it('revises from fresh evidence and withdraws the derived window when an earlier grant is lost', async () => {
  const { reflect, proposal, store, address, input, publish } = await fixture()
  await reflect(async () => ({ habitProposals: [proposal] }))
  await publish({ ...observation, data: { ...observation.data, id: 'fresh' } })
  const seq = store.head(address).headSeq - 1
  const changed = { ...proposal, summary: 'PRIVATE_REVISION', version: 2, evidenceSeq: seq }
  let window
  await reflect(async (_, call) => {
    window = JSON.parse(call.messages[1]!.content)
    return {
      updates: [{ kind: 'open-loop', text: 'PRIVATE_LOOP', status: 'open', evidenceSeq: seq }],
      habitProposals: [changed, { ...proposal, habitId: 'invalid', trigger: { amount: 0.5 } }],
    }
  }, seq)
  expect(window).toMatchObject({ evidence: [{ seq }], activeHabits: [{ habitId: 'walk', version: 1 }] })
  expect(mindContext(input, store.readEvents(address), actorId).mindPolicies?.activeHabits).toEqual([
    { habitId: 'walk', version: 2, summary: 'PRIVATE_REVISION' },
  ])
  await publish(remove, { ...observation, data: { ...observation.data, id: 'latest' } })
  expect(mindContext(input, store.readEvents(address), actorId)).toEqual({})
  const before = store.head(address)
  let next
  await reflect(async (_, call) => {
    next = JSON.parse(call.messages[1]!.content)
    return { updates: [], habitProposals: [] }
  }, before.headSeq - 1)
  expect(next).toMatchObject({ activeHabits: [], cognition: [], retiredHabitIds: [] })
  expect(store.head(address)).toEqual(before)
})

it('consumes a stale habit-only answer without committing an extra tick', async () => {
  const { input, store, address, habit, reflect, run, proposal } = await fixture()
  await upsertHabit(input, habit)
  const before = store.head(address)
  const through = await reflect(async () => {
    await run(retire)
    return { habitProposals: [{ ...proposal, version: 2 }] }
  })
  expect(store.readEvents(address).slice(before.headSeq)).toMatchObject([
    { eventType: 'character.mind-policy', data: { op: 'retire_habit' } },
    { eventType: 'world.tick-advanced' },
  ])
  expect(through).toBe(store.head(address).headSeq)
})

const grant = {
  bindingId: 'binding:entity:cup:base:take',
  definitionId: 'base:take',
  version: 1,
  entityId: 'entity:cup',
}
const take = { kind: 'interact', ...grant }
const walk = { kind: 'move', locationId: 'location:next' }
const avoid = { kind: 'avoid_place_fallback', avoidLocationId: 'location:room', fallbackLocationId: 'location:next' }
const period = { period: 10 }
async function local() {
  const f = await fixture()
  const rules = createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] })
  const options = { ...f.input, availability: f.availability, rulebooks: rules, lowRiskInteractions: [grant] }
  const install = (actionTemplate: WorldJsonObject, trigger: WorldJsonObject = period) =>
    upsertHabit(f.input, { ...f.habit, trigger, actionTemplate })
  const settle = (extra: Partial<Parameters<typeof settleHabits>[0]> = {}) =>
    settleHabits({ evaluateHabit, ...options, ...extra })
  const events = () => f.store.readEvents(f.address)
  const position = () => currentLocation(events(), actorId)
  return { ...f, settle, install, events, position, rules }
}

it('keeps a draft private and inert across a fork until that specific version is authorized', async () => {
  const { input, address, store, reflect, proposal, settle, position, publish, events } = await local()
  const draft = { ...proposal, trigger: { ...period, from: 0, until: 10 }, actionTemplate: walk }
  await reflect(async () => ({ habitProposals: [draft] }))
  const head = store.head(address)
  const child = { ...address, branchId: brandId('branch:draft', 'BranchId') }
  store.forkBranch(address, child, head.headSeq)
  expect(mindContext(input, events(), actorId).mindPolicies?.activeHabits).toMatchObject([{ habitId: 'walk' }])
  expect(await settle()).toBe(0)
  expect(store.head(address)).toEqual(head)

  await publish({ ...observation, data: { ...observation.data, id: 'confirm' } })
  const evidenceSeq = events().at(-2)!.seq
  await reflect(async () => ({ habitProposals: [{ ...draft, evidenceSeq, version: 2 }] }), evidenceSeq, 0, true)
  expect(await settle()).toBe(1)
  expect(position()).toBe('location:next')
  expect(await settle({ address: child })).toBe(0)
  expect(currentLocation(store.readEvents(child), actorId)).toBe('location:room')

  await publish({ ...observation, data: { ...observation.data, id: 'draft-again' } })
  const next = events().at(-2)!.seq
  await reflect(
    async () => ({ habitProposals: [{ ...draft, evidenceSeq: next, version: 3, actionTemplate: take }] }),
    next,
  )
  expect(mindContext(input, events(), actorId).mindPolicies?.activeHabits).toMatchObject([{ version: 3 }])
  expect(await settle()).toBe(0)
})

it('excludes draft avoidance from route selection and preserves independent interactions', async () => {
  const { input, habit, install, proposal, reflect, settle, events, position } = await local()
  await install(take)
  await upsertHabit(input, { ...habit, habitId: 'go', trigger: period, actionTemplate: walk })
  const avoidance = {
    kind: 'avoid_place_fallback',
    avoidLocationId: 'location:next',
    fallbackLocationId: 'location:room',
  }
  await reflect(async () => ({
    habitProposals: [{ ...proposal, habitId: 'avoid', trigger: period, actionTemplate: avoidance }],
  }))
  expect(mindContext(input, events(), actorId).mindPolicies?.activeHabits).toHaveLength(3)
  expect(await settle()).toBe(2)
  expect(currentEntityState(events(), grant.entityId)?.holderId).toBe(actorId)
  expect(position()).toBe('location:next')
})

it('does not execute or keep waiting for a legacy reservation with no recorded authorization', async () => {
  const { input, habit, events, settle, position } = await local()
  await inOrder(input, () =>
    commitMindPolicy(input, () => ({
      ...habit,
      op: 'upsert_habit',
      trigger: period,
      actionTemplate: { ...walk, delay: 2 },
    })),
  )
  const habitSeq = events().at(-2)!.seq
  await executeDeferredRound(input, () => ({
    op: 'start',
    id: 'old-move',
    characterId: actorId,
    habitSeq,
    sources: habit.sourceRefs,
    dueAt: 2,
    fingerprint: hashWorldJson('reservation', { dueAt: 2, sources: habit.sourceRefs }),
  }))
  await advanceLogicalTime(input, 2)
  expect(await settle()).toBe(0)
  expect(actionHandles(input)).toMatchObject([{ id: 'old-move', status: 'cancelled' }])
  expect(position()).toBe('location:room')
})

it('finishes an existing reservation before any newly eligible route', async () => {
  const { input, install, habit, events, settle, position } = await local()
  await install({ ...walk, delay: 2 })
  expect(await settle()).toBe(1)
  expect(actionHandles(input)).toMatchObject([{ status: 'running' }])
  await upsertHabit(input, { ...habit, habitId: 'immediate', trigger: period, actionTemplate: walk })
  const before = events().length
  expect(await settle()).toBe(0)
  expect(events()).toHaveLength(before)
  expect(position()).toBe('location:room')
  await advanceLogicalTime(input, 2)
  expect(await settle()).toBe(1)
  expect(actionHandles(input)).toMatchObject([{ status: 'completed' }])
  expect(position()).toBe('location:next')
  expect(events().filter(row => row.eventType === 'character.moved')).toHaveLength(1)
})

it.each(['out-first', 'back-first', 'delayed'] as const)(
  'only takes the eligible leg per settlement (%s)',
  async order => {
    const { reflect, proposal, input, settle, events, position } = await local()
    const out = {
      ...proposal,
      trigger: { ...period, from: 0, until: 10, locationId: 'location:room' },
      actionTemplate: { ...walk, delay: order === 'delayed' ? 2 : 0 },
    }
    const back = {
      ...proposal,
      habitId: 'return',
      trigger: { ...out.trigger, locationId: 'location:next' },
      actionTemplate: { kind: 'move', locationId: 'location:room' },
    }
    await reflect(
      async () => ({ habitProposals: order === 'back-first' ? [back, out] : [out, back] }),
      proposal.evidenceSeq,
      0,
      true,
    )
    if (order === 'delayed') {
      expect(await settle()).toBe(1)
      expect(position()).toBe('location:room')
      await advanceLogicalTime(input, 2)
    }
    expect(await settle()).toBe(1)
    expect(position()).toBe('location:next')
    expect(events().filter(e => e.eventType === 'character.moved')).toHaveLength(1)
    await advanceLogicalTime(input, 3)
    expect(await settle()).toBe(1)
    expect(position()).toBe('location:room')
  },
)

it('distinguishes a forced relocation from a personal decision, and preserves unrelated item use', async () => {
  const { input, install, habit, publish, events, settle, position } = await local()
  await install({ ...walk, locationId: 'location:room' }, { ...period, locationId: 'location:next' })
  const foreground = {
    afterSeq: events().length,
    pending: new Map(),
    seen: new Set<number>(),
    conflicts: new Map(),
    priority: () => 0,
  }
  await publish({
    eventType: 'character.moved',
    eventVersion: 1,
    data: {
      characterId: actorId,
      fromLocationId: 'location:room',
      toLocationId: 'location:next',
    },
  })
  expect(await settle({ foreground })).toBe(1)
  expect(position()).toBe('location:room')
  await upsertHabit(input, { ...habit, habitId: 'leave', trigger: period, actionTemplate: walk })
  await upsertHabit(input, { ...habit, habitId: 'take', trigger: period, actionTemplate: take })
  foreground.afterSeq = events().length
  await publish({
    eventType: 'observation.upsert',
    eventVersion: 1,
    data: {
      id: 'addressed',
      value: {
        observerId: actorId,
        content: {
          actorId: 'character:player',
          actionType: 'speak',
          status: 'accepted',
          speech: { scope: 'scene_public', text: 'NPC，请留步。' },
        },
      },
    },
  })
  expect(await settle({ foreground: { ...foreground, priority: () => 2 } })).toBe(1)
  expect(position()).toBe('location:room')
  expect(currentEntityState(events(), grant.entityId)?.holderId).toBe(actorId)
  expect(events().at(-2)?.data).toMatchObject({ habitId: 'take', outcome: 'completed' })
})

it('projects a blocked habit for its owner in the baseline and suffix, then clears it on success', async () => {
  const { input, events, settle, install, publish } = await local()
  await install(walk)
  const before = events().length
  const activity = (active: boolean) =>
    publish({ eventType: 'activity.updated', eventVersion: 1, data: { state: { game: { active } } } })
  await activity(true)
  expect(await settle()).toBe(1)
  const current = () => mindContext(input, events(), actorId).mindPolicies!.activeHabits
  const blocked = current()
  expect(blocked).toMatchObject([{ lastBlocked: { cycle: 0 } }])
  expect(mindProjection(input, events(), actorId, 0).activeHabits).toEqual(blocked)
  expect(mindProjection(input, events(), actorId, before).changes.map(c => c.value)).toEqual([
    { op: 'upsert_habit', ...blocked[0] },
  ])
  expect(mindProjection(input, events(), other, before).changes).toEqual([])
  const through = events().length
  await activity(false)
  await advanceLogicalTime(input, 10)
  expect(await settle()).toBe(1)
  expect(current()[0]).not.toHaveProperty('lastBlocked')
  expect(mindProjection(input, events(), actorId, through).changes.map(c => c.value)).toEqual([
    { op: 'upsert_habit', ...current()[0] },
  ])
  expect(mindProjection(input, events(), actorId, 0).activeHabits).toEqual(current())
})

it.each(['completed', 'failed', 'cancelled'])(
  'updates blocked feedback only on delayed success (%s)',
  async outcome => {
    const { input, events, settle, install, publish, store, address, habit } = await local()
    const activity = (active: boolean) =>
      publish({
        eventType: 'activity.updated',
        eventVersion: 1,
        data: { state: { id: 'activity:busy', revision: 1, game: { active } } },
      })
    const current = () => mindContext(input, store.readEventPrefix(address), actorId).mindPolicies!.activeHabits
    await install({ ...walk, delay: 2 })
    await activity(true)
    expect(await settle()).toBe(1)
    const blocked = current()
    expect(blocked).toMatchObject([{ lastBlocked: { cycle: 0 } }])
    const through = events().length

    await activity(false)
    await advanceLogicalTime(input, 10)
    expect(await settle()).toBe(1)
    const handle = actionHandles(input).find(row => row.kind === 'independent')
    expect(handle?.status).toBe('running')
    expect(current()).toEqual(blocked)
    const started = store.readEventPrefix(address)
    expect(mindProjection(input, started, actorId, through).changes).toEqual([])

    if (outcome === 'cancelled') {
      expect(await finishAction(input, handle!.id, 'cancelled')).toBe(true)
    } else {
      if (outcome === 'failed') await activity(true)
      await advanceLogicalTime(input, 12)
      expect(await settle()).toBe(1)
    }
    const history = events()
    const receipt = history.at(-2)!
    expect(receipt).toMatchObject({ eventType: 'world.deferred-work', data: { op: 'finish', id: handle!.id, outcome } })
    const { habitId, version, summary } = habit
    const cleared = { habitId, version, summary }
    const expected = outcome === 'completed' ? [cleared] : blocked
    expect.soft(current()).toEqual(expected)
    const frozen = mindProjection(input, history, actorId, started.length)
    expect.soft(frozen.activeHabits).toEqual(expected)
    expect
      .soft(frozen.changes)
      .toEqual(outcome === 'completed' ? [{ sourceSeq: receipt.seq, value: { op: 'upsert_habit', ...cleared } }] : [])
    expect(mindProjection(input, history, other, started.length).changes).toEqual([])
    expect(mindProjection(input, history, actorId, history.length).changes).toEqual([])
    expect(mindProjection(input, started, actorId, through).activeHabits).toEqual(blocked)
    expect(await settle()).toBe(0)

    if (outcome === 'completed') {
      await upsertHabit(input, { ...habit, version: 2, trigger: period, actionTemplate: walk })
      await activity(true)
      expect(await settle()).toBe(1)
      expect(current()).toMatchObject([{ version: 2, lastBlocked: { cycle: 1 } }])
      const revised = mindProjection(input, events(), actorId, started.length)
      expect(revised.activeHabits).toEqual(current())
      expect(revised.changes.some(row => row.sourceSeq === receipt.seq)).toBe(false)
    }
  },
)

it('skips idle leases but checks the ordered clock and fences an eligible move', async () => {
  const { install, settle, input, leases, address, position } = await local()
  await install(walk, { period: 10, from: 2, until: 5 })
  const held = leases.acquire(address, 'other-writer')
  try {
    expect(await settle()).toBe(0)
  } finally {
    leases.release(address, held.ownerId, held.fencingToken)
  }

  const gate = reserveOrder(input)
  const advance = advanceLogicalTime(input, 2)
  const opening = settle()
  gate.release()
  await advance
  expect(await opening).toBe(1)
  expect(position()).toBe('location:next')

  const otherWriter = leases.acquire(address, 'other-writer')
  try {
    expect(await settle()).toBe(0) // already completed this cycle
  } finally {
    leases.release(address, otherWriter.ownerId, otherWriter.fencingToken)
  }
  await advanceLogicalTime(input, 12)
  const blocker = leases.acquire(address, 'other-writer')
  try {
    await expect(settle()).rejects.toMatchObject({ envelope: { errorCode: 'WORLDSTORE_BUSY' } })
  } finally {
    leases.release(address, blocker.ownerId, blocker.fencingToken)
  }
})

it('checks the trusted binding and rejects arguments even for an injected habit plan', async () => {
  const { install, settle, events } = await local()
  await install(take)
  const before = events().length
  await settle({
    evaluateHabit: () => ({
      period: 10,
      maxPerCycle: 1,
      delay: 0,
      applicable: true,
      interaction: { ...grant, arguments: { extra: true } },
    }),
  })
  expect(events().slice(before)).toMatchObject([
    { eventType: 'character.mind-policy', data: { op: 'habit_result', outcome: 'blocked' } },
    { eventType: 'world.tick-advanced' },
  ])
})

it.each([walk, take, avoid])('executes L3 $kind in one same-time L0 round without model work', async actionTemplate => {
  const { reflect, proposal, settle, store, address, events, position, publish, input } = await local()
  expect(await settle()).toBe(0)
  await reflect(
    async (_id, call) => {
      expect(JSON.stringify(call.messages)).toContain('avoid_place_fallback')
      return { habitProposals: [{ ...proposal, trigger: { ...period, from: 2, until: 6 }, actionTemplate }] }
    },
    proposal.evidenceSeq,
    0,
    true,
  )
  expect(await settle()).toBe(0)
  await advanceLogicalTime(input, 2)
  const head = store.head(address)
  const account = new ExecutionModelAccount()
  expect(await withExecutionObservation(account, () => settle())).toBe(1)
  expect(account.snapshot()).toMatchObject({ logicalDecisions: 0, sends: 0 })
  expect(store.logicalTime(address)).toBe(2)
  const rows = events().slice(head.headSeq)
  expect(new Set(rows.map(row => row.transactionId)).size).toBe(1)
  expect(rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        eventType: 'action.resolved',
        data: expect.objectContaining({ actorId, accepted: true }),
      }),
      expect.objectContaining({
        eventType: 'observation.upsert',
        data: expect.objectContaining({ value: expect.objectContaining({ observerId: actorId }) }),
      }),
    ]),
  )
  expect(rows.at(-2)).toMatchObject({
    eventType: 'character.mind-policy',
    data: { op: 'habit_result', outcome: 'completed', cycle: 0 },
  })
  expect(JSON.stringify(rows.filter(row => row.eventType === 'observation.upsert'))).not.toContain(proposal.summary)
  if (actionTemplate.kind === 'interact') expect(currentEntityState(events(), grant.entityId)?.holderId).toBe(actorId)
  else {
    expect(position()).toBe('location:next')
    await publish({
      eventType: 'character.moved',
      eventVersion: 1,
      data: { characterId: actorId, fromLocationId: 'location:next', toLocationId: 'location:room' },
    })
  }
  expect(await settle()).toBe(0)
  await publish(remove)
  expect(await settle()).toBe(0)
  expect(events().filter(row => row.eventType === 'action.resolved')).toHaveLength(1)
  expect(wakeEnvelopes(input)).toEqual([])
})

it('rechecks versions, L2 veto and removed grants after earlier ordered writes', async () => {
  const { install, input, habit, settle, run, publish, events } = await local()
  await install(walk)
  const slot = reserveOrder(input)
  const revise = upsertHabit(input, { ...habit, version: 2, trigger: period, actionTemplate: take })
  const stale = settle()
  slot.release()
  await revise
  expect(await stale).toBe(0)
  expect((await run(retire)).result.mindOpsCommitted).toBe(1)
  expect(await settle()).toBe(0)
  await upsertHabit(input, { ...habit, habitId: 'new', trigger: period, actionTemplate: walk })
  const gate = reserveOrder(input)
  const withdrawal = publish(remove)
  const pending = settle()
  gate.release()
  await withdrawal
  expect(await pending).toBe(0)
  expect(events().at(-2)?.eventType).toBe('observation.remove')
})

it('checks only self-known status, foreground activity and cooldown across reopen and fork', async () => {
  const { install, settle, publish, store, address, path, events } = await local()
  await install(walk, { ...period, locationId: 'location:room', knownStatus: { key: 'ready', value: true } })
  const knownStatus = () => [{ holderId: actorId, key: 'ready', value: true }]
  expect(await settle({ knownStatus: () => [{ ...knownStatus()[0]!, holderId: other }] })).toBe(0)
  const activity = (active: boolean) =>
    publish({ eventType: 'activity.updated', eventVersion: 1, data: { state: { game: { active } } } })
  await activity(true)
  expect(await settle({ knownStatus })).toBe(1)
  expect(events().at(-2)?.data).toMatchObject({ outcome: 'blocked' })
  await activity(false)
  const child = { ...address, branchId: brandId('branch:blocked', 'BranchId') }
  store.forkBranch(address, child, store.head(address).headSeq)
  const reopened = new WorldStore(path)
  try {
    reopened.takeControl(address)
    for (const branch of [address, child]) {
      const clock = { store: reopened, address: branch, leases: new WriterLeaseService(path) }
      try {
        const view = () => mindProjection(clock, reopened.readEvents(branch), actorId, 0).activeHabits
        expect(view()).toMatchObject([{ lastBlocked: { cycle: 0 } }])
        expect(await settle({ ...clock, knownStatus })).toBe(0)
        await advanceLogicalTime(clock, 10)
        expect(await settle({ ...clock, knownStatus })).toBe(1)
        expect(view()[0]).not.toHaveProperty('lastBlocked')
        expect(currentLocation(reopened.readEvents(branch), actorId)).toBe('location:next')
      } finally {
        clock.leases.close()
      }
    }
  } finally {
    reopened.close()
  }
})

it.each(['unauthorized', 'external', 'not offered', 'management', 'rule denial', 'speech', 'forged effects'])(
  'cools down %s without committing action effects',
  async mode => {
    const { install, settle, store, address, rules, events } = await local()
    await install(
      mode === 'speech'
        ? { kind: 'speak', text: 'scripted' }
        : mode === 'management'
          ? { ...take, definitionId: 'activity:start' }
          : take,
    )
    const base = rules.resolve('builtin:speak-move', 2, 'probe', address)
    const rulebooks = new RulebookRegistry()
    let calls = 0
    rulebooks.register('builtin:speak-move', 2, {
      affordances: ctx => (mode === 'not offered' ? [] : base.affordances(ctx)),
      resolve: () => {
        calls++
        return mode === 'rule denial'
          ? { status: 'rejected', events: [] }
          : { status: 'accepted', events: [{ eventType: 'character.speak', eventVersion: 1, data: {} }] }
      },
    })
    const before = store.head(address)
    expect(
      await settle({
        rulebooks,
        externalOperation: () => mode === 'external',
        lowRiskInteractions:
          mode === 'unauthorized' ? [] : [mode === 'management' ? { ...grant, definitionId: 'activity:start' } : grant],
      }),
    ).toBe(1)
    expect(calls).toBe(['rule denial', 'forged effects'].includes(mode) ? 1 : 0)
    expect(await settle()).toBe(0)
    expect(events().slice(before.headSeq)).toMatchObject([
      { eventType: 'character.mind-policy', data: { outcome: 'blocked' } },
      { eventType: 'world.tick-advanced' },
    ])
  },
)

it('cancels a delayed action once, resumes next period, and replays completion from the branch prefix', async () => {
  const { install, settle, store, address, input, source, position, path } = await local()
  await install({ ...walk, delay: 2 })
  expect(await settle()).toBe(1)
  const [handle] = actionHandles(input)
  expect(handle).toMatchObject({ status: 'running', sources: [source] })
  expect(await finishAction(input, handle!.id, 'completed')).toBe(false)
  expect(await finishAction(input, handle!.id, 'cancelled')).toBe(true)
  expect(await settle()).toBe(0)
  await advanceLogicalTime(input, 10)
  expect(await settle()).toBe(1)
  await advanceLogicalTime(input, 12)
  expect(position()).toBe('location:room')
  expect(await settle()).toBe(1)
  expect(position()).toBe('location:next')
  expect(actionHandles(input).map(row => row.status)).toEqual(['cancelled', 'completed'])
  expect(wakeEnvelopes(input)).toEqual([])
  const child = { ...address, branchId: brandId('branch:done', 'BranchId') }
  store.forkBranch(address, child, store.head(address).headSeq)
  const reopened = new WorldStore(path)
  try {
    reopened.takeControl(address)
    for (const branch of [address, child]) expect(await settle({ store: reopened, address: branch })).toBe(0)
  } finally {
    reopened.close()
  }
})

it.each(['withdraw', 'retire'])('silently cancels outstanding L0 handles on %s', async mode => {
  const { install, settle, publish, run, input, store, address, position } = await local()
  await install({ ...walk, delay: 2 })
  await settle()
  if (mode === 'withdraw') await publish(remove)
  else expect((await run(retire)).result.mindOpsCommitted).toBe(1)
  const head = store.head(address)
  expect(actionHandles(input)).toMatchObject([{ status: 'cancelled' }])
  expect(await settle()).toBe(0)
  expect(store.head(address)).toEqual(head)
  await advanceLogicalTime(input, 2)
  expect(wakeEnvelopes(input)).toEqual([])
  expect(await settle()).toBe(0)
  expect(position()).toBe('location:room')
})

it('fences a sealed tail and a queued pass after writable takeover', async () => {
  const { install, store, address, settle, input, path } = await local()
  await install(walk)
  const head = store.head(address)
  const seal = store.settlementBoundary(address)
  seal(true)
  await expect(settle()).rejects.toThrow('outside the active settlement window')
  seal(false)
  const slot = reserveOrder(input)
  const pending = settle()
  const peer = new WorldStore(path)
  try {
    peer.takeControl(address)
    slot.release()
    await expect(pending).rejects.toThrow('branch runtime expired')
    expect(peer.head(address)).toEqual(head)
  } finally {
    peer.close()
  }
})

it('preserves immediate completion limits across concurrent passes, reopen and logical forks', async () => {
  const { install, settle, input, store, address, path, publish, position } = await local()
  await install(avoid, { period: 10, maxPerCycle: 2 })
  const back = () =>
    publish({
      eventType: 'character.moved',
      eventVersion: 1,
      data: { characterId: actorId, fromLocationId: 'location:next', toLocationId: 'location:room' },
    })
  expect(await settle()).toBe(1)
  await back()
  const before = { ...address, branchId: brandId('branch:before-limit', 'BranchId') }
  store.forkBranch(address, before, store.head(address).headSeq)
  expect(await Promise.all([settle(), settle()])).toEqual([1, 0])
  expect(position()).toBe('location:next')
  await back()
  const after = { ...address, branchId: brandId('branch:at-limit', 'BranchId') }
  store.forkBranch(address, after, store.head(address).headSeq)
  const reopened = new WorldStore(path)
  try {
    reopened.takeControl(address)
    for (const branch of [address, after, before]) {
      expect(await settle({ store: reopened, address: branch })).toBe(branch === before ? 1 : 0)
    }
    await advanceLogicalTime({ ...input, store: reopened }, 10)
    expect(await settle({ store: reopened })).toBe(1)
  } finally {
    reopened.close()
  }
})

it('does not act for inactive characters or treat unknown private conditions as unconditional', async () => {
  const { install, settle, habit, input, publish, events, position } = await local()
  await install(walk, { otherCharacterId: other })
  expect(await settle()).toBe(0)
  await upsertHabit(input, { ...habit, version: 2, trigger: period, actionTemplate: walk })
  await publish({
    eventType: 'character.lifecycle-changed',
    eventVersion: 1,
    data: { characterId: actorId, lifecycleState: 'departed' },
  })
  expect(await settle()).toBe(1)
  expect(events().at(-2)?.data).toMatchObject({ outcome: 'blocked' })
  expect(await settle()).toBe(0)
  expect(position()).toBe('location:room')
})

it('withdraws an outstanding grant without cooling its replacement under the same name', async () => {
  const { install, settle, habit, input, publish, events, position } = await local()
  await install({ ...walk, delay: 3 })
  await settle()
  await publish(observation)
  const next = observationSource(events().at(-2)!)
  expect(await settle()).toBe(0)
  expect(actionHandles(input)).toMatchObject([{ status: 'cancelled', sources: [] }])
  await upsertHabit(input, { ...habit, version: 2, trigger: period, actionTemplate: walk, sourceRefs: [next] })
  expect(await settle()).toBe(1)
  expect(position()).toBe('location:next')
  await publish(remove)
  expect(await settle()).toBe(0)
  expect(position()).toBe('location:next')
  expect(wakeEnvelopes(input)).toEqual([])
})
