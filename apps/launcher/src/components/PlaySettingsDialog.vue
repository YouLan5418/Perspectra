<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { RotateCcw } from '@lucide/vue'
import {
  PLAY_SETTING_FIELDS,
  DEFAULT_PLAY_SETTINGS,
  playSettings,
  type PlaySettings,
} from '@perspectra/host/play-settings'
import { useLauncherStore } from '../stores/launcher.ts'
import DialogFrame from './DialogFrame.vue'
import { Button } from './ui/button/index.ts'

type PlayKey = keyof PlaySettings
type TabId = 'dialogue' | 'autonomy' | 'activity' | 'memory'
type ProfileId = 'balanced' | 'light' | 'deep'

interface FieldUiMeta {
  label: string
  unit: string
  wide?: boolean
  tip: string
}

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()
const store = useLauncherStore()

const draft = reactive<PlaySettings>({ ...DEFAULT_PLAY_SETTINGS })
const baseline = ref('')
const activeTab = ref<TabId>('dialogue')
const lastAutonomyOpportunities = ref<number>(DEFAULT_PLAY_SETTINGS.autonomyOpportunities)
const error = ref('')
const statusNote = ref('')

const bounds = Object.fromEntries(PLAY_SETTING_FIELDS.map(field => [field.key, field])) as Record<
  PlayKey,
  (typeof PLAY_SETTING_FIELDS)[number]
>

/** 与底层 PlaySettings 21 个字段严格一一对应，新增字段时由类型检查兜底。 */
const FIELD_META: Record<PlayKey, FieldUiMeta> = {
  playerInputCharacters: {
    label: '玩家输入上限',
    unit: '字符',
    tip: '单次提交玩家发言或行动描述的最大字符数。范围 100–16000，默认 2000。',
  },
  publicationCharacters: {
    label: '角色发布上限',
    unit: '字符',
    tip: '角色单次对外发布对白或动作的最大字符数；模型输出 Token 沿用角色预设。范围 100–16000，默认 2000。',
  },
  modelTimeoutSeconds: {
    label: '单次请求超时',
    unit: '秒',
    tip: '单次调用模型接口的等待上限。范围 5–300 秒，默认 60。',
  },
  activationTimeoutSeconds: {
    label: '单角色激活总时限',
    unit: '秒',
    tip: '一次角色激活可包含多次模型请求；外层更短的时限会先触发。范围 5–600 秒，默认 120。',
  },
  maximumWaves: {
    label: '最多反应波次',
    unit: '波',
    tip: '玩家行动后，在场角色连锁回应的最多轮数。范围 1–10 波，默认 3。',
  },
  maximumNpcCalls: {
    label: 'NPC 调用总预算',
    unit: '次',
    tip: '普通反应周期内全部 NPC 合计可调用模型的最多次数（含执行后的续写）。范围 2–40 次，默认 8。',
  },
  maximumCallsPerCharacter: {
    label: '每角色最多激活',
    unit: '次',
    tip: '按激活机会计数，一次激活内部可能触发多次模型调用。范围 1–10 次，默认 2。',
  },
  continueAfterPublish: {
    label: '角色发言后可接着行动',
    unit: '',
    tip: '开启后，角色说「我去叫她」等发言后，若预算有余可在同回合继续执行移动或动作，会消耗更多模型调用。默认关闭。',
  },
  reactionDeadlineSeconds: {
    label: '全部角色反应总时限',
    unit: '秒',
    tip: '全部角色串行处理共用的总时限，含上下文准备、模型等待和结果提交，独立于活动处理。范围 5–300 秒，默认 120。',
  },
  autonomyOpportunities: {
    label: '每角色自主机会',
    unit: '次',
    tip: '仅作用于作者声明的自主角色；取作者请求与此上限的较小值，0 即关闭自主唤醒。范围 0–10，默认 1。',
  },
  autonomyNpcCalls: {
    label: '自主调用总预算',
    unit: '次',
    tip: '自主行动阶段（不含后续反应）的模型调用总预算，含召回补问、格式修正与结果续写。范围 2–40 次，默认 3。',
  },
  autonomyReactionWaves: {
    label: '后续最多反应波次',
    unit: '波',
    tip: '自主行动产生事实后，其他角色连锁回应的最多波次；0 表示不触发后续反应。范围 0–10 波，默认 1。',
  },
  autonomyReactionCalls: {
    label: '后续反应调用预算',
    unit: '次',
    tip: '自主行动触发后续连锁反应时单独计算的模型调用预算。范围 2–40 次，默认 4。',
  },
  autonomyDeadlineSeconds: {
    label: '自主及后续总时限',
    unit: '秒',
    tip: '自主行动和后续反应共用的总等待上限。范围 5–300 秒，默认 60。',
  },
  activityOpportunities: {
    label: '活动连续处理机会',
    unit: '次',
    tip: '限制活动（Activity）连续推进的最多处理机会，活动本身的规则和轮次仍由创作者定义。范围 1–20 次，默认 4。',
  },
  activityDeadlineSeconds: {
    label: '活动处理总时限',
    unit: '秒',
    tip: '单次活动连续推进的最大总等待时间，独立于普通反应周期。范围 5–600 秒，默认 90。',
  },
  memoryTriggerTokens: {
    label: '整理触发阈值',
    unit: 'Token',
    wide: true,
    tip: '本地估算对话上下文达到该值时触发整理；须严格大于单批整理目标与近期原文保留。范围 4000–1000000，默认 170000。',
  },
  memoryCompactTokens: {
    label: '单批整理目标',
    unit: 'Token',
    wide: true,
    tip: '每次触发整理时计划归纳压缩的估算量，必须小于整理触发阈值。范围 1000–900000，默认 120000。',
  },
  memoryRecentTokens: {
    label: '近期原文保留',
    unit: 'Token',
    wide: true,
    tip: '整理后仍保留在近期上下文中的原文估算目标，必须小于整理触发阈值。范围 0–500000，默认 16000。',
  },
  memoryMaxItems: {
    label: '长期记忆最多交付',
    unit: '条',
    tip: '单次召回最多向角色上下文交付的长期记忆条目数。范围 1–30 条，默认 6。',
  },
  memoryMaxJsonChars: {
    label: '交付体积上限',
    unit: '字符',
    tip: '长期记忆召回结果序列化为 JSON 后的最大字符体积。范围 1000–64000，默认 12000。',
  },
}

