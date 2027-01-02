import type { Values, WorldRecord } from '@perspectra/world-pack/editor-fields'

export const placementKeys = ['locationId', 'holderId', 'containerId'] as const

export function useItemTemplate(
  values: Values,
  t: { name?: string; kind: string; access?: { open: boolean; transparent: boolean } },
): Values {
  const access = t.access
    ? (t.access.open ? 'open-' : 'closed-') + (t.access.transparent ? 'transparent' : 'opaque')
    : ''
  return { ...values, name: t.name ?? '', kind: t.kind, access }
}

/** Index opening declarations only. Runtime witnesses and module permissions are not part of a pack's placement. */
export function itemIndex(records: readonly WorldRecord[]) {
  const items = new Map<string, WorldRecord>()
  const holders = new Map<string, WorldRecord>()
  const locations = new Map<string, string>()
  const children = new Map<string, WorldRecord[]>()
  for (const r of records) {
    if (r.kind === 'location') locations.set(r.id, r.name)
    if (r.kind === 'character') holders.set(r.id, r)
    if (r.kind !== 'item') continue
    items.set(r.id, r)
    const parent = String(r.values.containerId || '')
    if (parent) {
      const list = children.get(parent) ?? []
      list.push(r)
      children.set(parent, list)
    }
  }

  function trace(values: Values) {
    const ancestors: WorldRecord[] = []
    let root = values
    while (root.containerId) {
      const parent = items.get(String(root.containerId))
      if (!parent?.values.access || ancestors.length >= 4 || ancestors.includes(parent)) break
      ancestors.unshift(parent)
      root = parent.values
    }
    const holder = holders.get(String(root.holderId))
    const locationId = String(holder?.values.initialLocationId || root.locationId || values.locationId || '')
    const blocked = ancestors.find(r => r.values.access === 'closed-opaque')
    const glass = ancestors.find(r => r.values.access === 'closed-transparent')
    const path = [locations.get(locationId) || locationId, holder?.name, ...ancestors.map(r => r.name)]
      .filter(Boolean)
      .join(' › ')
    const hint = blocked
      ? blocked.name + '关闭且不透明，内容物不可见。'
      : glass
        ? glass.name + '关闭且透明，不遮挡视线，通常要打开才能取出。'
        : ancestors.length
          ? '上层容器均已打开。'
          : ''
    return {
      ancestors,
      holder,
      locationId,
      path,
      hidden: !!blocked,
      closed: !!blocked || !!glass,
      hint,
      invalid: !!root.containerId || (!!root.holderId && !holder),
    }
  }

  function evidence(p: ReturnType<typeof trace>, actorId: string) {
    const other = !!p.holder && p.holder.id !== actorId
    const actorLocation = holders.get(actorId)?.values.initialLocationId
    const remote = p.holder?.id !== actorId && (!actorLocation || actorLocation !== p.locationId)
    const status = p.invalid
      ? 'review'
      : remote
        ? 'remote'
        : other || p.hidden
          ? 'isolated'
          : p.holder
            ? 'carried'
            : 'placed'
    const reason = remote
      ? '开局不在同一地点。'
      : other
        ? '由他人保管，同地不会自动看见。'
        : p.hint || (p.holder ? '由本人保管。' : '直接放置在此地。')
    return { status, reason } as const
  }

  function containers(id: string | undefined, values: Values) {
    // A moved container brings its whole subtree. An ordinary item can sit inside the fourth container.
    function layers(rowId: string | undefined, depth: number): number {
      if (!rowId || depth >= 4) return 1
      const nested = (children.get(rowId) ?? []).filter(c => c.values.access)
      return 1 + Math.max(0, ...nested.map(c => layers(c.id, depth + 1)))
    }
    const height = values.access ? layers(id, 1) : 0
    return [...items.values()].filter(r => {
      if (!r.values.access || r.id === id) return false
      const { ancestors, invalid } = trace(r.values)
      return (
        !invalid &&
        ancestors.length + 1 + height <= 4 &&
        !ancestors.some(a => a.id === id) &&
        ((children.get(r.id)?.length ?? 0) < 64 || items.get(id ?? '')?.values.containerId === r.id)
      )
    })
  }

  function place(values: Values, parent: string): Values {
    const next = {
      ...values,
      holderId: parent.startsWith('character:') ? parent.slice('character:'.length) : '',
      containerId: parent.startsWith('item:') ? parent.slice('item:'.length) : '',
    }
    return { ...next, locationId: trace(next).locationId }
  }
  return { items, holders, children, trace, containers, place, evidence }
}
