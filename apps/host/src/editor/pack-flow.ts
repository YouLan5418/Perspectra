import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { officialPolicies } from '../official-bundle.ts'
import { loadReflectionConfig } from '../runtime/reflection-source.ts'
import { loadAutonomySource, loadCommunicationSource } from '../runtime/gameplay-source.ts'
import { lockedPackAsset } from '../runtime/pack-modules.ts'
import type { EventGrant } from '@perspectra/sdk'
import { activityScriptPath } from '../runtime/activity-source.ts'
import {
  conditionReferences,
  generatedActivity,
  graphReferences,
  parseGraph,
  type ParsedGraph,
} from './activity-graph.ts'
import {
  inspectInteractionSource,
  parseInteractionsDraft,
  interactionStateUses,
  gameplayFile,
  interactionsFile,
  type InteractionsDraft,
} from './interaction-compiler.ts'
import { knowledgeOverlay, knowledgeStateRef } from './knowledge.ts'
import { readKnowledgeCondition } from '@perspectra/world-pack/editor-knowledge'
import { managedStatusDeclaration } from '../gameplay/status-trigger.ts'
import { freshEdits, pacingDraftSource, ruleEdits, rulesFile } from './rule-source.ts'

type Fields = Record<string, unknown>
type Table<T> = Record<string, T>
type Manifest = {
  worldFile?: string
  scripts?: { gameplay?: { entry?: string } }
  presentationFiles?: string[]
  memoryFiles?: string[]
  assetFiles?: string[]
  plugins?: Record<string, { config?: string }>
  packId?: string
} & Fields
type Character = {
  characterId: string
  displayName: string
  controllerClass?: string
  initialLocationId?: string
  portrayal?: { summary?: string }
}
type DocumentRecord = { documentId: string; contentRef?: string; audience?: string; characterIds?: string[] }
type State = {
  interactionTab?: 'variables'
  key: string
  label?: string
  owner: string
  alwaysKnown?: boolean
  playerTruth?: boolean
  initial?: unknown
  file: string
}
type Milestone = {
  label: string
  cost?: number
  rewardAttr?: string
  rewardDelta?: number
  clubDelta?: number
  councilDelta?: number
  needItemId?: string
}
type Project = {
  id: string
  file: string
  title: string
  phase?: number
  deadlineSlot?: number
  locationId?: string
  leadId?: string
  linkedEventId?: string
  milestones: Table<Milestone>
}
type FlowEvent = {
  id: string
  file: string
  title: string
  phase?: number
  triggerSlot?: number
  deadlineSlot?: number
  locationId?: string
  linkedProjectId?: string
  summary?: string
}
type EventRule = {
  id: string
  type: string
  when?: { crossesPackTime?: { dayKey?: string; slotKey?: string } }
  set?: { key?: string }
}
type ScriptItem = {
  id?: string
  activityKey?: string
  point?: string
  operations?: string[]
  label?: string
  ui?: { label?: string }
  npc?: { whenToUse?: string }
  check?: string
  resolve?: string
}
type Definition = {
  participants?: { candidates?: string[] }
  states?: State[]
  statuses?: State[]
  operations?: ScriptItem[]
  restrictions?: ScriptItem[]
  activityHooks?: ScriptItem[]
  key?: string
  title?: string
  opening?: string
  points?: unknown[]
  beats?: Table<{ intensity?: string; repeatAfterRounds?: number }>
  events?: Table<{ intensity?: string }>
  chance?: number
  cycleRounds?: number
  repeatAfterRounds?: number
  cooldownRounds?: Table<number>
  stagnation?: { afterRounds?: number; maxChance?: number; progress?: { statuses?: string[] } }
}
type Link = { key: string; label?: string; projectId: string; milestoneKey: string; override?: number }
type Cue = {
  id: string
  label: string
  leadNpcId?: string
  test?: string
  speech?: string
  sceneNotice?: string
  narration?: string
}
type Chapter = { chapter: string; locationId?: string; speaker?: string; actorId?: string; text?: string }
type Boundary = { label: string; nextPhase: number }
type Calendar = {
  n: number
  title?: string
  from?: number
  to?: number
  guide?: string
  boundary?: Boundary
  slots: { slot: number; part?: string; places: Table<string> }[]
  costs?: Table<number>
}
type FlowValue = string | number | boolean
type FlowMilestone = {
  id?: string
  title: string
  kind?: string
  summary?: string
  condition?: string
  locationId?: string
  characterIds?: string[]
  activityKey?: string
  variables?: string[]
}
export type FlowEndingDeclaration = Omit<FlowMilestone, 'kind' | 'activityKey'> & {
  group?: string
  from?: string | string[]
}
export type FlowStageDeclaration = {
  id: string
  title: string
  kind?: string
  summary?: string
  range?: string
  when?: Table<FlowValue | FlowValue[]>
  next?: (string | { to: string; label?: string; condition?: string })[]
  activities?: string[]
  documents?: string[]
  variables?: string[]
  milestones?: FlowMilestone[]
  schedules?: { slot: string; places: Table<string> }[]
}
type FlowDeclaration = {
  labels?: Table<string>
  stages?: FlowStageDeclaration[]
  endings?: FlowEndingDeclaration[]
}
export type FlowPhase = Omit<Calendar, 'n'> & {
  stage?: FlowStageDeclaration
  n?: number
  knowledge: string[]
  total: number
  wakes: number[]
  reflections: number[]
  variables: string[]
}
type ScriptData = {
  api: Definition & { definition?: Definition; phases?: string[]; canStart?: string; autoStart?: string } & {
    beats?: Table<{ when: string; apply: string }>
  }
  constants: Fields & {
    KEYS?: Table<string>
    PHASE_BOUNDARY_SLOTS?: Table<Boundary>
    CUES?: Cue[]
    BEATS?: Chapter[]
    ALLOWED_LOCATIONS?: string[]
  }
  extra: {
    initial?: {
      public?: Fields & { projects?: Table<Project>; 'world-events'?: Table<FlowEvent> }
      characters?: Table<Fields>
    }
    calendar?: Calendar[]
    links?: Link[]
  }
  helpers: Table<string>
  issues: string[]
  file: string
  source: string
}
type ActivityCue = Cue & ReturnType<typeof refs> & { reads: string[]; phases: (number | undefined)[] }
export type FlowNode = {
  interactionTab?: 'interactions' | 'travelLocks'
  kind: string
  id: string
  file: string
  line?: number
  label?: string | undefined
  reads: string[]
  writes?: string[]
  events?: string[]
  eventWrites?: string[]
  check?: unknown
  activityKey?: string | undefined
  point?: string | undefined
  targetSlot?: string | undefined
  operations?: string[] | undefined
  messages?: string[]
  whenToUse?: string | undefined
  ui?: unknown
}
export type FlowTrigger = {
  kind?: string
  key?: string
  statusKey?: string
  to?: unknown
  actors?: readonly string[] | 'present' | 'witnesses'
  definitionId?: string
  actionType?: string
  channels?: readonly string[]
  minimumObservations?: number
}
type Schema = {
  properties?: Table<Schema>
  allOf?: Schema[]
  anyOf?: Schema[]
  oneOf?: Schema[]
  required?: unknown
  type?: string
  enum?: unknown[]
  const?: unknown
  minimum?: number
  maximum?: number
  minLength?: number
}
export type FlowTerm = { path: string[]; tests: Schema }
type Entry = { documentId: string; when?: Schema; keywords?: string[]; constant?: boolean; priority?: number }
type RuleInfo = ReturnType<typeof decisions> & {
  file?: string | undefined
  boundaries?: Table<Boundary> | undefined
  milestone?: string | undefined
  confirm?: boolean | undefined
  settlement?: string | undefined
  departure?: string | undefined
}
export type PackFlowReport = ReturnType<typeof scan>

export function scanPackFlow(root: string): PackFlowReport {
  return scan(realpathSync(root))
}