/** 快捷档位仅用于一次性填值，不新增底层存储字段。 */
const PROFILES: { id: ProfileId; label: string; values: PlaySettings }[] = [
  { id: 'balanced', label: '标准均衡', values: { ...DEFAULT_PLAY_SETTINGS } },
  {
    id: 'light',
    label: '轻快省流',
    values: {
      ...DEFAULT_PLAY_SETTINGS,
      modelTimeoutSeconds: 45,
      activationTimeoutSeconds: 90,
      maximumWaves: 2,
      maximumNpcCalls: 4,
      maximumCallsPerCharacter: 1,
      continueAfterPublish: 0,
      reactionDeadlineSeconds: 75,
      autonomyOpportunities: 0,
      activityOpportunities: 2,
      activityDeadlineSeconds: 60,
    },
  },
  {
    id: 'deep',
    label: '充分互动',
    values: {
      ...DEFAULT_PLAY_SETTINGS,
      modelTimeoutSeconds: 90,
      activationTimeoutSeconds: 180,
      maximumWaves: 4,
      maximumNpcCalls: 14,
      maximumCallsPerCharacter: 3,
      continueAfterPublish: 1,
      reactionDeadlineSeconds: 180,
      autonomyOpportunities: 2,
      autonomyNpcCalls: 6,
      autonomyReactionWaves: 2,
      autonomyReactionCalls: 6,
      autonomyDeadlineSeconds: 90,
    },
  },
]

const DIALOGUE_BASIC_KEYS: PlayKey[] = [
  'playerInputCharacters',
  'publicationCharacters',
  'modelTimeoutSeconds',
  'activationTimeoutSeconds',
]
const DIALOGUE_REACTION_KEYS: PlayKey[] = [
  'maximumWaves',
  'maximumNpcCalls',
  'maximumCallsPerCharacter',
  'reactionDeadlineSeconds',
]
const AUTONOMY_KEYS: PlayKey[] = [
  'autonomyOpportunities',
  'autonomyNpcCalls',
  'autonomyReactionWaves',
  'autonomyReactionCalls',
  'autonomyDeadlineSeconds',
]
const ACTIVITY_KEYS: PlayKey[] = ['activityOpportunities', 'activityDeadlineSeconds']
const MEMORY_COMPACT_KEYS: PlayKey[] = ['memoryTriggerTokens', 'memoryCompactTokens', 'memoryRecentTokens']
const MEMORY_RECALL_KEYS: PlayKey[] = ['memoryMaxItems', 'memoryMaxJsonChars']

const TABS: { id: TabId; label: string; keys: PlayKey[] }[] = [
  {
    id: 'dialogue',
    label: '对话与反应',
    keys: [...DIALOGUE_BASIC_KEYS, 'continueAfterPublish', ...DIALOGUE_REACTION_KEYS],
  },
  { id: 'autonomy', label: '自主行动', keys: AUTONOMY_KEYS },
  { id: 'activity', label: '活动处理', keys: ACTIVITY_KEYS },
  { id: 'memory', label: '长期记忆', keys: [...MEMORY_COMPACT_KEYS, ...MEMORY_RECALL_KEYS] },
]

const ALL_KEYS = PLAY_SETTING_FIELDS.map(field => field.key) as PlayKey[]

const sameSettings = (a: PlaySettings, b: PlaySettings) => ALL_KEYS.every(key => a[key] === b[key])
const modifiedIn = (keys: readonly PlayKey[]) => keys.filter(key => draft[key] !== DEFAULT_PLAY_SETTINGS[key]).length

const totalModified = computed(() => modifiedIn(ALL_KEYS))
const dirty = computed(() => JSON.stringify(draft) !== baseline.value)
const activeProfile = computed<ProfileId | null>(
  () => PROFILES.find(item => sameSettings(draft, item.values))?.id ?? null,
)
const autonomyEnabled = computed(() => Number(draft.autonomyOpportunities) > 0)

const fieldErrors = computed<Partial<Record<PlayKey, string>>>(() => {
  const result: Partial<Record<PlayKey, string>> = {}
  for (const field of PLAY_SETTING_FIELDS) {
    const value = draft[field.key]
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < field.min || value > field.max) {
      result[field.key] = `须为 ${field.min}–${field.max} 的整数`
    }
  }
  if (!result.memoryTriggerTokens) {
    if (!result.memoryCompactTokens && draft.memoryCompactTokens >= draft.memoryTriggerTokens) {
      result.memoryCompactTokens = '必须小于整理触发阈值'
    }
    if (!result.memoryRecentTokens && draft.memoryRecentTokens >= draft.memoryTriggerTokens) {
      result.memoryRecentTokens = '必须小于整理触发阈值'
    }
  }
  return result
})
const errorCount = computed(() => Object.keys(fieldErrors.value).length)

