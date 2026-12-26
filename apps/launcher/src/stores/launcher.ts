import {
  DEFAULT_PLAY_SETTINGS,
  DEFAULT_READING,
  DEFAULT_AUDIO,
  readingPreferences,
  audioPreferences,
  embeddingParameters,
  type PlaySettings,
  type ReadingPreferences,
  type AudioPreferences,
} from '@perspectra/host/play-settings'
import { hostPluginSettings, type HostPluginSettings } from '@perspectra/host/plugin-settings'
import { isTauri } from '@tauri-apps/api/core'
import {
  coreRequest,
  readPackConfiguration as readPackConfig,
  openGame,
  openCreator as openCreatorPage,
  openEditorPage,
  packCover,
  listConnectionModels,
  setConnectionKey,
  connectionKeyStatus,
  setPluginSecret,
  pluginSecretStatus,
  inspectPlugin as inspectPluginFile,
} from '../services/desktop.ts'
import type {
  CoreSnapshot,
  RolePreset,
  PresetChoice,
  ModelConnection,
  EmbeddingPreferences,
  InstanceModels,
  PluginManifestInfo,
} from '../core-types.ts'
import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import {
  packages as fixtures,
  modelProfiles,
  createMockInstance,
  createFreshInstance,
  mockCharacters,
} from '../mock.ts'
import { availableModel, historyTo, reachableSaves } from '../domain.ts'
import type { CoreStatus, GamePackage } from '../types.ts'

export type DrawerSection = 'story' | 'model' | 'preset' | 'frontend' | 'play' | 'editor' | 'pack-config'
export type SessionSection = 'instances' | Exclude<DrawerSection, 'editor'>
export interface DrawerRow {
  id: DrawerSection
  group: '游玩' | '进阶'
  label: string
  summary: string
  action: string
  warn?: boolean
  disabled?: boolean
}

/** Player-facing words for why a host plugin was skipped at launch. */
export const PLUGIN_SKIP_REASON = {
  permission: '尚未允许在本机执行',
  manifest: '插件清单无效',
  config: '配置不完整或无效',
  import: '导入失败',
  version: '宿主 API 版本不兼容或未声明',
  apply: '初始化失败',
} as const

