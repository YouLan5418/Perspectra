import { configObject, type ConfigObject } from '@perspectra/world-pack/editor-config'
import { openingLocationIssues, sceneBindingIssues, type WorldRecord } from '@perspectra/world-pack/editor-fields'
import type { KnowledgeRow } from '../../../host/src/editor/knowledge.ts'
import type { Destination, StateRow } from './state-hub.ts'
import { itemIndex } from '@perspectra/host/editor/item-placement'

export const columns = { scene: '开局同场', items: '持有与放置', knowledge: '事实与知识', variables: '公共变量' }
export type Column = keyof typeof columns
export const boundaryNames = {
  known: '开局已知',
  seen: '同场可见',
  eligible: '常驻候选',
  conditional: '条件解锁',
  isolated: '未知隔离',
  placed: '同地放置',
  carried: '随身保管',
  review: '待核对',
}
export type Boundary = keyof typeof boundaryNames
export type Evidence = { status: Boundary; label: string; reason: string; target: Destination }

function documentEvidence(row: KnowledgeRow, actor: string): Evidence {
  const { usage, audience, characterIds, documentId, delivery } = row
  const item = { label: documentId, target: ['knowledge', documentId] as Destination }
  if (usage === 'author_note' || audience === 'director_visible' || audience === 'author_only')
    return { ...item, status: 'isolated', reason: '作者或导演文档，不投递给角色。' }
  if (audience !== 'public' && !characterIds.includes(actor))
    return { ...item, status: 'isolated', reason: '不在指定读者中。' }
  if (usage === 'memory_seed') return { ...item, status: 'known', reason: '开局记忆的指定读者。' }
  if (!delivery) return { ...item, status: 'isolated', reason: '未配置知识投递。' }
  const reader = audience === 'public' ? '公开' : '指定读者'
  const triggers = [delivery.when && '剧情条件', !delivery.constant && '关键词匹配'].filter(Boolean)
  return {
    ...item,
    status: triggers.length ? 'conditional' : 'eligible',
    reason: reader + ' · ' + (triggers.join('、') || '常驻投递') + '，仍受投递预算限制。',
  }
}
function variableEvidence(state: StateRow, location: string, player: boolean): Evidence {
  const { read, target, label, key } = state
  if (!read)
    return { status: 'review', label: label + ' · ' + key, reason: '缺少可见范围声明，无法判断开局是否知情。', target }
  const inRange = !read.locations?.length || read.locations.includes(location)
  const known = read.audience === 'known'
  const reason = [
    known ? '始终已知' : '需规则单独告知',
    read.locations?.length && (inRange ? '开局位于可见地点' : '开局不在可见地点'),
    player && read.playerTruth && '玩家前端可另读真值，角色知情范围不变',
  ]
    .filter(Boolean)
    .join(' · ')
  return { status: !known ? 'isolated' : inRange ? 'known' : 'conditional', label: label + ' · ' + key, reason, target }
}
export function cognitionRows(
  records: WorldRecord[],
  documents: KnowledgeRow[],
  world: ConfigObject,
  states: StateRow[],
) {
  const players = new Set(records.filter(r => r.kind === 'slot').map(r => r.values.characterId))
  const actors = records.filter(r => r.kind === 'character')
  const names = new Map(actors.map(a => [a.id, a.name]))
  const rooms = records.filter(r => r.kind === 'scene' && r.values.lifecycle === 'active')
  const locations = new Map(records.filter(r => r.kind === 'location').map(r => [r.id, r.name]))
  const issues = new Set(openingLocationIssues(records).map(issue => issue.characterId))
  const conflicts = new Set(sceneBindingIssues(records).map(issue => issue.locationId))
  const facts = Array.isArray(world.initialFacts) ? world.initialFacts.map(configObject) : []
  const shared = states.filter(r => r.query?.kind === 'world')
  const inventory = itemIndex(records)
  const placements = [...inventory.items.values()].map(r => ({ r, ...inventory.trace(r.values) }))
  return actors
    .map(actor => {
      const { id } = actor
      const player = players.has(id)
      const location = String(actor.values.initialLocationId ?? '')
      const scene: Evidence[] = []
      const active = rooms.filter(s => Array.isArray(s.values.participantIds) && s.values.participantIds.includes(id))
      for (const room of active) {
        const peers = (room.values.participantIds as string[]).filter(p => p !== id)
        const conflict =
          active.length > 1 ||
          conflicts.has(String(room.values.locationId)) ||
          issues.has(id) ||
          peers.some(p => issues.has(p))
        scene.push({
          label: room.name + ' · ' + room.id,
          status: conflict ? 'review' : 'seen',
          reason: conflict
            ? '存在开局冲突，需核对地点与参与者。'
            : peers.length
              ? '同场角色 · ' + peers.map(p => names.get(p) ?? p).join('、')
              : '已入场，暂无同伴。',
          target: ['scene', room.id, 'participantIds'],
        })
      }
      const items: Evidence[] = []
      for (const p of placements) {
        const { status, reason } = inventory.evidence(p, id)
        if (status === 'remote') continue
        items.push({
          status,
          label: p.r.name,
          reason: p.path + ' · ' + reason,
          target: ['item', p.r.id],
        })
      }
      const knowledge: Evidence[] = facts.map(f => {
        const known = Array.isArray(f.initialAudience) && f.initialAudience.includes(id)
        return {
          label: String(f.factId),
          status: known ? 'known' : 'isolated',
          reason: known ? '开局事实指定此角色知情。' : '不在这条事实的开局知情名单中。',
          target: ['setup', undefined, 'initialFacts'],
        }
      })
      knowledge.push(...documents.map(d => documentEvidence(d, id)))
      const variables = shared.map(s => variableEvidence(s, location, player))
      return {
        actor,
        player,
        location,
        place: locations.get(location) ?? (location || '未指定地点'),
        cells: { scene, items, knowledge, variables },
      }
    })
    .sort((a, b) => Number(b.player) - Number(a.player))
}
export function summarizeEvidence(rows: Evidence[]) {
  const counts = new Map<Boundary, number>()
  for (const r of rows) counts.set(r.status, (counts.get(r.status) ?? 0) + 1)
  return [...counts].map(([status, count]) => ({ status, count }))
}
