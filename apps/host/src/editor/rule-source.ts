import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, realpathSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  parseWorldVariable,
  type WorldVariableDefinition as EditorVariable,
  type WorldVariable,
} from '@perspectra/world-pack/editor-fields'
import { baseStatusFields, basePacingEvents, PacingScript } from '../official-pack-metadata.ts'
import { manifest, packPath } from './project.ts'
import type { EventGrant, PackTimeThreshold, Witness } from '@perspectra/sdk'

export interface RuleRow {
  id: string
  type: string
  location: string
  observation: string
  round?: number
  when?: { crossesPackTime: PackTimeThreshold }
  trigger?: 'hard' | 'paced'
  duringActivity?: boolean
  audience?: Witness | { anyOf: Witness[] }
  wakeCharacters?: string[]
  sceneNotices?: { locations: string[]; text?: string; fromOperation?: string }[]
  set: { key: string; value: boolean }
}
import {
  checkVariableFields,
  type ManagedStatus,
  type PaceRow,
  defaultStatus,
  split,
  suffix,
  statusFile,
} from '../managed/rule-declarations.ts'
export type { PaceRow } from '../managed/rule-declarations.ts'
export interface PacingSettings {
  cycleRounds: number
  chance: number
  cooldownRounds: Record<PaceRow['intensity'], number>
  recoveryRounds: number
  repeatAfterRounds?: number
  activities?: Record<string, { intensity: PaceRow['intensity']; repeatAfterRounds?: number }>
  stagnation?: {
    afterRounds: number
    maxChance: number
    maxTensionBoost: number
    progress: { statuses: string[]; activities: string[] }
  }
}
export interface RuleEdits {
  variables: EditorVariable[]
  events: RuleRow[]
  pacing: PaceRow[]
  tempo?: { base: PacingSettings; config: PacingSettings }
  grants?: EventGrant[]
}
export const rulesFile = 'creator-rules.json'
export const freshEdits = (): RuleEdits => ({ variables: [], events: [], pacing: [] })
export function ruleEdits(root: string): RuleEdits {
  const file = packPath(root, rulesFile)
  if (!existsSync(file)) return freshEdits()
  const data = JSON.parse(readFileSync(file, 'utf8')) as RuleEdits
  if (!data || !Array.isArray(data.variables) || !Array.isArray(data.events) || !Array.isArray(data.pacing))
    throw new TypeError('规则草稿格式无效')
  // Validate known fields but retain the original rows when saving an unrelated edit.
  data.variables.forEach(parseWorldVariable)
  if (new Set(data.variables.map(v => v.key)).size !== data.variables.length)
    throw new TypeError('规则草稿中的变量键重复')
  return data
}
function byKey<T>(first: readonly T[], second: readonly T[], key: (v: T) => string): T[] {
  return [...new Map([...first, ...second].map(row => [key(row), row])).values()]
}
export const paceFile = 'scripts/pacing.js'
const eventFile = 'world-events.json'
const defaultPace =
  'globalThis.pacingScript = {definition:{cycleRounds:8,chance:1,cooldownRounds:{low:0,medium:0,high:0},recoveryRounds:0}}\n'
const settingsHeader = '// Perspectra creator pacing settings\nglobalThis.pacingScript = {definition:'
function settingsSource(config: PacingSettings) {
  return settingsHeader + JSON.stringify(config) + '}\n'
}
export function validatePacingSettings(value: unknown): asserts value is PacingSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value) || 'events' in value || 'beats' in value)
    throw new TypeError('节奏设置不接受世界事件或脚本节拍，请使用各自的编辑入口')
  if ('activities' in value && (value.activities === null || Object.hasOwn(value.activities as object, '__proto__')))
    throw new TypeError('节奏设置里的自动活动无效')
  // Keep numeric limits, optional fields and nested object checks on the real plugin parser.
  new PacingScript({ script: settingsSource(value as PacingSettings) })
}
function parseSettings(original: string): PacingSettings | undefined {
  const text = original.replaceAll('\r\n', '\n')
  if (!text || text === defaultPace)
    return { cycleRounds: 8, chance: 1, cooldownRounds: { low: 0, medium: 0, high: 0 }, recoveryRounds: 0 }
  if (!text.startsWith(settingsHeader)) return
  try {
    const config: unknown = JSON.parse(text.slice(settingsHeader.length, -2))
    validatePacingSettings(config)
    if (text === settingsSource(config)) return config
  } catch {
    // A modified block is author code. A recognizable first line is insufficient to claim the script.
  }
}
function selected(root: string, file: string, plugin: string) {
  const m = manifest(root)
  return m.assetFiles.includes(file) && m.plugins?.[plugin] ? readFileSync(packPath(root, file), 'utf8') : ''
}

