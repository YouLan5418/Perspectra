import { variableKey, type Scalar } from '@perspectra/world-pack/editor-fields'
import { activityOutcomeLimits } from '../gameplay/activity-projection.ts'

export interface FlowParticipants {
  npcIds?: string[]
  privateInitial?: { characterId: string; key: string; value: Scalar }[]
}
export interface FlowOutcomes {
  reveals?: { observerId: string; key: string }[]
  moves?: { characterId: string; locationId: string }[]
  items?: { entityId: string; kind?: string; to?: { holderId: string } | { locationId: string } }[]
  privateNotes?: { characterId: string; text: string }[]
}

function fields(value: unknown, allowed: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !allowed.includes(k)))
    throw new TypeError('活动记录字段有误，请核对 ' + allowed.join('、'))
  return value as Record<string, unknown>
}
function required(value: unknown, label: string, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new TypeError(label + '不能为空且不得超过 ' + max + ' 字')
  return value
}
function list<T>(
  source: unknown,
  label: string,
  max: number,
  parse: (raw: unknown) => T,
  identity?: (row: T) => string,
) {
  if (!Array.isArray(source) || source.length > max) throw new TypeError(label + '最多 ' + max + ' 项')
  const rows = source.map((raw, index) => {
    try {
      return parse(raw)
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      throw new TypeError(label + '[' + index + '] ' + error.message)
    }
  })
  if (identity && new Set(rows.map(identity)).size !== rows.length) throw new TypeError(label + '有重复项')
  return rows
}
export function parseParticipants(g: Record<string, unknown>): FlowParticipants {
  const result: FlowParticipants = {}
  if (g.npcIds !== undefined)
    result.npcIds = list(
      g.npcIds,
      '固定参与者',
      8,
      id => required(id, '角色'),
      id => id,
    )
  if (g.privateInitial !== undefined)
    result.privateInitial = list(
      g.privateInitial,
      '参与者个人初值',
      9 * 64,
      raw => {
        const { characterId, key, value } = fields(raw, ['characterId', 'key', 'value'])
        if (typeof value !== 'boolean' && typeof value !== 'number' && typeof value !== 'string')
          throw new TypeError('个人初值类型无效')
        return { characterId: required(characterId, '参与者'), key: variableKey(key), value }
      },
      r => JSON.stringify([r.characterId, r.key]),
    )
  return result
}
export function parseOutcomes(node: Record<string, unknown>, path: string): FlowOutcomes {
  const result: FlowOutcomes = {}
  if (node.reveals !== undefined)
    result.reveals = list(
      node.reveals,
      '状态告知 ' + path + '.reveals',
      activityOutcomeLimits.reveals,
      raw => {
        const r = fields(raw, ['observerId', 'key'])
        return { observerId: required(r.observerId, '告知对象'), key: variableKey(r.key) }
      },
      r => JSON.stringify([r.observerId, r.key]),
    )
  if (node.privateNotes !== undefined)
    result.privateNotes = list(
      node.privateNotes,
      '个人记录 ' + path + '.privateNotes',
      activityOutcomeLimits.privateNotes,
      raw => {
        const r = fields(raw, ['characterId', 'text'])
        return { characterId: required(r.characterId, '参与者'), text: required(r.text, '个人记录', 2000) }
      },
      r => r.characterId,
    )
  if (node.moves !== undefined)
    result.moves = list(
      node.moves,
      '参与者移动 ' + path + '.moves',
      activityOutcomeLimits.moves,
      raw => {
        const r = fields(raw, ['characterId', 'locationId'])
        return { characterId: required(r.characterId, '参与者'), locationId: required(r.locationId, '移动地点') }
      },
      r => r.characterId,
    )
  if (node.items !== undefined)
    result.items = list(node.items, '物品变化 ' + path + '.items', activityOutcomeLimits.items, raw => {
      const r = fields(raw, ['entityId', 'kind', 'to'])
      const item: NonNullable<FlowOutcomes['items']>[number] = { entityId: required(r.entityId, '物品') }
      if (r.kind !== undefined) item.kind = required(r.kind, '物品新外观', 500)
      if (r.to !== undefined) {
        const to = fields(r.to, ['holderId', 'locationId'])
        if (Object.keys(to).length !== 1) throw new TypeError('物品只能交给一名角色或放到一个地点')
        item.to =
          to.holderId === undefined
            ? { locationId: required(to.locationId, '目标地点') }
            : { holderId: required(to.holderId, '接收角色') }
      }
      if (!item.to && !item.kind) throw new TypeError('请指定物品去向或新外观')
      return item
    })
  return result
}
