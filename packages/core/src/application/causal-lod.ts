import { currentLocation, currentSceneDecisionStates, readRuntimeManifest } from '@perspectra/core/kernel'
import { usesCoreMovement } from '../kernel/rulebook-registry.ts'
import { branchScope } from '../store/world-store.ts'
import { canDeferAction } from './action-footprint.ts'
import { activityProgress } from './activity-progress.ts'
import { settleHabits } from './habit-execution.ts'
import { orderProjection, pendingProjection } from './logical-order.ts'
import { executableHabits } from './mind-policy.ts'
import { periodicWindow } from './periodic-window.ts'
import { commitHabitInOrder, hasDueEffects, settleDueEffects } from './world-round-execution.ts'

type Input = Parameters<typeof settleHabits>[0] & {
  readonly observed?: ReadonlySet<string>
  readonly enabled?: boolean
}

function spatialIndex({ store, address }: Input) {
  const record = readRuntimeManifest(store, address)
  if (!record) throw new Error('projection requires an active manifest')
  const events = store.readEventPrefix(address)
  const present = new Map<string, Set<string>>()
  for (const { characterId } of record.manifest.characters) {
    const location = currentLocation(events, characterId)
    if (!location) continue
    let actors = present.get(location)
    if (!actors) present.set(location, (actors = new Set()))
    actors.add(characterId)
  }
  return { manifest: record.manifest, events, present }
}

// This computes possible times and routes only. Eligibility, offers, receipts,
// cooldowns and all writes still belong to settleHabits and the rulebook.
function closedInterval(input: Input, start: number, end: number) {
  if (
    !input.enabled ||
    !input.footprint ||
    input.executionResult ||
    input.externalOperation ||
    hasDueEffects(input, end)
  )
    return
  const { manifest, events, present } = spatialIndex(input)
  const { rulebookId, version } = manifest.rulebook
  if (!usesCoreMovement(input.rulebooks.resolve(rulebookId, version, 'projection', input.address))) return
  const observed = new Set(input.observed)
  for (const binding of manifest.playerBindings) observed.add(binding.characterId)
  for (const scene of currentSceneDecisionStates(events)) {
    if (scene.lifecycle === 'closed') continue
    if (scene.locationId) observed.add(scene.locationId)
    for (const id of scene.participantIds) observed.add(id)
  }
  for (const [location, ids] of present) if ([...ids].some(id => observed.has(id))) observed.add(location)

  const activityActive = [...activityProgress(events).values()].some(state => state.game.active)
  if (activityActive) return
  const habits = executableHabits(input, events)
  const byActor = Map.groupBy(habits, row => row.actorId)
  const incoming = new Map<string, string>()
  let next = end
  for (const habit of habits) {
    const { actorId, trigger, progress } = habit
    if (habit.suspension) return
    const location = currentLocation(events, actorId)
    const footprint = input.footprint(habit, location)
    if (!location || !footprint || !canDeferAction(footprint, { actorId, observed, activityActive })) return
    const plan = input.evaluateHabit({
      habit,
      habits: byActor.get(actorId)!.slice(),
      now: start,
      location,
      periodicWindow,
      knownStatus: () => input.knownStatus?.(events, actorId) ?? [],
    })
    const window = periodicWindow(trigger, start)
    if (
      !window ||
      !plan?.periodicMove ||
      plan.requiresSubjectiveDecision ||
      plan.interaction ||
      plan.delay !== 0 ||
      plan.maxPerCycle !== 1 ||
      plan.period !== window.period ||
      !plan.destination ||
      !footprint.physicalEffects
    )
      return
    const destination = plan.destination
    for (const place of [location, destination]) {
      if (
        !footprint.publicPresence.includes(place) ||
        [...(present.get(place) ?? [])].some(id => id !== actorId) ||
        (incoming.has(place) && incoming.get(place) !== actorId)
      )
        return
    }
    const at = window.open && progress?.cycle !== window.cycle ? start : window.nextOpening
    if (at <= end) {
      incoming.set(destination, actorId)
      next = Math.min(next, at)
    }
  }
  return { next, incoming }
}

/** Explicit Core driver. A horizon is speculative until a boundary; never
 * backdate an action into a committed prefix. Keep all actors in one order. */
export function createCausalLod(input: Input) {
  const { store, address } = input
  const scope = store[branchScope](address)
  const current = store.runtimeGuard(address, input.signal)
  let horizon = store.logicalTime(address)
  let through = horizon - 1
  let incoming = new Map<string, string>()
  const stats = { steps: 0, commits: 0, habitCommits: 0 }

  function checkMount() {
    if (!current() || store[branchScope](address) !== scope) throw new Error('branch runtime expired')
  }

  async function flush() {
    checkMount()
    const before = store.head(address).tick
    // A withdrawal at the committed prefix invalidates speculative moves
    // before we even compute the next opening.
    await settleDueEffects(input)
    const now = store.logicalTime(address)
    through = Math.max(through, now - 1)
    horizon = Math.max(now, horizon)
    while (through < horizon) {
      const start = through + 1
      const time = closedInterval(input, start, horizon)?.next ?? start
      await settleDueEffects(input, time)
      stats.habitCommits += await settleHabits(input, commitHabitInOrder)
      stats.steps++
      through = time
    }
    // A callback can enqueue more due work while its own batch commits.
    while (hasDueEffects(input)) await settleDueEffects(input)
    stats.commits += store.head(address).tick - before
    incoming.clear()
    pendingProjection.delete(scope)
  }

  const owner = { current, flush }
  function advance(target: number, observe: boolean, place?: string) {
    return orderProjection(input, owner, async () => {
      checkMount()
      if (!Number.isSafeInteger(target) || target < horizon || target < store.logicalTime(address))
        throw new RangeError('logical time must be monotonic')
      horizon = target
      pendingProjection.set(scope, owner)
      if (!observe && through < horizon) {
        const interval = closedInterval(input, through + 1, horizon)
        if (interval) {
          incoming = interval.incoming
          return
        }
      }
      await flush()
      if (place !== undefined) return [...(spatialIndex(input).present.get(place) ?? [])].sort()
    })
  }

  return {
    get stats() {
      return { ...stats }
    },
    // This is a conservative list of possible arrivals, never proof of absence.
    potentialArrivals(place: string) {
      checkMount()
      const id = incoming.get(place)
      return id ? [id] : []
    },
    async advanceTo(target: number) {
      await advance(target, false)
    },
    async materializeAt(target: number) {
      await advance(target, true)
    },
    async occupantsAt(place: string, target: number) {
      const ids = await advance(target, true, place)
      return ids!
    },
    async absentAt(place: string, target: number, actorId?: string) {
      const ids = await advance(target, true, place)
      return actorId === undefined ? ids!.length === 0 : !ids!.includes(actorId)
    },
  }
}
