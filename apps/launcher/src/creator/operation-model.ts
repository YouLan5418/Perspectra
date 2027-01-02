import {
  OperationGrantResolver,
  operationAccess,
  toolPresentations,
  defaultOperationAccess,
} from '@perspectra/host/editor/activity-references'
import type { OperationGrantBook } from '../../../host/src/editor/operation-grants.ts'
import type { EditorGraph, EditorGraphV2, StagePort } from '../../../host/src/editor/activity-graph.ts'
import type { InteractionsDraft } from '../../../host/src/editor/interaction-compiler.ts'
export {
  defaultToolGuidance,
  hasToolNameConflict,
  toolGuidance,
  toolNameConflictGuidance,
} from '@perspectra/host/editor/operation-tool-guidance'

type Grants = OperationGrantBook['operationGrants']
type Rule = NonNullable<Grants['default']>
type Choice = 'inherit' | 'allow' | 'deny'
type Interaction = InteractionsDraft['interactions'][number]

export function setGrant(source: Grants, actor: string, id: string, choice: Choice): Grants {
  const { characters, ...shared } = source
  const next = { ...characters }
  const row = { ...characters?.[actor] }
  for (const key of ['allow', 'deny'] as const) {
    const ids = (row[key] ?? []).filter(op => op !== id)
    if (choice === key) ids.push(id)
    if (ids.length) row[key] = ids
    else delete row[key]
  }
  if (Object.keys(row).length) next[actor] = row
  else delete next[actor]
  return Object.keys(next).length ? { ...shared, characters: next } : shared
}

// Explain the declarations visible in the current document. Admission remains a runtime decision.
export function grantRows(book: OperationGrantBook, actor: string) {
  const { ids, explain } = grantView(book)(actor)
  return Array.from(ids, explain)
}

export function granteeRows(book: OperationGrantBook, id: string) {
  if (!book.operations.some(o => o.id === id)) return []
  const lookup = grantView(book)
  return book.characters.map(actor => ({ actor, row: lookup(actor.id).explain(id) }))
}
function grantView({ operations, operationGrants: grants }: OperationGrantBook) {
  const resolver = new OperationGrantResolver(grants)
  const known = new Map(operations.map(op => [op.id, op]))
  return (actor: string) => {
    const shared: [string, Rule][] = grants.default ? [['默认', grants.default]] : []
    for (const [name, group] of Object.entries(grants.groups ?? {})) {
      if (group.members.includes(actor)) shared.push(['组 ' + name + ' ', group])
    }
    const own = grants.characters?.[actor] ?? {}
    return {
      get ids() {
        const ids = new Set(known.keys())
        for (const rule of [...shared.map(([, rule]) => rule), own]) {
          for (const id of [...(rule.allow ?? []), ...(rule.deny ?? [])]) ids.add(id)
        }
        return ids
      },
      explain(id: string) {
        const op = known.get(id)
        const sources: string[] = []
        const value: Choice = own.deny?.includes(id) ? 'deny' : own.allow?.includes(id) ? 'allow' : 'inherit'
        for (const [name, rule] of shared) {
          if (rule.allow?.includes(id)) sources.push(name + '允许')
          if (rule.deny?.includes(id)) sources.push(name + '拒绝')
        }
        return { id, op, missing: !op, sources, value, ...resolver.explain(actor, id, op?.availability.access) }
      },
    }
  }
}

export function bindingOptions(
  operations: OperationGrantBook['operations'],
  graph: EditorGraph | EditorGraphV2,
  port: StagePort,
) {
  const groups: StagePort[][] =
    'nodes' in graph ? graph.nodes.filter(n => n.kind === 'stage').map(n => n.ports) : [graph.choices]
  const sameStage = groups.find(ports => ports.includes(port))
  const others = groups.flat().filter(p => p !== port && p.operation)
  return operations
    .filter(op => op.modes.length)
    .map(op => ({
      ...op,
      used: others.some(
        p => p.operation?.id === op.id && (p.operation.version !== op.version || sameStage?.includes(p)),
      ),
    }))
}
export function setBinding(port: StagePort, operation: ReturnType<typeof bindingOptions>[number] | undefined) {
  if (!operation) {
    delete port.operation
    return
  }
  if (operation.used) return
  const { id, version, modes } = operation
  const previous = port.operation?.mode
  const mode = previous && modes.includes(previous) ? previous : modes.includes('bind') ? 'bind' : modes[0]
  if (mode) port.operation = { id, version, mode }
}

export const settlementNotice = '新建或修改后，绑定的结果和结局文字只告知本次操作者。未修改的旧版脚本仍只记入活动记录。'
export const bindingLabels = { allow: '仅放行', bind: '绑定并追加结算', grant: '活动授予并追加结算' }
export const accessLabel = ({ scope, access }: OperationGrantBook['operations'][number]['availability']) =>
  (scope === 'world' ? '普通世界' : '活动内') +
  ' · ' +
  (access === 'everyone'
    ? '所有角色'
    : access === 'participant'
      ? '参与者'
      : scope === 'activity'
        ? '仅获授权参与者'
        : '仅获授权角色')
export const scopes = operationAccess.map(row => ({ ...row, label: accessLabel(row) }))
export const defaultAccessLabel = accessLabel(defaultOperationAccess)
export const toolLabels: Record<string, string> = { auto: '自动', interaction: '通用交互', native: '优先原生工具' }
export const tools = toolPresentations.map(id => ({ id, label: toolLabels[id] ?? id }))
export function setAvailability(action: Interaction, key: string) {
  if (!key) delete action.availability
  const option = scopes.find(row => row.scope + ':' + row.access === key)
  if (option) {
    const { label: _, ...availability } = option
    action.availability = availability
  }
}
export function setTool(action: Interaction, presentation: string) {
  if (!presentation) delete action.tool
  else {
    const found = toolPresentations.find(id => id === presentation)
    if (found) action.tool = { ...action.tool, presentation: found }
  }
}
export function setToolText(action: Interaction, field: 'name' | 'description', text: string) {
  if (!action.tool) return
  const tool = { ...action.tool }
  if (text) tool[field] = text
  else delete tool[field]
  action.tool = tool
}
