import type { GeneratedActivity } from '@perspectra/sdk'
import { createRpgMapBattleHooks } from './battle.ts'
import { ConfigInputError, type RpgConfig } from './config.ts'

const ACTIVITY_KEY = /^[a-z][a-z0-9-]{0,40}$/u
const MAP_CONFIG_LIMIT = 256 * 1024

export interface MapActivityOptions {
  /** 包内首位玩家角色；未提供时回退到 `party.leader`。 */
  playerId?: string
  /** 角色与地点展示名，用于活动标题和战斗播报。 */
  names?: Record<string, string>
}

/** `rpg-map-<location id without location:>`，地图原生活动的唯一标识。 */
export const mapActivityKey = (locationId: string) => 'rpg-map-' + locationId.replace(/^location:/u, '')

/** Resolve and check the exact generated payload without constructing any activity hooks. */
export function prepareMapActivities(config: RpgConfig, options: MapActivityOptions) {
  const playerId = options.playerId ?? config.party?.leader
  if (playerId === undefined || !(playerId in config.characters))
    throw new ConfigInputError('characters', '需要配置玩家角色的数值（或在 party.leader 指明玩家）')
  const names = options.names ?? {}
  const npcIds = Object.keys(config.characters).filter(id => id !== playerId)
  return config.maps.map((map, i) => {
    const key = mapActivityKey(map.locationId)
    if (!ACTIVITY_KEY.test(key))
      throw new ConfigInputError(
        `maps[${i}].locationId`,
        '地点 ID 去掉 location: 后需要是小写字母开头的小写字母、数字、连字符，至多 33 字符',
      )
    // Reserve template IDs up front. A later template such as golem-2 must keep its
    // own identity, and a template named like a character must never shadow that actor.
    const taken = new Set(Object.keys(config.characters))
    const instances = new Map<string, { first: string; count: number; suffix: number }>()
    const enemies = (map.enemies ?? []).map(id => {
      const series = instances.get(id) ?? { first: '', count: 0, suffix: 1 }
      let instanceId = id
      if (taken.has(id)) {
        do instanceId = `${id}-${++series.suffix}`
        while (taken.has(instanceId) || Object.hasOwn(config.enemies, instanceId))
      }
      taken.add(instanceId)
      series.count++
      if (series.count === 1) series.first = instanceId
      instances.set(id, series)
      const enemy = config.enemies[id]!
      return { ...enemy, id: instanceId, name: series.count > 1 ? enemy.name + series.count : enemy.name }
    })
    const used = new Set([
      ...Object.values(config.characters).flatMap(c => c.skills),
      ...enemies.flatMap(e => e.skills),
    ])
    const mapConfig = {
      title: (names[map.locationId] ?? map.locationId).slice(0, 80),
      playerId,
      npcIds,
      names,
      locationId: map.locationId,
      narration: map.narration,
      engage: map.engage ?? 'on-enter',
      enemies,
      drops: map.drops ?? [],
      scripted: (map.scripted ?? []).map(cue =>
        cue.target ? { ...cue, target: instances.get(cue.target)!.first } : cue,
      ),
      stats: config.stats.map(({ key: statId, label }) => ({ key: statId, label })),
      characters: config.characters,
      skills: config.skills.filter(s => used.has(s.id)),
      combatStatuses: config.combatStatuses,
      battleValues: config.battleValues,
      equipment: config.equipment,
      ...(config.defeat ? { defeat: config.defeat } : {}),
      retreat: config.retreat,
      lockDuringBattle: config.party?.lockDuringBattle ?? true,
    }
    if (Buffer.byteLength(JSON.stringify(mapConfig)) > MAP_CONFIG_LIMIT)
      throw new ConfigInputError(`maps[${i}]`, '地图活动配置超过 256 KiB')
    return { key, mapConfig }
  })
}

/** 为每张地图构造原生 TypeScript 探索与战斗活动定义，不再拼接脚本文本。 */
export function generateMapActivities(config: RpgConfig, options: MapActivityOptions = {}): GeneratedActivity[] {
  return prepareMapActivities(config, options).map(({ key, mapConfig }) => ({
    key,
    // Visibility belongs to the player projection, outside the per-map rule payload budget.
    activity: createRpgMapBattleHooks({ ...mapConfig, stats: config.stats }),
  }))
}
