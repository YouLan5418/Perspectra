import {
  jsonArrayAt,
  jsonHashAt,
  jsonKeysAt,
  jsonObjectAt,
  jsonTextAt,
  jsonUniqueAt,
  type WorldEventDraft,
} from '@perspectra/sdk/contracts'

/** Core 专用冷升级修订事件名；普通回合与玩法裁定不得直接提交。 */
export const PACK_UPGRADED_EVENT = 'pack.upgraded'

const dispatchFields = ['actionId', 'branchId', 'actorId', 'operation', 'capability', 'version', 'method']

function assertObjectParent(value: unknown, path: string): void {
  const parent = jsonObjectAt(value, path)
  jsonKeysAt(parent, path, ['kind', 'id'])
  if (parent.kind !== 'location' && parent.kind !== 'character' && parent.kind !== 'entity')
    throw new TypeError(`invalid ${path}.kind`)
  jsonTextAt(parent.id, `${path}.id`)
}

function assertObjectAccess(value: unknown, path: string): void {
  const access = jsonObjectAt(value, path)
  jsonKeysAt(access, path, ['open', 'transparent'])
  if (typeof access.open !== 'boolean' || typeof access.transparent !== 'boolean')
    throw new TypeError(`invalid ${path}`)
}

function assertComponentTarget(value: unknown, path: string): void {
  const target = jsonObjectAt(value, path)
  jsonKeysAt(target, path, ['kind', 'id'])
  if (target.kind !== 'entity' && target.kind !== 'location') throw new TypeError(`invalid ${path}.kind`)
  jsonTextAt(target.id, `${path}.id`)
}

function assertComponentSource(value: unknown, path: string): void {
  const source = jsonObjectAt(value, path)
  if (source.kind === 'initial') {
    jsonKeysAt(source, path, ['kind'], { optional: ['moduleId'] })
    if (source.moduleId !== undefined) jsonTextAt(source.moduleId, `${path}.moduleId`)
    return
  }
  if (source.kind === 'operation') {
    jsonKeysAt(source, path, ['kind', 'operation', 'actorId', 'moduleId'], { optional: ['activityKey'] })
    jsonTextAt(source.operation, `${path}.operation`)
    jsonTextAt(source.actorId, `${path}.actorId`)
    jsonTextAt(source.moduleId, `${path}.moduleId`)
    if (source.activityKey !== undefined) jsonTextAt(source.activityKey, `${path}.activityKey`)
    return
  }
  if (source.kind === 'activity') {
    jsonKeysAt(source, path, ['kind', 'activityKey', 'actorId', 'moduleId'])
    jsonTextAt(source.activityKey, `${path}.activityKey`)
    jsonTextAt(source.actorId, `${path}.actorId`)
    jsonTextAt(source.moduleId, `${path}.moduleId`)
    return
  }
  if (source.kind === 'cycle') {
    jsonKeysAt(source, path, ['kind', 'cycleId', 'moduleId'], { optional: ['activityKey'] })
    jsonTextAt(source.cycleId, `${path}.cycleId`)
    jsonTextAt(source.moduleId, `${path}.moduleId`)
    if (source.activityKey !== undefined) jsonTextAt(source.activityKey, `${path}.activityKey`)
    return
  }
  if (source.kind === 'receipt') {
    jsonKeysAt(source, path, ['kind', 'actionId', 'operation', 'actorId', 'moduleId'])
    jsonTextAt(source.actionId, `${path}.actionId`)
    jsonTextAt(source.operation, `${path}.operation`)
    jsonTextAt(source.actorId, `${path}.actorId`)
    jsonTextAt(source.moduleId, `${path}.moduleId`)
    return
  }
  throw new TypeError(`invalid ${path}.kind`)
}

const RUNTIME_EVENT_TYPES = new Set([
  'external-action.recorded',
  'player-turn.recorded',
  'entity.created',
  'entity.reparented',
  'entity.access-changed',
  'entity.removed',
  'component.updated',
  PACK_UPGRADED_EVENT,
])

