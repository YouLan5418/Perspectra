import { deterministicId, isJsonObject, type WorldEventDraft, type WorldJsonValue } from '@perspectra/sdk/contracts'

/** Genesis is the authority for these private defaults. No invented observation or model-supplied policy. */
export function initialAttentionEvents(manifest: WorldJsonValue): WorldEventDraft[] {
  if (!isJsonObject(manifest) || !isJsonObject(manifest.contentPack) || !Array.isArray(manifest.contentPack.memory))
    return []
  const result: WorldEventDraft[] = []
  const seen = new Set<string>()
  for (const row of manifest.contentPack.memory) {
    if (!isJsonObject(row) || row.initialAttention === undefined) continue
    const actorId = row.characterId
    if (
      typeof actorId !== 'string' ||
      !Array.isArray(row.initialAttention) ||
      !Array.isArray(manifest.characters) ||
      !manifest.characters.some(c => c.characterId === actorId) ||
      !Array.isArray(manifest.playerBindings) ||
      manifest.playerBindings.some(b => b.characterId === actorId)
    )
      throw new TypeError('initial attention requires a declared NPC')
    for (const summary of row.initialAttention) {
      if (
        typeof summary !== 'string' ||
        !summary ||
        summary.trim() !== summary ||
        !summary.isWellFormed() ||
        [...summary].length > 240
      )
        throw new TypeError('invalid initial attention')
      const sentinelId = deterministicId('initial-attention', { actorId, summary })
      if (seen.has(sentinelId)) throw new TypeError('duplicate initial attention')
      seen.add(sentinelId)
      result.push({
        eventType: 'character.mind-policy',
        eventVersion: 1,
        data: {
          op: 'upsert_sentinel',
          actorId,
          sentinelId,
          version: 1,
          summary,
          queryText: summary,
          keywords: [],
          sourceRefs: [],
        },
      })
    }
  }
  return result
}
