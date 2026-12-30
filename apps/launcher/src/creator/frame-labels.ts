import type { RunEntry, RunEvent, RunResolution, RunCandidate } from '@perspectra/sdk/debug'
import { configObject } from '@perspectra/world-pack/editor-config'
import type { TestBook } from './scenario-model.ts'
type Catalog = TestBook['candidates']

export function decisionCandidateLabel({ selector, label }: Pick<RunCandidate, 'selector' | 'label'>) {
  const kind = 'move' in selector ? '移动' : 'activity' in selector || selector.select.activity ? '活动' : '世界'
  return kind + ' · ' + label
}

/** Show an ID only when a name on its own would be ambiguous. */
export function distinctName(rows: readonly { id: string; name: string }[], id: string) {
  const person = rows.find(row => row.id === id)
  if (!person) return
  return rows.some(row => row.id !== id && row.name === person.name) ? person.name + ' · ' + id : person.name
}

/** An observation can belong to someone other than the actor of the triggering operation. */
export function observedBy(c: Pick<Catalog, 'characters'>, event: RunEvent) {
  if (event.eventType !== 'observation.upsert' || event.detail.availability !== 'captured') return
  const { observerId } = configObject(configObject(event.detail.value).value)
  if (typeof observerId !== 'string') return
  return distinctName(c.characters, observerId)
}

/** Tree submissions name a target in reason. A skipped guard reports a message instead. */
export function treeTargetLabel(c: Catalog, visit: Extract<RunEntry, { kind: 'tree' }>) {
  if (visit.outcome !== 'accepted' && visit.outcome !== 'rejected') return
  const place = c.locations.find(site => site.id === visit.reason)
  const operation = c.interactionParameters?.find(row => row.id === visit.reason)
  if (place && operation) return
  if (place) return '移动到' + place.name
  if (operation && operation.label !== visit.reason) return operation.label
}

/** An activity operation may be reused under the same key in a different activity.
 * Only the matching action in this commit can identify the owning activity. */
export function activityVerdictLabel(c: Catalog, row: RunResolution, events: RunEvent[]) {
  if (!row.operation.startsWith('activity:')) return
  const resolved = events.find(
    e =>
      e.seq === row.eventSeq &&
      e.eventType === 'action.resolved' &&
      e.operation === row.operation &&
      e.actorId === row.actorId,
  )
  if (resolved?.detail.availability !== 'captured') return
  const { actionId } = configObject(resolved.detail.value)
  if (typeof actionId !== 'string' || !actionId) return
  const local = row.operation.slice('activity:'.length)
  const linked = events.flatMap(event => {
    if (event.eventType !== 'activity.updated' || event.detail.availability !== 'captured') return []
    const value = configObject(event.detail.value)
    return value.actionId === actionId &&
      value.actorId === row.actorId &&
      value.operation === local &&
      typeof value.activityKey === 'string'
      ? [value.activityKey]
      : []
  })
  if (linked.length !== 1) return
  const activity = c.activities.find(row => row.key === linked[0])
  if (!activity) return
  const label = activity.parameters.find(row => row.id === local)?.label
  return label && label !== local && label !== row.operation ? activity.title + ' / ' + label : activity.title
}