/** Official editor and CLI scans use a single compiler snapshot. Keep incomplete drafts inspectable. */
export async function scanEffectivePackFlow(source: string): Promise<PackFlowReport> {
  const root = realpathSync(source)
  let pack: CompiledWorldPackV5
  try {
    pack = await compileWorldPackSource(root)
  } catch (error) {
    const draft = scan(root)
    if (draft.manifest.sourceSchemaVersion === 'worldpack-source/v5')
      draft.audit.notes.push(
        '源包尚未通过编译，仅展示草稿：' + (error instanceof Error ? error.message : String(error)),
      )
    return draft
  }
  return scan(root, pack)
}
// 子进程限制内存、运行时间和文件权限，虚拟机不注入网络、模块加载或进程接口。跨上下文只传字符串。
// 不加载依赖，不调用操作、活动裁定或模型。不应把虚拟机当成恶意代码的系统级沙箱。
const isolatedReader = String.raw`function isolatedReader() {
  const vm = require('node:vm')
  const input = require('node:fs').readFileSync(0, 'utf8')
  const context = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: 'afterEvaluate',
  })
  const result = vm.runInContext(input, context, { timeout: 1200 })
  if (typeof result === 'string') process.stdout.write(result)
}
`
// 此函数的源码与作者脚本同处一个上下文，不捕获宿主变量。
const collect = String.raw`function collect({ kind, playerId, characterIds, activityKeys, phases }, constants, helpers) {
  const api = globalThis[kind] ?? globalThis.module.exports
  const def = api.definition ?? api
  const extra = {}
  const issues = []
  function probe(name, fn) {
    try {
      return fn()
    } catch {
      issues.push(name)
    }
  }
  if (kind === 'gameplay' || kind === 'statusScript') {
    extra.initial = probe('初始化', () =>
      api.initializeState ? api.initializeState({ playerId, characterIds }) : api.initialize?.(characterIds),
    )
    const bounds = constants.PHASE_BOUNDARY_SLOTS
    if (bounds) {
      const limit = def.states?.find(s => s.key === 'slot')?.schema?.maximum
      const last = Math.max(...Object.values(bounds).map(b => b.nextPhase))
      const max = def.states?.find(s => s.key === 'phase')?.schema?.maximum ?? last
      let from = extra.initial?.public?.slot ?? 1
      extra.calendar = []
      for (let n = extra.initial?.public?.phase ?? 1; n <= Math.min(max, 200); n++) {
        const end = Object.keys(bounds).find(k => bounds[k].nextPhase === n + 1)
        const to = end ? Number(end) : n === last ? limit : undefined
        const slots = []
        for (let i = from; i <= to && slots.length < 5000; i++) {
          const part = helpers.dayAndPartForSlot?.(i)?.part
          const places = {}
          if (helpers.routineLocationFor)
            for (const id of constants.ALL_NPCS ?? characterIds.filter(id => id !== playerId))
              places[id] = helpers.routineLocationFor(id, n, part, i)
          slots.push({ slot: i, part, places })
        }
        const costs = {}
        if (helpers.activityCostFor) for (const key of activityKeys) costs[key] = helpers.activityCostFor(key, n)
        extra.calendar.push({
          n,
          from: to ? from : undefined,
          to,
          boundary: bounds[end],
          slots,
          costs,
          title: helpers.monthLabelForPhase?.(n),
          guide: helpers.phaseGoalGuide?.(n),
        })
        from = to + 1
      }
    }
  }
  if (kind === 'activityScript') {
    extra.links = []
    for (const [meta, fn] of [
      [constants.PURPOSE_META, helpers.rehearsalFor],
      [constants.TOPIC_META, helpers.coordinationFor],
    ]) {
      for (const [key, item] of Object.entries(meta ?? {})) {
        extra.links.push({ key, ...item })
        if (fn)
          for (const n of phases) {
            const mapped = probe(key, () => fn(key, n))
            if (mapped && mapped.projectId !== item.projectId) extra.links.push({ key, ...mapped, override: n })
          }
      }
    }
  }
  return JSON.stringify({ api, constants, helpers, extra, issues }, (_, v) =>
    typeof v === 'function' ? Function.prototype.toString.call(v) : v,
  )
}
`
const unique = <T>(a: (T | null | undefined)[]) => [...new Set(a.filter((x): x is T => x != null))]
const values = <T>(obj: Table<T> | undefined): T[] => (obj ? Object.values(obj) : [])
const entries = <T>(obj: Table<T> | undefined): [string, T][] => (obj ? Object.entries(obj) : [])
const compact = (str: unknown) =>
  String(str ?? '')
    .replace(/\s+/gu, ' ')
    .trim()
