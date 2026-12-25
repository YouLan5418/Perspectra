import assert from 'node:assert/strict'
import test from 'node:test'
import { currentLocation, RulebookRegistry } from '@perspectra/core/kernel'
import { executeWorldRound } from '../../packages/core/src/application/world-round-execution.ts'
import { mindContext, upsertHabit } from '../../packages/core/src/application/mind-policy.ts'
import { actor, origin, routine, change, withTown, lunch, perform, profiles } from './town.mjs'
import { choiceReceipt, predictRoute } from './route-evidence.mjs'
import { reflectLunch, settleLunch } from './lunch-reflection.mjs'

const library = 'location:library',
  garden = 'location:garden'
const profile = profiles[3]
const position = ({ store, address }) => currentLocation(store.readEvents(address), actor)
const head = ({ store, address }) => store.head(address).headSeq
const events = ({ store, address }) => store.readEvents(address)
function fork(input, name, seq = head(input)) {
  const child = { ...input.address, branchId: 'branch:' + name }
  input.store.forkBranch(input.address, child, seq)
  return { ...input, address: child }
}
const move = choice => ({ decision: 'perform', actionType: 'move', parameters: { locationId: choice } })
const mutate = (input, drafts) =>
  executeWorldRound({ ...input, owner: 'study:' + input.address.branchId + ':' + head(input) }, () => ({
    authority: { source: 'study' },
    events: drafts,
  }))
const remove = (input, seq) =>
  mutate(input, [{ eventType: 'observation.remove', eventVersion: 1, data: { id: events(input)[seq - 1].data.id } }])
async function choose(input, opportunity, target = library) {
  const before = head(input)
  const turn = await perform(input, async () => move(target))
  assert.equal(turn.performResult.status, 'accepted')
  const proof = { before, choice: target, source: 'model', attempts: 1 }
  const receipt = choiceReceipt(input, opportunity, proof)
  assert.ok(receipt)
  return { receipt, proof }
}
async function repeat(input, targets = [library, library, library], goal) {
  const receipts = []
  for (const [i, target] of targets.entries()) {
    const opportunity = await lunch(input, i + 1, routine, goal && { ...goal, now: i + 1 })
    receipts.push((await choose(input, opportunity, target)).receipt)
  }
  const day = targets.length + 1
  const opening = await lunch(input, day, routine, goal && { ...goal, now: day })
  return { receipts, opening }
}
function proposal(call, patch = {}) {
  const { repeatedMoves, lunchTrigger } = JSON.parse(call.messages[1].content)
  assert.ok(repeatedMoves)
  return {
    habitProposals: [
      {
        habitId: 'personal',
        summary: '午休从广场去查旧报',
        version: 1,
        trigger: lunchTrigger,
        actionTemplate: { kind: 'move', locationId: repeatedMoves.to },
        evidenceSeq: repeatedMoves.observations.at(-1),
        ...patch,
      },
    ],
  }
}
async function confirm(input, opening, receipts, opts = {}) {
  const result = await reflectLunch(input, opening, receipts, {
    profile,
    suggest: true,
    send: (_, call) => proposal(call),
    ...opts,
  })
  if (result.failure) throw result.failure
  return result
}

test('requires an accepted personal move from a real menu and a matching authority receipt', () =>
  withTown(async input => {
    const opening = await lunch(input, 1)
    const { proof } = await choose(input, opening)
    for (const extra of [
      { source: 'habit' },
      { source: 'script' },
      { source: 'activity' },
      { source: undefined },
      { attempts: 2 },
      { oneOff: true },
      { choice: garden },
      { before: proof.before - 1 },
    ]) {
      assert.equal(choiceReceipt(input, opening, { ...proof, ...extra }), undefined)
    }
    for (const extra of [
      { actorId: 'character:bob' },
      { origin: garden },
      { options: [library, library] },
      { known: '其他条件' },
    ]) {
      assert.equal(choiceReceipt(input, { ...opening, ...extra }, proof), undefined)
    }
    const next = await lunch(input, 2)
    // Clock restoration is a real move too, but never a voluntary trip.
    assert.equal(choiceReceipt(input, next, { ...proof, before: next.noticeSeq - 2 }), undefined)
    const before = head(input)
    await perform(input, async () => ({ decision: 'abstain' }))
    assert.equal(choiceReceipt(input, next, { ...proof, before }), undefined)
  }))

