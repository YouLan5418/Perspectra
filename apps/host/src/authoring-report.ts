import type { CompiledWorldPackV5 } from '@perspectra/world-pack'
import { officialContextOrder, officialStageRenderers } from './official-bundle.ts'
import { nativeDefinitions } from './authoring-native.ts'
import { contractDefinitions } from './authoring-contracts.ts'
import type { AuthoringCapability } from './authoring-registry.ts'
import { capabilityId } from './capability-id.ts'
import { capabilityDestinations, kindLabels, sourceLabels } from './editor/capability-labels.ts'
import { officialCardRules, officialPackContent, officialPackPlugins } from './official-pack-metadata.ts'
import { pluginViews } from './plugin-views.ts'
import { stageComponents } from './runtime/pack-components.ts'
import { FRONTEND_CAPABILITIES } from './runtime/pack-frontend.ts'
import { flowDefinitions } from './editor/flow-definitions.ts'
import { setupSchemas } from './editor/world-setup-schema.ts'
import { knowledgeComparisons } from '@perspectra/world-pack/editor-knowledge'
import { scenarioChecks, scenarioSteps } from './simulation/scenario-fields.ts'
import { hostServiceTitles } from './host-plugin-manifest.ts'
import { toolDefinitions } from './runtime-capability-definitions.ts'

type Kind = AuthoringCapability['kind']
export interface CapabilitySnapshot {
  entries: readonly AuthoringCapability[]
  packId?: string
  warnings?: readonly string[]
  scope?: string
  dataVersions?: readonly { id: string; version: number; supported: number[] }[]
}

export interface CapabilityCoverage {
  total: number
  expected: number
  matched: number
  missing: string[]
  issues: string[]
  counts: Partial<Record<Kind, number>>
}

// Enumerate the systems that consume these definitions. Never infer expected coverage from the result under test.
export function expectedCapabilities(pack?: CompiledWorldPackV5) {
  const expected = new Set<string>()
  function requireKeys(kind: Kind, keys: Iterable<string>) {
    for (const key of keys) expected.add(capabilityId(kind, key))
  }
  requireKeys('authoring', Object.keys(capabilityDestinations))
  requireKeys('setup', Object.keys(setupSchemas))
  requireKeys('component', stageComponents)
  requireKeys('context', officialContextOrder)
  requireKeys(
    'renderer',
    officialStageRenderers.filter(d => !pack || Object.hasOwn(pack.plugins ?? {}, d.moduleId)).map(d => d.id),
  )
  requireKeys('step', Object.keys(scenarioSteps))
  requireKeys('assertion', Object.keys(scenarioChecks))
  requireKeys('comparison', Object.keys(knowledgeComparisons))
  requireKeys(
    'tool',
    toolDefinitions().map(tool => tool.key),
  )
  for (const def of flowDefinitions) expected.add(capabilityId(def.kind, def.key))
  for (const def of contractDefinitions(pack)) expected.add(capabilityId(def.kind, def.key))
  for (const kind of Object.keys(nativeDefinitions) as (keyof typeof nativeDefinitions)[])
    requireKeys(kind, Object.keys(nativeDefinitions[kind]))
  if (!pack || pack.plugins?.['official-cards'])
    requireKeys(
      'template',
      officialCardRules.map(rule => 'cards-' + rule.id),
    )
  if (!pack) {
    requireKeys(
      'plugin',
      officialPackContent.map(plugin => plugin.id),
    )
    requireKeys('service', Object.keys(hostServiceTitles))
    requireKeys('frontend', FRONTEND_CAPABILITIES)
    for (const plugin of officialPackPlugins) {
      expected.add(capabilityId('plugin', plugin.id))
      const views = pluginViews(plugin)
      if (views.editor) expected.add(capabilityId('editor', plugin.id))
      if (views.debug) expected.add(capabilityId('debug', plugin.id))
      for (const feature of plugin.authoring ?? []) expected.add(capabilityId('feature', plugin.id + '/' + feature.key))
    }
  }
  return expected
}

