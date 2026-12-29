import { isActivityControl } from '../gameplay/activity-bindings.ts'
import type { CharacterTurnRequest } from '@perspectra/core'
import type { RequestInspector } from '@perspectra/providers/chat'
import { activityOperationId, isJsonObject, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type { OperationRegistry } from '../gameplay/operation-registry.ts'
import type { RuntimeCapability } from './creator-capabilities.ts'

type Ref = { id: string; version: number }
type ScopedRef = Ref & { activity?: string }
export type CandidateSnapshot = {
  generation: number
  source: 'player' | 'decision'
  decisionId?: string
  asOfWorldSeq: number | null
  operations: Ref[]
}

function stableId(id: string, activity?: string) {
  return activity && id.startsWith('activity:') && !id.startsWith('activity:' + activity + ':')
    ? 'activity:' + activity + ':' + id.slice('activity:'.length)
    : id
}

// Read only the precomputed projection, never the policy or the provider.
function references(rows: readonly unknown[], activity?: string) {
  const refs: ScopedRef[] = []
  for (const row of rows) {
    if (!isJsonObject(row)) continue
    const ref = row.definitionRef
    if (!isJsonObject(ref) || typeof ref.id !== 'string' || typeof ref.version !== 'number') continue
    refs.push({
      id: ref.id,
      version: ref.version,
      ...(activity && isActivityControl(ref.id, row.bindingId) ? { activity } : {}),
    })
  }
  return refs
}
function interactionRows(groups: readonly unknown[], activity?: string) {
  return groups.flatMap(g =>
    isJsonObject(g) && g.actionType === 'interact' && Array.isArray(g.interactions)
      ? references(g.interactions, activity)
      : [],
  )
}
export function playerOperations(actions: readonly unknown[], views: readonly WorldJsonObject[]) {
  const active = views.find(v => isJsonObject(v.game) && v.game.active === true && !v.waitingForChild)
  const refs = interactionRows(actions, typeof active?.activityKey === 'string' ? active.activityKey : undefined)
  for (const v of views) {
    const key = v.activityKey
    if (typeof key !== 'string' || v.waitingForChild === true) continue
    if (isJsonObject(v.game) && v.game.active === true) {
      if (Array.isArray(v.options)) refs.push(...references(v.options, key))
    } else if (!active && v.manualStart !== false && v.suspended !== true && Array.isArray(v.quickOperations)) {
      for (const op of v.quickOperations)
        if (isJsonObject(op) && typeof op.id === 'string')
          refs.push({ id: activityOperationId(op.id), version: 1, activity: key })
    }
  }
  return refs
}

function unique(entries: ScopedRef[]) {
  const refs = new Map<string, Ref>()
  for (const { id, version, activity } of entries) {
    const canonical = stableId(id, activity)
    refs.set(JSON.stringify([canonical, version]), { id: canonical, version })
  }
  return [...refs.values()]
}
export function decisionCandidates(request: CharacterTurnRequest, generation: number): CandidateSnapshot {
  const { cognition, affordances, activity } = request.context
  const key = isJsonObject(activity) ? activity.activityKey : undefined
  return {
    generation,
    source: 'decision',
    ...(request.decisionId === undefined ? {} : { decisionId: request.decisionId }),
    asOfWorldSeq: isJsonObject(cognition) && typeof cognition.asOfWorldSeq === 'number' ? cognition.asOfWorldSeq : null,
    operations: unique(
      interactionRows(Array.isArray(affordances) ? affordances : [], typeof key === 'string' ? key : undefined),
    ),
  }
}

/** Only the selected actor's diagnostic view. The static grant never asserts that a target exists,
 * that a policy will accept it, or that the actor knows every operation in this catalog. */
export function inspectOperations(
  registry: OperationRegistry,
  mounted: readonly RuntimeCapability[],
  actor: string,
  inspector: RequestInspector,
  last: CandidateSnapshot | undefined,
  player?: { actions: readonly unknown[]; views: readonly WorldJsonObject[]; asOfWorldSeq: number | null },
) {
  const listed = new Set(mounted.filter(row => row.kind === 'operation').map(row => stableId(row.key, row.activity)))
  const { generation, sealed } = registry
  const registered = registry
    .list()
    .filter(op => listed.has(op.id))
    .map(({ id, version, availability, route }) => ({
      id,
      version,
      route,
      scope: availability.scope,
      access: availability.access,
      granted: registry.granted(actor, id),
    }))
  const candidate: CandidateSnapshot | undefined = player
    ? {
        source: 'player',
        generation,
        asOfWorldSeq: player.asOfWorldSeq,
        operations: unique(playerOperations(player.actions, player.views)),
      }
    : last
  const candidates =
    candidate?.generation === generation
      ? {
          ...candidate,
          operations: candidate.operations.filter(r => listed.has(r.id) && registry.describe(r.id, r.version)),
        }
      : null
  const confirmed = candidates?.source === 'decision' ? inspector.confirmedTools(actor) : null
  const confirmedTools =
    confirmed &&
    candidates &&
    confirmed.decisionId === candidates.decisionId &&
    (confirmed.asOfWorldSeq ?? null) === candidates.asOfWorldSeq
      ? confirmed
      : null
  return { generation, sealed, registered, candidates, confirmedTools }
}
