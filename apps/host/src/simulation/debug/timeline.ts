import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { WorldStore } from '@perspectra/core/store'
import { readState, type ActivityState, type StoredWorldEvent, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type {
  CaseState,
  RunDisclosure,
  RunRef,
  RunStateChange,
  RunDelivery,
  RunResolution,
} from '@perspectra/sdk/debug'
import { committedAction } from '../../runtime/creator-history.ts'
import { committedStatusTruth } from '../../gameplay/status-state.ts'
import type { LensSimulation } from '../simulation.ts'
import { projectPlayerView } from '../../runtime/frontend-adapter.ts'
import type { HostState } from '../../runtime/http-server.ts'
import { Journal, readCommitted } from './journal.ts'
import { captured, missing, type StepEvidence } from './evidence.ts'
import { object, type Opened } from './player-menu.ts'

type Head = ReturnType<WorldStore['head']>
const cursor = ({ tick, headSeq, eventHash }: Head) => ({ tick, headSeq, headHash: eventHash })
const unobserved = () => missing('没有这个边界下可验证的值。')
function disclosure(value: WorldJsonValue | undefined): RunDisclosure {
  return value === undefined ? unobserved() : captured(value)
}
function active(events: readonly StoredWorldEvent[]) {
  const instances = new Map<string, ActivityState>()
  for (const event of events) {
    if (event.eventType !== 'activity.updated') continue
    const d = object(event.data)
    if (typeof d.activityKey === 'string' && d.state) instances.set(d.activityKey, d.state as unknown as ActivityState)
  }
  return instances
}
function locals(instance: ActivityState, ref: Extract<CaseState, { scope: 'activity' }>) {
  const game = instance.game
  const group =
    ref.area === 'private' ? object(game.private)[ref.holderId] : ref.area === 'shared' ? game.public : game.internal
  return object(object(group).variables)
}
function readValue(
  events: readonly StoredWorldEvent[],
  runtime: LensSimulation['previewRuntime'],
  opened: Opened,
  ref: CaseState,
  as: string,
) {
  if (ref.scope !== 'activity') {
    if (as !== 'truth') return readState({ ...ref, known: runtime.knownStatusAt(events, as) })
    const truth = committedStatusTruth(events)
    return (ref.scope === 'world' ? truth.public : truth.characters[ref.holderId])?.[ref.key]
  }
  const instances = active(events)
  const instance = instances.get(ref.activity)
  if (!instance) return
  const start = opened(ref.activity, instance.id)
  if (!start || start.openedAt !== ref.openedAt || (ref.occurrence ?? 1) !== start.occurrence) return
  if (as === 'truth') return locals(instance, ref)[ref.key]
  if (ref.area === 'private' && as !== ref.holderId) return
  return readState({ ...ref, instances, actorId: as, instanceId: instance.id, revision: instance.revision })
}
function entries(events: readonly StoredWorldEvent[], opened: Opened) {
  const result = new Map<string, { ref: CaseState; value: WorldJsonValue }>()
  function put(ref: CaseState, value: WorldJsonValue) {
    result.set(JSON.stringify(ref), { ref, value })
  }
  const truth = committedStatusTruth(events)
  for (const [key, value] of Object.entries(truth.public)) put({ scope: 'world', key }, value)
  for (const [holderId, states] of Object.entries(truth.characters))
    for (const [key, value] of Object.entries(states)) put({ scope: 'character', key, holderId }, value)
  for (const [activity, state] of active(events)) {
    const start = opened(activity, state.id)
    if (!start?.openedAt) continue
    const base = { scope: 'activity' as const, activity, ...start, openedAt: start.openedAt }
    for (const area of ['shared', 'internal', 'private'] as const) {
      for (const holderId of area === 'private' ? Object.keys(object(state.game.private)) : ['']) {
        const ref = area === 'private' ? { ...base, area, holderId } : { ...base, area }
        for (const [key, value] of Object.entries(locals(state, { ...ref, key: '' }))) put({ ...ref, key }, value)
      }
    }
  }
  return result
}

function difference(before: ReturnType<typeof entries>, after: ReturnType<typeof entries>) {
  const changes: RunStateChange[] = []
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const prior = before.get(id),
      now = after.get(id)
    if (!same(prior?.value, now?.value))
      changes.push({
        ref: (now ?? prior)!.ref,
        perspective: 'test-author',
        before: disclosure(prior?.value),
        after: disclosure(now?.value),
      })
  }
  return changes
}

