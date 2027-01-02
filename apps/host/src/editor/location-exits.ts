import type { WorldRecord } from '@perspectra/world-pack/editor-fields'

export function previewExits(records: WorldRecord[], body: Record<string, unknown>) {
  const locations = records.filter(r => r.kind === 'location')
  const describe = (r: WorldRecord) => ({
    id: r.id,
    name: r.name,
    exits: Array.isArray(r.values.exits) ? r.values.exits : null,
  })
  if (body.id === undefined && body.exits === undefined) return { locations: locations.map(describe) }
  const current = locations.find(r => r.id === body.id)
  if (!current) throw new TypeError('请选择已有地点')
  const candidates = locations.filter(r => r !== current)
  const exits = body.exits === undefined ? describe(current).exits : body.exits
  if (
    exits !== null &&
    (!Array.isArray(exits) ||
      new Set(exits).size !== exits.length ||
      exits.some(id => !candidates.some(r => r.id === id)))
  )
    throw new TypeError('出口须为不重复的其他地点 ID 数组，或用 null 解除限制')
  return {
    ...describe(current),
    candidates: candidates.map(({ id, name }) => ({ id, name })),
    incoming: candidates
      .filter(r => Array.isArray(r.values.exits) && r.values.exits.includes(current.id))
      .map(r => r.id),
    saveRequest: { kind: 'location', id: current.id, base: current.values, values: { exits: exits ?? '' } },
  }
}
