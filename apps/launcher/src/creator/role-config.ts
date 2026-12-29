import {
  configObject,
  type ConfigObject,
  type ConfigOption,
  type ConfigRecords,
  type ConfigValue,
} from '@perspectra/world-pack/editor-config'

import { autonomyTriggerLabel } from './config-form.ts'

/** Read the draft row as shown. Only the runtime evaluates actual eligibility and grants. */
export function autonomyReview(
  records: ConfigRecords,
  config: ConfigObject,
  selected: ConfigValue | undefined,
  opening: unknown,
) {
  const index = Array.isArray(config.characters) && selected ? config.characters.indexOf(selected) : -1
  if (index < 0) return
  const row = configObject(selected)
  const name = (options: ConfigOption[], id: string) => {
    const value = options.find(o => o.id === id)
    if (!value) return id + '（待核对）'
    return options.some(o => o.id !== id && o.name === value.name) ? value.name + ' · ' + id : value.name
  }
  const ids = (field: ConfigValue | undefined) =>
    Array.isArray(field) ? field.filter((v): v is string => typeof v === 'string' && !!v) : []
  const places = ids(row.locationIds)
  const triggers = Array.isArray(row.triggers)
    ? row.triggers.map(
        (v, i) =>
          autonomyTriggerLabel(records, config, ['characters', String(index), 'triggers'], configObject(v), i) ??
          '触发条件待补全',
      )
    : []
  const start = typeof opening === 'string' && opening ? opening : undefined
  return {
    start: start ? name(records.locations, start) : '未指定',
    outside: !!start && places.length > 0 && !places.includes(start),
    locations: places.map(id => name(records.locations, id)).join('、'),
    triggers: triggers.join(' / '),
    operations: ids(row.interactions)
      .map(id => name(records.operations ?? [], id))
      .join('、'),
    targets: ids(row.targetIds)
      .map(id => name([...records.characters, ...records.items], id))
      .join('、'),
  }
}

/** Use the visible row, including after reorder. An empty row has no implicit sibling. */
export function linkedRole(
  book: { characters: ConfigOption[]; player: string },
  selected: { key: string; value: ConfigValue | undefined } | undefined,
  fallback?: string,
) {
  const id = !selected ? fallback : selected.key === 'characters' ? configObject(selected.value).characterId : undefined
  return typeof id === 'string' && id !== book.player ? book.characters.find(a => a.id === id) : undefined
}
/** An NPC card may point to a role with no configuration yet. Never silently choose a sibling. */
export function roleTarget(
  book: { characters: ConfigOption[]; player: string; config: ConfigObject | null },
  id?: string,
  field?: string,
): { path?: string[]; missing?: ConfigOption } {
  if (!id || id === book.player) return {}
  const actor = book.characters.find(a => a.id === id)
  if (!actor) return {}
  const rows = book.config?.characters
  const index = Array.isArray(rows) ? rows.findIndex(r => configObject(r).characterId === id) : -1
  return index < 0 ? { missing: actor } : { path: ['characters', String(index), ...(field?.split('/') ?? [])] }
}

/** Numeric trigger links resolve exactly. An NPC link targets explicit membership only. */
export function triggerIndex(triggers: { actors?: string | string[] }[], id?: string) {
  if (!id) return 0
  if (/^\d+$/u.test(id)) return triggers[Number(id)] ? Number(id) : -1
  return triggers.findIndex(t => Array.isArray(t.actors) && t.actors.includes(id))
}
