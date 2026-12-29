import type { ActivityInstance, ContentGameplay, OperationBinding } from '@perspectra/sdk'
import { compareWorldText, isJsonObject } from '@perspectra/sdk/contracts'
import { operationBindings } from '../gameplay/activity-bindings.ts'

/** Only the business identity and activation conditions are durable. No labels, offers or live revisions. */
export interface SavedOperationBinding extends Omit<OperationBinding, 'label'> {
  readonly activityKey: string
}

function stable(activityKey: string, binding: OperationBinding): SavedOperationBinding {
  return {
    activityKey,
    id: binding.id,
    operation: { id: binding.operation.id, version: binding.operation.version },
    mode: binding.mode,
    ...(binding.requiresTurn ? { requiresTurn: true } : {}),
    ...(binding.phases ? { phases: [...binding.phases].sort(compareWorldText) } : {}),
  }
}

/** Reuse the declaration validator, including duplicate alias and target checks within each owner. */
export function readOperationBindings(raw: unknown): readonly SavedOperationBinding[] {
  if (!Array.isArray(raw) || !raw.length) throw new TypeError('invalid operation bindings')
  const owners = new Map<string, unknown[]>()
  for (const row of raw) {
    if (!isJsonObject(row) || typeof row.activityKey !== 'string' || !row.activityKey.trim() || 'label' in row)
      throw new TypeError('invalid saved operation binding')
    const { activityKey, ...binding } = row
    const group = owners.get(activityKey) ?? []
    group.push(binding)
    owners.set(activityKey, group)
  }
  return [...owners].flatMap(([key, group]) => operationBindings(group, []).map(binding => stable(key, binding)))
}

type Selected = Pick<ActivityInstance, 'key' | 'definition' | 'phases'>

/** A native activity and its service mirror represent one owner. Script activities need no generator. */
export function collectOperationBindings(
  definitions: readonly ContentGameplay[] = [],
  selected: readonly Selected[] = [],
): readonly SavedOperationBinding[] {
  const byOwner = new Map<string, readonly SavedOperationBinding[]>()
  const add = (key: string, bindings: readonly OperationBinding[]) => {
    const rows = bindings.map(binding => stable(key, binding)).sort((a, b) => compareWorldText(a.id, b.id))
    const prior = byOwner.get(key)
    if (prior && JSON.stringify(prior) !== JSON.stringify(rows))
      throw new TypeError('GAMEPLAY_BINDING_MISMATCH: ' + key)
    byOwner.set(key, rows)
  }
  for (const module of definitions)
    for (const activity of module.activities ?? [])
      add(activity.key, operationBindings(activity.bindings, activity.operations, activity.behavior?.phases))
  for (const { key, definition, phases } of selected) {
    if (!isJsonObject(definition)) continue
    add(key, operationBindings(definition.bindings, [], phases))
  }
  return [...byOwner.keys()].sort(compareWorldText).flatMap(key => byOwner.get(key)!)
}

export function assertSavedOperationBindings(
  saved: readonly SavedOperationBinding[] | undefined,
  installed: readonly SavedOperationBinding[],
) {
  if (!saved) return
  const key = (binding: SavedOperationBinding) => JSON.stringify([binding.activityKey, binding.id])
  const index = new Map(installed.map(binding => [key(binding), binding]))
  for (const before of saved) {
    const now = index.get(key(before))
    const name = '活动 ' + before.activityKey + ' 的操作绑定 ' + before.id
    if (!now) throw new Error(name + ' 在当前版本中缺失，无法恢复存档。')
    if (JSON.stringify(now) !== JSON.stringify(before)) throw new Error(name + ' 与存档中的操作版本或结算条件不兼容。')
  }
}