const timeoutWarning = computed(() => {
  if (fieldErrors.value.modelTimeoutSeconds || fieldErrors.value.activationTimeoutSeconds) return ''
  if (draft.activationTimeoutSeconds < draft.modelTimeoutSeconds) {
    return '「单角色激活总时限」短于「单次请求超时」，单次请求可能在到达自身超时前被外层截断。'
  }
  if (!fieldErrors.value.reactionDeadlineSeconds && draft.reactionDeadlineSeconds < draft.activationTimeoutSeconds) {
    return '「全部角色反应总时限」短于「单角色激活总时限」，整体反应周期可能会提前到达总时限。'
  }
  return ''
})

const memoryStats = computed(() => {
  const trigger = Math.max(1, Number(draft.memoryTriggerTokens) || 1)
  const compact = Math.max(0, Number(draft.memoryCompactTokens) || 0)
  const recent = Math.max(0, Number(draft.memoryRecentTokens) || 0)
  return {
    compactPct: Math.min(100, Math.round((compact / trigger) * 100)),
    recentPct: Math.min(100, Math.round((recent / trigger) * 100)),
    invalidCompact: compact >= trigger,
    invalidRecent: recent >= trigger,
    invalid: compact >= trigger || recent >= trigger,
  }
})

const formatCompact = (value: number) => {
  if (!Number.isFinite(value)) return '—'
  if (value >= 1000 && value % 1000 === 0) return `${value / 1000}k`
  return String(value)
}

function loadCurrent() {
  Object.assign(draft, store.currentPlaySettings)
  if (draft.autonomyOpportunities > 0) lastAutonomyOpportunities.value = draft.autonomyOpportunities
  baseline.value = JSON.stringify(draft)
  error.value = ''
  statusNote.value = ''
}

watch(
  [() => props.open, () => store.selectedPackageId],
  ([open]) => {
    if (open) loadCurrent()
  },
  { immediate: true },
)

watch(
  () => draft.autonomyOpportunities,
  value => {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
      lastAutonomyOpportunities.value = value
    }
  },
)

function touch() {
  error.value = ''
  statusNote.value = ''
}

function applyProfile(values: PlaySettings) {
  Object.assign(draft, values)
  if (values.autonomyOpportunities > 0) lastAutonomyOpportunities.value = values.autonomyOpportunities
  touch()
}

function resetField(key: PlayKey) {
  draft[key] = DEFAULT_PLAY_SETTINGS[key]
  touch()
}

function resetKeys(keys: readonly PlayKey[]) {
  for (const key of keys) draft[key] = DEFAULT_PLAY_SETTINGS[key]
  touch()
}

function resetAllDefaults() {
  Object.assign(draft, DEFAULT_PLAY_SETTINGS)
  lastAutonomyOpportunities.value = DEFAULT_PLAY_SETTINGS.autonomyOpportunities
  touch()
}

function revertUnsaved() {
  if (!baseline.value) return
  Object.assign(draft, JSON.parse(baseline.value) as PlaySettings)
  error.value = ''
  statusNote.value = '已还原未保存的修改'
}

function toggleContinueAfterPublish() {
  draft.continueAfterPublish = draft.continueAfterPublish === 1 ? 0 : 1
  touch()
}

function toggleAutonomy() {
  if (autonomyEnabled.value) {
    if (draft.autonomyOpportunities > 0) lastAutonomyOpportunities.value = draft.autonomyOpportunities
    draft.autonomyOpportunities = 0
  } else {
    draft.autonomyOpportunities = Math.max(
      1,
      lastAutonomyOpportunities.value || DEFAULT_PLAY_SETTINGS.autonomyOpportunities,
    )
  }
  touch()
}

