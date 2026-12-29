import type { OperationBinding } from '@perspectra/sdk'
import { ActivityStateRules } from '../gameplay/activity-state.ts'
import type { PackContent } from './pack-content.ts'
import { compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { loadAuthoringContent, type AuthoringSelection } from '../authoring-installation.ts'
import { readActivityDefinition } from '../official-pack-metadata.ts'
import { loadActivitySource } from './activity-source.ts'
import { inspectPackWeb, loadPackWeb, type PackWebInspection } from './pack-frontend.ts'
import type { ActivityPage } from './activity-pages.ts'

import { readPageElements } from './activity-page-elements.ts'

export interface ActivityMenu {
  title: string
  operations: { id: string; label: string }[]
  phases: readonly string[]
  operationBindings?: readonly OperationBinding[]
  destinations?: readonly string[]
}
export function readActivityMenus(
  root: string,
  pack: CompiledWorldPackV5,
  content: PackContent | undefined,
  inspectOperation?: (
    key: string,
    operation: { id: string; schema: unknown; requiresTurn: boolean; quick: boolean },
    source: 'provider' | 'gameplay',
  ) => void,
) {
  const menus = new Map<string, ActivityMenu>()
  for (const entry of loadActivitySource(root, pack, content?.activities)?.entries ?? []) {
    const native = 'activity' in entry
    const phases = native ? entry.activity.phases : undefined
    const rules = new ActivityStateRules(
      native ? entry.activity.definition : readActivityDefinition(entry),
      pack.content.playerSlots[0]?.characterId ?? '',
      entry.key,
      phases,
    )
    if (inspectOperation) for (const op of rules.operations) inspectOperation(entry.key, op, 'provider')
    const operations = rules.operations.map(o => ({ id: 'activity:' + o.id, label: o.label }))
    const manualHandoffs = rules.handoffs.filter(entry => !entry.autoEnter)
    if (manualHandoffs.length)
      operations.push({
        id: 'host:activity-handoff',
        label: manualHandoffs.length === 1 ? manualHandoffs[0]!.label : '活动交接',
      })
    menus.set(entry.key, {
      title: rules.title,
      phases: phases ?? [],
      operations,
      ...(rules.bindings.length ? { operationBindings: rules.bindings } : {}),
    })
  }
  for (const d of content?.gameplay ?? [])
    for (const a of d.activities ?? []) {
      if (inspectOperation) for (const op of a.operations) inspectOperation(a.key, op, 'gameplay')
      menus.set(a.key, {
        title: a.title,
        phases: a.behavior?.phases ?? [],
        ...(a.bindings?.length ? { operationBindings: a.bindings } : {}),
        operations: a.operations.map(o => ({ id: 'activity:' + o.id, label: o.label })),
      })
    }
  const destinations = pack.content.locations.map(l => l.locationId)
  for (const menu of menus.values()) menu.destinations = destinations
  return menus
}
export async function packActivityCatalog(root: string, selection?: AuthoringSelection) {
  const pack = await compileWorldPackSource(root, [])
  const content = await loadAuthoringContent(root, pack, { selection })
  try {
    return readActivityMenus(root, pack, content)
  } finally {
    content?.close()
  }
}
/** Old page ids address the local port even after that port is bound to a business operation.
 * Keep aliases out of the authoring and runtime operation registries. */
export function pageOperations(menu: ActivityMenu) {
  return menu.operationBindings?.length
    ? [
        ...menu.operations,
        ...menu.operationBindings.map(binding => ({
          id: 'activity:' + binding.id,
          label: binding.label ?? binding.id,
        })),
      ]
    : menu.operations
}
export function checkPageOperations(
  page: ActivityPage,
  menu: ActivityMenu,
  layout: ReturnType<typeof readPageElements>,
) {
  const ids = new Set(pageOperations(menu).map(o => o.id))
  for (const id of menu.destinations ?? []) ids.add('move:' + id)
  const overridden = new Set(page.elements?.filter(el => el.operation).map(el => el.id))
  for (const button of layout.buttons) {
    if ((!button.id || !overridden.has(button.id)) && !ids.has(button.operation))
      throw new TypeError('活动中找不到 HTML 按钮操作：' + button.operation)
  }
  for (const el of page.elements ?? []) {
    const selected = [
      el.operation,
      ...(el.rules ?? []).map(r => (r.field.source === 'available' ? r.field.key : undefined)),
    ]
    for (const op of selected) if (op && !ids.has(op)) throw new TypeError('活动中找不到操作：' + op)
  }
}
export const loadBoundFrontend = loadPackWeb
export async function validateExportedPages(root: string) {
  await validatePageBindings(root, await inspectPackWeb(root))
}

/** Check the exact inspected assets against the selected authoring catalog. A
 * proposed edit can use a temporary source directory and an overlaid frontend. */
export async function validatePageBindings(
  root: string,
  frontend: PackWebInspection | undefined,
  selection?: AuthoringSelection,
) {
  if (!frontend) return
  const stage = frontend.stage
  if (stage && Object.keys(stage.characters).length) {
    const pack = await compileWorldPackSource(root, [])
    const ids = new Set<string>(pack.content.characters.map(c => c.characterId))
    for (const id of Object.keys(stage.characters)) if (!ids.has(id)) throw new TypeError('舞台角色不存在：' + id)
  }
  const entries = Object.entries(frontend.activityPages ?? {})
  if (!entries.length && !stage?.autoplay) return
  const menus = await packActivityCatalog(root, selection)
  if (
    stage?.autoplay &&
    !menus.get(stage.autoplay.activity)?.operations.some(op => op.id === 'activity:' + stage.autoplay!.operation)
  )
    throw new TypeError('开场活动中找不到推进操作')
  for (const [key, page] of entries) {
    const menu = menus.get(key)
    if (!menu) throw new TypeError('页面绑定的活动不存在：' + key)
    const html = frontend.activityHtml.get(page.html)!.toString('utf8')
    checkPageOperations(page, menu, readPageElements(html))
  }
}
