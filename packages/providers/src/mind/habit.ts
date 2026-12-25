import {
  hashWorldJson,
  isJsonObject,
  type WorldJsonObject,
  type CharacterId,
  type KnownStatusEntry,
} from '@perspectra/sdk/contracts'

type Condition = { actorId: CharacterId; trigger: WorldJsonObject }
type Habit = Condition & { actionTemplate: WorldJsonObject }
type Context = {
  periodicWindow: (trigger: WorldJsonObject, now: number) => { period: number; open: boolean } | undefined
  now: number
  location: string | undefined
  knownStatus: () => readonly KnownStatusEntry[]
}
type Input = Context & { habit: Habit; habits: readonly Habit[] }

const only = (row: object, ...keys: string[]) => Object.keys(row).every(key => keys.includes(key))
const natural = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim()

// Windows use logical checkpoint units, independent of storage tick and wall time.
export function evaluateTrigger(
  { actorId, trigger }: Condition,
  { now, periodicWindow, location, knownStatus: known }: Context,
) {
  const window = periodicWindow(trigger, now)
  const { maxPerCycle = 1, locationId, knownStatus } = trigger
  if (
    !Object.keys(trigger).length ||
    !only(trigger, 'period', 'maxPerCycle', 'from', 'until', 'locationId', 'knownStatus') ||
    !window ||
    !natural(maxPerCycle) ||
    !maxPerCycle ||
    (locationId !== undefined && !text(locationId)) ||
    (knownStatus !== undefined &&
      (!isJsonObject(knownStatus) ||
        !only(knownStatus, 'key', 'value') ||
        !text(knownStatus.key) ||
        knownStatus.value === undefined))
  )
    return
  return {
    period: window.period,
    maxPerCycle,
    timeOnly: !locationId && !knownStatus,
    applicable:
      window.open &&
      (locationId === undefined || locationId === location) &&
      (!knownStatus ||
        known().some(
          row =>
            row.holderId === actorId &&
            row.key === knownStatus.key &&
            hashWorldJson('status', row.value) === hashWorldJson('status', knownStatus.value!),
        )),
  }
}

function interaction(template: WorldJsonObject) {
  if (
    template.kind !== 'interact' ||
    !only(template, 'kind', 'bindingId', 'definitionId', 'version', 'entityId', 'delay')
  )
    return {}
  const { bindingId, definitionId, version, entityId } = template
  if (!text(bindingId) || !text(definitionId) || !natural(version) || !text(entityId)) return {}
  return { interaction: { bindingId, definitionId, version, entityId } }
}

function expand(template: WorldJsonObject) {
  if (template.kind === 'move' && only(template, 'kind', 'locationId', 'delay') && text(template.locationId))
    return { destination: template.locationId }
  if (
    template.kind === 'avoid_place_fallback' &&
    only(template, 'kind', 'avoidLocationId', 'fallbackLocationId', 'interaction', 'delay') &&
    text(template.avoidLocationId) &&
    text(template.fallbackLocationId) &&
    template.avoidLocationId !== template.fallbackLocationId
  ) {
    return {
      destination: template.fallbackLocationId,
      ...(isJsonObject(template.interaction) && template.interaction.delay === undefined
        ? interaction(template.interaction)
        : {}),
    }
  }
  return interaction(template)
}

/** Opt-in declaration for the built-in move only. Core must still exclude
 * witnesses, competing routes, active scenes and custom rulebooks. */
export function moveFootprint({ actorId, actionTemplate }: Habit, origin: string | undefined) {
  if (!origin || actionTemplate.kind !== 'move' || !text(actionTemplate.locationId)) return
  const route = [origin, actionTemplate.locationId]
  return {
    reads: [actorId],
    writes: [actorId],
    publicPresence: route,
    observableFeeds: route,
    emitsCrossActorSignal: false,
    physicalEffects: true,
    requiresSubjectiveDecision: false,
    unknownDerivedEffects: false,
  }
}

export function evaluateHabit(input: Input) {
  const { habit, habits, location } = input
  const { actionTemplate } = habit
  const { delay = 0 } = actionTemplate
  if (!natural(delay)) return
  const window = evaluateTrigger(habit, input)
  if (!window) return
  const matches = (other: Habit) => other.actorId === habit.actorId && evaluateTrigger(other, input)?.applicable
  const applicable =
    window.applicable &&
    (actionTemplate.kind !== 'avoid_place_fallback' ||
      location === actionTemplate.avoidLocationId ||
      habits.some(
        other =>
          other.actionTemplate.kind === 'move' &&
          other.actionTemplate.locationId === actionTemplate.avoidLocationId &&
          matches(other),
      )) &&
    (actionTemplate.kind !== 'move' ||
      !habits.some(
        other =>
          other.actionTemplate.kind === 'avoid_place_fallback' &&
          other.actionTemplate.avoidLocationId === actionTemplate.locationId &&
          matches(other),
      ))

  // This proof applies only to a move whose trigger depends on time alone.
  const periodicMove =
    actionTemplate.kind === 'move' &&
    window.timeOnly &&
    !habits.some(other => other.actionTemplate.kind === 'avoid_place_fallback')
  return {
    period: window.period,
    maxPerCycle: window.maxPerCycle,
    delay,
    applicable,
    periodicMove,
    ...expand(actionTemplate),
  }
}
