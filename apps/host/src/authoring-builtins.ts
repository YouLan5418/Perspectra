import { composeDecisions, officialStageRenderers } from './official-bundle.ts'
import { nativeDefinitions } from './authoring-native.ts'
import { contractDefinitions } from './authoring-contracts.ts'
import { stageSchema } from './editor/stage-schema.ts'
import { officialCardRules } from './official-pack-metadata.ts'
import { describeState } from '@perspectra/sdk/contracts'
import { fields, kinds } from '@perspectra/world-pack/editor-fields'
import { knowledgeComparisons } from '@perspectra/world-pack/editor-knowledge'
import type { CompiledWorldPackV5 } from '@perspectra/world-pack'
import product from '../../../package.json' with { type: 'json' }
import type { AuthoringRegistry, CapabilitySource } from './authoring-registry.ts'
import { capabilityDestinations } from './editor/capability-labels.ts'
import { flowDefinitions, flowFields, autoStartFields } from './editor/flow-definitions.ts'
import { setupSchemas } from './editor/world-setup-schema.ts'
import { stageComponents, componentStyle } from './runtime/pack-components.ts'
import { FRONTEND_CAPABILITIES } from './runtime/pack-frontend.ts'
import { runtimeDefinitions, projectRuntimeDefinitions } from './runtime-capability-definitions.ts'
import { scenarioSteps, scenarioChecks } from './simulation/scenario-fields.ts'

export const engine: CapabilitySource = Object.freeze({ kind: 'engine', id: 'perspectra', version: product.version })
const contextTitles: Record<string, string> = {
  'official-context-memory': '角色记忆',
  'official-context-recent-execution': '近期行动结果',
  'official-context-status': '已知状态',
  'official-context-knowledge': '设定知识',
  'official-context-expressions': '角色表达',
}
const components = {
  inventory: '背包',
  nearby: '附近角色',
  sendAudience: '发送对象',
  identity: '身份',
  location: '当前位置',
  history: '历史记录',
  activity: '活动',
  statusSummary: '状态摘要',
} satisfies Record<(typeof stageComponents)[number], string>
export const frontendTitles = {
  view: '玩家视图',
  history: '历史记录',
  speak: '玩家发言',
  perform: '执行玩家操作',
  regenerate: '重新生成',
  subscribe: '订阅更新',
  resources: '前端资源',
  speech: '语音服务',
  bgm: '背景音乐服务',
} satisfies Record<(typeof FRONTEND_CAPABILITIES)[number], string>
const setup = {
  world: '世界规则与初始事实',
  portrayal: '角色人设',
  cognition: '开局认知与注意力',
  memory: '记忆与关注主题',
  presentation: '语言与表现样式',
  reaction: '旧版反应策略',
  manifestation: '外显表现',
} satisfies Record<keyof typeof setupSchemas, string>

// A workbench page can be opened on a blank project. Its existence does not select a provider.
export function registerBuiltins(registry: AuthoringRegistry, pack?: CompiledWorldPackV5, services?: Iterable<string>) {
  const source = engine
  for (const [key, title] of Object.entries(capabilityDestinations)) {
    const record = kinds.find(kind => kind === key)
    registry.add({
      kind: 'authoring',
      key,
      title,
      route: key,
      source,
      ...(record
        ? { fields: fields[record].map(field => field.key) }
        : key === 'stage'
          ? { fields: Object.keys(stageSchema.properties ?? {}) }
          : key === 'activity'
            ? { fields: [...flowFields, ...autoStartFields.map(k => 'autoStart.' + k)] }
            : {}),
    })
  }
  for (const [key, schema] of Object.entries(setupSchemas))
    registry.add({
      kind: 'setup',
      key,
      title: setup[key as keyof typeof setup],
      route: 'setup',
      ...(key === 'cognition' ? { stateDefinitions: [describeState({ kind: 'relationship' })] } : {}),
      source,
      fields: Object.keys(schema.properties ?? {}),
    })
  for (const def of flowDefinitions)
    registry.add({ ...def, source, route: def.contexts.some(c => c === 'activity') ? 'activity' : 'interactions' })
  for (const [key, title] of Object.entries(knowledgeComparisons))
    registry.add({ kind: 'comparison', key, title, source, route: 'knowledge' })
  for (const [key, title] of Object.entries(scenarioSteps))
    registry.add({ kind: 'step', key, title, source, route: 'tests' })
  for (const [key, title] of Object.entries(scenarioChecks))
    registry.add({ kind: 'assertion', key, title, source, route: 'tests' })
  for (const key of stageComponents) {
    const style = componentStyle(key)
    registry.add({
      kind: 'component',
      key,
      title: components[key],
      source,
      route: 'stage',
      fields: [
        ...Object.keys(style.choices),
        ...(style.movable ? ['order'] : []),
        ...(style.renameable ? ['label'] : []),
      ],
    })
  }
  for (const { id, version } of composeDecisions([]))
    registry.add({
      kind: 'context',
      key: id,
      title: contextTitles[id] ?? id,
      version,
      source,
      description: '内置决策上下文来源，实际启用与顺序由宿主决定。',
    })
  for (const { moduleId, id } of officialStageRenderers) {
    const plugin = registry.get('plugin', moduleId)
    if (plugin) registry.add({ kind: 'renderer', key: id, title: plugin.title + '舞台', source: plugin.source })
  }
  if (!pack)
    for (const key of FRONTEND_CAPABILITIES)
      registry.add({
        kind: 'frontend',
        key,
        title: frontendTitles[key],
        source,
        version: '1',
        description: '由自定义前端声明，实际可用性取决于本机授权和宿主支持。',
      })
  const runtime = pack ? projectRuntimeDefinitions(pack, services) : runtimeDefinitions()
  for (const entry of runtime) {
    const binding = entry.kind === 'service' && pack?.services?.[entry.key]
    registry.add({
      ...entry,
      source,
      ...(entry.kind === 'service' && pack ? { required: true } : {}),
      ...(binding ? { binding } : {}),
    })
  }
  for (const { plugin, ...definition } of contractDefinitions(pack))
    registry.add({ ...definition, source: plugin ? registry.pluginSource(plugin) : source })
  for (const kind of Object.keys(nativeDefinitions) as (keyof typeof nativeDefinitions)[])
    for (const [key, title] of Object.entries(nativeDefinitions[kind]))
      registry.add({ kind, key, title, source, description: '原生接口声明，需由玩法或引擎规则接入。' })
  const cards = registry.get('plugin', 'official-cards')
  if (cards)
    for (const rule of officialCardRules)
      registry.add({
        kind: 'template',
        key: 'cards-' + rule.id,
        title: rule.title,
        version: String(rule.version),
        source: cards.source,
      })
}
