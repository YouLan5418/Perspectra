import { expect, it } from 'vitest'
import { brandId, type RulebookEvent, type WorldEventDraft } from '@perspectra/sdk/contracts'
import { WorldStore } from '@perspectra/core/store'
import { extendCommitted, withDrafts } from '../store/event-read-scope.ts'
import { activityProgress, waitingForLiveChild } from './activity-progress.ts'

const address = {
  tenantId: brandId('tenant:test', 'TenantId'),
  worldId: brandId('world:progress', 'WorldId'),
  branchId: brandId('branch:main', 'BranchId'),
}
const changed = (activityKey: string, revision: number, active: boolean) => ({
  eventType: 'activity.updated',
  eventVersion: 1,
  data: { activityKey, state: { id: 'instance:' + activityKey, revision, game: { active } } },
})

it('reads committed rows once, isolates same-height branches and replays mutable drafts', async () => {
  const store = new WorldStore(':memory:')
  const fork = { ...address, branchId: brandId('branch:fork', 'BranchId') }
  async function append(at: typeof address, event: WorldEventDraft) {
    const { tick, headSeq } = store.head(at)
    const key = at.branchId + ':' + tick
    await store.commitRound({
      address: at,
      transactionId: brandId('transaction:' + key, 'TransactionId'),
      roundId: brandId('round:' + key, 'InteractionRoundId'),
      expectedHeadSeq: headSeq,
      expectedTick: tick,
      nextTick: tick + 1,
      events: [event],
      outbox: [],
      correlationId: key,
    })
  }
  try {
    store.createBranch(address)
    await append(address, changed('main', 1, true))
    store.forkBranch(address, fork, 1)
    await append(address, changed('main', 2, false))
    await append(fork, changed('main', 2, true))
    await WorldStore.withEventReadCache(async () => {
      const main = store.readEventPrefix(address)
      const other = store.readEventPrefix(fork)
      expect(main.length).toBe(other.length)
      const [first, second] = main
      let reads = 0
      const row = Object.freeze({
        ...first!,
        get eventType() {
          reads++
          return first!.eventType
        },
      })
      const origin = extendCommitted([], [row])
      activityProgress(origin).clear()
      const original = activityProgress(origin).get('main')!
      expect(original.revision).toBe(1)
      expect(Object.isFrozen(original.game)).toBe(true)
      const extended = extendCommitted(origin, [second!])
      expect(activityProgress(extended).get('main')?.game.active).toBe(false)
      expect(activityProgress(origin).get('main')?.game.active).toBe(true)
      expect(activityProgress(main).get('main')?.game.active).toBe(false)
      expect(activityProgress(other).get('main')?.game.active).toBe(true)
      const draft = changed('child', 1, true)
      const candidate = withDrafts(extended, [draft])
      expect(activityProgress(candidate).get('child')?.revision).toBe(1)
      draft.data.state.revision++
      expect(activityProgress(candidate).get('child')?.revision).toBe(2)
      expect(activityProgress(extended).has('child')).toBe(false)
      expect(() => activityProgress(withDrafts(origin, [draft]))).toThrow('不能同时运行多个活动')
      expect(reads).toBe(1)
    })
  } finally {
    store.close()
  }
})

it('preserves legacy keys, suspended parent links and final-prefix validation', () => {
  const child = changed('child', 1, true)
  const parent = {
    eventType: 'activity.updated',
    data: {
      state: { game: { active: false }, suspendedTurn: 'player', waitingFor: { key: 'child', id: 'instance:child' } },
    },
  }
  const events: RulebookEvent[] = [parent, child]
  const running = activityProgress(events)
  expect(waitingForLiveChild(running.get('default')!, running)).toBe(true)
  events.push(changed('default', 2, true), changed('child', 2, false))
  const resumed = activityProgress(events)
  expect(waitingForLiveChild(running.get('default')!, resumed)).toBe(false)
  expect([...resumed.keys()]).toEqual(['default', 'child'])
  expect(() => activityProgress([{ eventType: 'activity.updated', data: { activityKey: 2 } }])).toThrow('活动标识损坏')
})
