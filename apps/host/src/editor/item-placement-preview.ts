import { fields, initialValues, type Values, type WorldRecord } from '@perspectra/world-pack/editor-fields'
import { itemIndex, useItemTemplate } from './item-placement.ts'
import type { worldRecords } from './world-records.ts'

/** Read-only. The returned request still goes through the normal optimistic record-save checks. */
export function previewPlacement(book: ReturnType<typeof worldRecords>, body: Record<string, unknown>) {
  const { records, templates } = book
  const index = itemIndex(records)
  const { id, characterId, applyTemplate, base } = body
  if (characterId !== undefined && (typeof characterId !== 'string' || !index.holders.has(characterId)))
    throw new TypeError('请选择已有角色')
  if (id !== undefined && (typeof id !== 'string' || !id.trim())) throw new TypeError('物品 ID 无效')
  if (base !== undefined && base !== null) throw new TypeError('预览已有物品请使用 id。只有新建时才传 base: null')
  if (applyTemplate !== undefined && typeof applyTemplate !== 'boolean')
    throw new TypeError('applyTemplate 必须是布尔值')
  const summary = ({ id, name }: WorldRecord) => ({ id, name })
  function describe(values: Values, itemId?: string) {
    const p = index.trace(values)
    return {
      kind: values.kind,
      access: values.access,
      templateId: values.templateId,
      locationId: p.locationId,
      holderId: p.holder?.id ?? null,
      containers: p.ancestors.map(r => ({ ...summary(r), access: r.values.access })),
      contents: (index.children.get(itemId ?? '') ?? []).map(summary),
      path: p.path,
      obstruction: p.hidden ? 'opaque' : p.closed ? 'transparent' : 'none',
      hint: p.hint,
      ...(typeof characterId === 'string' && { observer: { characterId, ...index.evidence(p, characterId) } }),
    }
  }
  if (base !== null && !id) {
    if (body.values !== undefined || applyTemplate) throw new TypeError('预览草稿须指定物品 id 或 base: null')
    return { templates, items: [...index.items.values()].map(r => ({ ...summary(r), ...describe(r.values, r.id) })) }
  }
  const current = id ? index.items.get(id) : undefined
  if (base === null && current) throw new TypeError('物品 ID 已存在')
  if (base !== null && !current) throw new TypeError('未找到物品')
  const patch = body.values === undefined ? {} : body.values
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('values 必须为对象')
  let values: Values = { ...(current?.values ?? initialValues('item')) }
  for (const [key, value] of Object.entries(patch)) {
    const field = fields.item.find(f => f.key === key)
    if (!field || typeof value !== 'string' || (field.choices && !field.choices.includes(value)))
      throw new TypeError('未知的物品字段或值无效：' + key)
    values[key] = value
  }
  const template = templates.find(t => t.templateId === values.templateId)
  if ((values.templateId || applyTemplate) && !template) throw new TypeError('请选择已有物品模板')
  if (applyTemplate && template) values = useItemTemplate(values, template)
  if ('containerId' in patch && !('holderId' in patch)) values.holderId = ''
  if ('holderId' in patch && !('containerId' in patch)) values.containerId = ''
  if ('locationId' in patch && !('containerId' in patch) && !('holderId' in patch)) {
    values.containerId = ''
    values.holderId = ''
  }
  if (values.holderId && values.containerId) throw new TypeError('保管人和上层容器只能选择一个')
  if (!values.access && index.children.has(id ?? '')) throw new TypeError('请先移出全部物品')
  const candidates = index.containers(id, values)
  if (values.containerId && !candidates.some(r => r.id === values.containerId))
    throw new TypeError('容器不可用，请检查循环、四层嵌套和 64 件容量限制')
  if (values.holderId && !index.holders.has(String(values.holderId))) throw new TypeError('请选择已有保管人')
  const placement = describe(values, id)
  if ('locationId' in patch && values.locationId && values.locationId !== placement.locationId)
    throw new TypeError('起始地点与指定的保管人或上层容器不一致')
  values.locationId = placement.locationId
  if (!records.some(r => r.kind === 'location' && r.id === values.locationId))
    throw new TypeError('请选择已有地点，或指定可推导起点的归属')
  if (!String(values.kind).trim()) throw new TypeError('请填写物品种类')
  return {
    placement,
    candidates: {
      containers: candidates.map(summary),
      holders: [...index.holders.values()].map(summary),
      locations: records.filter(r => r.kind === 'location').map(summary),
    },
    templates,
    saveRequest: { kind: 'item', id, base: current?.values ?? null, values },
  }
}