/** One reader per disposable Lens world. Delimit with store transaction records and
 * read the recorded authority, never infer outcomes from proposed calls. */
export class WorldTrace {
  readonly journal: Journal
  readonly actors: Set<string>
  readonly #store: WorldStore
  readonly #sim: LensSimulation
  readonly #events: StoredWorldEvent[]
  readonly #openings = new Map<string, Map<string, { openedAt: string; occurrence: number }>>()
  readonly #address
  readonly opened: Opened = (key, id) => this.#openings.get(key)?.get(id)
  origins(): [string, string, string, number][] {
    const starts: [string, string, string, number][] = []
    for (const [key, map] of this.#openings)
      for (const [id, { openedAt, occurrence }] of map) starts.push([key, id, openedAt, occurrence])
    return starts
  }
  constructor(sim: LensSimulation, starts?: [string, string, string, number][]) {
    this.#sim = sim
    const runtime = sim.previewRuntime
    this.#address = runtime.address
    this.actors = new Set(Object.keys(sim.perceived()))
    this.#store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
    try {
      this.#events = this.#store.readEvents(this.#address)
      this.journal = new Journal(cursor(this.#store.head(this.#address)))
      this.#track(this.#events, 'setup')
      for (const [key, id, openedAt, occurrence] of starts ?? []) {
        const opening = this.#openings.get(key)?.get(id)
        if (!opening) throw new Error('Unknown checkpoint activity')
        Object.assign(opening, { openedAt, occurrence })
      }
    } catch (error) {
      this.#store.close()
      throw error
    }
  }
  #track(events: readonly StoredWorldEvent[], openedAt: string) {
    for (const event of events) {
      if (event.eventType !== 'activity.updated') continue
      const d = object(event.data),
        id = object(d.state).id
      if (typeof id !== 'string' || typeof d.activityKey !== 'string') continue
      const openings = this.#openings.get(d.activityKey) ?? new Map()
      if (!openings.has(id) && d.operation === 'start') {
        const occurrence = [...openings.values()].filter(v => v.openedAt === openedAt).length + 1
        openings.set(id, { openedAt, occurrence })
        this.#openings.set(d.activityKey, openings)
      }
    }
  }
  #resolution(event: StoredWorldEvent, step: RunRef, frame: number): RunResolution | undefined {
    if (event.eventType !== 'action.resolved') return
    const d = object(event.data)
    const authority = this.#store.readRoundAuthority(this.#address, event.transactionId)?.authority
    const action = committedAction(authority, String(d.actionId), event.transactionId)
    const definition = object(object(action?.parameters).definitionRef)
    const request = object(authority?.request)
    const immediate =
      authority?.actorId === d.actorId &&
      d.actionId === event.transactionId + ':action' &&
      typeof request.operation === 'string'
    const operation =
      d.actionType !== 'interact'
        ? d.actionType
        : (definition.id ??
          (immediate
            ? event.transactionId.startsWith('activity:')
              ? 'activity:' + request.operation
              : event.transactionId.startsWith('status:')
                ? 'status:' + request.operation
                : undefined
            : undefined))
    if (typeof operation !== 'string' || typeof d.actorId !== 'string' || typeof d.accepted !== 'boolean') return
    const code = object(d.rejection).code
    return {
      frame,
      step,
      eventSeq: event.seq,
      actorId: d.actorId,
      operation,
      version:
        typeof definition.version === 'number'
          ? definition.version
          : typeof action?.actionVersion === 'number'
            ? action.actionVersion
            : 1,
      status: d.accepted ? 'accepted' : 'rejected',
      ...(typeof code === 'string' ? { code } : {}),
    }
  }
  sync(step: RunRef) {
    const { journal } = this
    const base = journal.head
    const head = cursor(this.#store.head(this.#address))
    if (head.headSeq === base.headSeq && head.headHash === base.headHash) return []
    const events = this.#store.readEvents(this.#address).slice(base.headSeq, head.headSeq)
    const committed = readCommitted(base, head, events, id => this.#store.committedRound(this.#address, id))
    const frames = []
    for (const tx of committed) {
      const prior = entries(this.#events, this.opened)
      this.#track(tx.events, step.stepId)
      this.#events.push(...tx.events)
      const changes = difference(prior, entries(this.#events, this.opened))
      const frame = journal.committed(tx, step, changes, event => {
        const result = this.#resolution(event, step, journal.frames.length + 1)
        if (result) {
          journal.resolutions.push(result)
          return { actorId: result.actorId, operation: result.operation, version: result.version }
        }
        const d = object(event.data),
          source = object(d.source)
        const actorId = d.actorId ?? d.characterId ?? source.actorId
        const operation = source.operation ?? d.operation
        return {
          ...(typeof actorId === 'string' ? { actorId } : {}),
          ...(typeof operation === 'string' ? { operation } : {}),
        }
      })
      if (!frame) continue
      frame.logicalTimeBefore = this.#store.logicalTime(this.#address, frame.baseHeadSeq)
      frame.logicalTimeAfter = this.#store.logicalTime(this.#address, frame.headSeq)
      frames.push(frame)
      this.authorized(step, frame.baseHeadSeq)
    }
    return frames
  }
  /** Authorization is rebuilt from the committed view. Never borrow the author projection. */
  authorized(step: RunRef, after: number) {
    const journal = this.journal
    const asOfWorldSeq = journal.head.headSeq
    for (const { actorId, records, lines } of this.#sim.authorizedAt(this.#store, this.#events, after, asOfWorldSeq)) {
      const ref = { step, actorId, asOfWorldSeq }
      journal.deliver({ ...ref, source: 'authorized', evidence: captured(lines) })
      for (const row of records) {
        if (row === undefined) continue
        journal.deliver({ ...ref, source: 'observation', evidence: captured(row as WorldJsonValue) })
        const content = object(row),
          speech = object(content.speech)
        if (
          content.status === 'accepted' &&
          speech.scope === 'direct' &&
          Array.isArray(speech.addresseeIds) &&
          speech.addresseeIds.includes(actorId)
        )
          journal.deliver({ ...ref, source: 'message', evidence: captured(speech) })
      }
    }
  }
  /** Player evidence covers the production display projection, never Host debug fields, tokens or settings. */
  player(step: RunRef, state: HostState, after: number) {
    const view = projectPlayerView(state)
    const { game, player, scene, panels, statusBar, statusTruth, items, activity, actions, history, messages } = view
    const display = {
      game,
      feedback: view.feedback,
      pluginControls: view.pluginControls,
      responders: view.responders,
      status: view.status,
      player,
      scene,
      panels,
      statusBar,
      statusTruth,
      items,
      ...(activity
        ? {
            activity: {
              title: activity.title,
              active: activity.active,
              phase: activity.phase,
              public: activity.public,
              private: activity.private,
            },
          }
        : {}),
      actions: actions.map(a => a.label),
      history: history.filter(line => line.seq > after),
      messages: messages?.filter(row => row.seq > after).map(({ id: _id, ...row }) => row),
    }
    this.journal.deliver({
      step,
      actorId: this.#sim.playerId,
      source: 'player-ui',
      asOfWorldSeq: this.journal.head.headSeq,
      evidence: state.gameplayIncomplete
        ? missing('本次玩家投影不完整，无法验证界面内容。')
        : captured(JSON.parse(JSON.stringify(display)) as WorldJsonValue),
    })
  }
  /** Claim only evidence within this step and up to the requested entry. */
  evidence(
    from: number,
    frameStart: number,
    decisionStart: number,
    deliveryStart: number,
    failures: StepEvidence['failures'],
  ): StepEvidence {
    const { journal } = this
    const entries = journal.entries.slice(from)
    const frames = journal.frames.slice(frameStart)
    const through = (index: number) => {
      let seq = entries[0]?.kind === 'round' ? entries[0].headSeq : 0
      for (const e of entries) {
        if (e.index > index) break
        if (e.kind === 'commit') seq = journal.frames[e.frame - 1]!.headSeq
      }
      return seq
    }
    return {
      complete: true,
      failures,
      entries,
      frames,
      decisions: journal.decisions.slice(decisionStart),
      resolutions: journal.resolutions.filter(r => r.frame > frameStart),
      state: (e, index) =>
        disclosure(
          readValue(this.#events.slice(0, through(index)), this.#sim.previewRuntime, this.opened, e.ref, e.as),
        ),
      received: (e, index) => {
        if (!this.actors.has(e.actorId)) return unobserved()
        const rows = journal
          .deliveredBy(deliveryStart, index)
          .filter(d => d.source === e.source && d.actorId === e.actorId && d.asOfWorldSeq <= through(index))
        if (!rows.length) return unobserved()
        const gap = rows.find(row => row.evidence.availability !== 'captured')
        if (gap) return gap.evidence
        return captured(
          rows.map((row: RunDelivery) => (row.evidence.availability === 'captured' ? row.evidence.value : null)),
        )
      },
    }
  }
  close() {
    this.#store.close()
  }
}