async function save() {
  if (errorCount.value > 0) return
  try {
    error.value = ''
    statusNote.value = ''
    const validated = playSettings(draft)
    if (await store.savePlaySettings(validated)) {
      Object.assign(draft, validated)
      baseline.value = JSON.stringify(draft)
      statusNote.value = '运行参数已保存，下次启动游戏时生效'
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '运行参数无效。'
  }
}

defineExpose({ dirty })
</script>

<template>
  <DialogFrame :open="open" title="" description="" wide @close="emit('close')">
    <!-- 顶部紧凑页头：标题 + 作用域胶囊 + 快捷节奏档位（悬停 0.5s 弹出提示，无 ? 噪点） -->
    <header class="play-head">
      <div class="play-head-title">
        <h2>运行参数</h2>
        <span class="scope-pill hover-tip tip-below">
          全部档案生效
          <span class="hover-tip-bubble" role="tooltip">
            本作品的全部档案都会在下次启动时使用这些参数。修改仅保存在本机启动器配置中，不会写入世界包文件或存档。
          </span>
        </span>
        <span v-if="totalModified > 0" class="mod-pill">已调整 {{ totalModified }} 项</span>
      </div>

      <div class="profile-wrap hover-tip tip-below tip-right">
        <span class="profile-label">快捷档位</span>
        <div class="seg-control" role="group" aria-label="快捷运行档位">
          <button
            v-for="item in PROFILES"
            :key="item.id"
            type="button"
            :disabled="store.busy"
            :aria-pressed="activeProfile === item.id"
            @click="applyProfile(item.values)"
          >
            {{ item.label }}
          </button>
        </div>
        <span class="hover-tip-bubble" role="tooltip">
          按常见游玩偏好一次性填入推荐参数，不会锁定任何配置；选择后仍可逐项微调。
        </span>
      </div>
    </header>

    <!-- 4 分组标签条 -->
    <div class="seg-control play-tabs" role="tablist" aria-label="运行参数分组">
      <button
        v-for="tab in TABS"
        :key="tab.id"
        type="button"
        role="tab"
        :aria-selected="activeTab === tab.id"
        :aria-pressed="activeTab === tab.id"
        @click="activeTab = tab.id"
      >
        <span>{{ tab.label }}</span>
        <span v-if="tab.keys.some(key => fieldErrors[key])" class="tab-err-dot" aria-label="存在无效参数"></span>
        <span v-else-if="modifiedIn(tab.keys) > 0" class="tab-mod-count">{{ modifiedIn(tab.keys) }}</span>
      </button>
    </div>

    <!-- 分组 1：对话与反应 -->
    <template v-if="activeTab === 'dialogue'">
      <section class="play-card">
        <div class="card-head">
          <div class="card-title hover-tip tip-below">
            <h3>文本长度与等待超时</h3>
            <span class="hover-tip-bubble" role="tooltip">
              字符上限分别限制玩家输入与角色单次发布。模型输出 Token
              沿用角色预设。激活可包含多次请求，外层更短的时限会先触发。
            </span>
          </div>
          <button
            v-if="modifiedIn(DIALOGUE_BASIC_KEYS) > 0"
            type="button"
            class="group-reset"
            :disabled="store.busy"
            @click="resetKeys(DIALOGUE_BASIC_KEYS)"
          >
            重置本组
          </button>
        </div>
        <div class="compact-grid">
          <div
            v-for="(key, idx) in DIALOGUE_BASIC_KEYS"
            :key="key"
            class="param-row hover-tip tip-below"
            :class="{
              modified: draft[key] !== DEFAULT_PLAY_SETTINGS[key],
              invalid: !!fieldErrors[key],
              'tip-right': idx % 2 === 1,
            }"
          >
            <div class="param-line">
              <label :for="'play-' + key" class="param-label">
                <span>{{ FIELD_META[key].label }}</span>
                <span v-if="draft[key] !== DEFAULT_PLAY_SETTINGS[key]" class="param-dot"></span>
              </label>
              <div class="param-control">
                <button
                  v-if="draft[key] !== DEFAULT_PLAY_SETTINGS[key]"
                  type="button"
                  class="param-reset"
                  :disabled="store.busy"
                  :title="'恢复默认值 ' + DEFAULT_PLAY_SETTINGS[key]"
                  :aria-label="'恢复' + FIELD_META[key].label + '为默认值 ' + DEFAULT_PLAY_SETTINGS[key]"
                  @click="resetField(key)"
                >
                  <RotateCcw :size="13" />
                </button>
                <div class="num-wrap">
                  <input
                    :id="'play-' + key"
                    v-model.number="draft[key]"
                    type="number"
                    class="num-input"
                    :class="'unit-' + FIELD_META[key].unit.length"
                    :aria-describedby="'tip-' + key"
                    :min="bounds[key].min"
                    :max="bounds[key].max"
                    step="1"
                    :disabled="store.busy"
                    @input="touch"
                  />
                  <span class="num-unit">{{ FIELD_META[key].unit }}</span>
                </div>
              </div>
            </div>
            <p v-if="fieldErrors[key]" class="param-error" role="alert">{{ fieldErrors[key] }}</p>
            <span :id="'tip-' + key" class="hover-tip-bubble" role="tooltip">{{ FIELD_META[key].tip }}</span>
          </div>
        </div>
        <p v-if="timeoutWarning" class="warn-strip" role="status">{{ timeoutWarning }}</p>
      </section>

      <section class="play-card">
        <div class="card-head">
          <div class="card-title hover-tip">
            <h3>普通反应周期</h3>
            <span class="hover-tip-bubble" role="tooltip">
              每角色激活次数统计激活机会，一次激活可能多次调用模型。调用预算含执行后的续写；全部角色串行共用总时限，默认
              120 秒，独立于活动处理。
            </span>
          </div>
          <button
            v-if="modifiedIn(['continueAfterPublish', ...DIALOGUE_REACTION_KEYS]) > 0"
            type="button"
            class="group-reset"
            :disabled="store.busy"
            @click="resetKeys(['continueAfterPublish', ...DIALOGUE_REACTION_KEYS])"
          >
            重置本组
          </button>
        </div>

        <!-- 正向开关替换 0/1 输入框 -->
        <div
          class="switch-row hover-tip"
          :class="{ modified: draft.continueAfterPublish !== DEFAULT_PLAY_SETTINGS.continueAfterPublish }"
        >
          <div class="param-label">
            <span>{{ FIELD_META.continueAfterPublish.label }}</span>
            <span
              v-if="draft.continueAfterPublish !== DEFAULT_PLAY_SETTINGS.continueAfterPublish"
              class="param-dot"
            ></span>
          </div>
          <div class="switch-right">
            <span class="switch-state">{{ draft.continueAfterPublish === 1 ? '已开启' : '已关闭' }}</span>
            <button
              type="button"
              role="switch"
              class="toggle-switch"
              :disabled="store.busy"
              :aria-checked="draft.continueAfterPublish === 1"
              aria-describedby="tip-continueAfterPublish"
              aria-label="角色发言后可接着行动"
              @click="toggleContinueAfterPublish"
            ></button>
          </div>
          <span id="tip-continueAfterPublish" class="hover-tip-bubble" role="tooltip">{{
            FIELD_META.continueAfterPublish.tip
          }}</span>
        </div>

        <div class="compact-grid">
          <div
            v-for="(key, idx) in DIALOGUE_REACTION_KEYS"
            :key="key"
            class="param-row hover-tip"
            :class="{
              modified: draft[key] !== DEFAULT_PLAY_SETTINGS[key],
              invalid: !!fieldErrors[key],
              'tip-right': idx % 2 === 1,
            }"
          >
            <div class="param-line">
              <label :for="'play-' + key" class="param-label">
                <span>{{ FIELD_META[key].label }}</span>
                <span v-if="draft[key] !== DEFAULT_PLAY_SETTINGS[key]" class="param-dot"></span>
              </label>
              <div class="param-control">
                <button
                  v-if="draft[key] !== DEFAULT_PLAY_SETTINGS[key]"
                  type="button"
                  class="param-reset"
                  :disabled="store.busy"
                  :title="'恢复默认值 ' + DEFAULT_PLAY_SETTINGS[key]"
                  :aria-label="'恢复' + FIELD_META[key].label + '为默认值 ' + DEFAULT_PLAY_SETTINGS[key]"
                  @click="resetField(key)"
                >
                  <RotateCcw :size="13" />
                </button>
                <div class="num-wrap">
                  <input
                    :id="'play-' + key"
                    v-model.number="draft[key]"
                    type="number"
                    class="num-input"
                    :class="'unit-' + FIELD_META[key].unit.length"
                    :aria-describedby="'tip-' + key"
                    :min="bounds[key].min"
                    :max="bounds[key].max"
                    step="1"
                    :disabled="store.busy"
                    @input="touch"
                  />
                  <span class="num-unit">{{ FIELD_META[key].unit }}</span>
                </div>
              </div>
            </div>
            <p v-if="fieldErrors[key]" class="param-error" role="alert">{{ fieldErrors[key] }}</p>
            <span :id="'tip-' + key" class="hover-tip-bubble" role="tooltip">{{ FIELD_META[key].tip }}</span>
          </div>
        </div>
      </section>
    </template>

    <!-- 分组 2：自主行动 -->
    <template v-else-if="activeTab === 'autonomy'">
      <section class="play-card">
        <div class="card-head">
          <div class="card-title hover-tip tip-below">
            <h3>自主行动与后续反应</h3>
            <span class="hover-tip-bubble" role="tooltip">
              仅作用于作者声明的自主角色。机会取作者请求与此上限的较小值；0
              关闭自主唤醒。自主行动和后续反应分别计费，共用总时限；触发频率、交互和范围由作者定义。
            </span>
          </div>
          <button
            v-if="modifiedIn(AUTONOMY_KEYS) > 0"
            type="button"
            class="group-reset"
            :disabled="store.busy"
            @click="resetKeys(AUTONOMY_KEYS)"
          >
            重置本组
          </button>
        </div>

        <div
          class="switch-row hover-tip tip-below"
          :class="{
            modified: (draft.autonomyOpportunities === 0) !== (DEFAULT_PLAY_SETTINGS.autonomyOpportunities === 0),
          }"
        >
          <div class="param-label">
            <span>启用角色自主唤醒</span>
            <span
              v-if="(draft.autonomyOpportunities === 0) !== (DEFAULT_PLAY_SETTINGS.autonomyOpportunities === 0)"
              class="param-dot"
            ></span>
          </div>
          <div class="switch-right">
            <span class="switch-state">{{ autonomyEnabled ? '已启用' : '已关闭' }}</span>
            <button
              type="button"
              role="switch"
              class="toggle-switch"
              :disabled="store.busy"
              :aria-checked="autonomyEnabled"
              aria-describedby="tip-autonomy-switch"
              aria-label="启用角色自主唤醒"
              @click="toggleAutonomy"
            ></button>
          </div>
          <span id="tip-autonomy-switch" class="hover-tip-bubble" role="tooltip">
            关闭时将「每角色自主机会」设为 0，暂停全部自主角色主动唤醒；重新开启时恢复原机会数。
          </span>
        </div>

        <div class="compact-grid">
          <div
            v-for="(key, idx) in AUTONOMY_KEYS"
            :key="key"
            class="param-row hover-tip"
            :class="{
              modified: draft[key] !== DEFAULT_PLAY_SETTINGS[key],
              invalid: !!fieldErrors[key],
              mutedRow: !autonomyEnabled,
              'tip-below': idx < 2,
              'tip-right': idx % 2 === 1,
            }"
          >
            <div class="param-line">
              <label :for="'play-' + key" class="param-label">
                <span>{{ FIELD_META[key].label }}</span>
                <span v-if="draft[key] !== DEFAULT_PLAY_SETTINGS[key]" class="param-dot"></span>
              </label>
              <div class="param-control">
                <button
                  v-if="draft[key] !== DEFAULT_PLAY_SETTINGS[key] && autonomyEnabled"
                  type="button"
                  class="param-reset"
                  :disabled="store.busy"
                  :title="'恢复默认值 ' + DEFAULT_PLAY_SETTINGS[key]"
                  :aria-label="'恢复' + FIELD_META[key].label + '为默认值 ' + DEFAULT_PLAY_SETTINGS[key]"
                  @click="resetField(key)"
                >
                  <RotateCcw :size="13" />
                </button>
                <div class="num-wrap">
                  <input
                    :id="'play-' + key"
                    v-model.number="draft[key]"
                    type="number"
                    class="num-input"
                    :class="'unit-' + FIELD_META[key].unit.length"
                    :aria-describedby="'tip-' + key"
                    :min="bounds[key].min"
                    :max="bounds[key].max"
                    step="1"
                    :disabled="store.busy || !autonomyEnabled"
                    @input="touch"
                  />
                  <span class="num-unit">{{ FIELD_META[key].unit }}</span>
                </div>
              </div>
            </div>
            <p v-if="fieldErrors[key]" class="param-error" role="alert">{{ fieldErrors[key] }}</p>
            <span :id="'tip-' + key" class="hover-tip-bubble" role="tooltip">{{ FIELD_META[key].tip }}</span>
          </div>
        </div>
      </section>
    </template>

    <!-- 分组 3：活动处理 -->
    <template v-else-if="activeTab === 'activity'">
      <section class="play-card">
        <div class="card-head">
          <div class="card-title hover-tip tip-below">
            <h3>活动连续处理</h3>
            <span class="hover-tip-bubble" role="tooltip">
              限制活动（Activity）连续处理机会与总等待时间，活动本身的规则和轮次仍由创作者定义。此时限独立于普通反应周期。
            </span>
          </div>
          <button
            v-if="modifiedIn(ACTIVITY_KEYS) > 0"
            type="button"
            class="group-reset"
            :disabled="store.busy"
            @click="resetKeys(ACTIVITY_KEYS)"
          >
            重置本组
          </button>
        </div>
        <div class="compact-grid">
          <div
            v-for="(key, idx) in ACTIVITY_KEYS"
            :key="key"
            class="param-row hover-tip tip-below"
            :class="{
              modified: draft[key] !== DEFAULT_PLAY_SETTINGS[key],
              invalid: !!fieldErrors[key],
              'tip-right': idx % 2 === 1,
            }"
          >
            <div class="param-line">
              <label :for="'play-' + key" class="param-label">
                <span>{{ FIELD_META[key].label }}</span>
                <span v-if="draft[key] !== DEFAULT_PLAY_SETTINGS[key]" class="param-dot"></span>
              </label>
              <div class="param-control">
                <button
                  v-if="draft[key] !== DEFAULT_PLAY_SETTINGS[key]"
                  type="button"
                  class="param-reset"
                  :disabled="store.busy"
                  :title="'恢复默认值 ' + DEFAULT_PLAY_SETTINGS[key]"
                  :aria-label="'恢复' + FIELD_META[key].label + '为默认值 ' + DEFAULT_PLAY_SETTINGS[key]"
                  @click="resetField(key)"
                >
                  <RotateCcw :size="13" />
                </button>
                <div class="num-wrap">
                  <input
                    :id="'play-' + key"
                    v-model.number="draft[key]"
                    type="number"
                    class="num-input"
                    :class="'unit-' + FIELD_META[key].unit.length"
                    :aria-describedby="'tip-' + key"
                    :min="bounds[key].min"
                    :max="bounds[key].max"
                    step="1"
                    :disabled="store.busy"
                    @input="touch"
                  />
                  <span class="num-unit">{{ FIELD_META[key].unit }}</span>
                </div>
              </div>
            </div>
            <p v-if="fieldErrors[key]" class="param-error" role="alert">{{ fieldErrors[key] }}</p>
            <span :id="'tip-' + key" class="hover-tip-bubble" role="tooltip">{{ FIELD_META[key].tip }}</span>
          </div>
        </div>
      </section>
    </template>

    <!-- 分组 4：长期记忆 -->
    <template v-else>
      <section class="play-card">
        <div class="card-head">
          <div class="card-title hover-tip tip-below">
            <h3>整理与保留阈值</h3>
            <span class="hover-tip-bubble" role="tooltip">
              Token 为本地估算值。单批整理目标和近期原文保留量都必须严格小于整理触发阈值。
            </span>
          </div>
          <button
            v-if="modifiedIn(MEMORY_COMPACT_KEYS) > 0"
            type="button"
            class="group-reset"
            :disabled="store.busy"
            @click="resetKeys(MEMORY_COMPACT_KEYS)"
          >
            重置本组
          </button>
        </div>

        <div class="memory-meter" :class="{ invalid: memoryStats.invalid }">
          <div class="meter-head">
            <div class="meter-legend">
              <span><i class="swatch compact"></i>整理 {{ formatCompact(draft.memoryCompactTokens) }}</span>
              <span><i class="swatch recent"></i>保留 {{ formatCompact(draft.memoryRecentTokens) }}</span>
              <span>触发 {{ formatCompact(draft.memoryTriggerTokens) }}</span>
            </div>
            <span class="meter-summary" :class="{ invalid: memoryStats.invalid }">
              {{
                memoryStats.invalid
                  ? '整理目标与保留目标须小于触发阈值'
                  : `整理 ${memoryStats.compactPct}% · 保留 ${memoryStats.recentPct}%`
              }}
            </span>
          </div>
          <div class="meter-track" aria-hidden="true">
            <div
              class="meter-bar compact"
              :class="{ invalid: memoryStats.invalidCompact }"
              :style="{ width: memoryStats.compactPct + '%' }"
            ></div>
            <div
              class="meter-bar recent"
              :class="{ invalid: memoryStats.invalidRecent }"
              :style="{ width: memoryStats.recentPct + '%' }"
            ></div>
          </div>
        </div>

        <div class="compact-grid">
          <div
            v-for="(key, idx) in MEMORY_COMPACT_KEYS"
            :key="key"
            class="param-row hover-tip"
            :class="{
              modified: draft[key] !== DEFAULT_PLAY_SETTINGS[key],
              invalid: !!fieldErrors[key],
              'tip-below': idx < 2,
              'tip-right': idx % 2 === 1,
            }"
          >
            <div class="param-line">
              <label :for="'play-' + key" class="param-label">
                <span>{{ FIELD_META[key].label }}</span>
                <span v-if="draft[key] !== DEFAULT_PLAY_SETTINGS[key]" class="param-dot"></span>
              </label>
              <div class="param-control">
                <button
                  v-if="draft[key] !== DEFAULT_PLAY_SETTINGS[key]"
                  type="button"
                  class="param-reset"
                  :disabled="store.busy"
                  :title="'恢复默认值 ' + DEFAULT_PLAY_SETTINGS[key]"
                  :aria-label="'恢复' + FIELD_META[key].label + '为默认值 ' + DEFAULT_PLAY_SETTINGS[key]"
                  @click="resetField(key)"
                >
                  <RotateCcw :size="13" />
                </button>
                <div class="num-wrap wide">
                  <input
                    :id="'play-' + key"
                    v-model.number="draft[key]"
                    type="number"
                    class="num-input unit-token"
                    :aria-describedby="'tip-' + key"
                    :min="bounds[key].min"
                    :max="bounds[key].max"
                    step="1"
                    :disabled="store.busy"
                    @input="touch"
                  />
                  <span class="num-unit">{{ FIELD_META[key].unit }}</span>
                </div>
              </div>
            </div>
            <p v-if="fieldErrors[key]" class="param-error" role="alert">{{ fieldErrors[key] }}</p>
            <span :id="'tip-' + key" class="hover-tip-bubble" role="tooltip">{{ FIELD_META[key].tip }}</span>
          </div>
        </div>
      </section>

      <section class="play-card">
        <div class="card-head">
          <div class="card-title hover-tip">
            <h3>长期记忆召回交付</h3>
            <span class="hover-tip-bubble" role="tooltip">
              仅限制长期记忆检索后交付给角色上下文的条目数与 JSON 字符体积，不影响近期原文保留。
            </span>
          </div>
          <button
            v-if="modifiedIn(MEMORY_RECALL_KEYS) > 0"
            type="button"
            class="group-reset"
            :disabled="store.busy"
            @click="resetKeys(MEMORY_RECALL_KEYS)"
          >
            重置本组
          </button>
        </div>
        <div class="compact-grid">
          <div
            v-for="(key, idx) in MEMORY_RECALL_KEYS"
            :key="key"
            class="param-row hover-tip"
            :class="{
              modified: draft[key] !== DEFAULT_PLAY_SETTINGS[key],
              invalid: !!fieldErrors[key],
              'tip-right': idx % 2 === 1,
            }"
          >
            <div class="param-line">
              <label :for="'play-' + key" class="param-label">
                <span>{{ FIELD_META[key].label }}</span>
                <span v-if="draft[key] !== DEFAULT_PLAY_SETTINGS[key]" class="param-dot"></span>
              </label>
              <div class="param-control">
                <button
                  v-if="draft[key] !== DEFAULT_PLAY_SETTINGS[key]"
                  type="button"
                  class="param-reset"
                  :disabled="store.busy"
                  :title="'恢复默认值 ' + DEFAULT_PLAY_SETTINGS[key]"
                  :aria-label="'恢复' + FIELD_META[key].label + '为默认值 ' + DEFAULT_PLAY_SETTINGS[key]"
                  @click="resetField(key)"
                >
                  <RotateCcw :size="13" />
                </button>
                <div class="num-wrap">
                  <input
                    :id="'play-' + key"
                    v-model.number="draft[key]"
                    type="number"
                    class="num-input"
                    :class="'unit-' + FIELD_META[key].unit.length"
                    :aria-describedby="'tip-' + key"
                    :min="bounds[key].min"
                    :max="bounds[key].max"
                    step="1"
                    :disabled="store.busy"
                    @input="touch"
                  />
                  <span class="num-unit">{{ FIELD_META[key].unit }}</span>
                </div>
              </div>
            </div>
            <p v-if="fieldErrors[key]" class="param-error" role="alert">{{ fieldErrors[key] }}</p>
            <span :id="'tip-' + key" class="hover-tip-bubble" role="tooltip">{{ FIELD_META[key].tip }}</span>
          </div>
        </div>
      </section>
    </template>

    <p v-if="error" class="form-alert" role="alert">{{ error }}</p>

    <!-- 底部统一操作栏 -->
    <div class="dialog-actions play-foot">
      <div class="dialog-actions-left">
        <span v-if="errorCount > 0" class="foot-status err">有 {{ errorCount }} 项参数无效或冲突，请修正后再保存</span>
        <span v-else-if="dirty" class="foot-status dirty">有未保存的修改</span>
        <span v-else-if="statusNote" class="foot-status saved" role="status">{{ statusNote }}</span>
        <span v-else class="foot-status muted">下次启动游戏时对本作品全部档案生效</span>
      </div>
      <div class="dialog-actions-right">
        <Button variant="outline" :disabled="store.busy || totalModified === 0" @click="resetAllDefaults">
          全部恢复默认
        </Button>
        <Button v-if="dirty" variant="outline" :disabled="store.busy" @click="revertUnsaved">还原</Button>
        <Button :disabled="store.busy || !dirty || errorCount > 0" @click="save">保存运行参数</Button>
      </div>
    </div>
  </DialogFrame>
