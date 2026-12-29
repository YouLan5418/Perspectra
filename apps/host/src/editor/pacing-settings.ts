import { realpathSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { EditConflict, readProject, type EditorProject } from './project.ts'
import {
  managedPacingSettings,
  ruleEdits,
  rulesFile,
  validatePacingSettings,
  type PacingSettings,
} from './rule-source.ts'
import { locked, writeAtomic } from './source-files.ts'

function options(project: EditorProject) {
  return {
    activities: project.graphs.map(g => ({
      id: g.key,
      name: g.title,
      autoStart: g.graphVersion === 2 && !!g.autoStart,
    })),
    statuses: project.rules.variables.filter(v => !v.activities).map(v => ({ id: v.key, name: v.label })),
  }
}
export function pacingBook(source: string) {
  const root = realpathSync(source)
  const settings = managedPacingSettings(root)
  return { editable: !!settings, config: settings?.config ?? null, ...options(readProject(root)) }
}
export function checkPacingReferences(project: EditorProject, config: PacingSettings | undefined) {
  if (!config) return
  const { activities, statuses } = options(project)
  for (const key of Object.keys(config.activities ?? {}))
    if (!activities.some(a => a.id === key && a.autoStart))
      throw new TypeError('节奏候选需要有自动开始条件的活动图：' + key)
  for (const key of config.stagnation?.progress.activities ?? [])
    if (!activities.some(a => a.id === key)) throw new TypeError('节奏进展引用的活动不存在：' + key)
  for (const key of config.stagnation?.progress.statuses ?? [])
    if (!statuses.some(s => s.id === key)) throw new TypeError('节奏进展引用的包级变量不存在：' + key)
}
export function savePacing(source: string, body: Record<string, unknown>) {
  const root = realpathSync(source)
  return locked(root, () => {
    const edits = ruleEdits(root)
    const settings = managedPacingSettings(root, edits)
    if (!settings) throw new TypeError('已有手写或未启用的节奏脚本，无法用表单覆盖')
    const { config, base } = body
    if (!isDeepStrictEqual(settings.config, base)) throw new EditConflict('节奏设置', base, settings.config, config)
    validatePacingSettings(config)
    checkPacingReferences(readProject(root), config)
    edits.tempo = { base: settings.base, config }
    writeAtomic(root, rulesFile, JSON.stringify(edits, null, 2) + '\n')
    return pacingBook(root)
  })
}
export function pacingReferences(root: string, kind: unknown, id: unknown) {
  if ((kind !== 'activity' && kind !== 'world') || typeof id !== 'string') throw new TypeError('请选择活动或世界变量')
  const config = managedPacingSettings(root)?.config
  const used = []
  if (kind === 'activity' && Object.hasOwn(config?.activities ?? {}, id)) used.push('自动开始强度')
  const progress = config?.stagnation?.progress
  if ((kind === 'activity' ? progress?.activities : progress?.statuses)?.includes(id)) used.push('进展判断')
  return used.length ? [{ section: 'tempo', id, label: '全局节奏 › ' + used.join('、') }] : []
}
