/** Trusted declarations only. The actor's own position is the only private physical write. */
export interface ActionFootprint {
  readonly reads: readonly string[]
  readonly writes: readonly string[]
  readonly emitsCrossActorSignal: boolean
  readonly publicPresence: readonly string[]
  readonly observableFeeds: readonly string[]
  readonly physicalEffects: boolean
  readonly requiresSubjectiveDecision: boolean
  readonly unknownDerivedEffects: boolean
}

interface DeferralContext {
  readonly actorId: string
  readonly observed: ReadonlySet<string>
  readonly activityActive: boolean
}

export function canDeferAction(action: ActionFootprint | undefined, context: DeferralContext) {
  if (
    !action ||
    action.unknownDerivedEffects !== false ||
    action.emitsCrossActorSignal !== false ||
    action.requiresSubjectiveDecision !== false ||
    typeof action.physicalEffects !== 'boolean' ||
    context.activityActive !== false
  )
    return false
  const { actorId, observed } = context
  const { reads, writes, publicPresence, observableFeeds } = action
  if (
    ![reads, writes, publicPresence, observableFeeds].every(
      ids => Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.trim()),
    )
  )
    return false
  if (action.physicalEffects && (!publicPresence.length || !writes.includes(actorId))) return false
  return (
    !observed.has(actorId) &&
    reads.every(id => id === actorId || publicPresence.includes(id)) &&
    writes.every(id => id === actorId) &&
    [...reads, ...publicPresence, ...observableFeeds].every(id => !observed.has(id))
  )
}