</template>

<style scoped>
/* 0.5s 悬停弹出提示气泡：快速划过不闪屏，停留 0.5s 展示详情，离开即刻隐藏 */
.hover-tip {
  position: relative;
}
.hover-tip:hover {
  z-index: 30;
}
.hover-tip-bubble {
  position: absolute;
  left: 8px;
  bottom: calc(100% + 7px);
  width: max-content;
  max-width: min(296px, 74vw);
  padding: 8px 11px;
  border-radius: 10px;
  background: var(--card-bg);
  color: var(--foreground);
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.55;
  text-align: left;
  white-space: normal;
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  transform: translateY(3px);
  transition:
    opacity 0.12s ease 0s,
    transform 0.12s ease 0s,
    visibility 0s linear 0.12s;
  z-index: 60;
}
.hover-tip.tip-below > .hover-tip-bubble {
  bottom: auto;
  top: calc(100% + 7px);
  transform: translateY(-3px);
}
.hover-tip.tip-right > .hover-tip-bubble {
  left: auto;
  right: 8px;
}
.hover-tip:hover > .hover-tip-bubble {
  opacity: 1;
  visibility: visible;
  transform: translateY(0);
  transition:
    opacity 0.16s ease 0.5s,
    transform 0.16s ease 0.5s,
    visibility 0s linear 0.5s;
}