export function coverage(
  entries: readonly AuthoringCapability[],
  expected = expectedCapabilities(),
): CapabilityCoverage {
  const counts: CapabilityCoverage['counts'] = {}
  const actual = new Set<string>()
  const issues: string[] = []
  for (const row of entries) {
    if (actual.has(row.id)) issues.push('重复登记 ' + row.id)
    actual.add(row.id)
    counts[row.kind] = (counts[row.kind] ?? 0) + 1
    if (!row.title.trim() || !row.source.id || !row.version) issues.push('缺少标题、来源或版本 ' + row.id)
    if (row.route && !Object.hasOwn(capabilityDestinations, row.route)) issues.push('无法识别编辑入口 ' + row.id)
  }
  for (const row of entries) {
    for (const key of row.dependencies)
      if (!actual.has(capabilityId('plugin', key))) issues.push(row.id + ' 缺少依赖 ' + key)
    if (row.operationKind === 'status' && row.binding && !actual.has(capabilityId('external', row.binding)))
      issues.push(row.id + ' 缺少外部能力声明 ' + row.binding)
    if (row.activity && !actual.has(capabilityId('activity', row.activity))) issues.push(row.id + ' 缺少所属活动')
    if (
      (row.source.kind === 'plugin' || row.source.kind === 'official') &&
      !actual.has(capabilityId('plugin', row.source.id))
    )
      issues.push(row.id + ' 缺少插件来源')
  }
  const missing = [...expected].filter(id => !actual.has(id)).sort()
  return {
    total: entries.length,
    expected: expected.size,
    matched: expected.size - missing.length,
    missing,
    issues,
    counts,
  }
}

export interface Difference {
  id: string
  reason: string
}
function readBaseline(value: unknown, current: CapabilitySnapshot) {
  const invalid = () =>
    new TypeError('需要同一范围的完整能力目录，请使用 catalog definitions 或 editor capabilities 的原始输出。')
  if (!value || typeof value !== 'object') throw invalid()
  const old = value as CapabilitySnapshot & {
    coverage?: CapabilityCoverage
    packHash?: string
    command?: string
    authority?: string
    productVersion?: string
  }
  // The first shipped CLI returned complete books before coverage totals were added.
  // Treat such snapshots as needing review. Never silently accept a filtered query.
  if (!old.coverage) {
    const legacy = current.packId
      ? typeof old.packHash === 'string' && Array.isArray(old.warnings) && old.dataVersions === undefined
      : old.command === 'catalog.definitions' && old.authority === 'none' && old.productVersion === undefined
    if (!legacy) throw invalid()
  } else if (current.packId && !Array.isArray(old.dataVersions)) throw invalid()
  if (
    !Array.isArray(old.entries) ||
    !old.entries.length ||
    old.packId !== current.packId ||
    old.scope !== current.scope ||
    (old.coverage && old.coverage.total !== old.entries.length)
  )
    throw invalid()
  const seen = new Set<string>()
  for (const row of old.entries) {
    if (
      !row ||
      typeof row.kind !== 'string' ||
      typeof row.key !== 'string' ||
      !row.key ||
      (row.activity !== undefined && typeof row.activity !== 'string') ||
      row.id !== capabilityId(row.kind, row.key, row.activity) ||
      seen.has(row.id) ||
      (row.required !== undefined && typeof row.required !== 'boolean') ||
      (row.signature !== undefined && typeof row.signature !== 'string') ||
      !row.source ||
      typeof row.source.id !== 'string' ||
      typeof row.source.kind !== 'string' ||
      typeof row.version !== 'string' ||
      typeof row.source.version !== 'string' ||
      !Array.isArray(row.dependencies) ||
      row.dependencies.some((dep: unknown) => typeof dep !== 'string') ||
      [row.fields, row.contexts, row.phases].some(
        keys => keys !== undefined && (!Array.isArray(keys) || keys.some(k => typeof k !== 'string')),
      )
    )
      throw invalid()
    seen.add(row.id)
  }
  const dataIds = new Set<string>()
  if (old.dataVersions !== undefined) {
    if (!Array.isArray(old.dataVersions)) throw invalid()
    for (const row of old.dataVersions) {
      if (
        !row ||
        !row.id ||
        typeof row.id !== 'string' ||
        dataIds.has(row.id) ||
        !Number.isInteger(row.version) ||
        row.version < 1 ||
        !Array.isArray(row.supported) ||
        !row.supported.includes(row.version) ||
        row.supported.some((n: unknown) => typeof n !== 'number' || !Number.isInteger(n) || n < 1)
      )
        throw invalid()
      dataIds.add(row.id)
    }
  }
  return old
}

