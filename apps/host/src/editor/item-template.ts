import { readFileSync, realpathSync } from 'node:fs'
import { parseWorldPackEntitiesSourceV2 } from '@perspectra/world-pack'
import { packPath } from '../pack-source.ts'
import { accessSource } from './entity-structure.ts'
import { EditConflict } from './edit-conflict.ts'
import { locked, writeAtomic } from './source-files.ts'
import { worldRecords } from './world-records.ts'

/** Snapshot only the three template fields. Existing templates may already be used by other modules. */
export function saveItemTemplate(source: string, body: Record<string, unknown>) {
  const root = realpathSync(source)
  return locked(root, () => {
    const { id, templateId, base } = body
    if (typeof templateId !== 'string' || !templateId.trim() || templateId !== templateId.trim())
      throw new TypeError('请填写模板 ID，首尾不要留空格')
    if (!base || typeof base !== 'object' || Array.isArray(base)) throw new TypeError('请提供物品原始字段 base')
    const { records, templates } = worldRecords(root)
    const item = records.find(r => r.kind === 'item' && r.id === id)
    if (!item) throw new TypeError('请先保存物品')
    if (templates.some(t => t.templateId === templateId)) throw new TypeError('模板 ID 已存在，请改用新 ID')
    if (templates.length >= 128) throw new TypeError('每个包最多 128 个物品模板')
    for (const key of ['name', 'kind', 'access']) {
      const expected = (base as Record<string, unknown>)[key]
      if (expected !== item.values[key])
        throw new EditConflict(item.id + '/' + key, expected, item.values[key], templateId)
    }
    const { name, kind, access } = item.values
    const template = {
      templateId,
      kind,
      ...(name && { name }),
      ...(access && { access: accessSource(String(access)) }),
    }
    // Original entities may omit locationId when the parent is in a separate file.
    parseWorldPackEntitiesSourceV2(
      { schemaVersion: 'worldpack-entities/v2', entities: [], templates: [template] },
      item.file,
    )
    const doc = JSON.parse(readFileSync(packPath(root, item.file), 'utf8'))
    doc.templates = [...(doc.templates ?? []), template]
    writeAtomic(root, item.file, JSON.stringify(doc, null, 2) + '\n')
    return { ...template, file: item.file }
  })
}
