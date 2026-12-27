import {
  ACTION_GROUP_CUES,
  ACTIVITY_MANAGEMENT_OPERATIONS,
  BASIC_VOCABULARIES,
  RUNTIME_REGISTRIES,
  activityOperationId,
} from '@perspectra/sdk/contracts'
import { selectedPluginConfig, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { cueTriggers } from './editor/rpg-cues.ts'
import { officialPackPlugins } from './official-pack-metadata.ts'
import { tableOperations, tablePhases } from './runtime/encounter-tables.ts'

interface ContractDefinition {
  kind: 'contract' | 'cue' | 'vocabulary' | 'template'
  key: string
  title: string
  description?: string
  version?: string
  fields?: readonly string[]
  plugin?: string
}

const contracts: Record<string, string> = {
  'character-controller': '角色控制器上下文',
  'director-planning': '导演规划上下文',
  'context-receipt': '上下文回执',
  'continuity-checkpoint': '连续性检查点',
  'scene-decision': '场景决策',
  'cognitive-memory': '认知记忆',
  'cognitive-policy': '认知策略',
  'reflection-policy:standard': '标准反思策略',
  'provider-quality': '模型服务质量策略',
  'character-controller-cache': '角色控制器缓存',
  'structured-prompt-renderer': '结构化提示词渲染',
  submit_actions: '提交行动格式',
  submit_director_plan: '提交导演计划格式',
  'context-profile:compact': '精简上下文预算',
  'context-profile:standard': '标准上下文预算',
  'context-profile:deep': '深度上下文预算',
}
const vocabularies: Record<string, string> = {
  'cognition-basic/v1': '角色认知词表',
  'relationship-basic/v1': '角色关系词表',
  'affect-basic/v1': '情绪词表',
  'inner-tension-basic/v1': '内心矛盾词表',
}
const management: Record<string, string> = {
  start: '开始活动',
  retry: '重试活动',
  suspend: '暂停活动',
  resume: '继续活动',
  abandon: '放弃活动',
}
const phases = { choice: '选择', ended: '结束' } satisfies Record<(typeof tablePhases)[number], string>

// A dice service alone does not declare any tables. RPG also supports a default config path.
function configured(pack: CompiledWorldPackV5 | undefined, id: string) {
  if (!pack) return true
  const descriptor = officialPackPlugins.find(p => p.id === id)
  if (!descriptor || !Object.hasOwn(pack.plugins ?? {}, id)) return false
  if (descriptor.requiredPlugins?.some(dep => !Object.hasOwn(pack.plugins ?? {}, dep))) return false
  const file = selectedPluginConfig(pack, descriptor)
  return file && pack.assets.some(asset => asset.path === file)
}

/** The compiler locks these vocabularies and contracts. No session offers or plugin values belong here. */
export function contractDefinitions(pack?: CompiledWorldPackV5): ContractDefinition[] {
  const entries: ContractDefinition[] = []
  for (const registry of RUNTIME_REGISTRIES)
    for (const { id, version } of registry.members)
      entries.push({
        kind: 'contract',
        key: id,
        title: contracts[id] ?? id,
        version,
        description: '引擎兼容性契约，仅用于核对版本。',
      })
  for (const { vocabularyId, termGroups } of BASIC_VOCABULARIES)
    entries.push({
      kind: 'vocabulary',
      key: vocabularyId,
      title: vocabularies[vocabularyId] ?? vocabularyId,
      fields: Object.keys(termGroups),
    })
  if (!pack || pack.manifestation.mode === 'enabled')
    for (const [key, cue] of Object.entries(ACTION_GROUP_CUES))
      entries.push({
        kind: 'cue',
        key,
        title: cue.description,
        description:
          cue.actionType === 'speak'
            ? '发言成功时的语气表现。'
            : cue.actionType === 'move'
              ? '移动成功时的动作表现。'
              : '可独立表现，也可在行动成功时表现。',
      })
  for (const operation of ACTIVITY_MANAGEMENT_OPERATIONS)
    entries.push({
      kind: 'contract',
      key: activityOperationId(operation),
      title: management[operation] ?? operation,
      description: '活动管理协议，当前能否执行取决于活动规则与进度。',
    })
  if (configured(pack, 'official-dice')) {
    for (const [key, title] of Object.entries(tableOperations))
      entries.push({
        kind: 'template',
        key: 'table-operation-' + key,
        title: '遭遇表操作 · ' + title,
        plugin: 'official-dice',
      })
    for (const key of tablePhases)
      entries.push({
        kind: 'template',
        key: 'table-phase-' + key,
        title: '遭遇表阶段 · ' + phases[key],
        plugin: 'official-dice',
      })
  }
  if (configured(pack, 'official-rpg'))
    for (const [key, title] of Object.entries(cueTriggers))
      entries.push({ kind: 'cue', key: 'rpg-' + key, title: '地图剧情触发 · ' + title, plugin: 'official-rpg' })
  return entries
}
