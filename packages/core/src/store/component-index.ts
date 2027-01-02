import type { WorldJsonValue } from '@perspectra/sdk/contracts'
import { foldEvents } from './event-read-scope.ts'

export type ComponentTarget = { readonly kind: 'entity' | 'location'; readonly id: string }
export type ComponentChange = {
  readonly target: ComponentTarget
  readonly key: string
  readonly value: WorldJsonValue
}
export type ComponentReveal = ComponentChange & { readonly observerId: string }
export type KnownComponent = ComponentChange & { readonly label: string; readonly current: boolean }

type Evidence = { readonly value: WorldJsonValue; readonly at: number }
type Slots = Map<string, Evidence>
type Index = { latest: Slots; reveals: Map<string, Slots> }

export function componentSlot({ target, key }: Pick<ComponentChange, 'target' | 'key'>): string {
  return target.kind + '\0' + target.id + '\0' + key
}

export function componentAddress(slot: string): Pick<ComponentChange, 'target' | 'key'> {
  const [kind, id, key] = slot.split('\0') as [ComponentTarget['kind'], string, string]
  return { target: { kind, id }, key }
}

// 真值与各观察者的证据独立写时复制，草案与分叉不能污染已有前缀。
export const componentIndex = foldEvents<Index>((previous, events, start) => {
  let latest = previous?.latest ?? new Map<string, Evidence>()
  let reveals = previous?.reveals ?? new Map<string, Slots>()
  for (let at = start; at < events.length; at++) {
    const event = events[at]!
    if (event.eventType === 'entity.removed') {
      const prefix = 'entity\0' + (event.data as { entityId: string }).entityId + '\0'
      for (const slot of latest.keys()) {
        if (!slot.startsWith(prefix)) continue
        if (latest === previous?.latest) latest = new Map(latest)
        latest.delete(slot)
      }
      continue
    }
    if (event.eventType !== 'component.updated') continue
    const data = event.data as { changes: ComponentChange[]; reveals: ComponentReveal[] }
    for (const change of data.changes) {
      if (latest === previous?.latest) latest = new Map(latest)
      latest.set(componentSlot(change), { value: change.value, at })
    }
    for (const reveal of data.reveals) {
      if (reveals === previous?.reveals) reveals = new Map(reveals)
      const id = reveal.observerId
      let seen = reveals.get(id)
      if (!seen || seen === previous?.reveals.get(id)) reveals.set(id, (seen = new Map(seen)))
      seen.set(componentSlot(reveal), { value: reveal.value, at })
    }
  }
  return { latest, reveals }
})

/** 失去物理视野后只读取已记录的证据。投影本身不产生新证据，也不泄露隐藏变更的时间。 */
export function projectKnownComponents(
  index: ReturnType<typeof componentIndex>,
  observerId: string,
  definitions: ReadonlyMap<string, { readonly label: string; readonly alwaysKnown?: boolean }>,
  isTargetVisible?: (target: ComponentTarget) => boolean,
): KnownComponent[] {
  const result: KnownComponent[] = []
  const seen = index.reveals.get(observerId)
  for (const slot of new Set([...(seen?.keys() ?? []), ...index.latest.keys()])) {
    const address = componentAddress(slot)
    const definition = definitions.get(address.key)
    if (!definition) continue
    const latest = index.latest.get(slot)
    const visible = !!latest && isTargetVisible?.(address.target) === true
    const evidence = visible && definition.alwaysKnown ? latest : seen?.get(slot)
    if (evidence)
      result.push({
        ...address,
        label: definition.label,
        value: structuredClone(evidence.value),
        current: visible && evidence.at >= latest.at,
      })
  }
  return result
}