const captures = (s: unknown, re: RegExp) => unique([...String(s).matchAll(re)].map(m => m[1]))
function sandbox(file: string, source: string, input: Fields, notes: string[]): ScriptData | null {
  const literals = captures(source, /^const\s+([A-Z][A-Z_0-9]*)\s*=\s*['"]/gmu)
  const names = unique([
    ...literals,
    'KEYS',
    'PHASE_BOUNDARY_SLOTS',
    'ALL_NPCS',
    'CUES',
    'BEATS',
    'PURPOSE_META',
    'TOPIC_META',
    'ALLOWED_LOCATIONS',
  ])
  const bindings = (keys: string[]) =>
    '{' + keys.map(k => k + ':typeof ' + k + '==="undefined"?undefined:' + k).join(',') + '}'
  const helpers = captures(source, /^function\s+([a-zA-Z_$][\w$]*)\s*\(/gmu)
  const code = `globalThis.module={exports:{}};\n${source}\n;(${collect})(${JSON.stringify(input)},${bindings(names)},${bindings(helpers)})`
  const result = spawnSync(
    process.execPath,
    ['--permission', '--disable-proto=throw', '--max-old-space-size=96', '-e', '(' + isolatedReader + ')()'],
    {
      input: code,
      encoding: 'utf8',
      timeout: 3500,
      maxBuffer: 8 * 1024 * 1024,
      env: {},
      windowsHide: true,
    },
  )
  if (result.status !== 0 || !result.stdout) {
    notes.push(file + ' · 隔离读取失败或超时，未加载外部依赖')
    return null
  }
  let data: ScriptData
  try {
    data = JSON.parse(result.stdout)
  } catch {
    notes.push(file + ' · 隔离读取结果无效')
    return null
  }
  if (!data?.api || !data.extra || !data.constants || !data.helpers || !Array.isArray(data.issues)) {
    notes.push(file + ' · 未识别脚本定义')
    return null
  }
  for (const issue of data.issues) notes.push(file + ' · 未能提取' + issue)
  return { ...data, file, source }
}

// 保留原条件。索引只将可识别的路径和字面量用于筛选。
function schemaTerms(schema: Schema | undefined, path: string[] = [], out: FlowTerm[] = []) {
  if (!schema || typeof schema !== 'object') return out
  if (path.length && (!schema.properties || path.length === 2)) {
    const { properties: _properties, required: _required, type: _type, ...tests } = schema
    out.push({ path, tests })
  }
  for (const [k, v] of entries(schema.properties)) schemaTerms(v, [...path, k], out)
  for (const group of ['allOf', 'anyOf', 'oneOf'] as const)
    for (const child of schema[group] ?? []) schemaTerms(child, path, out)
  return out
}
function refs(code: unknown) {
  return {
    actors: captures(code, /['"](character:[\w:-]+)['"]/gu),
    locations: captures(code, /['"](location:[\w:-]+)['"]/gu),
    projects: captures(code, /['"](proj:[\w:-]+)['"]/gu),
    events: captures(code, /['"](evt:[\w:-]+)['"]/gu),
    activities: captures(code, /activityKey\s*===?\s*['"]([^'"]+)['"]/gu),
  }
}
function compatible(stage: FlowStageDeclaration, key: string, test: (value: FlowValue) => boolean) {
  if (!stage.when || !Object.hasOwn(stage.when, key)) return true
  const allowed = stage.when[key]!
  return (Array.isArray(allowed) ? allowed : [allowed]).some(test)
}

// 只推断同一状态上的字面量约束，不执行作者的条件函数。
function stageWindow(code: string, stage: FlowStageDeclaration) {
  const tests = [
    ...code.matchAll(
      /\b(?:pub|truth\.public)(?:\.([\w$]+)|\[\s*['"]([^'"]+)['"]\s*\])\)?\s*(===?|!==?|>=?|<=?)\s*(?:'([^']*)'|"([^"]*)"|(true|false|-?\d+(?:\.\d+)?)(?![\w.]))/gu,
    ),
  ]
  return Object.keys(stage.when ?? {}).every(key =>
    compatible(stage, key, value =>
      tests.every(([, dot, bracket, op, single, double, literal]) => {
        if ((dot ?? bracket) !== key) return true
        const rhs = single ?? double ?? (literal === 'true' ? true : literal === 'false' ? false : Number(literal))
        if (op === '===' || op === '==') return value === rhs
        if (op === '!==' || op === '!=') return value !== rhs
        if (typeof value !== 'number' || typeof rhs !== 'number') return true
        return op === '>' ? value > rhs : op === '>=' ? value >= rhs : op === '<' ? value < rhs : value <= rhs
      }),
    ),
  )
}
function stageKnowledgeMatches(stage: FlowStageDeclaration, schema?: Schema, path: string[] = []): boolean {
  if (!schema) return true
  if ((path.length === 2 && ['public', 'self'].includes(path[0]!)) || (path.length === 1 && !schema.properties)) {
    if (
      !compatible(
        stage,
        path.at(-1)!,
        value =>
          (schema.const === undefined || schema.const === value) &&
          (!schema.enum || schema.enum.includes(value)) &&
          (typeof value !== 'number' ||
            (value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity))),
      )
    )
      return false
  }
  const possible = (child: Schema) => stageKnowledgeMatches(stage, child, path)
  return (
    entries(schema.properties).every(([key, child]) => stageKnowledgeMatches(stage, child, [...path, key])) &&
    (!schema.allOf || schema.allOf.every(possible)) &&
    (!schema.anyOf || schema.anyOf.some(possible)) &&
    (!schema.oneOf || schema.oneOf.some(possible))
  )
}
function inWindow(code: string, p: FlowPhase) {
  if (p.stage) return stageWindow(code, p.stage)
  if (p.n == null) return true
  const tests = [...code.matchAll(/\b(?:pub|truth\.public)\.(phase|slot)\)?\s*(===?|>=?|<=?)\s*(\d+)/gu)]
  return tests.every(([, k, op, v]) => {
    const lo = k === 'phase' ? p.n : p.from,
      hi = k === 'phase' ? p.n : p.to
    if (lo == null || hi == null || !v) return false
    return op === '>'
      ? hi > +v
      : op === '>='
        ? hi >= +v
        : op === '<'
          ? lo < +v
          : op === '<='
            ? lo <= +v
            : lo <= +v && hi >= +v
  })
}
function expanded(code: string, helpers: Table<string>) {
  const seen = new Set()
  let text = code
  function visit(s: string) {
    for (const key of captures(s, /\b([a-zA-Z_$][\w$]*)\s*\(/gu)) {
      if (!Object.hasOwn(helpers, key) || seen.has(key)) continue
      seen.add(key)
      text += '\n' + helpers[key]
      visit(helpers[key]!)
    }
  }
  visit(code)
  return text
}
function access(code: string, script: ScriptData, states: State[], rewards: (string | undefined)[]) {
  const reads = [],
    writes = []
  const text = expanded(code, script.helpers).replace(/\/\/[^\n]*/gu, '')
  const literal = (token: string) =>
    token.startsWith('KEYS.')
      ? script.constants.KEYS?.[token.slice(5)]
      : /^['"]/u.test(token)
        ? token.slice(1, -1)
        : typeof script.constants[token] === 'string'
          ? script.constants[token]
          : undefined
  for (const m of text.matchAll(/\[\s*(KEYS\.\w+|[A-Z][A-Z_0-9]*)\s*\](?!\s*:)/gu)) reads.push(literal(m[1]!))
  for (const m of text.matchAll(
    /\b(?:public|pub|livePub|self|own|characters\[[^\]]+\])\??(?:\.(\w+)|\.?\[['"]([^'"]+)['"]\])/gu,
  ))
    reads.push(m[1] ?? m[2])
  for (const m of text.matchAll(
    /\bkey\s*:\s*(KEYS\.\w+|[A-Z][A-Z_0-9]*|['"][\w:-]+['"]|attrKey)\s*,\s*value\s*[:,}]/gu,
  )) {
    const prefix = text.slice(text.lastIndexOf('{', m.index), m.index)
    if (prefix.includes('observerId')) continue
    if (m[1] === 'attrKey') writes.push(...rewards)
    else writes.push(literal(m[1]!))
  }
  if (text.includes('[attrKey]')) reads.push(...rewards)
  const valid = (a: (string | undefined)[]) => unique(a).filter(key => states.some(s => s.key === key))
  return { reads: valid(reads), writes: valid(writes) }
}

// 只识别有源码依据的分支，保留未化简的裁定与解锁表达式供核对。
function decisions(helpers: Table<string>) {
  const summary = helpers.summarizePhaseResult ?? ''
  const graduation = helpers.graduationOptionsFor ?? ''
  const sections = Object.fromEntries(
    [...summary.matchAll(/if \(phase === (\d+)\) \{([\s\S]+?)\n  \}/gu)].map(([, n, body]) => [n!, body!.trim()]),
  )
  const outcomes = []
  for (const match of summary.matchAll(/academyOutcome = '([^']+)';\s*(?:let )?academyLabel = '([^']+)'/gu)) {
    const prefix = summary.slice(0, match.index)
    const condition = prefix.slice(prefix.lastIndexOf('if (')).match(/^if \(([^{}]+)\) \{\s*$/u)?.[1]
    outcomes.push({ id: match[1]!, label: match[2]!, condition: compact(condition) })
  }
  outcomes.sort((a, b) => Number(!a.condition) - Number(!b.condition))
  const choices = []
  for (const [, test, id, label] of graduation.matchAll(
    /(?:if \((\w+)\.length\) \{\s*)?options\.push\(\{\s*choiceId: '([^']+)',\s*label: '([^']+)'/gu,
  )) {
    const condition = test ? graduation.split('const ' + test + ' = ')[1]?.split(';')[0] : ''
    choices.push({ id: id!, label: label!, test, condition: compact(condition) })
  }
  return { sections, outcomes, choices, graduation, summary }
}
function extractPhaseLabels(source: string) {
  const labels: Table<string> = Object.create(null)
  const initMatch = source.match(
    /initialize\s*\([^)]*\)\s*\{[\s\S]*?phase\s*:\s*['"]([^'"]+)['"][\s\S]*?phaseLabel\s*:\s*['"]([^'"]+)['"]/u,
  )
  if (initMatch) labels[initMatch[1]!] = initMatch[2]!
  for (const m of source.matchAll(/phaseLabel\s*=\s*['"]([^'"]+)['"][\s\S]{0,420}?phase\s*:\s*['"]([^'"]+)['"]/gu))
    labels[m[2]!] = m[1]!
  return labels
}
function extractBeatContent(applyCode: string) {
  const notices = []
  const ternary = applyCode.match(
    /sceneNotice\s*:\s*world\.locationId\s*===?\s*['"]([^'"]+)['"]\s*\?\s*['"]([^'"]+)['"]\s*:\s*['"]([^'"]+)['"]/u,
  )
  if (ternary) {
    notices.push({ locationId: ternary[1], text: ternary[2] }, { fallback: true, text: ternary[3] })
  } else {
    for (const m of applyCode.matchAll(/\b(?:sceneNotice|notice)\s*:\s*['"]([^'"]+)['"]/gu))
      notices.push({ text: m[1] })
  }
  const stimuli = []
  for (const m of applyCode.matchAll(
    /characterId\s*:\s*['"]([^'"]+)['"][\s\S]{0,120}?kind\s*:\s*['"]([^'"]+)['"][\s\S]{0,120}?text\s*:\s*['"]([^'"]+)['"]/gu,
  ))
    stimuli.push({ characterId: m[1], kind: m[2], text: m[3] })
  return { notices, stimuli }
}
function deriveDocTitle(
  text: string | undefined,
  doc: DocumentRecord | undefined,
  characters: Character[],
  keywords: string[] | undefined,
) {
  const lines = String(text ?? '')
    .split(/\r?\n/u)
    .map(x => x.trim())
    .filter(Boolean)
  const heading = lines.find(x => /^#+\s+/u.test(x))
  if (heading) return heading.replace(/^#+\s+/u, '').slice(0, 32)
  if (doc?.audience === 'character_private' && doc.characterIds?.length === 1) {
    const owner = characters.find(c => c.characterId === doc.characterIds?.[0])?.displayName
    const kw = (keywords ?? []).slice(0, 2).join('、')
    if (owner) return owner + ' · 专属设定' + (kw ? '（' + kw + '等）' : '')
  }
  const first = lines.find(x => !x.startsWith('【') && !x.startsWith('-')) ?? lines[0] ?? ''
  const cleaned = first.replace(/^【[^】]+】\s*/u, '').replace(/`([^`]+)`/gu, '$1')
  const clause = cleaned.split(/[。！？：:]/u)[0]?.trim() ?? ''
  if (clause.length >= 4 && clause.length <= 26) return clause
  if (clause.length > 26) return clause.slice(0, 24) + '…'
  return (doc?.documentId ?? '').replace(/^document:/u, '')
}
function inside(root: string, target: string) {
  const rel = relative(root, target)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}
function parseFlow(raw: unknown, notes: string[]): FlowDeclaration {
  function invalid(path: string, expected: string) {
    notes.push('creator-flow.json · ' + path + ' 应为' + expected + '，已忽略')
    return undefined
  }
  const record = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v)
  const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim()
  const scalar = (v: unknown): v is FlowValue => typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v)
  function rows<T>(v: unknown, path: string, parse: (item: unknown, path: string) => T | undefined): T[] {
    if (v === undefined) return []
    if (!Array.isArray(v)) {
      invalid(path, '数组')
      return []
    }
    return v.flatMap((item, i) => {
      const row = parse(item, path + '[' + i + ']')
      return row === undefined ? [] : [row]
    })
  }
  function table<T>(v: unknown, path: string, valid: (value: unknown) => value is T): Table<T> {
    if (!record(v)) {
      invalid(path, '对象')
      return {}
    }
    return Object.fromEntries(
      entries(v).flatMap(([key, value]) => {
        if (text(key) && valid(value)) return [[key, value]]
        invalid(path + '.' + key, '有效的键和值')
        return []
      }),
    )
  }
  function optional(o: Fields, path: string, keys: string[]) {
    const fields: Table<string> = {}
    for (const key of keys) {
      const v = o[key]
      if (text(v)) fields[key] = v
      else if (v !== undefined) invalid(path + '.' + key, '非空文本')
    }
    return fields
  }
  const strings = (v: unknown, path: string) =>
    unique(rows(v, path, (x, at) => (text(x) ? x : invalid(at, '非空文本'))))
  function event(v: unknown, path: string) {
    if (!record(v) || !text(v.title)) return invalid(path + '.title', '非空文本')
    return {
      title: v.title,
      ...optional(v, path, ['id', 'summary', 'condition', 'locationId']),
      ...(v.variables !== undefined && { variables: strings(v.variables, path + '.variables') }),
      ...(v.characterIds !== undefined && { characterIds: strings(v.characterIds, path + '.characterIds') }),
    }
  }
  if (!record(raw)) {
    invalid('顶层', '对象')
    return {}
  }
  const ids = new Set<string>()
  const flow: FlowDeclaration = {}
  if (raw.labels !== undefined) flow.labels = table(raw.labels, 'labels', text)
  if (raw.stages !== undefined)
    flow.stages = rows<FlowStageDeclaration>(raw.stages, 'stages', (v, path) => {
      if (!record(v) || !text(v.id) || !text(v.title)) return invalid(path, '含非空 id 和 title 的阶段对象')
      if (ids.has(v.id)) {
        notes.push('creator-flow.json · 阶段 id 重复 ' + v.id + '，保留首次声明')
        return
      }
      ids.add(v.id)
      const stage: FlowStageDeclaration = {
        id: v.id,
        title: v.title,
        ...optional(v, path, ['kind', 'summary', 'range']),
      }
      for (const key of ['activities', 'documents', 'variables'] as const)
        if (v[key] !== undefined) stage[key] = strings(v[key], path + '.' + key)
      if (v.when !== undefined)
        stage.when = table(
          v.when,
          path + '.when',
          (x): x is FlowValue | FlowValue[] => scalar(x) || (Array.isArray(x) && x.length > 0 && x.every(scalar)),
        )
      if (v.next !== undefined)
        stage.next = rows(v.next, path + '.next', (x, at) => {
          if (text(x)) return x
          if (!record(x) || !text(x.to)) return invalid(at, '目标标识或含 to 的对象')
          return { to: x.to, ...optional(x, at, ['label', 'condition']) }
        })
      if (v.milestones !== undefined)
        stage.milestones = rows(v.milestones, path + '.milestones', (x, at) => {
          const item = event(x, at)
          if (item && record(x)) return { ...item, ...optional(x, at, ['kind', 'activityKey']) }
        })
      if (v.schedules !== undefined)
        stage.schedules = rows(v.schedules, path + '.schedules', (x, at) => {
          if (!record(x) || !text(x.slot) || !record(x.places)) return invalid(at, '含 slot 和 places 的日程对象')
          return { slot: x.slot, places: table(x.places, at + '.places', text) }
        })
      return stage
    })
  if (raw.endings !== undefined)
    flow.endings = rows(raw.endings, 'endings', (v, path) => {
      const item = event(v, path)
      if (!item || !record(v)) return
      return {
        ...item,
        ...optional(v, path, ['group']),
        ...(v.from !== undefined && { from: text(v.from) ? v.from : strings(v.from, path + '.from') }),
      }
    })
  return flow
}
function scan(root: string, pack?: CompiledWorldPackV5) {
  const notes: string[] = []
  function pathFor(file: string | undefined) {
    if (!file || typeof file !== 'string') return
    const path = resolve(root, file)
    if (!inside(root, path)) {
      notes.push(file + ' · 跳过包外路径')
      return
    }
    if (!existsSync(path)) return
    const actual = realpathSync(path)
    if (inside(root, actual)) return actual
    notes.push(file + ' · 跳过包外路径')
  }
  const read = (file: string | undefined) => {
    const path = pathFor(file)
    return path ? readFileSync(path, 'utf8') : undefined
  }
  function json<T extends object = Fields>(file: string): T {
    const raw = read(file)
    if (raw == null) return {} as T
    try {
      return JSON.parse(raw.replace(/^\uFEFF/u, '')) ?? {}
    } catch {
      notes.push(file + ' · 无法解析')
      return {} as T
    }
  }
  function list(dir: string, ext: string) {
    const path = pathFor(dir)
    return path
      ? readdirSync(path, { withFileTypes: true })
          .filter(f => f.isFile() && f.name.endsWith(ext))
          .map(f => dir + '/' + f.name)
          .sort()
      : []
  }
  function readFlow() {
    const file = 'creator-flow.json'
    try {
      const path = pathFor(file)
      if (!path) return
      if (!lstatSync(path).isFile()) {
        notes.push(file + ' · 不是普通文件，已忽略')
        return
      }
      return parseFlow(JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, '')), notes)
    } catch {
      notes.push(file + ' · 无法读取或解析 JSON，已沿用自动探测')
    }
  }
  // Reuse the project parsers without calling readProject/ruleSources, which would reload
  // author scripts outside this scanner's isolated reader and locked asset snapshot.
  function readEdits() {
    try {
      return ruleEdits(root)
    } catch (error) {
      notes.push(rulesFile + ' · ' + (error instanceof Error ? error.message : '无法读取规则草稿'))
      return freshEdits()
    }
  }
  const flow = readFlow()
  const stages = flow?.stages ?? []
  const manifest = json<Manifest>('worldpack.source.json')
  const selected = !!pack || manifest.sourceSchemaVersion === 'worldpack-source/v5'
  if (!selected) notes.push('源包清单未完成，仅按草稿文件推断流程')
  const plugins = pack ? pack.plugins : manifest.plugins
  const assets = new Set(pack ? pack.assets.map(asset => asset.path) : manifest.assetFiles)
  const enabled = (id: string) => !selected || !!plugins?.[id]
  const declared = (file: string) => !selected || assets.has(file)
  // Keep an incomplete configuration visible as a diagnostic. Never substitute an old default file.
  function configOrNote<T extends object>(file: string, loadConfig: () => T | undefined): T {
    try {
      return loadConfig() ?? ({} as T)
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error
      const { message } = error
      notes.push(file + ' · ' + (error instanceof SyntaxError ? '无法解析 JSON' : message))
      return {} as T
    }
  }
  const assetJson = <T extends object>(file: string): T => {
    if (!declared(file)) return {} as T
    return pack ? configOrNote(file, () => JSON.parse(lockedPackAsset(root, pack, file)) as T) : json<T>(file)
  }
  const world =
    pack?.content.world ?? json<{ title?: string; description?: string }>(manifest.worldFile ?? 'world.json')
  const group = <T>(key: string, plural = key + 's', fallback = plural): T[] => {
    const rows = pack?.content[plural as keyof typeof pack.content]
    if (Array.isArray(rows)) return [...rows] as T[]
    const files = manifest[key + 'Files']
    return (Array.isArray(files) ? files : [fallback + '.json']).flatMap(f => json<Table<T[]>>(f)[plural] ?? [])
  }
  const characters = group<Character>('character'),
    locations = group<{ locationId: string; name: string }>('location'),
    scenes = group<{ sceneId: string; locationId: string; participantIds?: string[] }>('scene'),
    entities = group<{ entityId: string; name: string }>('entity', 'entities')
  const playerSlots = group<{ characterId: string }>('playerSlot', 'playerSlots', 'player-slots'),
    documents = group<DocumentRecord>('document')
  const playerId = playerSlots[0]?.characterId ?? characters.find(c => c.controllerClass === 'manual')?.characterId
  const characterIds = characters.map(c => c.characterId)
  const drafts = list('creator-activities', '.json').map(file => ({
    file,
    data: json<{ key?: string; title?: string }>(file),
  }))
  const activityFiles = enabled('pack-scripts')
    ? ['scripts/activity.js', ...list('scripts/activities', '.js')].filter(file => declared(file) && pathFor(file))
    : []
  const activityKeys = activityFiles.map(file => basename(file, '.js'))
  function scriptSource(file: string) {
    if (!declared(file)) return
    return pack ? lockedPackAsset(root, pack, file) : read(file)
  }
  function load(file: string | undefined, kind: string, phases: number[] = []) {
    if (!file) return null
    const source = scriptSource(file)
    return source == null ? null : sandbox(file, source, { kind, playerId, characterIds, activityKeys, phases }, notes)
  }
  const gameplay = pack ? pack.scripts?.gameplay : manifest.scripts?.gameplay
  // Generated closures use variable keys from the plan. Scanning their JS text
  // cannot recover these edges, and a saved draft may supersede a published plan.
  function interactionPlan(): { file: string; draft: InteractionsDraft } | undefined {
    const saved = pathFor(interactionsFile)
    if (!saved && gameplay?.entry !== gameplayFile) return
    try {
      const script = gameplay?.entry === gameplayFile ? scriptSource(gameplayFile) : undefined
      const { mode, generated } = inspectInteractionSource(gameplay, script ?? null)
      if (mode !== 'managed') {
        if (saved) notes.push(interactionsFile + ' · 存在手写脚本，未覆盖已选玩法的状态因果')
        return
      }
      if (saved) return { file: interactionsFile, draft: parseInteractionsDraft(json(interactionsFile)) }
      if (generated) return { file: gameplayFile, draft: generated.draft }
    } catch (error) {
      notes.push(interactionsFile + ' · 草稿未计入状态因果 · ' + (error instanceof Error ? error.message : '无法解析'))
    }
  }
  const interaction = interactionPlan()
  const scripts = [
    interaction ? null : load(gameplay?.entry ?? (selected ? undefined : gameplayFile), 'gameplay'),
    enabled('pack-scripts') ? load('scripts/status.js', 'statusScript') : null,
  ].filter(s => s !== null)
  const calendar = scripts.find(s => s.extra.calendar)?.extra.calendar ?? []
  const skeleton = stages.length
    ? stages.map((stage, i) => ({ stage, n: i + 1, title: stage.title, slots: [] }))
    : calendar.length
      ? calendar
      : [{ title: '全包 · 未识别阶段边界', slots: [] }]
  const phases: FlowPhase[] = skeleton.map(p => ({
    ...p,
    knowledge: [],
    total: 0,
    wakes: [],
    reflections: [],
    variables: [],
  }))
  const states: State[] = [],
    projects: Project[] = [],
    events: FlowEvent[] = [],
    operations: FlowNode[] = [],
    restrictions: FlowNode[] = [],
    activityHooks: FlowNode[] = [],
    nodes: FlowNode[] = []
  const main = scripts.find(s => s.extra.calendar) ?? scripts[0]
  const rules: RuleInfo = decisions(main?.helpers ?? {})
  rules.file = main?.file
  rules.boundaries = main?.constants.PHASE_BOUNDARY_SLOTS
  rules.milestone = main?.helpers.milestoneAvailable
  rules.confirm = main?.source.includes('boundary && parameters.confirmTransition !== true')
  rules.settlement = main?.source.match(
    /if \(curSlot >= Number\(evt\.deadlineSlot\)\) \{[\s\S]+?nextActiveEventKey = [^;]+;/u,
  )?.[0]
  for (const p of calendar) {
    const condition = rules.sections[p.n]?.match(
      /festivalDone >= (\d+) \|\| \(festivalDone >= (\d+) && club >= (\d+)\)/u,
    )
    const guide = p.guide?.match(/乐社\s*≥\s*(\d+)\s*或/u)
    if (condition && guide && guide[1] === condition[3] && Number(condition[2]) > 0)
      notes.push(
        '阶段 ' +
          p.n +
          ' · 指引写“' +
          guide[0] +
          '…”，结算要求完成 ' +
          condition[1] +
          ' 项，或至少完成 ' +
          condition[2] +
          ' 项且乐社 ≥ ' +
          condition[3] +
          '。仅达到分数不足以优胜。',
      )
  }
  for (const s of scripts) {
    const def = s.api.definition ?? s.api
    const init = s.extra.initial ?? {}
    for (const state of def.states ?? def.statuses ?? []) {
      const initial =
        state.owner === 'public'
          ? init.public?.[state.key]
          : playerId
            ? init.characters?.[playerId]?.[state.key]
            : undefined
      states.push({ ...state, file: s.file, initial })
    }
    for (const [id, item] of entries(init.public?.projects)) projects.push({ ...item, id, file: s.file })
    for (const [id, item] of entries(init.public?.['world-events'])) events.push({ ...item, id, file: s.file })
  }
  const edits = readEdits()
  for (const variable of edits.variables) {
    const state = { ...variable, owner: 'public', alwaysKnown: variable.alwaysKnown !== false, file: rulesFile }
    const index = states.findIndex(s => s.key === state.key && s.owner === 'public')
    if (index < 0) states.push(state)
    else states[index] = state
  }
  if (interaction) {
    const { draft, file } = interaction
    for (const v of draft.variables ?? []) {
      if (states.some(s => s.key === v.key)) {
        notes.push(file + ' · 状态定义重复，请检查 ' + v.key)
        continue
      }
      states.push({
        ...managedStatusDeclaration(v),
        label: v.label,
        initial: v.initial,
        file,
        interactionTab: 'variables',
      })
    }
    const access = new Map<string, { reads: string[]; writes: string[] }>()
    for (const use of interactionStateUses(draft)) {
      const row = access.get(use.id) ?? { reads: [], writes: [] }
      const side = use.access === 'read' ? row.reads : row.writes
      if (!side.includes(use.key)) side.push(use.key)
      access.set(use.id, row)
    }
    for (const a of draft.interactions) {
      const node: FlowNode = {
        kind: '操作',
        id: a.id,
        interactionTab: 'interactions',
        label: a.label,
        file,
        check: a.when,
        whenToUse: a.allowNpc ? (a.npcHint ?? a.label) : undefined,
        ui: { label: a.label, targetKind: a.targetKind, group: a.group ?? '日常互动' },
        ...(access.get(a.id) ?? { reads: [], writes: [] }),
      }
      nodes.push(node)
      operations.push(node)
    }
    for (const lock of draft.travelLocks) {
      const node: FlowNode = {
        kind: '限制',
        id: lock.id,
        interactionTab: 'travelLocks',
        label: lock.rejectMessage,
        file,
        operations: ['move'],
        check: lock.condition,
        reads: access.get(lock.id)?.reads ?? [],
      }
      nodes.push(node)
      restrictions.push(node)
    }
  }
  const eventFile = 'world-events.json'
  const worldEvents: { rules?: EventRule[]; grants?: EventGrant[] } = enabled('official-world-events')
    ? assetJson(eventFile)
    : {}
  const eventRules = new Map<string, { file: string; rule: EventRule }>()
  for (const [file, rows] of [
    [eventFile, worldEvents.rules],
    [rulesFile, edits.events],
  ] as const) {
    if (rows === undefined) continue
    if (!Array.isArray(rows)) {
      notes.push(file + ' · 世界事件清单无效')
      continue
    }
    for (const rule of rows) {
      if (typeof rule?.id !== 'string' || typeof rule.type !== 'string') {
        notes.push(file + ' · 跳过无效的世界事件')
        continue
      }
      eventRules.set(rule.id, { file, rule })
    }
  }
  if (worldEvents.rules !== undefined || edits.events.length)
    worldEvents.rules = [...eventRules.values()].map(row => row.rule)
  if (edits.grants !== undefined) worldEvents.grants = edits.grants
  const rewards = unique(projects.flatMap(p => values(p.milestones).map(m => m.rewardAttr)))
  function analyze(
    s: ScriptData,
    kind: string,
    id: string,
    code: string,
    meta: Partial<FlowNode> = {},
    attrs: (string | undefined)[] = rewards,
    anchor = code,
  ) {
    const node: FlowNode & { events: string[] } = {
      events: [],
      file: s.file,
      kind,
      id,
      ...meta,
      ...access(code, s, states, attrs),
    }
    const index = s.source.indexOf(anchor)
    if (index >= 0 && anchor) node.line = s.source.slice(0, index).split('\n').length
    const full = expanded(code, s.helpers)
    node.events = refs(full).events
    if (full.includes('nextActiveEventKey = evt.id')) node.eventWrites = events.map(e => e.id)
    nodes.push(node)
    return node
  }
  const claimed = new Set(stages.flatMap(stage => stage.activities ?? []))
  const belongs = (key: string, p: FlowPhase) => !claimed.has(key) || p.stage?.activities?.includes(key)
  const phaseMatches = (phase: number | undefined, p: FlowPhase) =>
    !phase || !p.n || (p.stage ? compatible(p.stage, 'phase', value => value === phase) : phase === p.n)
  const managed = new Map<string, { file: string; graph: ParsedGraph }>()
  const activities = activityFiles.flatMap(file => {
    const s = load(
      file,
      'activityScript',
      calendar.map(p => p.n),
    )
    if (!s) return []
    const { api, constants: c } = s
    const definition = api.definition ?? {}
    const key = definition.key ?? basename(file, '.js')
    const graph = generatedActivity(s.source)
    const editable = graph?.key === key && activityScriptPath(key) === file
    if (editable) managed.set(key, { file, graph })
    const advertised = s.source.split('const BEATS')[0]!.match(/(\d+)\s*幕/u)?.[1]
    if (c.BEATS && advertised && Number(advertised) !== c.BEATS.length)
      notes.push('序章脚本注释标称 ' + advertised + ' 幕，实际只定义了 ' + c.BEATS.length + ' 幕')
    const a = {
      file,
      key,
      ...(editable && { editable: true }),
      definition,
      title: definition.title ?? key,
      phases: api.phases ?? [],
      phaseLabels: extractPhaseLabels(s.source),
      operations: definition.operations ?? [],
      points: definition.points ?? [],
      canStart: !!api.canStart,
      autoStart: !!api.autoStart,
      start: api.canStart ?? api.autoStart,
      match: s.helpers.matchNextCue,
      locations: unique([...(c.ALLOWED_LOCATIONS ?? []), ...refs(api.canStart).locations]),
      links: s.extra.links ?? [],
      beats: c.BEATS ?? [],
      cues: [] as ActivityCue[],
      outreach: compact(s.source.match(/const outreachAgreed\s*=\s*([^;]+)/u)?.[1]),
    }
    for (const cue of c.CUES ?? []) {
      const code = cue.test ?? ''
      const info = refs(code)
      const node = analyze(s, '幕启', cue.id, code, { label: cue.label, check: code })
      if (a.match) node.reads = unique([...node.reads, ...access(a.match, s, states, rewards).reads])
      a.cues.push({
        ...cue,
        ...info,
        reads: node.reads,
        phases: phases
          .filter(
            p =>
              belongs(key, p) &&
              inWindow(code, p) &&
              info.events.every(id => {
                const ev = events.find(e => e.id === id)
                return phaseMatches(ev?.phase, p)
              }),
          )
          .map(p => p.n),
      })
    }
    if (editable) return [a]
    for (const [name, code] of entries(api))
      if (typeof code === 'string' && /=>|\{/u.test(code)) {
        const node = analyze(s, '活动', key + '.' + name, code, { label: a.title })
        if (!node.reads.length && !node.events.length && !node.writes?.length) nodes.pop()
      }
    return [a]
  })
  for (const { file, data } of drafts) {
    try {
      const graph = parseGraph(data)
      if (file !== 'creator-activities/' + graph.key + '.json') throw new TypeError('活动键与文件名不一致')
      if (!managed.has(graph.key) && pathFor(activityScriptPath(graph.key)))
        throw new TypeError('同名脚本未由编辑器接管')
      managed.set(graph.key, { file, graph })
    } catch (error) {
      notes.push(file + ' · 草稿未计入状态因果 · ' + (error instanceof Error ? error.message : '无法解析'))
    }
  }
  for (const [key, { graph, file }] of managed) {
    for (const owner of graphReferences(graph)) {
      const condition = conditionReferences(owner.condition, owner.autoStart, owner.canStart)
      const target = owner.ruling?.target.kind === 'world' ? owner.ruling.target.ref : undefined
      const reads = unique([...condition.map(({ use }) => (use.kind === 'world' ? use.ref : undefined)), target])
      const writes = unique([owner.effect?.kind === 'world' ? owner.effect.ref : undefined, target])
      if (!reads.length && !writes.length) continue
      const point = owner.autoStart ? 'autoStart' : owner.canStart ? 'canStart' : owner.id
      nodes.push({
        kind: '活动',
        activityKey: key,
        point,
        id: key + '.' + point + (owner.effectIndex === undefined ? '' : '.' + owner.effectIndex),
        label: graph.title + ' › ' + (owner.canStart ? '开始资格' : owner.autoStart ? '自动开始' : owner.label),
        file,
        reads,
        writes,
        check: owner.condition,
      })
    }
    if (graph.graphVersion === 2)
      for (const node of graph.nodes) {
        if ((node.kind !== 'effect' && node.kind !== 'auto') || !node.reveals?.length) continue
        nodes.push({
          kind: '活动',
          activityKey: key,
          point: node.id,
          id: key + '.' + node.id + '.reveals',
          label: graph.title + ' › ' + node.title + ' › 告知',
          file,
          reads: unique(node.reveals.map(r => r.key)),
        })
      }
  }
  if (
    drafts.length ||
    interaction ||
    managed.size ||
    edits.variables.length ||
    edits.events.length ||
    edits.grants ||
    edits.tempo ||
    edits.pacing.length
  )
    notes.push(
      '状态因果按已选源文件与可解析的编辑器草稿合并，同名草稿优先。仅列可识别的读写，未列出不代表规则未编译或不会触发。',
    )
  for (const s of scripts) {
    const def = s.api.definition ?? s.api
    for (const [kind, items, dest] of [
      ['操作', def.operations, operations],
      ['限制', def.restrictions, restrictions],
      ['活动钩子', def.activityHooks, activityHooks],
    ] as const) {
      for (const item of items ?? []) {
        const id = item.id ?? [item.activityKey, item.point].join('.')
        const functions = Object.values<unknown>(item).filter(
          (v): v is string => typeof v === 'string' && /=>|\{/u.test(v),
        )
        const code = functions.join('\n')
        const links = activities.find(a => a.key === item.activityKey)?.links
        const attrs = links?.map(
          l => projects.find(p => p.id === l.projectId)?.milestones?.[l.milestoneKey]?.rewardAttr,
        )
        const node = analyze(
          s,
          kind,
          id,
          code,
          {
            label: item.ui?.label ?? item.label,
            whenToUse: item.npc?.whenToUse,
            messages: captures(code, /message\s*:\s*['"`]([^'"`\n]+)['"`]/gu),
            ui: item.ui,
            activityKey: item.activityKey,
            point: item.point,
            operations: item.operations,
          },
          attrs?.length ? attrs : rewards,
          functions[0],
        )
        if (item.check) node.check = item.check
        if (item.activityKey) node.targetSlot = code.match(/key: KEYS\.slot, value: (\d+)/u)?.[1]
        if (code.includes('graduationOptionsFor')) rules.departure = item.resolve
        dest.push(node)
      }
    }
    for (const [name, code] of entries(s.api)) {
      if (
        typeof code === 'string' &&
        /=>|\{/u.test(code) &&
        !['initialize', 'initializeState', 'validateState', 'combineChanges'].includes(name)
      )
        analyze(s, '玩法', name, code)
    }
  }
  const pacingFile = 'scripts/pacing.js'
  let pacingSource = enabled('official-pacing') ? scriptSource(pacingFile) : undefined
  let tempo = false
  if (edits.tempo || edits.pacing.length) {
    try {
      if (pacingSource == null && pathFor(pacingFile)) throw new TypeError('已有节奏脚本未启用或不可读')
      pacingSource = pacingDraftSource(pacingSource ?? '', edits)
      tempo = !!edits.tempo
    } catch (error) {
      notes.push(rulesFile + ' · 节奏草稿未计入状态因果 · ' + (error instanceof Error ? error.message : '无法解析'))
    }
  }
  const pacing =
    pacingSource == null
      ? null
      : sandbox(
          pacingFile,
          pacingSource,
          { kind: 'pacingScript', playerId, characterIds, activityKeys, phases: [] },
          notes,
        )
  const definition: Definition = pacing?.api.definition ?? {}
  const beats = entries(pacing?.api.beats).map(([id, beat]) => {
    const code = [beat.when, beat.apply].join('\n')
    const node = analyze(pacing!, '节拍', id, code, { check: beat.when }, rewards, beat.when)
    const hints = captures(beat.when, /\[\s*['"]([^'"]+)['"]\s*,/gu).filter(
      h => !/^(?:location|character|entity|proj|evt|scene|document):/u.test(h),
    )
    const actors = unique([
      ...refs(code).actors,
      ...characters.filter(c => c.displayName && code.includes(c.displayName)).map(c => c.characterId),
    ])
    const preview = extractBeatContent(beat.apply ?? '')
    return {
      id,
      ...definition.beats?.[id],
      ...beat,
      hints,
      actors,
      preview,
      reads: node.reads,
      phases: phases.filter(p => inWindow(beat.when, p)).map(p => p.n),
    }
  })
  if (definition.stagnation?.progress?.statuses)
    nodes.push({
      kind: '节奏',
      id: 'stagnation.progress',
      file: tempo ? rulesFile : pacing!.file,
      reads: definition.stagnation.progress.statuses,
    })
  for (const { file, rule } of eventRules.values()) {
    const time = rule.when?.crossesPackTime
    nodes.push({
      kind: '世界事件',
      id: rule.id,
      file,
      reads: unique([time?.dayKey, time?.slotKey]),
      writes: unique([rule.set?.key]),
    })
  }
  if (Array.isArray(worldEvents.grants))
    for (const grant of worldEvents.grants) {
      if (typeof grant?.effect?.key !== 'string') continue
      nodes.push({
        kind: '事件订阅',
        id: grant.plugin + '/' + grant.type,
        file: edits.grants === undefined ? eventFile : rulesFile,
        reads: [],
        writes: [grant.effect.key],
      })
    }
  const autonomyFile = plugins?.['official-autonomy']?.config ?? 'autonomy.json'
  type FlowAutonomy = {
    characters?: {
      characterId: string
      triggers?: FlowTrigger[]
      interactions?: string[]
      everyPlayerTurns?: number
      opportunities?: number
    }[]
  }
  const autonomy: FlowAutonomy = pack
    ? configOrNote(autonomyFile, () => loadAutonomySource(root, pack)?.config as FlowAutonomy | undefined)
    : enabled('official-autonomy')
      ? assetJson(autonomyFile)
      : {}
  const reflectionFile = 'cognition-reflection.json'
  const reflection: { triggers?: readonly FlowTrigger[]; maxCallsPerCycle?: number } =
    pack && declared(reflectionFile)
      ? configOrNote(reflectionFile, () => loadReflectionConfig(root, pack, officialPolicies.parseReflectionConfig))
      : assetJson(reflectionFile)
  const wakes = (autonomy.characters ?? []).flatMap(c =>
    (c.triggers ?? []).map((t, i) => ({ ...t, actor: c.characterId, index: i })),
  )
  const reflections = (reflection.triggers ?? []).map((t, index) => ({ ...t, index }))
  const config = assetJson<{ entries?: Entry[]; maximumCharacters?: number }>('knowledge.json')
  let overlay: ReturnType<typeof knowledgeOverlay>
  try {
    if (pathFor('creator-knowledge.json')) overlay = knowledgeOverlay(root)
  } catch (error) {
    notes.push(
      'creator-knowledge.json · 知识草稿未计入状态因果 · ' + (error instanceof Error ? error.message : '无法读取'),
    )
  }
  const budget = overlay?.maximumCharacters ?? config.maximumCharacters
  const changes = new Map(overlay?.rows.map(row => [row.documentId, row]))
  const configured = (config.entries ?? []).filter(e => !changes.has(e.documentId))
  for (const row of changes.values())
    if (row.delivery) configured.push({ documentId: row.documentId, ...row.delivery } as Entry)
  const mounted = new Set(stages.flatMap(stage => stage.documents ?? []))
  const extraDocs: Entry[] = documents
    .filter(doc => mounted.has(doc.documentId) && !configured.some(k => k.documentId === doc.documentId))
    .map(({ documentId }) => ({ documentId }))
  const knowledge = [...configured, ...extraDocs].map(entry => {
    const draft = changes.get(entry.documentId)
    const original = documents.find(d => d.documentId === entry.documentId)
    const doc = draft
      ? { ...original, documentId: draft.documentId, characterIds: draft.characterIds, audience: draft.audience }
      : original
    const text =
      draft?.text ??
      (pack ? pack.content.markdown.find(row => row.path === original?.contentRef)?.text : read(original?.contentRef))
    if (text == null) notes.push(entry.documentId + ' · 未找到正文')
    const terms = schemaTerms(entry.when)
    const size = text?.length
    const summary = text
      ?.trim()
      .split(/\r?\n\s*\r?\n/u)
      .find(x => !x.startsWith('#'))
      ?.slice(0, 220)
    const title = deriveDocTitle(text, doc, characters, entry.keywords)
    return {
      ...doc,
      ...entry,
      title,
      terms,
      size,
      summary,
      percent: budget && size != null ? +((size * 100) / budget).toFixed(1) : null,
    }
  })
  const eventOf = (value: unknown) => events.find(e => value === e.id || value === e.id + ':settled')
  const checks: string[] = []
  function check(ok: unknown, msg: string) {
    if (!ok) checks.push(msg)
  }
  function addConfig(
    file: string,
    kind: string,
    id: string,
    keys: (string | undefined)[],
    targets: unknown[],
    condition: unknown,
  ) {
    const eventsUsed = []
    for (const key of unique(keys))
      check(
        states.some(s => s.key === key),
        file + ' · ' + id + ' 未找到状态 ' + key,
      )
    for (const target of targets) {
      if (typeof target !== 'string' || target === 'none') continue
      const ev = eventOf(target)
      check(ev || (worldEvents.rules ?? []).some(r => r.id === target), file + ' · ' + id + ' 未找到事件 ' + target)
      if (ev) eventsUsed.push(target)
    }
    nodes.push({ kind, file, id, reads: unique(keys), events: eventsUsed, check: condition })
  }
  for (const t of wakes)
    addConfig(
      autonomyFile,
      '唤醒',
      t.actor + '.triggers[' + t.index + ']',
      [t.statusKey ?? (stages.length ? t.key : undefined)],
      t.statusKey === 'active-event-key' ? [t.to] : [],
      t,
    )
  for (const t of reflections)
    if (t.kind === 'status')
      addConfig(
        'cognition-reflection.json',
        '反思',
        'triggers[' + t.index + ']',
        [t.key ?? (stages.length ? t.statusKey : undefined)],
        t.key === 'active-event-key' ? [t.to] : [],
        t,
      )
  const hasActivity = (id: unknown) => activities.some(a => a.key === id) || (typeof id === 'string' && managed.has(id))
  function knowledgeKeys(k: (typeof knowledge)[number]) {
    const terms = readKnowledgeCondition(k.when)?.terms
    const refs = terms
      ? terms.map(knowledgeStateRef)
      : k.terms.map(t => {
          const [root, first, second] = t.path
          if (root === 'public' || root === 'self')
            return { owner: root === 'public' ? 'public' : 'character', key: first }
          if (root === 'characters') return { owner: 'character', key: second }
        })
    return unique(
      refs.map(ref => {
        if (!ref?.key) return
        const state = states.find(s => s.key === ref.key)
        if (state && ref.owner !== 'any' && state.owner !== ref.owner) return
        return ref.key
      }),
    )
  }
  for (const k of knowledge) {
    const terms = k.terms.filter(t => t.path[0] === 'public' && t.path.length === 2)
    addConfig(
      overlay && changes.has(k.documentId) ? overlay.file : 'knowledge.json',
      '知识',
      k.documentId,
      knowledgeKeys(k),
      terms.filter(t => t.path[1] === 'active-event-key').flatMap(t => t.tests.enum ?? [t.tests.const]),
      k.when,
    )
    for (const term of k.terms.filter(t => t.path.at(-1) === 'activityKey'))
      for (const id of term.tests.enum ?? [term.tests.const])
        if (id) check(hasActivity(id), k.documentId + ' 未找到活动 ' + id)
    if (budget && k.size != null && k.size > budget) notes.push(k.documentId + ' · 单条超出预算')
  }
  const cues = activities.flatMap(a => a.cues)
  const endings = flow?.endings ?? []
  const stageIds = new Set(stages.map(stage => stage.id))
  const targets = new Set([...stageIds, ...endings.flatMap(e => [e.id, e.group ?? '结局'])])
  function checkLinks(path: string, item: Partial<FlowMilestone>) {
    const prefix = 'creator-flow.json · ' + path + ' 未找到'
    for (const key of item.variables ?? [])
      check(
        states.some(s => s.key === key),
        prefix + '状态 ' + key,
      )
    if (item.activityKey) check(hasActivity(item.activityKey), prefix + '活动 ' + item.activityKey)
    for (const id of item.characterIds ?? []) check(characterIds.includes(id), prefix + '角色 ' + id)
    if (item.locationId)
      check(
        locations.some(l => l.locationId === item.locationId),
        prefix + '地点 ' + item.locationId,
      )
  }
  for (const stage of stages) {
    const prefix = 'creator-flow.json · ' + stage.id
    checkLinks(stage.id, { variables: [...Object.keys(stage.when ?? {}), ...(stage.variables ?? [])] })
    for (const id of stage.activities ?? []) checkLinks(stage.id, { activityKey: id })
    for (const id of stage.documents ?? [])
      check(
        documents.some(doc => doc.documentId === id),
        prefix + ' 未找到文档 ' + id,
      )
    for (const item of stage.milestones ?? []) checkLinks(stage.id + ' · ' + item.title, item)
    for (const row of stage.schedules ?? [])
      for (const [actor, locationId] of entries(row.places))
        checkLinks(stage.id + ' · ' + row.slot, { characterIds: [actor], locationId })
    for (const next of stage.next ?? []) {
      const to = typeof next === 'string' ? next : next.to
      check(targets.has(to), prefix + ' · next 未找到阶段或结局 ' + to)
    }
  }
  for (const e of endings) {
    checkLinks(e.title, e)
    for (const id of typeof e.from === 'string' ? [e.from] : (e.from ?? []))
      check(stageIds.has(id), 'creator-flow.json · ' + e.title + ' · from 未找到阶段 ' + id)
  }
  for (const c of cues) {
    for (const id of c.projects)
      check(
        projects.some(p => p.id === id),
        c.id + ' 未找到项目 ' + id,
      )
    for (const id of c.events) check(eventOf(id), c.id + ' 未找到事件 ' + id)
    for (const id of c.activities) check(hasActivity(id), c.id + ' 未找到活动 ' + id)
    for (const id of unique([...c.actors, c.leadNpcId])) check(characterIds.includes(id), c.id + ' 未找到角色 ' + id)
    for (const id of c.locations)
      check(
        locations.some(l => l.locationId === id),
        c.id + ' 未找到地点 ' + id,
      )
  }
  for (const a of activities)
    for (const l of a.links) {
      const project = projects.find(p => p.id === l.projectId)
      check(
        project && Object.hasOwn(project.milestones ?? {}, l.milestoneKey),
        a.key + ' 未找到 ' + l.projectId + ' / ' + l.milestoneKey,
      )
    }
  for (const t of reflections) if (t.kind === 'activity-end') check(hasActivity(t.key), '反思规则未找到活动 ' + t.key)
  for (const h of activityHooks) check(hasActivity(h.activityKey), h.id + ' 未找到活动 ' + h.activityKey)
  for (const p of projects)
    if (p.linkedEventId) check(eventOf(p.linkedEventId)?.linkedProjectId === p.id, p.id + ' 与事件双向引用不一致')
  for (const e of events)
    if (e.linkedProjectId)
      check(projects.find(p => p.id === e.linkedProjectId)?.linkedEventId === e.id, e.id + ' 与项目双向引用不一致')
  const matches = (t: { to?: unknown }, p: FlowPhase, key: string | undefined) =>
    p.stage
      ? !key || t.to == null || compatible(p.stage, key, v => v === t.to)
      : !p.n ||
        (key === 'phase'
          ? t.to == null || t.to === p.n
          : key !== 'active-event-key' || !eventOf(t.to)?.phase || eventOf(t.to)?.phase === p.n)
  for (const p of phases) {
    const stage = p.stage
    p.knowledge = stage
      ? unique(
          knowledge
            .filter(
              (k, i) =>
                stage.documents?.includes(k.documentId) ||
                (i < configured.length && stageKnowledgeMatches(stage, k.when)),
            )
            .map(k => k.documentId),
        )
      : knowledge
          .filter(k =>
            k.terms.every(({ path, tests }) => {
              const key = path.at(-1)
              return (
                (tests.enum ?? [tests.const]).some(to => matches({ to }, p, key)) &&
                (key !== 'phase' || !p.n || ((tests.minimum ?? -Infinity) <= p.n && (tests.maximum ?? Infinity) >= p.n))
              )
            }),
          )
          .map(k => k.documentId)
    const constant = knowledge.filter(k => k.constant && p.knowledge.includes(k.documentId))
    p.total = Math.max(
      ...[null, ...characterIds].map(id =>
        constant
          .filter(k => !k.characterIds?.length || (id !== null && k.characterIds.includes(id)))
          .reduce((sum, k) => sum + (k.size ?? 0), 0),
      ),
    )
    if (budget && p.total >= budget * 0.8)
      notes.push(
        (stage?.title ?? (p.n ? '阶段 ' + p.n : '全包')) +
          ' · 常驻候选上限 ' +
          p.total +
          ' / ' +
          budget +
          (p.total > budget ? ' 超出预算' : ' 达到预算的八成'),
      )
    p.wakes = wakes.flatMap((t, i) => (matches(t, p, t.statusKey ?? (stage ? t.key : undefined)) ? [i] : []))
    p.reflections = reflections.filter(t => matches(t, p, t.key ?? (stage ? t.statusKey : undefined))).map(t => t.index)
    const stageProjects = projects.filter(t => phaseMatches(t.phase, p))
    const stageEvents = events.filter(t => phaseMatches(t.phase, p))
    const stageCues = cues.filter(c => !p.n || c.phases.includes(p.n))
    const stageBeats = beats.filter(b => !p.n || b.phases.includes(p.n))
    const stageKnowledge = knowledge.filter(k => p.knowledge.includes(k.documentId))
    const rawVars = unique([
      ...Object.keys(stage?.when ?? {}),
      ...(stage?.variables ?? []),
      ...(stage?.milestones ?? []).flatMap(m => m.variables ?? []),
      ...nodes
        .filter(
          n =>
            n.kind === '活动' &&
            (n.activityKey
              ? (stage?.activities?.includes(n.activityKey) ?? !p.n)
              : activities.some(a => a.file === n.file && stage?.activities?.includes(a.key))),
        )
        .flatMap(n => [...n.reads, ...(n.writes ?? [])]),
      !stage && p.n ? 'phase' : null,
      p.from ? 'slot' : null,
      ...stageKnowledge.flatMap(knowledgeKeys),
      ...stageEvents.flatMap(() => ['world-events', 'active-event-key']),
      ...stageProjects.flatMap(pr => [
        'projects',
        ...values(pr.milestones).flatMap(m => [
          m.rewardAttr,
          m.councilDelta ? 'council-readiness' : null,
          m.clubDelta ? 'club-and-festival' : null,
        ]),
      ]),
      ...stageCues.flatMap(c => c.reads ?? []),
      ...stageBeats.flatMap(b => b.reads ?? []),
      ...p.wakes.map(i => wakes[i]?.statusKey ?? (stage ? wakes[i]?.key : undefined)),
      ...p.reflections.map(i =>
        reflections[i]?.kind === 'status'
          ? (reflections[i]!.key ?? (stage ? reflections[i]?.statusKey : undefined))
          : null,
      ),
      !stage && p.n === 4 ? 'outreach-negotiated' : null,
      !stage && p.n === 4 ? 'ceremony-attendees' : null,
      !stage && (p.n ?? 0) >= 5 ? 'phase-results' : null,
      !stage && (p.n ?? 0) >= 6 ? 'graduation-choice' : null,
    ]).filter(k => states.some(s => s.key === k))
    p.variables = rawVars
  }
  const presentation =
    pack?.content.presentation ??
    json<{ locale?: string; style?: string }>(manifest.presentationFiles?.[0] ?? 'presentation.json')
  type FlowCommunication = { medium?: string; contacts?: Table<string[]> }
  const communicationFile = plugins?.['official-communication']?.config ?? 'communication.json'
  const communication: FlowCommunication = pack
    ? configOrNote(
        communicationFile,
        () => loadCommunicationSource(root, pack)?.config as FlowCommunication | undefined,
      )
    : enabled('official-communication')
      ? assetJson(communicationFile)
      : {}
  const memory = {
    characters: pack
      ? pack.content.memory.map(({ characterId, profile, attentionTopics }) => ({
          characterId,
          profile,
          attentionTopics: [...attentionTopics],
        }))
      : group<{ characterId: string; profile?: string; attentionTopics?: string[] }>('memory', 'characters', 'memory'),
  }
  const packPresetRaw = pathFor('model-preset.json')
  const packPreset = packPresetRaw
    ? json<{ temperature?: number; maxOutputTokens?: number; prompt?: string }>('model-preset.json')
    : null
  const extraPresets = ['role-presets.json', ...list('presets', '.json')]
    .filter(pathFor)
    .map(file => ({ file, data: json(file) }))
  const presets = {
    hasPackPreset: !!packPreset,
    packPreset,
    extraPresets,
  }
  const eventKeys: State[] = events.map(e => ({ key: e.id, label: e.title, owner: '事件窗', file: e.file }))
  for (const { file, rule } of eventRules.values()) {
    eventKeys.push({ key: rule.id, label: rule.type, owner: '事件规则', file })
  }
  const graph = [...states, ...eventKeys].map(({ key, label, owner, alwaysKnown, playerTruth, file }) => {
    const readers: number[] = [],
      writers: number[] = []
    nodes.forEach((node, i) => {
      if (owner === '事件规则') {
        if (node.kind === '世界事件' && node.id === key) writers.push(i)
      } else if (owner === '事件窗') {
        if (node.events?.some(v => eventOf(v)?.id === key)) readers.push(i)
        if (node.eventWrites?.includes(key)) writers.push(i)
      } else {
        if (node.reads.includes(key)) readers.push(i)
        if (node.writes?.includes(key)) writers.push(i)
      }
    })
    if (owner !== '事件规则' && owner !== '事件窗' && (!writers.length || !readers.length))
      notes.push(
        '状态「' +
          (label || key) +
          '」未识别到' +
          (!writers.length ? '后续写入' : '') +
          (!readers.length ? '直接读取' : '') +
          '（不含初始化与界面/上下文消费）',
      )
    return { key, label, owner, alwaysKnown, playerTruth, file, readers, writers }
  })
  return {
    ...(flow && { flow }),
    manifest,
    world,
    characters,
    locations,
    entities,
    scenes,
    playerSlots,
    playerId,
    documents,
    drafts,
    states,
    projects,
    events,
    worldEvents,
    operations,
    restrictions,
    activityHooks,
    activities,
    phases,
    rules,
    knowledge,
    budget,
    pacing: { definition, beats },
    autonomy,
    wakes,
    reflection,
    reflections,
    presentation,
    communication,
    memory,
    presets,
    nodes,
    graph,
    audit: { references: unique(checks), notes: unique(notes) },
  }
}