interface DefinitionScope {
  byRoot?: Map<string, { source: string; definitions: ReturnType<typeof baseStatusFields> }>
}
const declarations = new AsyncLocalStorage<DefinitionScope>()

/** Keep source text and its JSON declaration for one command. Never reuse a VM, draft, or runtime instance. */
export async function withEditorStateDefinitions<T>(run: () => Promise<T>) {
  const scope: DefinitionScope = { byRoot: new Map() }
  try {
    return await declarations.run(scope, run)
  } finally {
    delete scope.byRoot
  }
}

function readBaseDefinitions(root: string, source: string) {
  if (!source) return []
  const cache = declarations.getStore()?.byRoot
  if (!cache) return baseStatusFields(source)
  const directory = realpathSync(root)
  const prior = cache.get(directory)
  if (prior?.source === source) return structuredClone(prior.definitions)
  const definitions = baseStatusFields(source)
  cache.set(directory, { source, definitions: structuredClone(definitions) })
  return definitions
}

export function managedPacingSettings(root: string, edits = ruleEdits(root)) {
  const selectedScript = selected(root, paceFile, 'official-pacing')
  return pacingSettingsFromSource(
    !selectedScript && existsSync(packPath(root, paceFile)) ? undefined : selectedScript,
    edits,
  )
}
// An empty source means a new script. An existing disabled or unreadable file cannot be claimed.
export function pacingSettingsFromSource(source: string | undefined, edits: RuleEdits) {
  const base = source === undefined ? undefined : parseSettings(split<PaceRow>(paceFile, source).original)
  if (edits.tempo) {
    if (!base || !isDeepStrictEqual(base, edits.tempo.base))
      throw new TypeError('节奏脚本已在草稿外修改，不能用旧设置覆盖')
    validatePacingSettings(edits.tempo.config)
  }
  return base && { base, config: edits.tempo?.config ?? base }
}
// Produce the same script for isolated flow analysis and export, without running the
// author's beat code here. A settings edit must keep both prior and newly edited events.
export function pacingDraftSource(source: string, edits: RuleEdits) {
  const { original, rows } = split<PaceRow>(paceFile, source)
  const settings = edits.tempo && pacingSettingsFromSource(source, edits)
  const prefix = settings ? settingsSource(settings.config) : original || defaultPace
  const events = byKey(rows, edits.pacing, v => v.id)
  return prefix + (events.length ? suffix(paceFile, events) : '')
}
export type AuthorScriptKind = 'status' | 'pacing'
export function isAuthorCode(kind: AuthorScriptKind, source: string) {
  const text = source.trim()
  if (!text || text.includes('// Perspectra creator declarations')) return false
  return kind === 'status'
    ? text !== defaultStatus.trim()
    : text !== defaultPace.trim() && !text.includes('// Perspectra creator pacing settings')
}
/** Only the author prefix is editable. Keep the verified suffix in its original line endings. */
export function authorScriptSource(root: string, kind: AuthorScriptKind) {
  const path = kind === 'status' ? statusFile : paceFile
  const text = selected(root, path, kind === 'status' ? 'pack-scripts' : 'official-pacing')
  const { original } = split(path, text)
  if (isAuthorCode(kind, original)) return { path, source: original, suffix: text.slice(original.length) }
}
export function ruleSources(root: string, edits = ruleEdits(root)) {
  const status = split<ManagedStatus>(statusFile, selected(root, statusFile, 'pack-scripts'))
  const paceSource = selected(root, paceFile, 'official-pacing')
  const pace = split<PaceRow>(paceFile, paceSource)
  const eventText = selected(root, eventFile, 'official-world-events')
  const eventBook = (eventText ? JSON.parse(eventText) : { rules: [] }) as { rules: RuleRow[]; grants?: EventGrant[] }
  if (edits.grants) eventBook.grants = edits.grants
  const definitions = readBaseDefinitions(root, status.original)
  const inherited: WorldVariable[] = definitions.flatMap(v => {
    if (v.owner !== 'public' || (v.type !== 'number' && v.type !== 'string' && v.type !== 'boolean')) return []
    const options = v.schema?.enum
    const choices =
      Array.isArray(options) && options.every(s => typeof s === 'string') ? (options as string[]) : undefined
    const simple =
      Object.keys(v.schema ?? {}).every(k => k === 'type' || k === 'enum') && (options === undefined || !!choices)
    return [
      {
        key: v.key,
        label: v.label,
        type: v.type,
        initial: choices?.[0] ?? (v.type === 'number' ? 0 : v.type === 'boolean' ? false : ''),
        ...(choices ? { options: choices } : {}),
        editable: false,
        readable: v.alwaysKnown === true,
        ...(v.alwaysKnown === undefined ? {} : { alwaysKnown: v.alwaysKnown }),
        ...(v.locations ? { locations: v.locations } : {}),
        ...(v.bar !== undefined ? { bar: v.bar } : {}),
        ...(v.playerTruth !== undefined ? { playerTruth: v.playerTruth } : {}),
        writable: simple,
        ...(v.activities ? { activities: v.activities } : {}),
      },
    ]
  })
  // Only an intact generated suffix can own a relay slot. Keep it out of author-editable variables.
  const managed = byKey(
    status.rows.filter(v => !v.handoff),
    edits.variables,
    v => v.key,
  ).map(parseWorldVariable)
  if (managed.length + definitions.length > 64) throw new TypeError('基础状态声明最多 64 项')
  if (managed.some(v => definitions.some(d => d.key === v.key))) throw new TypeError('变量键已由原脚本声明')
  const variables: WorldVariable[] = [
    ...inherited,
    ...managed.map(v => ({ ...v, editable: true, readable: v.alwaysKnown !== false, writable: true })),
  ]
  const originalPacing = pace.original ? basePacingEvents(pace.original) : []
  const managedPacing = byKey(pace.rows, edits.pacing, v => v.id)
  const pacing = byKey(originalPacing, managedPacing, v => v.id)
  const events = byKey(eventBook.rules, edits.events, v => v.id)
  return { variables, events, pacing, managed, status, pace, paceSource, eventBook, eventText, definitions }
}
// Intact stock initializers have no dynamic dependencies. A changed prefix remains author-owned.
export function handwrittenRuleScripts(rules: ReturnType<typeof ruleSources>) {
  const sources: string[] = []
  if (rules.status.original.trim() && rules.status.original.replaceAll('\r\n', '\n') !== defaultStatus)
    sources.push(statusFile)
  if (!parseSettings(rules.pace.original)) sources.push(paceFile)
  return sources
}
export function ruleCatalog(root: string, edits = ruleEdits(root)) {
  const { variables, events, pacing, eventBook } = ruleSources(root, edits)
  return { variables, events, pacing, ...(eventBook.grants ? { grants: eventBook.grants } : {}) }
}
// One editor-owned grant can change without replacing other consumers' declarations.
export function managedProposers(previous: readonly string[] | undefined, consumer: string, granted: boolean) {
  const proposers = (previous ?? []).filter(id => granted || id !== consumer)
  if (granted && !proposers.includes(consumer)) proposers.push(consumer)
  return proposers.length || previous?.length === 0 ? { proposers } : {}
}

