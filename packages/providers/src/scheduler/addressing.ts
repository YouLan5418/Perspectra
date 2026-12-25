import type { SchedulerRound, WorldCast } from '@perspectra/sdk'
import { publicationSegments, type CharacterId, type WorldJsonObject } from '@perspectra/sdk/contracts'

// A sentence can open with several names. Stop at the first non-name so a mention inside
// the question ("长离，你觉得千咲的方案怎么样？") cannot steal the turn.
function calls(text: string, id: CharacterId, names: ReadonlyMap<string, string | null>): boolean {
  for (const sentence of text.split(/[。！？!?；;\n]/u)) {
    for (const part of sentence.split(/[，,、：:]/u)) {
      const word = part.trim().replace(/^@/u, '')
      const name = names.has(word) ? word : word.replace(/(?:同学|老师|小姐|先生|学姐|学长)$/u, '')
      const target = names.get(name)
      if (!target) break
      if (target === id) return true
    }
  }
  return false
}

function priority(
  content: WorldJsonObject,
  id: CharacterId,
  playerId: string,
  names: ReadonlyMap<string, string | null>,
): number {
  const speech = content.speech as WorldJsonObject | undefined
  if (!speech || speech.medium !== undefined || content.actorId === id) return 0
  if (speech.scope === 'direct' || speech.scope === 'private')
    return Array.isArray(speech.addresseeIds) && speech.addresseeIds.includes(id) ? 3 : 0
  if (speech.scope !== 'scene_public') return 0
  const player = content.actorId === playerId
  // Public point-and-speak UIs can use this exact player aside without changing the audience.
  if (player && typeof speech.narration === 'string') {
    const to = /^对(.+)说。$/u.exec(speech.narration)?.[1]
    if (to && names.has(to)) return names.get(to) === id ? 3 : 0
  }
  const called = publicationSegments(speech).some(s => s.type === 'speech' && calls(s.text, id, names))
  return called ? (player ? 2 : 1) : 0
}

// The caller must already hold this observer's grant. A single listener can
// still be addressed even when the scheduler has no competing roles to rank.
export function addressPriority(cast: Pick<WorldCast, 'characterNames' | 'playerId'>) {
  const names = new Map<string, string | null>()
  for (const [id, name] of cast.characterNames) {
    if (name) names.set(name, names.has(name) ? null : id)
  }
  return (content: WorldJsonObject, id: CharacterId) => priority(content, id, cast.playerId, names)
}

// Rank only competing local reactions. Never read a global transcript or use the name of
// a third party to add a listener. Cache scores by observation, not by role, for this scene.
export function sceneAddressing(round: SchedulerRound, cast?: WorldCast) {
  const rank = cast && addressPriority(cast)
  const scores = new Map<number, number>()
  return (ids: readonly CharacterId[], pending: (id: CharacterId) => readonly number[]) => {
    const ranks = new Map<CharacterId, number>()
    if (!rank || ids.length < 2) return ranks
    const needed = new Map<number, CharacterId>()
    for (const id of ids) {
      for (const seq of pending(id)) {
        const score = scores.get(seq)
        if (score === undefined) needed.set(seq, id)
        else if (score) ranks.set(id, Math.max(ranks.get(id) ?? 0, score))
      }
    }
    if (!needed.size) return ranks
    const from = Math.min(...needed.keys()) - 1
    const to = Math.max(...needed.keys())
    for (const event of round.world.readEvents(from, to, ['observation.upsert'])) {
      const seq = event.seq as number
      const id = needed.get(seq)
      if (!id) continue
      const value = (event.data as WorldJsonObject).value as WorldJsonObject
      if (value.observerId !== id) continue
      const score = rank(value.content as WorldJsonObject, id)
      scores.set(seq, score)
      if (score) ranks.set(id, Math.max(ranks.get(id) ?? 0, score))
    }
    return ranks
  }
}
