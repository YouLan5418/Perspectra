import {
  hashWorldJson,
  isJsonObject,
  type WorldJsonObject,
  type CharacterId,
  type KnownStatusEntry,
} from '@perspectra/sdk/contracts'

type Habit = { actorId: CharacterId; trigger: WorldJsonObject; actionTemplate: WorldJsonObject }
type Input = {
  habit: Habit
  habits: readonly Habit[]
  periodicWindow: (trigger: WorldJsonObject, now: number) => { period: number; open: boolean } | undefined
  now: number
  location: string | undefined
  knownStatus: () => readonly KnownStatusEntry[]
}

const only = (row: object, ...keys: string[]) => Object.keys(row).every(key => keys.includes(key))
const natural = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim()

// Windows use logical checkpoint units, independent of storage tick and wall time.
function windowFor({ trigger }: Habit, { now, periodicWindow }: Input) {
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
    open: window.open,
    locationId,
    knownStatus,
  }
}

function triggered(input: Input, habit: Habit, window: NonNullable<ReturnType<typeof windowFor>>) {
  const { actorId } = habit
  const { open, locationId, knownStatus } = window
  if (!open || (locationId !== undefined && locationId !== input.location)) return false
  return (
    !knownStatus ||
    input
      .knownStatus()
      .some(
        row =>
          row.holderId === actorId &&
          row.key === knownStatus.key &&
          hashWorldJson('status', row.value) === hashWorldJson('status', knownStatus.value!),
      )
  )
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
  const window = windowFor(habit, input)
  if (!window) return
  const { delay = 0 } = actionTemplate
  if (!natural(delay)) return
  const matches = (other: Habit) => {
    const w = windowFor(other, input)
    return w && triggered(input, other, w)
  }
  const applicable =
    triggered(input, habit, window) &&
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
    !window.locationId &&
    !window.knownStatus &&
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