/** Publish referenced declarations, revoke stale grants and keep unrelated drafts out of the handoff. */
export function ejectedStatusSource(root: string, stage: string, keys: ReadonlySet<string>, consumer: string) {
  const current = ruleSources(root).status
  const updates = keys.size ? ruleSources(stage).status.rows.filter(row => keys.has(row.key)) : []
  const kept = current.rows.map(row => {
    if (keys.has(row.key) || !row.proposers?.includes(consumer)) return row
    const { proposers, ...definition } = row
    return { ...definition, ...managedProposers(proposers, consumer, false) }
  })
  const rows = byKey(kept, updates, row => row.key)
  if (JSON.stringify(rows) === JSON.stringify(current.rows)) return
  return (current.original || defaultStatus) + suffix(statusFile, rows)
}

export function materializeRules(
  root: string,
  target: string,
  assets: Set<string>,
  raw: { plugins?: Record<string, unknown> },
  edits: RuleEdits,
  plan: { reserved: ReadonlySet<string>; consumer: string; writes?: ReadonlySet<string>; preserveSlot: boolean },
  handoff = false,
) {
  edits.variables.forEach(checkVariableFields)
  const s = ruleSources(root, edits)
  function write(file: string, plugin: string, source: string) {
    const path = packPath(root, file)
    if (existsSync(path) && (!assets.has(file) || !raw.plugins?.[plugin]))
      throw new TypeError('已有未启用的源文件，请先在清单中核对并启用：' + file)
    if (
      plugin === 'pack-scripts' &&
      !raw.plugins?.[plugin] &&
      [...assets].some(f => f === 'plugins.json' || f === 'scripts/activity.js' || f.startsWith('scripts/activities/'))
    )
      throw new TypeError('请先核对并启用包内已有活动脚本')
    raw.plugins = { ...raw.plugins, [plugin]: raw.plugins?.[plugin] ?? {} }
    const out = packPath(target, file)
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, source)
    assets.add(file)
  }
  const writes =
    plan.writes ?? new Set(s.status.rows.filter(row => row.proposers?.includes(plan.consumer)).map(row => row.key))
  const previous = new Map(s.status.rows.map(row => [row.key, row.proposers]))
  const managed: ManagedStatus[] = s.managed.map(v => ({
    ...v,
    ...managedProposers(previous.get(v.key), plan.consumer, writes.has(v.key)),
  }))
  let handoffKey: string | undefined
  const prior = plan.preserveSlot && s.status.rows.find(v => v.handoff)
  if ((handoff || prior) && managed.length + s.definitions.length >= 64)
    throw new TypeError('活动接力需要预留 1 项基础状态声明，最多 64 项')
  if (prior) {
    if (plan.reserved.has(prior.key) || managed.some(v => v.key === prior.key))
      throw new TypeError('scripts/status.js 的接力槽仍可能由手写活动使用，请保留原标识：' + prior.key)
    handoffKey = prior.key
    managed.push(prior)
  } else if (handoff) {
    const used = new Set([...s.definitions, ...s.managed].map(v => v.key))
    handoffKey = 'activity-handoff'
    for (let i = 2; used.has(handoffKey) || plan.reserved.has(handoffKey); i++) handoffKey = 'activity-handoff-' + i
    const slot = {
      key: handoffKey,
      label: '活动接力',
      type: 'string',
      initial: '',
      alwaysKnown: false,
      handoff: true,
    } as const
    managed.push(slot)
  }
  // The selected asset is already copied. Regenerating an unchanged handoff slot
  // would normalize its line endings and invalidate existing saves.
  if (!isDeepStrictEqual(managed, s.status.rows))
    write(
      statusFile,
      'pack-scripts',
      (s.status.original || defaultStatus) + (managed.length ? suffix(statusFile, managed) : ''),
    )
  if (edits.pacing.length || edits.tempo) {
    const source = pacingDraftSource(s.paceSource, edits)
    new PacingScript({ script: source })
    write(paceFile, 'official-pacing', source)
  }
  if (edits.events.length || edits.grants)
    write(eventFile, 'official-world-events', JSON.stringify({ ...s.eventBook, rules: s.events }, null, 2) + '\n')
  return handoffKey
}
