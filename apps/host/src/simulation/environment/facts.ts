import { createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { activityObject } from '@perspectra/core'
import { rebuildProjectionFromEvents, WorldStore } from '@perspectra/core/store'
import type { ActivityState, StoredWorldEvent, WorldAddress, WorldJsonValue } from '@perspectra/sdk/contracts'
import type { CaseState, RunEvent, RunRef, RunStateChange } from '@perspectra/sdk/debug'
import { statusData } from '../../gameplay/status-state.ts'
import { captured, missing } from '../debug/evidence.ts'
import { readCommitted } from '../debug/journal.ts'
import { object, type Opened } from '../debug/player-menu.ts'
import type { LensSimulation } from '../simulation.ts'
import {
  DEFAULT_PAGE_MAX_BYTES,
  EnvironmentFault,
  type EnvironmentParams,
  type EnvironmentResult,
  type EnvironmentSnapshotInfo,
} from './protocol.ts'
import type { AuthorizedDelivery, EnvironmentStream } from './stream.ts'
import { isEnvironmentPage } from './validate.ts'

type Head = EnvironmentSnapshotInfo['head']
type Origin = [string, string, string, number]
const stateTypes = ['status.updated', 'activity.updated']
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

// A newly visible observation is the last write to that id in this transaction.
// Replay removals and replacements together before routing by the final grant.
function observations(address: WorldAddress, headSeq: number, events: readonly StoredWorldEvent[]) {
  const delta = events.filter(e => e.eventType === 'observation.upsert' || e.eventType === 'observation.remove')
  if (!delta.length) return []
  const rows = rebuildProjectionFromEvents(address, headSeq, delta).observations
  const deliveries: AuthorizedDelivery[] = []
  for (const row of [...rows].sort((a, b) => a.sourceSeq - b.sourceSeq)) {
    const { observerId: actorId, content } = object(row.value)
    if (typeof actorId !== 'string' || content === undefined) continue
    deliveries.push({ actorId, source: 'observation', content })
    const { speech, status } = object(content)
    const { scope, addresseeIds } = object(speech)
    if (status === 'accepted' && scope === 'direct' && Array.isArray(addresseeIds) && addresseeIds.includes(actorId))
      deliveries.push({ actorId, source: 'message', content: object(speech) })
  }
  return deliveries
}

function activityUpdate(event: StoredWorldEvent) {
  const { activityKey = 'default', state, operation } = activityObject(event.data)
  if (typeof activityKey !== 'string') throw new TypeError('活动标识损坏')
  return { key: activityKey, state: activityObject(state) as ActivityState, operation }
}

// Controller-only endpoint values. Use the opening event for a stable historical
// identity, since step labels are sampling data and can already have been released.
function fields(events: readonly StoredWorldEvent[]) {
  const result = new Map<string, { ref: CaseState; value: WorldJsonValue }>()
  const put = (ref: CaseState, value: WorldJsonValue) => result.set(JSON.stringify(ref), { ref, value })
  const activities = new Map<string, { state: ActivityState; openedAt: string }>()
  for (const event of events) {
    if (event.eventType === 'status.updated') {
      for (const { holderId, key, value } of statusData(event).changes)
        put(holderId === null ? { scope: 'world', key } : { scope: 'character', holderId, key }, value)
    } else if (event.eventType === 'activity.updated') {
      const { key, state } = activityUpdate(event)
      const prior = activities.get(key)
      const openedAt = prior?.state.id === state.id ? prior.openedAt : 'event-' + event.seq
      activities.set(key, { state, openedAt })
    }
  }
  for (const [activity, { state, openedAt }] of activities) {
    const base = { scope: 'activity' as const, activity, openedAt }
    for (const area of ['shared', 'internal'] as const) {
      const group = area === 'shared' ? state.game.public : state.game.internal
      for (const [key, value] of Object.entries(object(group.variables))) put({ ...base, area, key }, value)
    }
    for (const [holderId, group] of Object.entries(state.game.private))
      for (const [key, value] of Object.entries(object(object(group).variables)))
        put({ ...base, area: 'private', holderId, key }, value)
  }
  return result
}

/** One reader per isolated world, with frame zero pinned to its creation or restore point. */
export class EnvironmentFacts {
  readonly #store: WorldStore
  readonly #address: WorldAddress
  readonly #stream: EnvironmentStream
  readonly #base: Head
  #head: Head
  readonly #transactions = new Map<string, number>()
  readonly #openings = new Map<string, { id: string; openedAt: string; occurrence: number }>()
  readonly #occurrences = new Map<string, number>()
  readonly #key = randomBytes(32)

  constructor(sim: LensSimulation, stream: EnvironmentStream, starts?: Origin[]) {
    const { address, dataDirectory } = sim.previewRuntime
    this.#address = address
    this.#stream = stream
    this.#store = new WorldStore(join(dataDirectory, 'world.sqlite'))
    try {
      this.#base = this.#head = this.#readHead()
      this.#track(this.#store.readEventsRange(address, 0, this.#head.headSeq, ['activity.updated']), 'setup')
      this.#occurrences.clear()
      if (starts) {
        const remaining = new Set(this.#openings.keys())
        for (const [key, id, openedAt, occurrence] of starts) {
          if (
            !remaining.delete(key) ||
            this.#openings.get(key)?.id !== id ||
            !openedAt ||
            !Number.isSafeInteger(occurrence) ||
            occurrence < 1
          )
            throw new EnvironmentFault('checkpoint', 'SNAPSHOT_CORRUPT', '/snapshot', '活动来源与恢复的世界不符。')
          this.#openings.set(key, { id, openedAt, occurrence })
        }
        if (remaining.size)
          throw new EnvironmentFault('checkpoint', 'SNAPSHOT_CORRUPT', '/snapshot', '快照缺少仍在进行的活动来源。')
      }
    } catch (error) {
      this.#store.close()
      throw error
    }
  }
  #readHead(): Head {
    const { headSeq, eventHash, tick } = this.#store.head(this.#address)
    return { headSeq, headHash: eventHash, tick }
  }
  get head() {
    return { ...this.#head }
  }
  readonly opened: Opened = (key, id) => {
    const start = this.#openings.get(key)
    if (start?.id === id) return { openedAt: start.openedAt, occurrence: start.occurrence }
  }
  origins(): Origin[] {
    return Array.from(this.#openings, ([key, { id, openedAt, occurrence }]) => [key, id, openedAt, occurrence])
  }
  #track(events: readonly StoredWorldEvent[], openedAt: string) {
    for (const event of events) {
      if (event.eventType !== 'activity.updated') continue
      const { key, state, operation } = activityUpdate(event)
      if (operation === 'start') {
        const occurrence = (this.#occurrences.get(key) ?? 0) + 1
        this.#occurrences.set(key, occurrence)
        this.#openings.set(key, { id: state.id, openedAt, occurrence })
      }
      if (!state.game.active && state.suspendedTurn === undefined) this.#openings.delete(key)
    }
  }
  sync(step: RunRef): void {
    const head = this.#readHead()
    const base = this.#head
    if (head.headSeq === base.headSeq && head.headHash === base.headHash && head.tick === base.tick) return
    if (head.headSeq < base.headSeq)
      throw new EnvironmentFault('trace', 'FRAME_DISCONTINUITY', '', '世界头早于已核验的事务位置。')
    const events = this.#store.readEventsRange(this.#address, base.headSeq, head.headSeq)
    // A release may cover multiple commits. Keep the verified prefix even if a
    // later transaction is inconsistent. Only committedRound can certify a cut.
    let start = 0
    for (let i = 1; i < events.length; i++) {
      const last = events[i - 1]!
      if (last.transactionId === events[i]!.transactionId) continue
      this.#publish(step, events.slice(start, i), { headSeq: last.seq, headHash: last.eventHash, tick: last.tick })
      start = i
    }
    this.#publish(step, start ? events.slice(start) : events, head)
  }
  #publish(step: RunRef, events: readonly StoredWorldEvent[], head: Head) {
    const commits = readCommitted(this.#head, head, events, id => this.#store.committedRound(this.#address, id))
    for (const tx of commits) {
      const { transactionId, roundId, headSeq, baseHeadSeq, tick } = tx
      const headHash = tx.events.at(-1)!.eventHash
      const frame = this.#stream.lastFrame + 1
      this.#stream.append(
        { kind: 'frame.committed', step, frame, transactionId, roundId, baseHeadSeq, headSeq, headHash, tick },
        observations(this.#address, headSeq, tx.events),
      )
      this.#head = { headSeq, headHash, tick }
      this.#transactions.set(transactionId, frame)
      this.#track(tx.events, step.stepId)
    }
  }
  frameOf(transactionId: string) {
    return this.#transactions.get(transactionId)
  }
  sealed(): void {
    this.#transactions.clear()
    this.#occurrences.clear()
  }

  // Verified commits advance exactly one tick. Locate the last event of the tick
  // without keeping an ever-growing index of released frames or decoding payloads.
  #sequence(frame: number) {
    if (!frame) return this.#base.headSeq
    if (frame === this.#stream.lastFrame) return this.#head.headSeq
    const tick = this.#base.tick + frame
    let low = this.#base.headSeq,
      high = this.#head.headSeq
    while (low < high) {
      const mid = low + Math.ceil((high - low) / 2)
      if (this.#store.readEventTicks(this.#address, mid, mid - 1)[0]!.tick <= tick) low = mid
      else high = mid - 1
    }
    return low
  }
  *#rows(begin: number, end: number, offset: number, limit: number): Generator<RunEvent | RunStateChange> {
    if (begin === end) return
    const from = begin + offset
    if (from < end) {
      for (const { seq, eventType, eventHash, data } of this.#store.readEventsRange(
        this.#address,
        from,
        Math.min(end, from + limit + 1),
      ))
        yield { seq, eventType, eventHash, detail: captured(data) }
    }
    const delta = this.#store.readEventsRange(this.#address, begin, end, stateTypes)
    if (!delta.length) return
    const prefix = this.#store.readEventsRange(this.#address, 0, begin, stateTypes)
    const before = fields(prefix),
      after = fields([...prefix, ...delta])
    let skip = Math.max(0, from - end)
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const prior = before.get(key),
        now = after.get(key)
      if (same(prior?.value, now?.value) || skip-- > 0) continue
      yield {
        ref: (now ?? prior)!.ref,
        perspective: 'test-author',
        before: prior ? captured(prior.value) : missing('区间开始时没有此值。'),
        after: now ? captured(now.value) : missing('区间结束时没有此值。'),
      }
    }
  }
  diff(params: EnvironmentParams<'diff'>): EnvironmentResult<'diff'> {
    const { afterFrame, throughFrame, after = 0, limit = 100, maxBytes = DEFAULT_PAGE_MAX_BYTES } = params
    if (
      !Number.isSafeInteger(afterFrame) ||
      !Number.isSafeInteger(throughFrame) ||
      afterFrame < 0 ||
      throughFrame < afterFrame ||
      throughFrame > this.#stream.lastFrame
    )
      throw new EnvironmentFault('session', 'INVALID_RANGE', '/params/throughFrame', '请指定已提交的有序帧范围。')
    if (!isEnvironmentPage({ after, limit, maxBytes }))
      throw new EnvironmentFault('schema', 'INVALID_FIELD', '/params', '差异分页参数无效。')
    const cursor = (position: number) => {
      const tag = createHmac('sha256', this.#key)
        .update([afterFrame, throughFrame, position].join('/'))
        .digest('base64url')
      return String(position).padStart(16, '0') + tag
    }
    let offset = after === 0 ? 0 : Number(after.slice(0, 16))
    if (after !== 0 && (!Number.isSafeInteger(offset) || offset < 0 || after !== cursor(offset)))
      throw new EnvironmentFault('session', 'INVALID_CURSOR', '/params/after', '游标与实例或差异区间不匹配。')
    const events: RunEvent[] = [],
      changes: RunStateChange[] = []
    let used = bytes({ events, changes, cursor: cursor(offset), more: false })
    for (const row of this.#rows(this.#sequence(afterFrame), this.#sequence(throughFrame), offset, limit)) {
      const count = events.length + changes.length
      const increment = bytes(row) + (('seq' in row ? events : changes).length ? 1 : 0)
      if (count === limit || (count && used + increment > maxBytes))
        return { events, changes, cursor: cursor(offset), more: true }
      if ('seq' in row) events.push(row)
      else changes.push(row)
      used += increment
      offset++
    }
    return { events, changes, cursor: cursor(offset), more: false }
  }
  close(): void {
    this.#store.close()
  }
}