test('builds from prior unique choices only and ignores changed circumstances, other actors and other branches', () =>
  withTown(async input => {
    const { receipts, opening } = await repeat(input)
    const before = head(input)
    const forecast = (o = opening, rows = receipts) => predictRoute(input, o, rows)
    assert.equal(forecast().candidate.to, library)
    assert.equal(forecast(opening, [receipts[1], receipts[1], receipts[2]]).candidate, undefined)
    assert.equal(forecast({ ...opening, actorId: 'character:bob' }).candidate, undefined)
    assert.equal(forecast({ ...opening, slot: 'night' }).candidate, undefined)
    assert.equal(forecast({ ...opening, options: [garden, library] }).candidate, undefined)
    assert.equal(forecast({ ...opening, changed: true }).candidate, undefined)
    assert.equal(head(input), before)
    const earlier = fork(input, 'early', receipts[2].noticeSeq + 1)
    const otherDay = await lunch(earlier, 4)
    assert.equal(predictRoute(earlier, otherDay, receipts).candidate, undefined)
    const sibling = fork(input, 'same')
    assert.equal(predictRoute(sibling, opening, receipts).candidate.to, library)
    await remove(sibling, receipts[1].seq)
    assert.equal(predictRoute(sibling, opening, receipts).candidate, undefined)
    assert.equal(forecast().candidate.to, library)
    const { receipt } = await choose(input, opening, garden)
    const rows = [...receipts, receipt]
    assert.equal(predictRoute(input, opening, rows, before).candidate.to, library)
    const later = await lunch(input, 5)
    assert.deepEqual(forecast(opening), {})
    assert.equal(forecast(later, rows).candidate, undefined)
    assert.equal(forecast(later, rows).last, garden)
  }))

test('does not turn a majority into a recommendation or request an additional reflection', () =>
  withTown(async input => {
    const { receipts, opening } = await repeat(input, [library, garden, library])
    assert.deepEqual(predictRoute(input, opening, receipts), { last: library })
    const idle = await confirm(input, opening, receipts, { trigger: false })
    assert.equal(idle.calls, 0)
    const skipped = await confirm(input, opening, receipts, { remaining: 0 })
    assert.equal(skipped.calls, 0)
    for (const args of [{ suggest: true }, { suggest: false }, { automatic: false }]) {
      const result = await confirm(input, opening, receipts, { ...args, send: () => ({ updates: [] }) })
      assert.equal(result.shown, false)
      assert.equal(result.calls, 1)
      assert.equal(result.changes.length, 0)
    }
    assert.equal(await settleLunch(input), 0)
  }))

test('rejects broader conditions, unauthorised evidence and automatic escalation from a suggestion', () =>
  withTown(async input => {
    const { receipts, opening } = await repeat(input)
    const attempts = [
      () => ({}),
      () => ({ updates: [] }),
      (_, call) => proposal(call, { evidenceSeq: 1 }),
      (_, call) => proposal(call, { trigger: { period: 1, from: 0, until: 1 } }),
      (_, call) => proposal(call, { actionTemplate: { kind: 'move', locationId: garden } }),
      (_, call) => proposal(call, { actionTemplate: { kind: 'interact', bindingId: 'charge' } }),
    ]
    for (const send of attempts) {
      const child = fork(input, 'decide-' + attempts.indexOf(send))
      const result = await confirm(child, opening, receipts, { send })
      assert.equal(result.shown, true)
      assert.equal(result.changes.length, 0)
      assert.equal(await settleLunch(child), 0)
    }
    const failure = await reflectLunch(input, opening, receipts, {
      profile,
      suggest: true,
      send: () => {
        throw Error('offline')
      },
    })
    assert.equal(failure.failure?.message, 'offline')
    assert.equal(failure.changes.length, 0)
    assert.equal(await settleLunch(input), 0)
  }))

test('keeps a bystander’s private change out of the prediction and the complete reflection prompt', () =>
  withTown(async input => {
    const { receipts, opening } = await repeat(input)
    const prompts = []
    for (const text of ['PRIVATE_LEFT', 'PRIVATE_RIGHT']) {
      const child = fork(input, text)
      await mutate(child, [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: {
            id: 'private-inbox',
            value: { observerId: 'character:player', content: { text } },
          },
        },
      ])
      assert.deepEqual(predictRoute(child, opening, receipts), predictRoute(input, opening, receipts))
      const result = await confirm(child, opening, receipts, {
        send: (_, call) => {
          prompts.push(JSON.stringify(call.messages))
          return { updates: [] }
        },
      })
      assert.equal(result.shown, true)
      assert.equal(result.changes.length, 0)
    }
    assert.equal(prompts.length, 2)
    assert.doesNotMatch(prompts[0], /PRIVATE_LEFT|PRIVATE_RIGHT/)
    assert.equal(prompts[0], prompts[1])
  }))