.play-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  padding-right: 26px;
}
.play-head-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.scope-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 9999px;
  background: var(--secondary);
  color: var(--muted-foreground);
  font-size: 12px;
  cursor: default;
}
.mod-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 9999px;
  border: 1px solid var(--selected-border);
  background: var(--selected);
  color: var(--primary);
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.profile-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
}
.profile-label {
  font-size: 12px;
  color: var(--muted-foreground);
  white-space: nowrap;
  cursor: default;
}
.play-tabs {
  display: flex;
  width: 100%;
}
.play-tabs button {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  padding: 6px 10px;
}
.tab-mod-count {
  padding: 0 6px;
  border-radius: 9999px;
  background: var(--selected);
  color: var(--primary);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
}
.tab-err-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: var(--danger);
}

.play-card {
  display: grid;
  gap: 12px;
  padding: 15px 16px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: var(--card-bg);
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.card-title {
  display: inline-flex;
  align-items: center;
  cursor: default;
}
.card-title h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
  color: var(--foreground);
}
.group-reset {
  border: 0;
  background: transparent;
  padding: 2px 6px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--muted-foreground);
  transition:
    color 0.14s ease,
    background 0.14s ease;
}
.group-reset:hover:enabled {
  color: var(--foreground);
  background: var(--secondary);
}