/** 运行时记账与 V2 动态世界事件不写入 v10 冻结清单，避免改变既有世界的清单和创世哈希。 */
export function isRuntimeEvent({ eventType, eventVersion, data }: WorldEventDraft): boolean {
  if (!RUNTIME_EVENT_TYPES.has(eventType)) return false
  if (eventVersion !== 1) throw new TypeError(`unsupported ${eventType} version`)
  const row = jsonObjectAt(data, eventType)

  if (eventType === 'player-turn.recorded') {
    jsonKeysAt(row, eventType, ['round'], { optional: ['pause', 'cycleId'] })
    if (
      typeof row.round !== 'number' ||
      !Number.isSafeInteger(row.round) ||
      row.round < 0 ||
      (row.pause !== undefined && row.pause !== true)
    )
      throw new TypeError('invalid player-turn.recorded')
    if (row.cycleId !== undefined) jsonTextAt(row.cycleId, 'player-turn.recorded.cycleId')
    return true
  }

  if (eventType === 'external-action.recorded') {
    jsonKeysAt(row, eventType, ['kind', ...dispatchFields], { optional: ['activityId', 'allowWake'] })
    if (
      (row.kind !== 'queued' && row.kind !== 'completed') ||
      (row.allowWake !== undefined && typeof row.allowWake !== 'boolean')
    )
      throw new TypeError('invalid external-action.recorded')
    for (const key of dispatchFields) jsonTextAt(row[key], `${eventType}.${key}`)
    if (row.activityId !== undefined) jsonTextAt(row.activityId, 'external-action.recorded.activityId')
    return true
  }

  if (eventType === 'entity.created') {
    jsonKeysAt(row, eventType, ['entityId', 'templateId', 'kind', 'parent'], {
      optional: ['name', 'access', 'characterId', 'interactionId', 'sourceModuleId', 'externalRef'],
    })
    jsonTextAt(row.entityId, `${eventType}.entityId`)
    jsonTextAt(row.templateId, `${eventType}.templateId`)
    jsonTextAt(row.kind, `${eventType}.kind`)
    assertObjectParent(row.parent, `${eventType}.parent`)
    if (row.name !== undefined) jsonTextAt(row.name, `${eventType}.name`)
    if (row.access !== undefined) assertObjectAccess(row.access, `${eventType}.access`)
    if (row.characterId !== undefined) jsonTextAt(row.characterId, `${eventType}.characterId`)
    if (row.interactionId !== undefined) jsonTextAt(row.interactionId, `${eventType}.interactionId`)
    if (row.sourceModuleId !== undefined) jsonTextAt(row.sourceModuleId, `${eventType}.sourceModuleId`)
    if (row.externalRef !== undefined) {
      const ref = jsonObjectAt(row.externalRef, `${eventType}.externalRef`)
      jsonKeysAt(ref, `${eventType}.externalRef`, ['capability', 'externalId'])
      jsonTextAt(ref.capability, `${eventType}.externalRef.capability`)
      jsonTextAt(ref.externalId, `${eventType}.externalRef.externalId`)
    }
    return true
  }

  if (eventType === 'entity.reparented') {
    jsonKeysAt(row, eventType, ['entityId', 'fromParent', 'toParent', 'interactionId'], {
      optional: ['characterId', 'sourceModuleId'],
    })
    jsonTextAt(row.entityId, `${eventType}.entityId`)
    assertObjectParent(row.fromParent, `${eventType}.fromParent`)
    assertObjectParent(row.toParent, `${eventType}.toParent`)
    if (row.characterId !== undefined) jsonTextAt(row.characterId, `${eventType}.characterId`)
    jsonTextAt(row.interactionId, `${eventType}.interactionId`)
    if (row.sourceModuleId !== undefined) jsonTextAt(row.sourceModuleId, `${eventType}.sourceModuleId`)
    if (row.characterId === undefined && row.sourceModuleId === undefined)
      throw new TypeError(`${eventType} requires characterId or sourceModuleId`)
    return true
  }

  if (eventType === 'entity.access-changed') {
    jsonKeysAt(row, eventType, ['entityId', 'fromOpen', 'toOpen'], {
      optional: ['characterId', 'interactionId', 'sourceModuleId'],
    })
    jsonTextAt(row.entityId, `${eventType}.entityId`)
    if (typeof row.fromOpen !== 'boolean' || typeof row.toOpen !== 'boolean' || row.fromOpen === row.toOpen)
      throw new TypeError(`invalid ${eventType}`)
    if (row.characterId !== undefined) jsonTextAt(row.characterId, `${eventType}.characterId`)
    if (row.interactionId !== undefined) jsonTextAt(row.interactionId, `${eventType}.interactionId`)
    if (row.sourceModuleId !== undefined) jsonTextAt(row.sourceModuleId, `${eventType}.sourceModuleId`)
    return true
  }

  if (eventType === 'entity.removed') {
    jsonKeysAt(row, eventType, ['entityId', 'fromParent'], {
      optional: ['characterId', 'interactionId', 'sourceModuleId'],
    })
    jsonTextAt(row.entityId, `${eventType}.entityId`)
    assertObjectParent(row.fromParent, `${eventType}.fromParent`)
    if (row.characterId !== undefined) jsonTextAt(row.characterId, `${eventType}.characterId`)
    if (row.interactionId !== undefined) jsonTextAt(row.interactionId, `${eventType}.interactionId`)
    if (row.sourceModuleId !== undefined) jsonTextAt(row.sourceModuleId, `${eventType}.sourceModuleId`)
    return true
  }

  if (eventType === PACK_UPGRADED_EVENT) {
    jsonKeysAt(
      row,
      eventType,
      ['fromManifestHash', 'toManifestHash', 'fromPackHash', 'toPackHash', 'revisionId', 'upgradeKind'],
      { optional: ['addedLocationIds', 'addedEntityIds', 'addedTemplateIds', 'addedCharacterIds', 'layers'] },
    )
    const fromManifestHash = jsonHashAt(row.fromManifestHash, `${eventType}.fromManifestHash`)
    const toManifestHash = jsonHashAt(row.toManifestHash, `${eventType}.toManifestHash`)
    const fromPackHash = jsonHashAt(row.fromPackHash, `${eventType}.fromPackHash`)
    const toPackHash = jsonHashAt(row.toPackHash, `${eventType}.toPackHash`)
    if (fromManifestHash === toManifestHash || fromPackHash === toPackHash)
      throw new TypeError(`invalid ${eventType}: revision hashes must change`)
    jsonTextAt(row.revisionId, `${eventType}.revisionId`)
    if (row.upgradeKind !== 'cosmetic' && row.upgradeKind !== 'additive')
      throw new TypeError(`invalid ${eventType}.upgradeKind`)
    for (const field of ['addedLocationIds', 'addedEntityIds', 'addedTemplateIds', 'addedCharacterIds'] as const) {
      if (row[field] === undefined) continue
      const items = jsonArrayAt(row[field], `${eventType}.${field}`).map((entry, index) =>
        jsonTextAt(entry, `${eventType}.${field}[${index}]`),
      )
      jsonUniqueAt(items, `${eventType}.${field}`)
    }
    if (row.layers !== undefined) {
      const layers = jsonArrayAt(row.layers, `${eventType}.layers`)
      if (layers.length > 32) throw new TypeError(`invalid ${eventType}.layers`)
      for (let i = 0; i < layers.length; i++) {
        const layer = jsonObjectAt(layers[i], `${eventType}.layers[${i}]`)
        jsonKeysAt(layer, `${eventType}.layers[${i}]`, ['packId', 'packVersion', 'packHash'])
        jsonTextAt(layer.packId, `${eventType}.layers[${i}].packId`)
        jsonTextAt(layer.packVersion, `${eventType}.layers[${i}].packVersion`)
        jsonHashAt(layer.packHash, `${eventType}.layers[${i}].packHash`)
      }
    }
    return true
  }

  // component.updated
  jsonKeysAt(row, eventType, ['source', 'changes', 'reveals'], { optional: ['description'] })
  assertComponentSource(row.source, `${eventType}.source`)
  const changes = jsonArrayAt(row.changes, `${eventType}.changes`)
  const reveals = jsonArrayAt(row.reveals, `${eventType}.reveals`)
  if (changes.length > 64 || reveals.length > 64) throw new TypeError(`invalid ${eventType} entry count`)
  for (let i = 0; i < changes.length; i++) {
    const entry = jsonObjectAt(changes[i], `${eventType}.changes[${i}]`)
    jsonKeysAt(entry, `${eventType}.changes[${i}]`, ['target', 'key', 'value'])
    assertComponentTarget(entry.target, `${eventType}.changes[${i}].target`)
    jsonTextAt(entry.key, `${eventType}.changes[${i}].key`)
  }
  for (let i = 0; i < reveals.length; i++) {
    const entry = jsonObjectAt(reveals[i], `${eventType}.reveals[${i}]`)
    jsonKeysAt(entry, `${eventType}.reveals[${i}]`, ['observerId', 'target', 'key', 'value'])
    jsonTextAt(entry.observerId, `${eventType}.reveals[${i}].observerId`)
    assertComponentTarget(entry.target, `${eventType}.reveals[${i}].target`)
    jsonTextAt(entry.key, `${eventType}.reveals[${i}].key`)
  }
  if (row.description !== undefined && (typeof row.description !== 'string' || row.description.length > 2000))
    throw new TypeError(`invalid ${eventType}.description`)
  return true
}