test('the owner can authorise a different, personally observed route despite three recent identical choices', () =>
  withTown(async input => {
    const { receipts, opening } = await repeat(input, [garden, library, library, library])
    assert.equal(predictRoute(input, opening, receipts).candidate.to, library)
    const result = await confirm(input, opening, receipts, {
      send: (_, call) =>
        proposal(call, {
          summary: '午休从广场去看新孵的鸟',
          actionTemplate: { kind: 'move', locationId: garden },
          evidenceSeq: receipts[0].seq,
        }),
    })
    assert.equal(result.shown, true)
    assert.equal(result.changes.length, 1)
    assert.equal(result.changes[0].data.actionTemplate.locationId, garden)
    assert.equal(await settleLunch(input), 1)
    assert.equal(position(input), garden)
    assert.equal(await settleLunch(input), 0)
  }))

test('uses all live sources, drops an in-flight withdrawal and keeps the other branch independent', () =>
  withTown(async input => {
    const { receipts, opening } = await repeat(input)
    const withdrawn = fork(input, 'withdrawn')
    const empty = await confirm(withdrawn, opening, receipts, {
      send: async (_, call) => {
        await remove(withdrawn, receipts[0].seq)
        return proposal(call)
      },
    })
    assert.equal(empty.changes.length, 0)
    assert.equal(await settleLunch(withdrawn), 0)
    const pending = new Map(),
      lastAttempted = new Map()
    const granted = await confirm(input, opening, receipts, { pending, lastAttempted })
    assert.equal(granted.calls, 1)
    assert.equal(granted.changes.length, 1)
    const grant = granted.changes[0].data
    assert.equal(grant.automatic, true)
    for (const r of receipts) {
      for (const seq of [r.seq, r.noticeSeq]) assert.ok(grant.contextSources.some(s => s.sourceSeq === seq))
    }
    assert.equal((await confirm(input, opening, receipts, { pending, lastAttempted })).calls, 0)
    const sibling = fork(input, 'valid')
    await remove(input, receipts[1].noticeSeq)
    assert.equal(await settleLunch(input), 0)
    assert.deepEqual(mindContext(input, events(input), actor), {})
    assert.equal(await settleLunch(sibling), 1)
    assert.equal(position(sibling), library)
    assert.equal(position(input), origin)
    assert.equal(await settleLunch(sibling), 0)
  }))

test('neither automatic arrivals nor reservations can reinforce their own evidence', () =>
  withTown(async input => {
    const { receipts, opening } = await repeat(input)
    const grant = (await confirm(input, opening, receipts)).changes[0].data
    const declined = fork(input, 'declined')
    for (let d = 4; d <= 6; d++) {
      const offer = d === 4 ? opening : await lunch(input, d)
      const before = head(input)
      assert.equal(await settleLunch(input), 1)
      assert.equal(position(input), library)
      assert.equal(choiceReceipt(input, offer, { before, choice: library, source: 'model', attempts: 1 }), undefined)
    }
    await lunch(input, 7, change)
    assert.equal(await settleLunch(input), 0)
    assert.equal(position(input), origin)
    const result = await perform(declined, async () => ({ decision: 'retire_habit', habitId: grant.habitId }))
    assert.equal(result.mindOpsCommitted, 1)
    assert.equal(await settleLunch(declined), 0)
    assert.equal(predictRoute(declined, opening, receipts).candidate, undefined)
    const { actorId, habitId, trigger, sourceRefs, summary } = grant
    await upsertHabit(input, {
      actorId,
      habitId,
      trigger,
      sourceRefs,
      summary,
      version: 2,
      actionTemplate: { kind: 'move', locationId: garden, delay: 1 },
    })
    const later = await lunch(input, 8)
    const start = head(input)
    assert.equal(await settleLunch(input), 1)
    assert.equal(position(input), origin)
    assert.equal(
      choiceReceipt(input, later, { before: start, choice: garden, source: 'model', attempts: 1 }),
      undefined,
    )
    const end = await lunch(input, 9)
    const before = head(input)
    assert.equal(await settleLunch(input), 1)
    assert.equal(position(input), garden)
    assert.equal(choiceReceipt(input, end, { before, choice: garden, source: 'model', attempts: 1 }), undefined)
  }))

