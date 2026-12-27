import {
  pluginServices,
  type HostPluginSettings,
  type PluginServiceDeclaration,
} from '@perspectra/host/plugin-settings'

/** The part of a plugin's manifest this needs; a missing or broken manifest has no `manifest`. */
type ManifestInfo =
  | {
      readonly manifest: PluginServiceDeclaration & { readonly name: string; readonly llmMode?: 'transport' }
    }
  | object

export const SEAMS = [
  {
    seam: 'communication',
    label: '通信规则',
    single: true,
    description: '计算联系人消息与选项，投递权限和提交由核心检查。',
    official: 'official-communication',
  },
  {
    seam: 'autonomy',
    label: '自主策略',
    single: true,
    description: '解释自主配置、筛选机会并收窄行动，复用现有角色调度。',
    official: 'official-autonomy',
  },
  {
    seam: 'pacing',
    label: '剧情节奏',
    single: true,
    description: '决定这一轮是否发生节拍或事件，数值和提交由核心检查。',
    official: 'official-pacing',
  },
  {
    seam: 'dice',
    label: '骰子',
    single: true,
    description: '活动处理操作时掷骰，点数取自本轮的随机记录。',
    official: 'official-dice',
  },
  {
    seam: 'activities',
    label: '活动规则',
    single: true,
    description: '计算活动脚本与候选选择，由核心检查参与者和提交。',
    official: 'official-activities',
  },
  {
    seam: 'status',
    label: '状态规则',
    single: true,
    description: '解释现有状态与包内玩法脚本，结果由核心校验并提交。',
    official: 'official-status',
  },
  {
    seam: 'knowledge',
    label: '设定知识',
    single: true,
    description: '根据角色权限和当前情境选择作者设定。',
    official: 'official-knowledge',
  },
  {
    seam: 'characterLoop',
    label: '角色执行循环',
    single: true,
    description: '决定角色一次处理中怎样行动、表达和续写。',
    official: 'official-character-loop',
  },
  {
    seam: 'scheduler',
    label: '角色调度',
    single: true,
    description: '决定谁在什么时候获得处理机会。',
    official: 'official-scheduler',
  },
  {
    seam: 'memory',
    label: '长期记忆',
    single: true,
    description: '整理角色的经历，在它决策时取回。',
    official: 'official-memory-core',
  },
  {
    seam: 'llm',
    label: '模型通道',
    single: true,
    description: '把角色的决策发给模型，也管预设。',
    official: 'official-llm',
  },
  {
    seam: 'wakeups',
    label: '增量唤醒',
    single: false,
    description: '由游戏包选用的唤醒来源，可与调度器同时使用。',
    official: '',
  },
  {
    seam: 'decisions',
    label: '角色决策',
    single: false,
    description: '使用内置决策流程，也可由插件补充内容或包裹整个决策。',
    official: '',
  },
  { seam: 'rules', label: '世界规则', single: false, description: '在官方规则外再加一层裁定。', official: '' },
] as const
export type Seam = (typeof SEAMS)[number]['seam']

export interface ModuleRow {
  readonly seam: Seam
  readonly label: string
  readonly description: string
  /** The id of whichever implementation is in force; empty when a stacking seam has none. */
  readonly chip: string
  /** Only one plugin can hold this seam; the others stack. */
  readonly single: boolean
  readonly defaultLabel: string
  readonly providers: readonly {
    readonly pluginId: string
    readonly name: string
    readonly enabled: boolean
    readonly nativeAllowed: boolean
    readonly effective: boolean
  }[]
  /** Predicted from manifests; apply failures are only known after launch. */
  readonly effective: string
  /** All plugins involved in a conflicting singleton claim, including the first. */
  readonly blocked: readonly string[]
  readonly conflict: boolean
}

function manifestOf(info: ManifestInfo | undefined) {
  return info && 'manifest' in info && info.manifest.id ? info.manifest : undefined
}

export function moduleRows(
  plugins: readonly HostPluginSettings[],
  manifests: Readonly<Record<string, ManifestInfo>>,
  memoryNone = false,
): ModuleRow[] {
  const owners = new Map<string, string>()
  const conflicts = new Set<string>()
  for (const plugin of plugins) {
    if (!plugin.enabled || plugin.nativeAllowed !== true) continue
    const manifest = manifestOf(manifests[plugin.id])
    if (!manifest) continue
    const services = pluginServices(manifest)
    for (const { seam, single } of SEAMS) {
      if (!single || !services.includes(seam)) continue
      const previous = owners.get(seam)
      if (previous) {
        conflicts.add(previous)
        conflicts.add(plugin.id)
      } else owners.set(seam, plugin.id)
    }
  }
  return SEAMS.map(({ seam, label, single, description, official }) => {
    const lightweight = seam === 'memory' && memoryNone
    const defaultChip = lightweight ? 'official-memory-none' : official
    const defaultLabel = lightweight ? '轻量模式（无长期记忆）' : '官方默认'
    const providers = plugins.flatMap(plugin => {
      const manifest = manifestOf(manifests[plugin.id])
      return manifest && pluginServices(manifest).includes(seam)
        ? [
            {
              pluginId: plugin.id,
              name: manifest.name,
              enabled: plugin.enabled,
              nativeAllowed: plugin.nativeAllowed === true,
              effective: plugin.enabled && plugin.nativeAllowed === true && !conflicts.has(plugin.id),
            },
          ]
        : []
    })
    const enabled = providers.filter(provider => provider.effective)
    const blocked = providers
      .filter(provider => provider.enabled && provider.nativeAllowed && !provider.effective)
      .map(provider => provider.name)
    const effective =
      single && blocked.length
        ? '插件冲突'
        : !enabled.length
          ? single
            ? defaultLabel
            : seam === 'decisions'
              ? '无额外插件'
              : '无'
          : single
            ? (seam === 'llm' && manifestOf(manifests[enabled[0]!.pluginId])?.llmMode === 'transport'
                ? '官方预设 + '
                : '') + enabled[0]!.name
            : enabled.map(provider => provider.name).join('、')
    const chip = enabled.map(provider => provider.pluginId).join('、') || defaultChip
    return {
      seam,
      label,
      description,
      chip: single && blocked.length ? '' : chip,
      single,
      defaultLabel,
      providers,
      effective,
      blocked,
      conflict: blocked.length > 0,
    }
  })
}

/** Selects an already allowed provider, or none for the official default. Selection never grants consent. */
export function pickProvider(plugins: HostPluginSettings[], row: ModuleRow, pluginId: string | null): void {
  if (pluginId !== null) {
    const provider = row.providers.find(item => item.pluginId === pluginId)
    const plugin = plugins.find(item => item.id === pluginId)
    if (!provider || plugin?.nativeAllowed !== true) {
      if (plugin) plugin.enabled = false
      return
    }
  }
  for (const provider of row.providers) {
    const plugin = plugins.find(item => item.id === provider.pluginId)
    if (plugin) plugin.enabled = provider.pluginId === pluginId
  }
}

/** Fills in the manifest's id for a plugin just added. A saved plugin keeps its id: its secrets are stored under it. */
export function filledPluginId(id: string, manifestId: string | undefined, savedIds: readonly string[]): string {
  return manifestId && /^plugin-[0-9a-f-]+$/u.test(id) && !savedIds.includes(id) ? manifestId : id
}