.compact-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px 10px;
}
@container pane (min-width: 620px) {
  .compact-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.param-row,
.switch-row {
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--background);
  padding: 7px 11px;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease;
}
.param-row:hover,
.switch-row:hover {
  border-color: var(--border-strong);
}
.param-row.modified,
.switch-row.modified {
  border-color: var(--selected-border);
}
.param-row.invalid {
  border-color: var(--danger);
}
.param-row.mutedRow .param-line {
  opacity: 0.46;
}
.param-line,
.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}
.param-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--foreground);
  min-width: 0;
}
.param-label > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.param-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: var(--primary);
  flex: none;
}
.param-control {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.param-reset {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted-foreground);
  transition:
    color 0.14s ease,
    background 0.14s ease;
}
.param-reset:hover:enabled {
  color: var(--primary);
  background: var(--secondary);
}

.num-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 114px;
}
.num-wrap.wide {
  width: 138px;
}
.num-input {
  width: 100%;
  height: 30px;
  padding: 4px 28px 4px 9px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--card-bg);
  color: var(--foreground);
  font-size: 13px;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
  text-align: right;
  outline: none;
  transition:
    border-color 0.14s ease,
    box-shadow 0.14s ease;
}
.num-input.unit-2 {
  padding-right: 40px;
}
.num-input.unit-token {
  padding-right: 50px;
}
.num-input:focus {
  border-color: var(--primary);
  box-shadow: 0 0 0 2px var(--selected);
}
.param-row.invalid .num-input {
  border-color: var(--danger);
}
.num-unit {
  position: absolute;
  right: 8px;
  font-size: 11.5px;
  color: var(--muted-foreground);
  pointer-events: none;
  user-select: none;
}
.param-error {
  margin: 4px 0 0;
  font-size: 11.5px;
  color: var(--danger);
  text-align: right;
}

