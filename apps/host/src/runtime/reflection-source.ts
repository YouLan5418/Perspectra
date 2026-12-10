import { canonicalizeWorldJson, type CharacterId } from '@perspectra/sdk/contracts'
import {
  REFLECTION_TRIGGER_KINDS,
  REFLECTION_CONVERSATION_CHANNELS,
  reflectionObject,
  type ReflectionConfig,
  type ReflectionTrigger,
} from '@perspectra/core'
import type { CompiledWorldPackV5 } from '@perspectra/world-pack'
import { packJsonAsset } from './pack-json-asset.ts'

export function loadReflectionConfig(root: string, pack: CompiledWorldPackV5): ReflectionConfig {
  const config = packJsonAsset(root, pack, 'cognition-reflection.json')
  const maxCallsPerCycle = 4
  if (config === undefined) return { triggers: [], maxCallsPerCycle }
  const playerIds = new Set(pack.content.playerSlots.map(slot => slot.characterId))
  const npcs = new Map(
    pack.content.characters
      .filter(row => !playerIds.has(row.characterId))
      .map(row => [String(row.characterId), row.characterId]),
  )
  function actors(value: unknown): ReflectionTrigger['actors'] {
    if (value === 'present' || value === 'witnesses') return value
    if (!Array.isArray(value) || !value.length || value.length > npcs.size || new Set(value).size !== value.length)
      throw new TypeError('反思对象须为在场角色、目击角色或不重复的 NPC 名单')
    return value.map((id: unknown): CharacterId => {
      const npc = typeof id === 'string' ? npcs.get(id) : undefined
      if (!npc) throw new TypeError('反思对象必须是已声明的 NPC')
      return npc
    })
  }
  const rootConfig = reflectionObject(config)
  if (!rootConfig) throw new TypeError('cognition-reflection.json 需要对象')
  if (!Array.isArray(rootConfig.triggers)) {
    const triggers = Object.entries(rootConfig).map(([key, ids]): ReflectionTrigger => {
      if (!key.trim() || !Array.isArray(ids)) throw new TypeError('反思配置需要 triggers 或节拍 ID 到 NPC 名单的映射')
      return { kind: 'beat', key, actors: actors(ids) }
    })
    return { triggers, maxCallsPerCycle }
  }
  const maximum = rootConfig.maxCallsPerCycle === undefined ? maxCallsPerCycle : rootConfig.maxCallsPerCycle
  if (
    Object.keys(rootConfig).some(key => !['triggers', 'maxCallsPerCycle'].includes(key)) ||
    rootConfig.triggers.length > 64 ||
    typeof maximum !== 'number' ||
    !Number.isSafeInteger(maximum) ||
    maximum < 1 ||
    maximum > 12
  )
    throw new TypeError('无效的反思配置或周期预算（1–12）')
  const triggers = rootConfig.triggers.map((value): ReflectionTrigger => {
    const row = reflectionObject(value)
    const kind = row?.kind as ReflectionTrigger['kind']
    if (
      !row ||
      !REFLECTION_TRIGGER_KINDS.includes(kind) ||
      Object.keys(row).some(key => !['kind', 'key', 'actors', 'to', 'minimumObservations', 'channels'].includes(key))
    )
      throw new TypeError('无效的反思触发条件')
    const key = row.key
    const minimum = row.minimumObservations
    const channels = row.channels
    if (kind === 'conversation' ? key !== undefined : typeof key !== 'string' || !key.trim())
      throw new TypeError('非对话反思触发必须填写目标 key')
    if (
      minimum !== undefined &&
      (kind !== 'conversation' ||
        typeof minimum !== 'number' ||
        !Number.isSafeInteger(minimum) ||
        minimum < 2 ||
        minimum > 30)
    )
      throw new TypeError('对话反思阈值须为 2–30 条')
    if (row.to !== undefined) {
      if (kind !== 'status') throw new TypeError('只有状态反思触发可以指定 to')
      canonicalizeWorldJson(row.to)
    }
    if (
      channels !== undefined &&
      (kind !== 'conversation' ||
        !Array.isArray(channels) ||
        channels.length === 0 ||
        new Set(channels).size !== channels.length ||
        channels.some(channel => !REFLECTION_CONVERSATION_CHANNELS.some(allowed => allowed === channel)))
    )
      throw new TypeError('对话反思渠道须填写不重复的 speech 或 message')
    return {
      kind,
      actors: actors(row.actors === undefined ? 'witnesses' : row.actors),
      ...(typeof key === 'string' ? { key } : {}),
      ...(row.to !== undefined ? { to: row.to } : {}),
      ...(typeof minimum === 'number' ? { minimumObservations: minimum } : {}),
      ...(channels !== undefined ? { channels: channels as NonNullable<ReflectionTrigger['channels']> } : {}),
    }
  })
  return { triggers, maxCallsPerCycle: maximum }
}