test('drops a timed authorisation on fulfilment, cancellation, deadline or a new batch including a renamed metric', () =>
  withTown(async input => {
    const goal = { id: 'archive', batch: 'A', metric: 'pages', until: 7, active: true, progress: 2, target: 12 }
    const { receipts, opening } = await repeat(input, undefined, goal)
    const result = await confirm(input, opening, receipts)
    assert.equal(result.changes.length, 1)
    const cases = [
      { active: false },
      { progress: 12 },
      { target: 13 },
      { id: 'other' },
      { batch: 'B' },
      { metric: 'maps' },
      { until: 9 },
      { now: 7 },
    ]
    for (const [i, patch] of cases.entries()) {
      const child = fork(input, 'end-' + i)
      const day = patch.now ?? 5
      await lunch(child, day, routine, { ...goal, now: day, ...patch })
      assert.equal(await settleLunch(child), 0)
      assert.equal(position(child), origin)
    }
    await lunch(input, 5, routine, { ...goal, now: 5 })
    assert.equal(await settleLunch(input), 1)
    assert.equal(position(input), library)
  }))

test('leaves two different destinations undecided and never reuses conflict feedback for a revision', () =>
  withTown(async input => {
    const { receipts, opening } = await repeat(input)
    const grant = (await confirm(input, opening, receipts)).changes[0].data
    const second = {
      actorId: actor,
      habitId: 'visit',
      version: 1,
      trigger: grant.trigger,
      summary: '午间去温室看花',
      actionTemplate: { kind: 'move', locationId: garden },
      sourceRefs: grant.sourceRefs,
    }
    await upsertHabit(input, second)
    const foreground = {
      pending: new Map(),
      seen: new Set(),
      priority: () => 0,
      conflicts: new Map(),
      afterSeq: head(input),
    }
    const pending = () =>
      mindContext({ ...input, lastMoveConflicts: foreground.conflicts }, events(input), actor).lastMoveConflict
    assert.equal(await settleLunch(input, { foreground }), 0)
    assert.equal(head(input), foreground.afterSeq)
    assert.equal(position(input), origin)
    assert.deepEqual(new Set(pending()), new Set([grant.habitId, second.habitId]))
    await upsertHabit(input, { ...second, version: 2, trigger: { ...second.trigger, locationId: library } })
    assert.equal(pending(), undefined)
    assert.equal(await settleLunch(input, { foreground }), 1)
    assert.equal(position(input), library)
    assert.equal(foreground.conflicts.size, 0)
  }))

test('a truncated observation window cannot be enlarged to fit a hint', () =>
  withTown(async input => {
    const { receipts } = await repeat(input)
    await mutate(
      input,
      Array.from({ length: 35 }, (_, n) => ({
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: { id: 'later-' + n, value: { observerId: actor, content: { text: '日常'.repeat(330) } } },
      })),
    )
    const next = await lunch(input, 5)
    const result = await confirm(input, next, receipts, { send: () => ({}) })
    assert.equal(result.calls, 1)
    assert.equal(result.shown, false)
    assert.equal(result.changes.length, 0)
  }))

test('two actual refusals of the same route return the choice to its owner without inventing a fallback', () =>
  withTown(async input => {
    const { receipts, opening } = await repeat(input)
    await confirm(input, opening, receipts)
    const base = input.rulebooks.resolve('builtin:speak-move', 2, 'study', input.address)
    const rulebooks = new RulebookRegistry()
    let denied = 0
    rulebooks.register('builtin:speak-move', 2, {
      affordances: ctx => base.affordances(ctx),
      resolve: () => {
        denied++
        return { status: 'rejected', reason: 'closed', rejection: { message: '展馆闭馆' }, events: [] }
      },
    })
    for (const day of [4, 5]) {
      if (day === 5) await lunch(input, day)
      assert.equal(await settleLunch(input, { rulebooks }), 1)
      assert.equal(await settleLunch(input, { rulebooks }), 0)
      assert.equal(position(input), origin)
    }
    await lunch(input, 6)
    assert.equal(await settleLunch(input, { rulebooks }), 0)
    assert.equal(denied, 2)
    assert.equal(events(input).filter(e => e.data.op === 'retire_habit').length, 0)
    let prior
    await perform(input, async ({ context }) => {
      prior = context.mindPolicies.activeHabits[0].lastBlocked
      return move(garden)
    })
    assert.match(prior.note, /闭馆/)
    assert.equal(position(input), garden)
  }))
