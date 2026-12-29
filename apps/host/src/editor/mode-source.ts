import { existsSync, mkdtempSync, readFileSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import type { PackPluginDescriptor } from '@perspectra/world-pack'
import { acquireSourceLock, writeAtomic } from './source-files.ts'
import { buildSource } from './export.ts'
import { EditConflict, manifest, manifestFile, packPath } from './project.ts'
import { configObject, type ConfigObject } from '@perspectra/world-pack/editor-config'
import { officialPackPlugins } from '../official-pack-metadata.ts'
import { worldRecords } from './world-records.ts'
export function pluginBook(source: string, plugin: PackPluginDescriptor) {
  const root = realpathSync(source),
    m = manifest(root),
    selection = m.plugins?.[plugin.id],
    file = selection?.config ?? plugin.configFile!
  const path = packPath(root, file),
    configExists = existsSync(path)
  const records = worldRecords(root).records
  return {
    file,
    enabled: !!selection,
    configExists,
    schema: plugin.configSchema,
    config: configExists ? (JSON.parse(readFileSync(path, 'utf8')) as ConfigObject) : null,
    player: String(records.find(r => r.kind === 'slot')?.values.characterId ?? ''),
    characters: records.filter(r => r.kind === 'character').map(({ id, name }) => ({ id, name })),
    locations: records.filter(r => r.kind === 'location').map(({ id, name }) => ({ id, name })),
    items: records.filter(r => r.kind === 'item').map(({ id, name }) => ({ id, name })),
  }
}

const print = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

/** Only active, locked plugin configurations count as uses. Never scan arbitrary text for IDs. */
export function modeReferences(source: string, kind: unknown, id: unknown) {
  if ((kind !== 'character' && kind !== 'location') || typeof id !== 'string' || !id)
    throw new TypeError('请选择角色或地点')
  const root = realpathSync(source),
    m = manifest(root)
  const config = (plugin: string) => {
    const selection = m.plugins?.[plugin]
    const file = selection?.config ?? officialPackPlugins.find(p => p.id === plugin)?.configFile
    if (!selection || !file || !m.assetFiles.includes(file)) return {}
    return configObject(JSON.parse(readFileSync(packPath(root, file), 'utf8')))
  }
  const references: {
    section: 'cards' | 'trpg' | 'autonomy' | 'actor-tree' | 'communication' | 'gameplay' | 'character'
    id: string
    label: string
    facet?: 'rpg'
  }[] = []
  const includes = (value: unknown) => Array.isArray(value) && value.includes(id)
  const trees = config('official-actor-tree').characters
  if (
    Array.isArray(trees) &&
    trees.map(configObject).some(
      row =>
        (kind === 'character' && row.characterId === id) ||
        (Array.isArray(row.branches) &&
          row.branches.map(configObject).some(branch => {
            const action = configObject(branch.action)
            return (
              action.targetId === id ||
              (kind === 'character'
                ? branch.withCharacter === id
                : branch.atLocation === id || action.locationId === id)
            )
          })),
    )
  )
    references.push({ section: 'actor-tree', id, label: '角色行为树' })
  const roles = config('official-autonomy').characters
  if (
    Array.isArray(roles) &&
    roles
      .map(configObject)
      .some(row =>
        kind === 'location' ? includes(row.locationIds) : row.characterId === id || includes(row.targetIds),
      )
  )
    references.push({ section: 'autonomy', id, label: kind === 'character' ? '自主角色或交互对象' : '自主活动地点' })
  const rpg = config('official-rpg')
  if (kind === 'location') {
    if (Array.isArray(rpg.maps) && rpg.maps.some(map => configObject(map).locationId === id))
      references.push({ section: 'gameplay', id, label: '遭遇地图入口' })
    return references
  }
  if (Object.hasOwn(configObject(rpg.characters), id))
    references.push({ section: 'character', facet: 'rpg', id, label: 'RPG 角色卡' })
  const contacts = configObject(config('official-communication').contacts)
  for (const [sender, recipients] of Object.entries(contacts)) {
    if (sender === id || includes(recipients))
      references.push({
        section: 'communication',
        id: sender,
        label: sender === id ? '发信人通讯录' : '来自 ' + sender + ' 的联系人名单',
      })
  }
  const trpg = config('official-trpg')
  if (Object.hasOwn(configObject(trpg.characters), id) || includes(trpg.hosts))
    references.push({ section: 'trpg', id, label: '角色卡或主持人' })
  const seats = config('official-cards').npcIds
  if (Array.isArray(seats) && seats.includes(id))
    references.push({ section: 'cards', id, label: '牌桌对手 · 第 ' + (seats.indexOf(id) + 1) + ' 位' })
  return references
}
function enableInManifest(root: string, file: string, descriptor: PackPluginDescriptor) {
  const m = JSON.parse(readFileSync(packPath(root, manifestFile), 'utf8'))
  m.plugins ??= {}
  for (const id of [...(descriptor.requiredPlugins ?? []), descriptor.id]) m.plugins[id] ??= {}
  if (!m.assetFiles.includes(file)) m.assetFiles.push(file)
  writeAtomic(root, manifestFile, print(m))
}
export async function saveModeSource<
  T extends { file: string; enabled: boolean; configExists: boolean; config: unknown },
>(
  source: string,
  body: Record<string, unknown>,
  descriptor: PackPluginDescriptor,
  read: (root: string) => T | Promise<T>,
  initial: (book: T) => unknown,
  enable: boolean,
  validate?: (config: unknown, book: T) => void,
) {
  const root = realpathSync(source),
    release = acquireSourceLock(root)
  try {
    const book = await read(root)
    if (enable && book.enabled && book.configExists) return book
    if (!enable && !book.enabled) throw new TypeError('请先启用玩法：' + descriptor.id)
    if (!enable && (body.file !== book.file || !isDeepStrictEqual(book.config, body.base)))
      throw new EditConflict(book.file, body.base, book.config, body.config)
    const create = enable && !book.configExists
    const config = enable ? (create ? initial(book) : book.config) : body.config
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new TypeError('需要玩法配置对象')
    validate?.(config, book)
    let data = enable && !create ? readFileSync(packPath(root, book.file), 'utf8') : print(config)
    if ((!enable || create) && Buffer.byteLength(data) > 1024 * 1024) data = JSON.stringify(config)

    const stage = mkdtempSync(join(tmpdir(), 'perspectra-mode-edit-'))
    try {
      await buildSource(
        root,
        stage,
        undefined,
        target => {
          writeAtomic(target, book.file, data)
          if (enable) enableInManifest(target, book.file, descriptor)
        },
        create ? { createAsset: book.file } : undefined,
      )
    } finally {
      rmSync(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    }
    const latest = await read(root)
    if (
      book.file !== latest.file ||
      book.enabled !== latest.enabled ||
      book.configExists !== latest.configExists ||
      !isDeepStrictEqual(book.config, latest.config)
    )
      throw new EditConflict(book.file, book.config, latest.config, config)
    validate?.(config, latest)
    if (create || !enable) writeAtomic(root, book.file, data)
    if (enable) {
      try {
        enableInManifest(root, book.file, descriptor)
      } catch (e) {
        if (create) rmSync(packPath(root, book.file))
        throw e
      }
    }
    return await read(root)
  } finally {
    release()
  }
}
