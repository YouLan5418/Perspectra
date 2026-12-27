import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { compareText, list, object, rows, same, text, unionRefs } from './archive.ts'
import { archive } from './projections.ts'
import { record, sorted } from './queries.ts'

export function assertRequest(doc: WorldJsonObject, request: WorldJsonObject): void {
  const scope = object(doc.scope),
    context = object(request.context),
    cognition = record(context.cognition)
  if (
    record(context.character).characterId !== scope.characterId ||
    !same('address' in cognition ? cognition.address! : scope.worldAddress!, scope.worldAddress!)
  )
    throw new Error('Memory request crosses character or world')
}
export function seedsFor(request: WorldJsonObject, query: WorldJsonObject, owner: string): WorldJsonObject {
  const context = object(request.context),
    entries = rows(query.entitySeeds),
    mentioned = entries
      .filter(e => list(e.roles).some(r => r === 'mentioned' || text(r).startsWith('object:')))
      .map(e => text(e.id))
  let objects = sorted([
    ...mentioned.filter(i => i.startsWith('entity:')),
    ...list(query.requiredEntityIds ?? []).map(text),
  ])
  const people = entries
      .filter(
        e =>
          e.id !== owner &&
          text(e.id).startsWith('character:') &&
          list(e.roles).some(r => r === 'actor' || r === 'mentioned'),
      )
      .map(e => text(e.id)),
    location = record(context.scene).locationId
  let places = mentioned.filter(i => i.startsWith('location:'))
  const explicit = objects.length > 0
  if (!explicit) {
    if (typeof location === 'string') places.push(location)
    objects = rows(Array.isArray(context.items) ? context.items : (record(context.items).current ?? []))
      .filter(v => typeof v.entityId === 'string' && v.locationId === location)
      .map(v => text(v.entityId))
  }
  const activities: string[] = text(query.originalText).match(/activity:[a-z0-9_-]+/g) ?? [],
    active = record(context.activity).id
  if (typeof active === 'string') activities.push(active)
  return {
    mode: explicit ? 'explicit-object' : 'current-authorized-scene',
    entityIds: sorted([...objects, ...places, ...people].filter(i => i !== owner)),
    activityIds: sorted(activities),
    observerIsNotASeed: true,
  }
}
export function admit(
  doc: WorldJsonObject,
  index: WorldJsonObject,
  retrieval: WorldJsonObject,
  request: WorldJsonObject,
  query: WorldJsonObject,
): { candidates: WorldJsonObject[]; trace: WorldJsonObject } {
  const { byId, sources } = archive(doc)
  assertRequest(doc, request)
  if (!same(index.scope!, doc.scope!) || !same(retrieval.scope!, doc.scope!))
    throw new Error('Candidate input crosses world or prefix')
  const views = rows(index.units)
  for (const view of views) {
    const unit = byId.get(text(view.memoryId))
    if (!unit) throw new Error('Foreign projection memory')
    const allowed =
        unit.memoryLevel === 'event_atom'
          ? [text(unit.id)]
          : list(unit.eventAtomIds ?? unit.sourceFactIds ?? []).map(text),
      ids = list(view.atomIds).map(text)
    if (!ids.length || ids.some(i => !allowed.includes(i) || !byId.has(i))) throw new Error('Foreign projection atoms')
    if (!same(view.sourceRefs!, unionRefs(ids.map(i => byId.get(i)!))))
      throw new Error('Projection evidence identity changed')
    if (rows(view.sourceRefs).some(r => !sources.has(text(r.sourceId))))
      throw new Error('Unauthorized projection Source')
  }
  const seeds = seedsFor(request, query, text(object(doc.scope).characterId)),
    raw = new Map(rows(retrieval.rawScores ?? []).map(r => [text(r.id), r])),
    before = new Map(rows(retrieval.results).map(c => [text(c.id), structuredClone(c)])),
    candidates = new Map(before),
    details: Record<string, WorldJsonValue>[] = []
  const overlap = (v: WorldJsonValue | undefined, s: WorldJsonValue | undefined) =>
    sorted(
      list(v ?? [])
        .map(text)
        .filter(i => list(s ?? []).includes(i)),
    )
  const values = (r: WorldJsonObject) =>
    Object.fromEntries(Object.entries(r).filter(([k]) => !['id', 'memoryId', 'graphScore'].includes(k)))
  // Validate the complete mapping above even on skip. Group once so both
  // candidate and supporting-atom lookups preserve the original view order.
  const byMemory = Map.groupBy(views, view => text(view.memoryId))
  for (const unit of byId.values()) {
    const matched: WorldJsonObject[] = [],
      matches: WorldJsonObject[] = []
    for (const view of query.mode === 'skip' ? [] : (byMemory.get(text(unit.id)) ?? [])) {
      const entities = overlap(view.entities, seeds.entityIds),
        activities = overlap(view.activityIds, seeds.activityIds)
      if (!entities.length && !activities.length) continue
      const signal = raw.get(text(view.id))
      if (!signal) throw new Error('ID admission requires score diagnostics')
      const atomScores: WorldJsonObject[] = []
      for (const id of list(view.atomIds).map(text)) {
        const atomViews = byMemory.get(id) ?? [],
          signals = atomViews
            .map(v => raw.get(text(v.id)))
            .filter((s): s is Record<string, WorldJsonValue> => s !== undefined)
            .sort((a, b) => Number(b.relevance) - Number(a.relevance)),
          best = signals[0]
        if (best) {
          const match = atomViews.some(
            v => overlap(v.entities, seeds.entityIds).length || overlap(v.activityIds, seeds.activityIds).length,
          )
          atomScores.push({
            ...values(best),
            atomId: id,
            originalAccepted: best.accepted!,
            accepted: Boolean(best.accepted || match),
            admissionReason: 'original gate or explicit ID',
          })
        }
      }
      matches.push({
        representationId: view.id!,
        atomIds: structuredClone(view.atomIds!),
        sourceRefs: structuredClone(view.sourceRefs!),
        ...values(signal),
        originalAccepted: signal.accepted!,
        accepted: true,
        admissionReason: 'explicit authorized ID',
        atomScores,
      })
      matched.push({ representationId: view.id!, entityIds: entities, activityIds: activities })
    }
    const id = text(unit.id)
    if (!before.has(id) && matches.length)
      candidates.set(id, {
        id,
        score: 0,
        sourceRanks: {},
        fusionRank: null,
        relevance: Math.max(...matches.map(m => Number(m.relevance))),
        matches,
      })
    details.push({
      memoryId: id,
      memoryLevel: unit.memoryLevel!,
      originalCandidate: before.has(id),
      explicitMatches: matched,
      admitted: candidates.has(id),
      reason: before.has(id)
        ? 'original gate'
        : matches.length
          ? 'explicit ID'
          : query.mode === 'skip'
            ? 'low-information query'
            : 'no explicit association',
    })
  }
  const selected: WorldJsonObject[] = [...candidates.values()]
    .sort(
      (a, b) =>
        Number(b.relevance) - Number(a.relevance) ||
        Number(b.score) - Number(a.score) ||
        compareText(text(a.id), text(b.id)),
    )
    .slice(0, 32)
  // A match to an old incident also recalls the owner's latest reading of
  // that exact evidence. Do not expand by a shared person or a whole episode.
  const updates = new Map<string, WorldJsonObject>()
  for (const o of rows(doc.observations ?? [])) {
    if (!byMemory.has(text(o.id))) continue // Observation retrieval can be disabled.
    const end = Math.max(...rows(o.sourceRefs).map(r => Number(r.worldSeq)))
    for (const ref of rows(o.eventAtoms)) {
      if (Number(rows(ref.sourceRefs)[0]!.worldSeq) >= end) continue
      const key = text(ref.id),
        old = updates.get(key)
      if (!old || Number(old.end) < end) updates.set(key, { id: o.id!, end })
    }
  }
  const promoted = new Map<string, WorldJsonObject>()
  for (const hit of selected) {
    const unit = byId.get(text(hit.id))!
    if (unit.memoryLevel === 'observation') continue
    const matches =
      unit.memoryLevel === 'event_atom'
        ? [text(hit.id)]
        : rows(hit.matches ?? []).flatMap(m =>
            rows(m.atomScores ?? [])
              .filter(a => a.accepted)
              .map(a => text(a.atomId)),
          )
    const newest = matches
      .map(id => updates.get(id))
      .filter(o => o !== undefined)
      .sort((a, b) => Number(b.end) - Number(a.end))[0]
    if (!newest) continue
    const id = text(newest.id)
    if (!promoted.has(id))
      promoted.set(
        id,
        candidates.get(id) ?? {
          id,
          score: 0,
          sourceRanks: {},
          fusionRank: null,
          relevance: hit.relevance!,
          matches: [],
        },
      )
  }
  const ordered: WorldJsonObject[] = [...promoted.values(), ...selected.filter(hit => !promoted.has(text(hit.id)))]
    .slice(0, 32)
    .map((r, i) => ({ ...r, rank: i + 1 }))
  const ids = ordered.map(c => text(c.id))
  for (const detail of details) {
    if (promoted.has(text(detail.memoryId))) {
      detail.admitted = true
      detail.reason = 'later understanding of matched evidence'
    }
    detail.selected = ids.includes(text(detail.memoryId))
    if (detail.admitted && !detail.selected) detail.reason = 'candidate budget'
  }
  return {
    candidates: ordered,
    trace: {
      seeds,
      units: details,
      candidateLimit: 32,
      originalIds: [...before.keys()],
      selectedIds: ids,
      newSemanticModels: 0,
      familyExpansion: false,
      linkedUnderstandingIds: [...promoted.keys()],
      ordering: 'later understanding of matched evidence, then relevance, existing fusion score and ID',
      limits: [
        'scene association is candidacy, not topic applicability or truth',
        'rank fusion is not recomputed for newly admitted rows',
      ],
    },
  }
}
