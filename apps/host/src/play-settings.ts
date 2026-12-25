import type { EmbeddingParameters } from '@perspectra/memory-core'

/** Bounds and defaults shared by the Launcher form and the process boundary. */
export const EMBEDDING_FIELDS = [
  { key: 'timeoutMs', label: '单次请求超时（毫秒）', min: 100, max: 60000, step: 1, initial: 15000 },
  { key: 'batchSize', label: '每批文本数', min: 1, max: 128, step: 1, initial: 16 },
  { key: 'dimensions', label: '输出维度（0 为模型默认）', min: 0, max: 16384, step: 1, initial: 0 },
  { key: 'probeMs', label: '本机探测超时（毫秒）', min: 100, max: 10000, step: 1, initial: 1200 },
  { key: 'e5BatchSize', label: 'E5 每批文本数', min: 1, max: 32, step: 1, initial: 8 },
  { key: 'e5TimeoutMs', label: 'E5 编码超时（毫秒）', min: 1000, max: 300000, step: 1, initial: 120000 },
  { key: 'passageTokens', label: '记忆分段上限（词元）', min: 16, max: 256, step: 1, initial: 220 },
  { key: 'queryTokens', label: '查询上限（词元）', min: 16, max: 256, step: 1, initial: 256 },
  { key: 'semanticMin', label: '最低语义相似度', min: 0, max: 1, step: 0.01, initial: 0.3 },
  { key: 'semanticLiftMin', label: '最低语义提升', min: 0, max: 1, step: 0.01, initial: 0.3 },
  { key: 'keywordCoverageMin', label: '最低关键词覆盖率', min: 0, max: 1, step: 0.01, initial: 0.15 },
  { key: 'edgeMin', label: '记忆间语义连边阈值', min: 0, max: 1, step: 0.01, initial: 0.8 },
  { key: 'attentionThreshold', label: '关注命中阈值', min: 0, max: 1, step: 0.01, initial: 0.82 },
  { key: 'attentionMs', label: '注意力总时限（毫秒）', min: 500, max: 90000, step: 1, initial: 5000 },
] as const
export type EmbeddingSlot = 'memory' | 'attention'
export function defaultEmbeddingParameters(slot: EmbeddingSlot, local: boolean): EmbeddingParameters {
  const defaults = Object.fromEntries(EMBEDDING_FIELDS.map(f => [f.key, f.initial])) as Record<
    (typeof EMBEDDING_FIELDS)[number]['key'],
    number
  >
  if (slot === 'attention') defaults.timeoutMs = 3500
  return {
    ...defaults,
    ollamaEndpoint: 'http://127.0.0.1:11434',
    ollamaModel: 'embeddinggemma-2:latest',
    queryPrefix: local ? 'task: search result | query: ' : '',
    passagePrefix: local ? 'title: none | text: ' : '',
  }
}

export function embeddingParameters(slot: EmbeddingSlot, local: boolean, input?: unknown): EmbeddingParameters {
  const defaults = defaultEmbeddingParameters(slot, local)
  if (input === undefined) return defaults
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(k => !Object.hasOwn(defaults, k))
  )
    throw new TypeError('嵌入高级设置无效。')
  const options = { ...defaults, ...input }
  for (const field of EMBEDDING_FIELDS) {
    const value = options[field.key]
    if (
      !Number.isFinite(value) ||
      value < field.min ||
      value > field.max ||
      (field.step === 1 && !Number.isInteger(value))
    )
      throw new TypeError(`${field.label}须在 ${field.min}–${field.max} 之间${field.step === 1 ? '且为整数' : ''}。`)
  }
  for (const key of ['queryPrefix', 'passagePrefix'] as const)
    if (typeof options[key] !== 'string' || options[key].length > 512) throw new TypeError('嵌入前缀最多 512 个字符。')
  if (
    typeof options.ollamaModel !== 'string' ||
    !/^[\w./-]+(?::[\w.-]+)?$/.test(options.ollamaModel) ||
    options.ollamaModel.length > 120
  )
    throw new TypeError('请填写有效的 Ollama 模型名。')
  if (!options.ollamaModel.includes(':')) options.ollamaModel += ':latest'
  if (typeof options.ollamaEndpoint !== 'string' || !URL.canParse(options.ollamaEndpoint))
    throw new TypeError('本机 Ollama 地址无效。')
  const url = new URL(options.ollamaEndpoint)
  if (
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.pathname !== '/' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new TypeError('Ollama 只接受本机回环基址，请在「模型接口」配置云端连接。')
  options.ollamaEndpoint = url.origin
  return options
}

