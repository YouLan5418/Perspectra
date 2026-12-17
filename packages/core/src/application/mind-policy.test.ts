import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { brandId, hashWorldJson, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { createCoreRulebookRegistry, FrozenInteractionRulebook, WorldBootstrap } from '@perspectra/core/kernel'
import { CharacterRuntimeAvailabilityService, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { basicInteractionPackage, frozenInteractionWorld } from '../../../../tests/fixtures/frozen-interaction-world.ts'
import { CharacterTurn } from './character-turn.ts'
import { observationSource } from './deferred-work.ts'
import { reserveOrder } from './logical-order.ts'
import { mindContext, upsertHabit } from './mind-policy.ts'
import { advanceLogicalTime, executeWorldRound, registerDueEffect } from './world-round-execution.ts'

const actorId = brandId('character:npc', 'CharacterId')
const other = brandId('character:bob', 'CharacterId')
const retire = { decision: 'retire_habit', habitId: 'walk' }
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
  return { ...input, input, habit, source, publish, run, availability }
}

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
  await expect(
    store.commitRound({
      ...ids,
      address,
      events: [{ ...forged, eventVersion: 2 }],
      outbox: [],
      expectedTick: head.tick,
      nextTick: head.tick + 1,
      expectedHeadSeq: head.headSeq,
    }),
  ).rejects.toThrow('is not locked')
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