/** Conservative declaration comparison. Save migration and live authorization stay with the runtime. */
export function compareCapabilities(current: CapabilitySnapshot, baseline: unknown) {
  const before = readBaseline(baseline, current)
  const next = new Map(current.entries.map(row => [row.id, row]))
  const breaking: Difference[] = [],
    review: Difference[] = []
  if (!before.coverage)
    review.push({ id: before.packId ?? before.scope!, reason: '旧版快照没有登记总数，需人工确认基线完整性' })
  for (const product of before.dataVersions ?? []) {
    const supported = current.dataVersions?.find(row => row.id === product.id)?.supported
    const missing = [...new Set(product.supported)].filter(version => !supported?.includes(version))
    if (missing.length) breaking.push({ id: product.id, reason: '不再支持历史数据版本 ' + missing.join('、') })
  }
  for (const old of before.entries) {
    const id = old.id,
      row = next.get(id)
    if (!row) {
      breaking.push({ id, reason: '能力已移除' })
      continue
    }
    next.delete(id)
    if (old.source.kind !== row.source.kind || old.source.id !== row.source.id)
      breaking.push({ id, reason: '提供来源已更换' })
    if (
      old.owner !== row.owner ||
      old.operationKind !== row.operationKind ||
      (old.valueType !== undefined && old.valueType !== row.valueType)
    )
      breaking.push({ id, reason: '状态归属、值类型或操作类型已改变' })
    if (old.binding !== row.binding || (row.required && !old.required))
      breaking.push({ id, reason: '绑定或必需条件已改变' })
    if (old.signature !== row.signature) review.push({ id, reason: '字段或参数约束有变化，需要重新验证' })
    if (row.dependencies.some(dep => !old.dependencies.includes(dep))) breaking.push({ id, reason: '新增直接插件依赖' })
    for (const key of ['fields', 'contexts'] as const)
      if (old[key]?.some(field => !row[key]?.includes(field)))
        breaking.push({ id, reason: key === 'fields' ? '字段已移除' : '使用场景已收窄' })
    if (old.phases?.some(phase => !row.phases?.includes(phase))) breaking.push({ id, reason: '活动阶段已移除' })
    if (old.route && !row.route) review.push({ id, reason: '编辑入口已移除' })
    if (old.version !== row.version || old.source.version !== row.source.version)
      ((row.kind === 'external' || row.kind === 'requirement') && old.version !== row.version ? breaking : review).push(
        {
          id,
          reason: '版本或来源版本变更',
        },
      )
  }
  const added = [...next.keys()].sort()
  for (const row of next.values()) {
    if (!row.required) continue
    if (before.coverage) breaking.push({ id: row.id, reason: '新增必需条件' })
    else review.push({ id: row.id, reason: '旧版基线未记录该必需条件，请核对原工程' })
  }
  return { status: breaking.length ? 'incompatible' : review.length ? 'review' : 'compatible', added, breaking, review }
}

// Escape text supplied by a pack before embedding it into a Markdown table or heading.
function literal(value: string) {
  return value.replace(/\p{Cc}/gu, ' ').replace(/[&<>|\\`*_[\]~!#]/gu, c => '&#' + c.charCodeAt(0) + ';')
}
export function capabilityManual(book: CapabilitySnapshot) {
  const lines = [
    book.packId ? '### 工程能力 · ' + literal(book.packId) : '### 内置能力目录',
    '',
    '共 ' + book.entries.length + ' 项声明。角色可执行的操作由运行时按当前权限与世界状态裁定。',
    '',
  ]
  for (const [kind, label] of Object.entries(kindLabels)) {
    const group = book.entries.filter(e => e.kind === kind)
    if (!group.length) continue
    lines.push(
      '#### ' + label + '（' + group.length + '）',
      '',
      '| 名称与标识 | 来源与版本 | 依赖 | 入口和说明 |',
      '| --- | --- | --- | --- |',
    )
    for (const e of group.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
      const notes = [
        e.route ? capabilityDestinations[e.route as keyof typeof capabilityDestinations] : undefined,
        e.description,
        e.reason,
        e.owner === 'public' ? '公共状态' : e.owner === 'character' ? '角色状态' : undefined,
        e.required === true ? '必需' : e.required === false ? '可选' : undefined,
        e.binding,
        e.valueType,
        e.phases?.length ? '活动阶段 ' + e.phases.join('、') : undefined,
        e.contexts?.join('、'),
        e.fields?.join('、'),
      ].filter(Boolean)
      lines.push(
        '| ' +
          [
            e.title + ' · ' + e.id + ' @' + e.version,
            sourceLabels[e.source.kind] + ' · ' + e.source.id + ' @' + e.source.version,
            e.dependencies.join('、') || '—',
            notes.join(' · ') || '—',
          ]
            .map(literal)
            .join(' | ') +
          ' |',
      )
    }
    lines.push('')
  }
  return lines.join('\n')
}