/** Local player settings; never change a pack, its rules or committed world facts. */
export const PLAY_SETTING_FIELDS = [
  { key: 'playerInputCharacters', label: '玩家输入字符上限', default: 2000, min: 100, max: 16000, group: '表达与等待' },
  {
    key: 'publicationCharacters',
    label: '角色单次发布字符上限',
    default: 2000,
    min: 100,
    max: 16000,
    group: '表达与等待',
  },
  { key: 'modelTimeoutSeconds', label: '单次模型请求超时（秒）', default: 60, min: 5, max: 300, group: '表达与等待' },
  {
    key: 'activationTimeoutSeconds',
    label: '单角色激活总时限（秒）',
    default: 120,
    min: 5,
    max: 600,
    group: '表达与等待',
  },
  { key: 'maximumWaves', label: '反应周期最多波次', default: 3, min: 1, max: 10, group: '普通反应周期' },
  { key: 'maximumNpcCalls', label: 'NPC 模型调用总预算', default: 8, min: 2, max: 40, group: '普通反应周期' },
  { key: 'maximumCallsPerCharacter', label: '每角色最多激活次数', default: 2, min: 1, max: 10, group: '普通反应周期' },
  // A character who says "I'll go fetch her" may then actually move in the same turn, if calls remain.
  {
    key: 'continueAfterPublish',
    label: '角色发言后可接着行动（1 开 / 0 关，开启后调用更多）',
    default: 0,
    min: 0,
    max: 1,
    group: '普通反应周期',
  },
  {
    key: 'reactionDeadlineSeconds',
    label: '全部角色反应总时限（秒）',
    default: 120,
    min: 5,
    max: 300,
    group: '普通反应周期',
  },
  { key: 'autonomyOpportunities', label: '每角色自主处理机会', default: 1, min: 0, max: 10, group: '自主行动' },
  { key: 'autonomyNpcCalls', label: '自主行动模型调用总预算', default: 3, min: 2, max: 40, group: '自主行动' },
  { key: 'autonomyReactionWaves', label: '自主行动后最多反应波次', default: 1, min: 0, max: 10, group: '自主行动' },
  { key: 'autonomyReactionCalls', label: '自主行动后反应调用总预算', default: 4, min: 2, max: 40, group: '自主行动' },
  {
    key: 'autonomyDeadlineSeconds',
    label: '自主行动及后续反应总时限（秒）',
    default: 60,
    min: 5,
    max: 300,
    group: '自主行动',
  },
  { key: 'activityOpportunities', label: '活动连续处理机会', default: 4, min: 1, max: 20, group: 'Activity' },
  { key: 'activityDeadlineSeconds', label: '活动处理总时限（秒）', default: 90, min: 5, max: 600, group: 'Activity' },
  {
    key: 'memoryTriggerTokens',
    label: '整理触发阈值（估算 Token）',
    default: 170000,
    min: 4000,
    max: 1000000,
    group: 'Core 记忆',
  },
  {
    key: 'memoryCompactTokens',
    label: '单批整理目标（估算 Token）',
    default: 120000,
    min: 1000,
    max: 900000,
    group: 'Core 记忆',
  },
  {
    key: 'memoryRecentTokens',
    label: '近期原文保留目标（估算 Token）',
    default: 16000,
    min: 0,
    max: 500000,
    group: 'Core 记忆',
  },
  { key: 'memoryMaxItems', label: '长期记忆最多交付条数', default: 6, min: 1, max: 30, group: 'Core 记忆' },
  {
    key: 'memoryMaxJsonChars',
    label: '长期记忆交付体积（JSON 字符）',
    default: 12000,
    min: 1000,
    max: 64000,
    group: 'Core 记忆',
  },
] as const
export type PlaySettings = Record<(typeof PLAY_SETTING_FIELDS)[number]['key'], number>
export const DEFAULT_PLAY_SETTINGS = Object.fromEntries(
  PLAY_SETTING_FIELDS.map(field => [field.key, field.default]),
) as PlaySettings
export function playSettings(value: unknown): PlaySettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('游玩参数必须是对象。')
  const record = value as Record<string, unknown>,
    result = { ...DEFAULT_PLAY_SETTINGS }
  if (Object.keys(record).some(key => !PLAY_SETTING_FIELDS.some(field => field.key === key)))
    throw new TypeError('存在未知游玩参数。')
  for (const field of PLAY_SETTING_FIELDS) {
    const v = record[field.key] === undefined ? field.default : record[field.key]
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < field.min || v > field.max)
      throw new TypeError(`${field.label}必须是 ${field.min}–${field.max} 的整数。`)
    result[field.key] = v
  }
  if (result.memoryCompactTokens >= result.memoryTriggerTokens)
    throw new TypeError('单批整理目标必须小于整理触发阈值。')
  if (result.memoryRecentTokens >= result.memoryTriggerTokens)
    throw new TypeError('近期原文保留目标必须小于整理触发阈值。')
  return result
}
export interface ReadingPreferences {
  playView?: 'stage' | 'chat'
  fontSize: number
  lineHeight: number
  autoFollow: boolean
  /** The stage's auto-read pace, 0.5–2 times the default; absent means 1. */
  autoSpeed?: number
}
export const DEFAULT_READING: ReadingPreferences = { fontSize: 17, lineHeight: 1.9, autoFollow: true }
export function readingPreferences(value: unknown): ReadingPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('阅读设置无效。')
  const v = value as Record<string, unknown>
  if (
    Object.keys(v).some(key => !['autoFollow', 'autoSpeed', 'fontSize', 'lineHeight', 'playView'].includes(key)) ||
    (v.playView !== undefined && v.playView !== 'stage' && v.playView !== 'chat') ||
    (v.autoSpeed !== undefined &&
      (typeof v.autoSpeed !== 'number' || !Number.isFinite(v.autoSpeed) || v.autoSpeed < 0.5 || v.autoSpeed > 2)) ||
    typeof v.fontSize !== 'number' ||
    !Number.isInteger(v.fontSize) ||
    v.fontSize < 14 ||
    v.fontSize > 28 ||
    typeof v.lineHeight !== 'number' ||
    !Number.isFinite(v.lineHeight) ||
    v.lineHeight < 1.4 ||
    v.lineHeight > 2.4 ||
    typeof v.autoFollow !== 'boolean'
  )
    throw new TypeError('阅读字号须为 14–28，行距须为 1.4–2.4。')
  return {
    fontSize: v.fontSize,
    lineHeight: v.lineHeight,
    autoFollow: v.autoFollow,
    ...(v.playView === undefined ? {} : { playView: v.playView }),
    ...(v.autoSpeed === undefined ? {} : { autoSpeed: v.autoSpeed as number }),
  }
}
/** The default stage's settings, as the launcher keeps them: reading and sound preferences plus the one
 * appearance (the launcher's theme). Throws on anything out of range, so nothing is half-saved. */