.switch-row {
  min-height: 44px;
}
.switch-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.switch-state {
  font-size: 12px;
  color: var(--muted-foreground);
}

.warn-strip {
  margin: 0;
  padding: 8px 12px;
  border-radius: 9px;
  border: 1px solid var(--warning);
  background: var(--warning-bg);
  color: var(--warning);
  font-size: 12px;
  line-height: 1.55;
}

.memory-meter {
  display: grid;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--background);
}
.memory-meter.invalid {
  border-color: var(--danger);
}
.meter-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.meter-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  color: var(--muted-foreground);
}
.meter-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.swatch {
  width: 8px;
  height: 8px;
  border-radius: 9999px;
  display: inline-block;
}
.swatch.compact {
  background: color-mix(in srgb, var(--primary) 42%, transparent);
}
.swatch.recent {
  background: var(--primary);
}
.meter-summary {
  font-weight: 550;
  color: var(--foreground);
}
.meter-summary.invalid {
  color: var(--danger);
}
.meter-track {
  position: relative;
  height: 7px;
  border-radius: 9999px;
  background: var(--secondary);
  overflow: hidden;
}
.meter-bar {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: 9999px;
  transition: width 0.2s ease;
}
.meter-bar.compact {
  left: 0;
  background: color-mix(in srgb, var(--primary) 38%, transparent);
}
.meter-bar.recent {
  right: 0;
  background: var(--primary);
}
.meter-bar.invalid {
  background: var(--danger);
}

.form-alert {
  margin: 0;
  font-size: 12.5px;
  color: var(--danger);
}
.play-foot {
  justify-content: space-between;
}
.foot-status {
  font-size: 12.5px;
}
.foot-status.dirty {
  color: var(--warning);
  font-weight: 550;
}
.foot-status.saved {
  color: var(--success);
  font-weight: 550;
}
.foot-status.err {
  color: var(--danger);
  font-weight: 550;
}
</style>