export const useLauncherStore = defineStore('launcher', () => {
  const packages = ref<GamePackage[]>(isTauri() ? [] : [...fixtures])
  const instances = ref<import('../types.ts').GameInstance[]>(
    isTauri()
      ? []
      : [
          createMockInstance(),
          createFreshInstance('quiet-town', '0.8.2', '新的旅程'),
          createFreshInstance('last-light', '0.3.0', '第一次游玩'),
        ],
  )
  const profiles = ref([...modelProfiles])
  const selectedPackageId = ref('snow-inn')
  const selectedInstanceId = ref(instances.value[0]?.id ?? '')
  const core = ref<CoreStatus>({ state: 'idle', mode: isTauri() ? 'real' : 'mock' })
  const connections = ref<ModelConnection[]>([])
  const chatConnections = computed(() => connections.value.filter(c => !c.endpoint.endsWith('/embeddings')))
  /** Which connections have a key in the OS credential store; the keys themselves never reach the page. */
  const storedKeys = ref(new Set<string>())
  const mockKeys = new Map<string, string>()
  const modelLists = ref<Record<string, { models: string[]; error?: string; loading: boolean }>>({})
  const lastModels = ref<InstanceModels | undefined>()
  const globalDefaultModelId = ref<string | null>('flash')
  const dataDirectory = ref('')
  const largeText = ref(false)
  const reading = ref({ ...DEFAULT_READING })
  const audio = ref({ ...DEFAULT_AUDIO })
  const defaultEmbeddings = (): EmbeddingPreferences => ({ memory: 'auto', attention: 'off' })
  const embeddings = ref<EmbeddingPreferences>(defaultEmbeddings())
  const hostPlugins = ref<HostPluginSettings[]>([])
  const skippedPlugins = ref<NonNullable<CoreSnapshot['skippedPlugins']>>([])
  const pluginManifests = ref<NonNullable<CoreSnapshot['pluginManifests']>>({})
  const optionalPluginNote = ref('')
  /** Secret values typed in settings and not yet saved, per plugin ID; '' clears the stored one. */
  const pluginSecretDrafts = ref<Record<string, Record<string, string>>>({})
  /** Secret fields the credential store holds, per plugin ID. */
  const pluginSecretsStored = ref<Record<string, string[]>>({})
  const packagePlaySettings = ref<Record<string, PlaySettings>>({})
  const currentPlaySettings = computed(
    () => packagePlaySettings.value[selectedPackageId.value] ?? DEFAULT_PLAY_SETTINGS,
  )
  const theme = ref<'system' | 'light' | 'dark'>('system')
  const noticeText = ref(''),
    noticeError = ref(false),
    canResetConfig = ref(false),
    memoryNone = ref(false)
  const notice = computed({
    get: () => noticeText.value,
    set: (value: string) => {
      noticeText.value = value
      noticeError.value = false
    },
  })
  watch(
    [noticeText, noticeError],
    ([text, error], _, onCleanup) => {
      if (!text || error) return
      const timer = setTimeout(() => {
        notice.value = ''
      }, 3200)
      onCleanup(() => clearTimeout(timer))
    },
    { flush: 'sync' },
  )
  function showError(message: string) {
    noticeText.value = message
    noticeError.value = true
  }
  const selectedPackage = computed(() => packages.value.find(pack => pack.id === selectedPackageId.value))
  const currentInstance = computed(() => instances.value.find(instance => instance.id === selectedInstanceId.value))
  const currentStoryline = computed(() =>
    currentInstance.value?.storylines.find(line => line.id === currentInstance.value?.currentStorylineId),
  )
  const currentNode = computed(() =>
    currentInstance.value?.nodes.find(node => node.id === currentStoryline.value?.currentNodeId),
  )
  const currentModel = computed(() =>
    availableModel(currentInstance.value?.model.defaultModelId ?? null, profiles.value),
  )
  const currentHistory = computed(() =>
    currentInstance.value && currentStoryline.value?.currentNodeId
      ? historyTo(currentInstance.value.nodes, currentStoryline.value.currentNodeId)
      : [],
  )
  const currentSavePoints = computed(() =>
    currentInstance.value && currentStoryline.value && !currentInstance.value.storyError
      ? reachableSaves(currentInstance.value.nodes, currentStoryline.value)
      : [],
  )
  const gameInstances = computed(() =>
    instances.value.filter(instance => instance.packageId === selectedPackageId.value),
  )
  // 包之间来回切换时保留本次打开的实例，无需写入新的配置字段。
  const choices = new Map<string, string>()
  function preferredInstance() {
    const saved = choices.get(selectedPackageId.value)
    return (
      gameInstances.value.find(i => i.id === saved) ??
      gameInstances.value.reduce<typeof currentInstance.value>(
        (recent, i) => (!recent || (i.lastPlayedAt ?? '') > (recent.lastPlayedAt ?? '') ? i : recent),
        undefined,
      )
    )
  }
  function selectPackage(id: string) {
    if (running.value || busy.value || !packages.value.some(pack => pack.id === id)) return
    choices.set(selectedPackageId.value, selectedInstanceId.value)
    selectedPackageId.value = id
    selectedInstanceId.value = preferredInstance()?.id ?? ''
  }
  function selectInstance(id: string) {
    if (running.value || busy.value || !gameInstances.value.some(i => i.id === id)) return
    selectedInstanceId.value = id
  }
  async function newInstance(name: string) {
    if (busy.value || running.value || !selectedPackage.value || !name.trim()) return
    if (real) {
      let models: InstanceModels | undefined
      const first = chatConnections.value[0]
      // Same rule as Core: a remembered choice only counts while its connection still exists.
      const remembered =
        lastModels.value &&
        chatConnections.value.some(c => c.id === lastModels.value!.decision.connectionId) &&
        (!lastModels.value.memory || chatConnections.value.some(c => c.id === lastModels.value!.memory!.connectionId))
      if (!remembered && first) {
        busy.value = true
        try {
          await refreshModels(first.id)
        } finally {
          busy.value = false
        }
        const model = modelLists.value[first.id]?.models[0]
        if (model) models = { decision: { connectionId: first.id, model } }
      }
      if (await action('create', { packageId: selectedPackageId.value, name, ...(models ? { models } : {}) })) {
        selectedInstanceId.value = gameInstances.value.at(-1)?.id ?? ''
        notice.value = chatConnections.value.length
          ? '已创建独立实例。'
          : '已创建独立实例；请先在模型设置添加连接，再到模型配置选择模型。'
        // A package's own character presets are offered once per new instance, never applied silently.
        if (bundledPreset.value) bundlePrompt.value = true
      }
      return
    }
    const pack = selectedPackage.value
    if (!pack) return
    const instance = createFreshInstance(pack.id, pack.version, name)
    instance.model.defaultModelId = globalDefaultModelId.value
    instances.value.push(instance)
    selectedInstanceId.value = instance.id
  }
  /** Deletes an instance together with its saves and storylines; the caller has already asked the player. */
  async function removeInstance(id: string) {
    if (busy.value || running.value || id !== currentInstance.value?.id) return
    const name = instances.value.find(instance => instance.id === id)?.name ?? ''
    if (real) {
      if (!(await action('instance-remove', { instanceId: id, confirmed: true }))) return
    } else {
      instances.value = instances.value.filter(instance => instance.id !== id)
      if (selectedInstanceId.value === id) selectedInstanceId.value = gameInstances.value[0]?.id ?? ''
    }
    notice.value = '已删除实例「' + name + '」及其存档。'
  }
  function loadMockPackage(pack: GamePackage) {
    if (!packages.value.some(existing => existing.id === pack.id)) packages.value.push(pack)
    if (!instances.value.some(instance => instance.packageId === pack.id)) {
      const instance = createFreshInstance(pack.id, pack.version, '第一次游玩')
      instance.model.defaultModelId = globalDefaultModelId.value
      instances.value.push(instance)
    }
    selectPackage(pack.id)
    notice.value = '已载入示例游戏包；本阶段未读取或校验实际包内容。'
  }
  function forkAt(nodeId: string, name: string) {
    const instance = currentInstance.value
    const parent = currentStoryline.value
    const node = currentSavePoints.value.find(node => node.id === nodeId)
    if (!instance || !parent || !node) throw new Error('请选择当前故事历史中的节点。')
    const id = crypto.randomUUID()
    instance.storylines.push({
      id,
      name,
      parentStorylineId: parent.id,
      parentNodeId: node.id,
      currentNodeId: node.id,
      source: { kind: 'local', label: parent.name, storylineId: parent.id, nodeId: node.id, turn: node.turn },
    })
    instance.currentStorylineId = id
    notice.value = '已创建新故事线，原故事与后续历史完整保留。'
  }
  function importMockStory() {
    const pack = selectedPackage.value
    if (!pack) return
    const instance = createMockInstance(pack.id, pack.version, '从朋友的故事继续')
    instance.model = { defaultModelId: globalDefaultModelId.value, overridesEnabled: false, groups: {}, characters: {} }
    instance.storylines[0]!.source = {
      kind: 'shared',
      label: '示例玩家的故事线',
      storylineId: 'shared-main',
      nodeId: 'shared-173',
      turn: 173,
    }
    instance.storylines[0]!.currentNodeId = instance.nodes[2]!.id
    instances.value.push(instance)
    selectedInstanceId.value = instance.id
    notice.value = '已创建独立的示例导入实例，可查看历史并从过去的节点开始。'
  }
  function startMock() {
    if (
      selectedPackage.value?.validation.status === 'blocked' ||
      !currentModel.value ||
      !currentInstance.value ||
      !currentStoryline.value
    )
      return
    currentInstance.value.lastPlayedAt = new Date().toISOString()
    core.value = {
      state: 'running',
      mode: 'mock',
      instanceId: currentInstance.value.id,
      storylineId: currentStoryline.value.id,
    }
    notice.value = '模拟启动完成。真实 Core 和游戏前端尚未接入。'
  }
  function stopMock() {
    core.value = { state: 'idle', mode: isTauri() ? 'real' : 'mock' }
    notice.value = '模拟会话已结束。'
  }

  const real = isTauri()
  const busy = ref(false)
  const initialized = ref(!real)
  const realInstances = ref<CoreSnapshot['instances']>([])
  const currentRealInstance = computed(() => realInstances.value.find(i => i.id === selectedInstanceId.value))
  // Mock mode keeps choices in memory so the dialog's save and summary can be checked without Core.
  const mockModels = ref<Record<string, InstanceModels>>({})
  const currentModels = computed(() =>
    real ? currentRealInstance.value?.models : mockModels.value[selectedInstanceId.value],
  )
  const connectionName = (id: string) => connections.value.find(c => c.id === id)?.name
  const presets = ref<CoreSnapshot['presets']>({
    library: [],
    characters: {},
    global: {},
    instances: {},
    recommended: {},
  })
  const presetCharacters = computed(
    () => presets.value.characters[selectedPackageId.value] ?? (real ? [] : mockCharacters),
  )
  const effectivePreset = computed(() => {
    const choice = presets.value.instances[selectedInstanceId.value]
    return choice?.mode === 'custom'
      ? choice.override
      : choice?.mode === 'global'
        ? presets.value.global
        : { ...presets.value.global, ...presets.value.recommended[selectedPackageId.value] }
  })
  const bundledPreset = computed(() => presets.value.bundled?.[selectedPackageId.value])
  const bundlePrompt = ref(false)
  /** Names whose current instance settings the package presets would replace. */
  const bundleOverwrites = computed(() => {
    const bundle = bundledPreset.value,
      choice = presets.value.instances[selectedInstanceId.value]
    if (!bundle || !choice) return []
    const name = (id: string) => presetCharacters.value.find(c => c.id === id)?.name ?? id
    const existingGroups = Object.values(choice.groups ?? {}).map(g => g.name)
    return [
      ...Object.keys(bundle.characters)
        .filter(id => Object.hasOwn(choice.characters ?? {}, id))
        .map(name),
      ...bundle.groups.filter(g => existingGroups.includes(g.name)).map(g => '角色组「' + g.name + '」'),
      ...bundle.groups
        .flatMap(g => g.members)
        .filter(id => Object.hasOwn(choice.memberships ?? {}, id))
        .map(id => name(id) + '的分组'),
    ]
  })
  async function applyBundledPreset(library: boolean) {
    if (!(await action('preset-apply-bundle', { instanceId: selectedInstanceId.value, library }))) return false
    bundlePrompt.value = false
    notice.value = library
      ? '已分配随包角色预设，并存入预设库；下次启动游戏时生效。'
      : '已分配随包角色预设；下次启动游戏时生效。'
    return true
  }
  async function inspectPreset() {
    return action('preset-inspect')
  }
  async function saveGlobalPreset(preset: RolePreset) {
    return action('preset-global', { preset })
  }
  async function saveInstancePreset(choice: PresetChoice) {
    return action('preset-instance', { instanceId: selectedInstanceId.value, choice })
  }
  async function savePresetDrafts(global: RolePreset, choice: PresetChoice) {
    return action('preset-save', { instanceId: selectedInstanceId.value, global, choice })
  }
  async function libraryAction(operation: string, data: Record<string, unknown>) {
    return action(operation, data)
  }
  const frontends = ref<CoreSnapshot['frontends']>({})
  const currentFrontend = computed(() => frontends.value[selectedInstanceId.value])
  const running = computed(() => core.value.state === 'running')
  /** 首页与设置共用游戏状态。 */
  const stageSummary = computed(() => {
    const broken = real && currentRealInstance.value?.brokenConnection === true
    const models = currentModels.value
    const overrides = Object.keys(models?.characters ?? {}).length
    const model = broken
      ? '模型连接已删除'
      : models
        ? models.decision.model + (overrides ? ` · 另有 ${overrides} 个角色单独配置` : '')
        : (currentModel.value?.label ?? '未选择模型')
    const front = currentFrontend.value
    const frontend: 'sandbox' | 'trusted' | 'default' | 'unknown' = !front
      ? real
        ? 'unknown'
        : 'default'
      : front.mode === 'trusted'
        ? 'trusted'
        : front.kind === 'default'
          ? 'default'
          : 'sandbox'
    const blockedReason = !initialized.value
      ? '本机初始化未完成'
      : selectedPackage.value?.validation.status === 'blocked'
        ? '世界包未通过校验'
        : broken
          ? '模型连接已删除，请在本局设置里重新选择'
          : !currentModel.value
            ? '还没有可用模型，请先完成模型设置'
            : ''
    return {
      title: selectedPackage.value?.title ?? '',
      storyline: currentStoryline.value?.name ?? '主故事线',
      model,
      frontend,
      blockedReason,
    }
  })
  /** 本局设置的导航和摘要，直接读取快照。 */
  const drawerRows = computed((): DrawerRow[] => {
    const summary = stageSummary.value,
      play = currentPlaySettings.value
    const presetMode = presets.value.instances[selectedInstanceId.value]?.mode
    const sandboxed = summary.frontend === 'sandbox'
    const packBlocked = selectedPackage.value?.validation.status === 'blocked'
    return [
      {
        id: 'story',
        group: '游玩',
        label: '存档',
        summary: `${summary.storyline} · ${currentInstance.value?.storylines.length ?? 0} 条故事线`,
        action: '管理',
      },
      { id: 'model', group: '游玩', label: '模型', summary: summary.model, action: '更换' },
      {
        id: 'preset',
        group: '游玩',
        label: '角色预设',
        summary: presetMode === 'global' ? '仅用全局默认' : presetMode === 'custom' ? '实例自定义' : '采用包推荐',
        action: '调整',
      },
      {
        id: 'frontend',
        group: '游玩',
        label: '前端权限',
        summary: { sandbox: '沙箱（自定义前端）', trusted: '已信任', default: '官方模板', unknown: '检查中' }[
          summary.frontend
        ],
        action: sandboxed ? '解除沙箱' : '查看',
        warn: sandboxed,
      },
      {
        id: 'play',
        group: '进阶',
        label: '运行参数',
        summary: `${play.maximumWaves} 波 · ${play.maximumNpcCalls} 次调用 · ${play.reactionDeadlineSeconds} 秒`,
        action: '调整',
      },
      {
        id: 'pack-config',
        group: '进阶',
        label: '玩法配置',
        summary: '编辑源包规则，校验后用于新的游玩实例',
        action: '编辑',
        disabled: running.value,
      },
      {
        id: 'editor',
        group: '进阶',
        label: '包编辑',
        disabled: running.value,
        summary: running.value ? '结束游戏后可编辑' : packBlocked ? '包校验失败，打开可查看原因' : '编辑世界包源文件',
        action: '打开',
      },
    ]
  })
  async function inspectPackConfiguration() {
    if (real) return readPackConfig(selectedPackageId.value)
    return {
      packId: selectedPackageId.value,
      packHash: 'preview',
      validation: '这是界面预览，不会修改本地游戏包。',
      entries: [
        {
          id: 'scripts/gameplay',
          title: '房间搜证',
          path: 'worldpack.source.json#/scripts/gameplay/config',
          schema: {
            type: 'object',
            properties: { energy: { type: 'integer', title: '初始精力', minimum: 1, maximum: 20 } },
            required: ['energy'],
            additionalProperties: false,
          },
          text: '{"energy":3}',
        },
      ],
    }
  }
  async function savePackConfiguration(configId: string, packHash: string, value: unknown): Promise<boolean> {
    if (!real) {
      notice.value = '当前为界面预览，未写入本地游戏包。'
      return false
    }
    return action('pack-config-save', { packageId: selectedPackageId.value, configId, packHash, value })
  }
  async function inspectFrontend() {
    if (!real) return true
    return action('frontend-inspect', { instanceId: selectedInstanceId.value })
  }
  /** 前端权限只在检查后才知道；选中一个还没检查过的实例时补查一次，主屏的沙箱状态才可信。 */
  // 后台补查不占用 busy，以免和玩家紧接着的操作抢锁；失败时保持“检查中”，打开前端权限页会再查一次。
  watch([selectedInstanceId, initialized], async ([id, ready]) => {
    if (!real || !ready || !id || frontends.value[id]) return
    try {
      const snapshot = await coreRequest('frontend-inspect', { instanceId: id })
      frontends.value = snapshot.frontends
    } catch {
      /* shown as 检查中 */
    }
  })
  async function grantFrontend(expectedDigest: string, confirmed: boolean) {
    if (!(await action('frontend-grant', { instanceId: selectedInstanceId.value, expectedDigest, confirmed })))
      return false
    notice.value = '已授权此实例的当前前端；内容变化后需重新确认。'
    return true
  }
  async function revokeFrontend() {
    if (!(await action('frontend-revoke', { instanceId: selectedInstanceId.value }))) return false
    notice.value = '前端授权已撤销，恢复沙箱；运行中的页面将切换官方默认模板。'
    return true
  }
  const artworks = ['inn', 'town', 'sea'] as const
  /** 封面只在首次出现时单独读取一次，避免随 2.5 秒快照轮询反复传输图片。 */
  const covers = ref<Record<string, string>>({})
  async function loadCover(id: string) {
    covers.value[id] = ''
    try {
      const url = await packCover(id)
      if (url) {
        covers.value[id] = url
        packages.value = packages.value.map(p => (p.id === id ? { ...p, cover: url } : p))
      }
    } catch {
      /* 封面只是展示资源；读取失败时保留排版封面。 */
    }
  }
  function applySnapshot(snapshot: CoreSnapshot) {
    presets.value = snapshot.presets ?? { library: [], characters: {}, global: {}, instances: {}, recommended: {} }
    frontends.value = snapshot.frontends
    realInstances.value = snapshot.instances
    connections.value = snapshot.connections ?? []
    lastModels.value = snapshot.lastModels
    memoryNone.value = snapshot.preferences?.memoryNone ?? false
    embeddings.value = snapshot.preferences?.embeddings ?? defaultEmbeddings()
    largeText.value = snapshot.preferences?.largeText ?? false
    theme.value = snapshot.preferences?.theme ?? 'system'
    reading.value = snapshot.preferences?.reading ?? { ...DEFAULT_READING }
    audio.value = snapshot.preferences?.audio ?? { ...DEFAULT_AUDIO }
    hostPlugins.value = hostPluginSettings(snapshot.preferences?.hostPlugins ?? [])
    skippedPlugins.value = snapshot.skippedPlugins ?? []
    pluginManifests.value = snapshot.pluginManifests ?? {}
    optionalPluginNote.value = snapshot.optionalPluginNote ?? ''
    packagePlaySettings.value = snapshot.playSettings ?? {}
    dataDirectory.value = snapshot.dataDirectory
    for (const [id, detail] of Object.entries(snapshot.packDetails ?? {})) if (!detail.hasCover) delete covers.value[id]
    packages.value = snapshot.packs.map((p, index) => {
      const detail = snapshot.packDetails?.[p.id]
      return {
        id: p.id,
        version: p.version,
        title: p.title,
        subtitle: '',
        description: detail?.description ?? '',
        genre: '',
        artwork: artworks[index % artworks.length]!,
        ...(covers.value[p.id] ? { cover: covers.value[p.id] } : {}),
        recommendation: { capability: 'balanced', contextTokens: 0, toolCalling: true },
        validation: {
          status: detail?.error ? 'blocked' : 'ready',
          issues: detail?.error ? [detail.error] : [],
          simulated: false,
        },
      }
    })
    profiles.value = snapshot.instances.flatMap(i =>
      i.models
        ? [
            {
              id: i.id,
              label: i.models.decision.model,
              model: i.models.decision.model,
              providerId: i.models.decision.connectionId,
              capability: 'balanced' as const,
              contextTokens: 0,
              toolCalling: true,
            },
          ]
        : [],
    )
    instances.value = snapshot.instances.map(i => ({
      ...i,
      model: { defaultModelId: i.id, overridesEnabled: false, groups: {}, characters: {} },
      currentStorylineId: i.currentStorylineId ?? 'main',
      storylines: i.storylines ?? [
        {
          id: 'main',
          name: '主故事线',
          parentStorylineId: null,
          parentNodeId: null,
          currentNodeId: 'head',
          source: { kind: 'original', label: '本地实例', storylineId: null, nodeId: null, turn: 0 },
        },
      ],
      nodes: i.nodes ?? [
        {
          id: 'head',
          parentNodeId: null,
          title: i.lastPlayedAt ? '已保存的世界进度' : '新的旅程',
          summary: '',
          turn: 0,
          createdAt: '',
        },
      ],
      localSettings: { textSize: 'standard' },
    }))
    core.value = snapshot.core
    for (const [id, detail] of Object.entries(snapshot.packDetails ?? {}))
      if (detail.hasCover && !(id in covers.value)) void loadCover(id)
    // 重新打开窗口时，显示运行中的实例，避免将其他存档标成“正在游玩”。
    const activeId = snapshot.core.state === 'running' ? snapshot.core.instanceId : undefined
    const active = activeId && instances.value.find(i => i.id === activeId)
    if (active) {
      selectedPackageId.value = active.packageId
      selectedInstanceId.value = active.id
      return
    }
    if (!packages.value.some(p => p.id === selectedPackageId.value))
      selectedPackageId.value = packages.value[0]?.id ?? ''
    if (!gameInstances.value.some(i => i.id === selectedInstanceId.value))
      selectedInstanceId.value = preferredInstance()?.id ?? ''
  }
  let revision = 0
  async function action(operation: string, data: Record<string, unknown> = {}): Promise<boolean> {
    if (busy.value) return false
    revision++
    busy.value = true
    try {
      applySnapshot(await coreRequest(operation, data))
      return true
    } catch (error) {
      showError(typeof error === 'string' ? error : error instanceof Error ? error.message : '本机操作失败，请重试。')
      if (!initialized.value) canResetConfig.value = notice.value.startsWith('Launcher 配置损坏')
      return false
    } finally {
      busy.value = false
    }
  }
  async function resetCorruptConfig() {
    if (canResetConfig.value && (await action('reset-corrupt-config'))) {
      initialized.value = true
      canResetConfig.value = false
      notice.value = '已备份损坏配置并重置。原存档文件保留，请重新添加模型连接和世界包。'
      await refreshKeyStatus()
    }
  }
  async function initialize() {
    if (!real) return
    if (await action('snapshot')) {
      canResetConfig.value = false
      notice.value = ''
      initialized.value = true
      await refreshKeyStatus()
    }
  }
  async function refreshKeyStatus() {
    try {
      storedKeys.value = new Set(await connectionKeyStatus(connections.value.map(c => c.id)))
    } catch {
      /* Status is a hint only; starting still reads the store directly. */
    }
  }
  async function saveConnection(connection: ModelConnection, apiKey?: string): Promise<boolean> {
    const previous = connections.value.find(c => c.id === connection.id)
    const origin = (endpoint: string) => {
      try {
        return new URL(endpoint).origin
      } catch {
        return endpoint
      }
    }
    const moved = previous !== undefined && origin(previous.endpoint) !== origin(connection.endpoint)
    if (real) {
      if (!(await action('connection-save', { connection }))) return false
    } else
      connections.value = connections.value.some(c => c.id === connection.id)
        ? connections.value.map(c => (c.id === connection.id ? connection : c))
        : [...connections.value, connection]
    delete modelLists.value[connection.id]
    // A key never follows its connection to another host (the desktop shell enforces this too).
    if (moved && apiKey === undefined) apiKey = ''
    if (apiKey !== undefined) {
      try {
        if (real) await setConnectionKey(connection.id, apiKey)
        else if (apiKey) mockKeys.set(connection.id, apiKey)
        else mockKeys.delete(connection.id)
      } catch (error) {
        showError(typeof error === 'string' ? error : '连接已保存，但 API Key 保存失败。')
        return false
      }
      const next = new Set(storedKeys.value)
      if (apiKey) next.add(connection.id)
      else next.delete(connection.id)
      storedKeys.value = next
    }
    notice.value = '模型连接已保存。'
    return true
  }
  async function removeConnection(id: string): Promise<boolean> {
    if (real) {
      if (!(await action('connection-remove', { connectionId: id }))) return false
    } else {
      connections.value = connections.value.filter(c => c.id !== id)
      mockKeys.delete(id)
    }
    const next = new Set(storedKeys.value)
    next.delete(id)
    storedKeys.value = next
    delete modelLists.value[id]
    notice.value = '模型连接已删除。'
    return true
  }
  async function refreshModels(id: string): Promise<void> {
    modelLists.value[id] = { models: modelLists.value[id]?.models ?? [], loading: true }
    try {
      modelLists.value[id] = {
        models: real ? await listConnectionModels(id) : ['mock-flash', 'mock-pro'],
        loading: false,
      }
    } catch (error) {
      modelLists.value[id] = {
        models: [],
        loading: false,
        error: typeof error === 'string' ? error : error instanceof Error ? error.message : '模型列表获取失败。',
      }
    }
  }
  async function configureModels(models: InstanceModels): Promise<boolean> {
    if (!real) mockModels.value = { ...mockModels.value, [selectedInstanceId.value]: models }
    else if (!(await action('configure', { instanceId: selectedInstanceId.value, models }))) return false
    notice.value = '实例模型配置已保存。'
    return true
  }
  async function loadRealPackage(path: string) {
    if (!(await action('load', { path }))) return false
    selectPackage(packages.value.at(-1)?.id ?? '')
    if (!selectedInstanceId.value) {
      await newInstance('第一次游玩')
      if (!selectedInstanceId.value) return false
    }
    notice.value = '世界包已校验；实例数据将写入独立目录。'
    return true
  }
  async function savePreferences(
    nextTheme: 'system' | 'light' | 'dark',
    nextLargeText: boolean,
    nextReading?: ReadingPreferences,
    nextAudio?: AudioPreferences,
    nextPlugins?: HostPluginSettings[],
    nextMemoryNone?: boolean,
    nextEmbeddings?: EmbeddingPreferences,
  ) {
    const plugins = nextPlugins === undefined ? undefined : hostPluginSettings(nextPlugins)
    if (
      real &&
      !(await action('preferences', {
        theme: nextTheme,
        largeText: nextLargeText,
        ...(nextMemoryNone === undefined ? {} : { memoryNone: nextMemoryNone }),
        ...(nextEmbeddings && { embeddings: nextEmbeddings }),
        ...(nextReading === undefined ? {} : { reading: nextReading }),
        ...(nextAudio === undefined ? {} : { audio: nextAudio }),
        ...(plugins === undefined ? {} : { hostPlugins: plugins }),
      }))
    )
      return false
    theme.value = nextTheme
    if (nextMemoryNone !== undefined) memoryNone.value = nextMemoryNone
    if (nextEmbeddings) embeddings.value = nextEmbeddings
    largeText.value = nextLargeText
    if (nextReading) reading.value = { ...nextReading }
    if (nextAudio) audio.value = { ...nextAudio }
    if (plugins) hostPlugins.value = plugins
    notice.value = '设置已保存，下次启动游戏时生效。'
    return true
  }
  /** 设置窗口的草稿；“应用 / 保存”提交，“取消”回到最近一次应用的值。 */
  const appliedPreferences = () => ({
    theme: theme.value,
    largeText: largeText.value,
    memoryNone: memoryNone.value,
    embeddings: {
      advanced: {
        memory: embeddingParameters('memory', embeddings.value.memory === 'auto', embeddings.value.advanced?.memory),
        attention: embeddingParameters(
          'attention',
          embeddings.value.attention === 'auto',
          embeddings.value.advanced?.attention,
        ),
      },
      memory: typeof embeddings.value.memory === 'string' ? embeddings.value.memory : { ...embeddings.value.memory },
      attention:
        typeof embeddings.value.attention === 'string' ? embeddings.value.attention : { ...embeddings.value.attention },
    },
    reading: { ...reading.value },
    audio: { ...audio.value },
    hostPlugins: hostPlugins.value.map(plugin => ({ ...plugin })),
  })
  const preferencesDraft = ref(appliedPreferences())
  const pluginIdentities = () => preferencesDraft.value.hostPlugins.map(({ id, path }) => ({ id, path: path.trim() }))
  watch(
    pluginIdentities,
    (next, previous) => {
      for (const { id, path } of previous) {
        if (next.some(plugin => plugin.id === id && plugin.path === path)) continue
        delete pluginSecretDrafts.value[id]
        delete pluginSecretsStored.value[id]
      }
    },
    { flush: 'sync' },
  )
  function matchesInstallation(id: string, path: string | undefined) {
    return (
      !!path &&
      hostPlugins.value.some(plugin => plugin.id === id && plugin.path === path) &&
      preferencesDraft.value.hostPlugins.some(plugin => plugin.id === id && plugin.path.trim() === path)
    )
  }
  const preferencesDirty = computed(
    () =>
      JSON.stringify(preferencesDraft.value) !== JSON.stringify(appliedPreferences()) ||
      Object.values(pluginSecretDrafts.value).some(fields => Object.keys(fields).length > 0),
  )
  function resetPreferencesDraft() {
    preferencesDraft.value = appliedPreferences()
    pluginSecretDrafts.value = {}
  }
  /** Mock mode has no plugin files to read. */
  async function inspectPlugin(path: string): Promise<PluginManifestInfo> {
    if (!real) return { missing: true }
    try {
      return await inspectPluginFile(path)
    } catch (error) {
      return {
        error: typeof error === 'string' ? error : error instanceof Error ? error.message : '无法读取插件清单。',
      }
    }
  }
  async function refreshPluginSecrets(pluginId: string, fields: string[]) {
    const path = hostPlugins.value.find(plugin => plugin.id === pluginId)?.path
    if (!real || !fields.length || !matchesInstallation(pluginId, path)) return
    try {
      const stored = await pluginSecretStatus(pluginId, fields)
      if (matchesInstallation(pluginId, path)) pluginSecretsStored.value[pluginId] = stored
    } catch {
      // The status only decorates the form; saving still reports its own errors.
    }
  }
  async function applyPreferences() {
    const draft = preferencesDraft.value
    const identities = pluginIdentities()
    const secrets = identities.map(({ id, path }) => ({ id, path, fields: pluginSecretDrafts.value[id] }))
    for (const slot of ['memory', 'attention'] as const) {
      const choice = draft.embeddings[slot]
      draft.embeddings.advanced[slot] = embeddingParameters(slot, choice === 'auto', draft.embeddings.advanced[slot])
      if (
        typeof choice === 'object' &&
        (!choice.model.trim() || !connections.value.some(c => c.id === choice.connectionId && c.protocol === 'openai'))
      )
        throw new Error('请在「嵌入模型」中选择可用的连接并填写模型标识。')
    }
    if (
      !(await savePreferences(
        draft.theme,
        draft.largeText,
        readingPreferences(draft.reading),
        audioPreferences(draft.audio),
        draft.hostPlugins,
        draft.memoryNone,
        draft.embeddings,
      ))
    )
      return false
    // The desktop shell has removed credentials for old paths. A draft belongs only
    // to the exact installation submitted above, even if the UI changed meanwhile.
    for (const { id, path, fields } of secrets) {
      if (!real || !fields) continue
      for (const [field, value] of Object.entries(fields)) {
        if (pluginSecretDrafts.value[id] !== fields || !matchesInstallation(id, path)) break
        try {
          await setPluginSecret(id, field, value)
        } catch (error) {
          showError(typeof error === 'string' ? error : '无法保存插件密钥。')
          return false
        }
      }
      if (matchesInstallation(id, path)) await refreshPluginSecrets(id, Object.keys(fields))
    }
    if (JSON.stringify(identities) === JSON.stringify(pluginIdentities())) resetPreferencesDraft()
    return true
  }
  async function savePlaySettings(settings: PlaySettings) {
    if (real) {
      if (!(await action('play-settings', { packageId: selectedPackageId.value, settings }))) return false
    } else packagePlaySettings.value = { ...packagePlaySettings.value, [selectedPackageId.value]: settings }
    notice.value = '游玩参数已保存，将作用于此包各实例的下一次启动。'
    return true
  }
  async function startGame() {
    if (!real) {
      startMock()
      return
    }
    notice.value = '正在启动故事线，恢复角色记忆与已提交进度。'
    if (!(await action('start', { instanceId: selectedInstanceId.value }))) return
    await reopenGame()
  }
  async function reopenGame() {
    try {
      await openGame()
      notice.value = memoryNone.value
        ? '游戏已在系统浏览器打开，当前为轻量模式。'
        : '游戏已在系统浏览器打开，Core 记忆已开启。'
    } catch {
      showError('Core 已启动，浏览器打开失败；可点击重新打开。')
    }
  }
  async function stopGame() {
    if (!real) {
      stopMock()
      return
    }
    if (await action('stop')) notice.value = '游戏已结束；已提交进度保留，可继续游玩。'
  }
  async function selectStoryline(id: string): Promise<boolean> {
    if (running.value || busy.value || !currentInstance.value?.storylines.some(line => line.id === id)) return false
    if (!real) {
      if (currentInstance.value) currentInstance.value.currentStorylineId = id
      return true
    }
    return action('story-select', { instanceId: selectedInstanceId.value, storylineId: id })
  }
  async function forkStory(nodeId: string, name: string): Promise<boolean> {
    if (
      running.value ||
      busy.value ||
      !name.trim() ||
      currentInstance.value?.storyError ||
      !currentSavePoints.value.some(node => node.id === nodeId)
    )
      return false
    if (!real) {
      forkAt(nodeId, name)
      return true
    }
    if (!(await action('story-fork', { instanceId: selectedInstanceId.value, nodeId, name }))) return false
    notice.value = '新故事线已创建；首次开始恢复节点当时的角色记忆。原线保留。'
    return true
  }
  // 线路最新的已提交进度可能已超过最后一个保存点。精确载入一律走节点恢复，不回写原线。
  async function loadPoint(lineId: string, nodeId: string): Promise<boolean> {
    const instance = currentInstance.value
    const previous = currentStoryline.value
    const line = instance?.storylines.find(l => l.id === lineId)
    if (
      !instance ||
      !previous ||
      !line ||
      instance.storyError ||
      running.value ||
      busy.value ||
      stageSummary.value.blockedReason
    )
      return false
    const node = reachableSaves(instance.nodes, line).find(n => n.id === nodeId)
    if (!node) return false
    const switchLine = !currentSavePoints.value.some(n => n.id === nodeId)
    if (switchLine && !(await selectStoryline(lineId))) return false
    const name = '载入 ' + (instance.storylines.length + 1) + ' · ' + Array.from(node.title).slice(0, 30).join('')
    if (!(await forkStory(nodeId, name))) {
      if (switchLine && selectedInstanceId.value === instance.id && currentStoryline.value?.id === lineId)
        await selectStoryline(previous.id)
      return false
    }
    if (
      selectedInstanceId.value !== instance.id ||
      currentStoryline.value?.parentNodeId !== node.id ||
      currentStoryline.value.currentNodeId !== node.id ||
      currentStoryline.value.id === previous.id
    ) {
      showError('未能确认恢复的保存点，请核对当前故事线。')
      return false
    }
    await startGame()
    if (!running.value) {
      showError('已保留新故事线「' + name + '」。修正问题后可从主页继续游戏。' + notice.value)
      return false
    }
    return true
  }
  async function openCreator() {
    if (!real) {
      notice.value = '浏览器预览没有运行中的游戏；可用 creator:dev 查看创作者页面样例。'
      return
    }
    try {
      await openCreatorPage()
      notice.value = '创作者页面已在系统浏览器打开。'
    } catch (error) {
      showError(error instanceof Error ? error.message : '创作者页面打开失败。')
    }
  }
  async function openEditor(packageId?: string) {
    if (busy.value || running.value || !initialized.value) return
    if (!real) {
      notice.value = '请通过启动器或 worldpack editor serve 打开包编辑器。'
      return
    }
    busy.value = true
    try {
      await openEditorPage(packageId)
      notice.value = '创作工作台已在系统浏览器打开。'
    } catch (error) {
      showError(typeof error === 'string' ? error : error instanceof Error ? error.message : '包编辑器打开失败。')
    } finally {
      busy.value = false
    }
  }
  async function backupTree(path: string): Promise<boolean> {
    if (!real) return false
    if (!(await action('tree-backup', { instanceId: selectedInstanceId.value, path }))) return false
    notice.value = '整棵已保存存档树已备份；未保存进度未包含。请妥善保管私密备份。'
    return true
  }
  async function restoreTree(path: string, name: string): Promise<boolean> {
    if (!real) return false
    const previous = new Set(instances.value.map(instance => instance.id))
    if (!(await action('tree-restore', { packageId: selectedPackageId.value, path, name }))) return false
    selectedInstanceId.value =
      instances.value.find(instance => !previous.has(instance.id))?.id ?? selectedInstanceId.value
    notice.value = '整树已恢复为独立实例，原实例保留；无独立保存头的线路从已保存叉点继续。恢复未调用模型。'
    return true
  }
  async function exportExcerpt(
    path: string,
    range: { rounds: number } | { nodeId: string },
    perspective: 'player' | 'world',
    instanceId: string,
    lineId: string,
  ) {
    if (!real || !(await action('story-excerpt', { instanceId, lineId, path, perspective, ...range }))) return false
    notice.value = '游玩片段已保存到所选文件。'
    return true
  }
  async function exportStory(nodeId: string, path: string): Promise<boolean> {
    if (!real) return false
    if (!(await action('story-export', { instanceId: selectedInstanceId.value, nodeId, path }))) return false
    notice.value = '完整节点已导出。接收者需要相同游戏包，并使用自己的模型继续。'
    return true
  }
  async function importStory(path: string, name: string): Promise<boolean> {
    if (!real) return false
    const previous = new Set(instances.value.map(instance => instance.id))
    if (!(await action('story-import', { packageId: selectedPackageId.value, path, name }))) return false
    selectedInstanceId.value =
      instances.value.find(instance => !previous.has(instance.id))?.id ?? selectedInstanceId.value
    notice.value = '已导入为独立实例；首次开始恢复存档中的角色记忆。已有实例保留。'
    return true
  }
  let polling = false
  async function refresh(mode: 'idle' | 'details' = 'idle') {
    if (!real || !initialized.value || busy.value || polling) return
    polling = true
    // 轮询发出后如果已切线、创建或删除实例，旧响应不能复原过期的选择。
    const request = revision
    try {
      const snapshot = await coreRequest('snapshot', {
        poll: true,
        ...(mode === 'details' ? { inspectId: selectedInstanceId.value } : {}),
      })
      if (!busy.value && request === revision) {
        applySnapshot(snapshot)
        if (notice.value.startsWith('后台连接中断')) notice.value = ''
      }
    } catch {
      if (request === revision) showError('后台连接中断，正在重连。请核对当前进度后再操作。')
    } finally {
      polling = false
    }
  }

  return {
    running,
    stageSummary,
    drawerRows,
    preferencesDraft,
    preferencesDirty,
    resetPreferencesDraft,
    applyPreferences,
    backupTree,
    restoreTree,
    exportStory,
    exportExcerpt,
    importStory,
    selectStoryline,
    forkStory,
    loadPoint,
    openCreator,
    openEditor,
    savePresetDrafts,
    libraryAction,
    presetCharacters,
    presets,
    bundledPreset,
    bundlePrompt,
    bundleOverwrites,
    applyBundledPreset,
    effectivePreset,
    inspectPreset,
    saveGlobalPreset,
    saveInstancePreset,
    currentFrontend,
    inspectFrontend,
    inspectPackConfiguration,
    savePackConfiguration,
    grantFrontend,
    revokeFrontend,
    real,
    busy,
    initialized,
    realInstances,
    currentRealInstance,
    currentModels,
    connectionName,
    chatConnections,
    connections,
    storedKeys,
    modelLists,
    lastModels,
    saveConnection,
    removeConnection,
    refreshModels,
    configureModels,
    initialize,
    refresh,
    loadRealPackage,
    startGame,
    stopGame,
    reopenGame,
    packages,
    instances,
    profiles,
    globalDefaultModelId,
    dataDirectory,
    largeText,
    theme,
    reading,
    audio,
    hostPlugins,
    skippedPlugins,
    optionalPluginNote,
    pluginManifests,
    pluginSecretDrafts,
    pluginSecretsStored,
    inspectPlugin,
    refreshPluginSecrets,
    currentPlaySettings,
    savePlaySettings,
    savePreferences,
    notice,
    noticeError,
    canResetConfig,
    resetCorruptConfig,
    selectedPackageId,
    selectedInstanceId,
    core,
    selectedPackage,
    currentInstance,
    currentStoryline,
    currentNode,
    currentModel,
    currentHistory,
    currentSavePoints,
    gameInstances,
    selectPackage,
    selectInstance,
    newInstance,
    removeInstance,
    loadMockPackage,
    forkAt,
    importMockStory,
    startMock,
    stopMock,
  }
})