export function launcherPreferencesFromStage(value: unknown): {
  reading: ReadingPreferences
  audio: AudioPreferences
  theme: 'system' | 'light' | 'dark'
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('舞台设置无效。')
  const v = value as Record<string, unknown>
  if (!['system', 'light', 'dark'].includes(String(v.appearance))) throw new TypeError('外观设置无效。')
  return {
    reading: readingPreferences({
      fontSize: v.fontSize,
      lineHeight: v.lineHeight,
      autoFollow: v.autoFollow,
      autoSpeed: v.autoSpeed,
      playView: v.playView,
    }),
    audio: audioPreferences({ volume: v.volume, muted: v.muted, voiceEnabled: v.voiceEnabled }),
    theme: v.appearance as 'system' | 'light' | 'dark',
  }
}

/** Presentation preferences only. Templates decide whether to provide audio playback. */
export interface AudioPreferences {
  volume: number
  muted: boolean
  voiceEnabled: boolean
}
export const DEFAULT_AUDIO: AudioPreferences = { volume: 80, muted: false, voiceEnabled: false }
export function audioPreferences(value: unknown): AudioPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('音频设置无效。')
  const v = value as Record<string, unknown>
  if (
    Object.keys(v).sort().join(',') !== 'muted,voiceEnabled,volume' ||
    typeof v.volume !== 'number' ||
    !Number.isInteger(v.volume) ||
    v.volume < 0 ||
    v.volume > 100 ||
    typeof v.muted !== 'boolean' ||
    typeof v.voiceEnabled !== 'boolean'
  )
    throw new TypeError('音量须为 0–100 的整数，静音和语音开关须为布尔值。')
  return { volume: v.volume, muted: v.muted, voiceEnabled: v.voiceEnabled }
}
