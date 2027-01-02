import { assertStoryPosition, readStoryPosition, savedStoryPrefix, storyParent } from './story-position.ts'
import { assertSettled, readRevisionHead } from './tail-storage.ts'
import { isRevisionHash } from './runtime/revision-store.ts'
import { sqliteFilePath, type NoticeCursor } from '@perspectra/core/store'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  rmSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
  copyFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import type { WorldAddress } from '@perspectra/sdk/contracts'
import { worldAddressKey } from '@perspectra/sdk/contracts'
import { PLUGIN_SET_FILE, writePluginSet, type PluginSetRecord } from './runtime/plugin-set.ts'

export function checkStoryVersion(version: unknown) {
  if (typeof version === 'number' && version > 1) throw new Error('故事节点版本过高，请升级 Perspectra 后再打开。')
  if (version !== undefined && version !== 1) throw new Error('故事节点版本字段损坏。')
}
export interface StoryNode {
  schemaVersion?: 1
  id: string
  title: string
  createdAt: string
  headSeq: number
  tick: number
  packHash: string
  manifestHash?: string
  worldId?: string
  noticeCursor?: NoticeCursor
  parentNodeId: string | null
  files: string[]
  /** The memory that wrote `core-memory.json`. Nodes older than this field came from Core. */
  memoryProvider?: string
}
export function validStoryRevision(node: { manifestHash?: unknown; worldId?: unknown }): boolean {
  return (
    (node.manifestHash === undefined || isRevisionHash(node.manifestHash)) &&
    (node.worldId === undefined || (typeof node.worldId === 'string' && !!node.worldId.trim()))
  )
}
export function storyId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value))
    throw new Error('故事节点或线路不存在。')
  return value
}
const NODE_FILES = [
  'world.sqlite',
  'session.sqlite',
  'memory.sqlite',
  'context.sqlite',
  'memory-aliases.json',
  'core-memory.json',
  PLUGIN_SET_FILE,
] as const
export function readStoryNodes(directory: string): StoryNode[] {
  const root = join(directory, 'story-nodes')
  if (!existsSync(root)) return []
  return readdirSync(root)
    .filter(id => !id.startsWith('.'))
    .map(id => {
      storyId(id)
      const node = JSON.parse(readFileSync(join(root, id, 'node.json'), 'utf8')) as StoryNode
      checkStoryVersion(node?.schemaVersion)
      if (
        !node ||
        node.id !== id ||
        typeof node.title !== 'string' ||
        typeof node.createdAt !== 'string' ||
        typeof node.packHash !== 'string' ||
        !validStoryRevision(node) ||
        !Number.isSafeInteger(node.headSeq) ||
        node.headSeq < 0 ||
        !Number.isSafeInteger(node.tick) ||
        node.tick < 0 ||
        !(node.parentNodeId === null || typeof node.parentNodeId === 'string') ||
        !(node.memoryProvider === undefined || typeof node.memoryProvider === 'string') ||
        !Array.isArray(node.files) ||
        !node.files.includes('world.sqlite') ||
        !node.files.includes('memory-aliases.json') ||
        new Set(node.files).size !== node.files.length ||
        node.files.some(file => !(NODE_FILES as readonly string[]).includes(file))
      )
        throw new Error('故事节点损坏。')
      return node
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

/** Caller holds the runtime input gate; all foreground and memory writers have stopped. */
export async function saveStoryNode(
  directory: string,
  address: WorldAddress,
  packHash: string,
  title: string,
  aliases: unknown,
  parentNodeId: string | null = null,
  logicalDirectory = directory,
  coreMemory: unknown = {},
  memoryProvider?: string,
  pluginSet?: PluginSetRecord,
): Promise<StoryNode> {
  if (!title.trim() || title.length > 80) throw new TypeError('节点名称须为 1 至 80 个字符。')
  const root = join(logicalDirectory, 'story-nodes'),
    id = randomUUID()
  mkdirSync(root, { recursive: true })
  const temporary = join(root, '.' + id)
  mkdirSync(temporary)
  const world = new DatabaseSync(sqliteFilePath(join(directory, 'world.sqlite')), { readOnly: true })
  let node: StoryNode
  try {
    const key = worldAddressKey(address)
    const message = '世界尚未静止，请完成当前输入与角色反应后保存。'
    assertSettled(directory, address, message)
    await backup(world, sqliteFilePath(join(temporary, 'world.sqlite')))
    assertSettled(temporary, address, message)
    const earlier = readStoryNodes(logicalDirectory)
    const snapshot = new DatabaseSync(sqliteFilePath(join(temporary, 'world.sqlite')), { readOnly: true })
    let previous: StoryNode | undefined
    try {
      previous = storyParent(snapshot, earlier, node => savedStoryPrefix(join(root, node.id), key, node))
    } finally {
      snapshot.close()
    }
    const position = readStoryPosition(temporary, key, previous)
    // A line's last save is its restore point, even for two saves in the same millisecond.
    const latest = earlier.at(-1)
    node = {
      schemaVersion: 1,
      id,
      title: title.trim(),
      createdAt: new Date(Math.max(Date.now(), latest ? Date.parse(latest.createdAt) + 1 : 0)).toISOString(),
      ...position,
      packHash,
      manifestHash: readRevisionHead(temporary, address).activeManifestHash,
      worldId: address.worldId,
      parentNodeId: previous?.id ?? parentNodeId,
      files: [],
      ...(memoryProvider === undefined ? {} : { memoryProvider }),
    }
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true })
    throw error
  } finally {
    world.close()
  }
  for (const name of ['session.sqlite', 'memory.sqlite', 'context.sqlite']) {
    const path = join(directory, name)
    if (!existsSync(path)) continue
    const db = new DatabaseSync(sqliteFilePath(path), { readOnly: true })
    try {
      await backup(db, sqliteFilePath(join(temporary, name)))
    } finally {
      db.close()
    }
  }
  writeFileSync(join(temporary, 'memory-aliases.json'), JSON.stringify(aliases))
  writeFileSync(join(temporary, 'core-memory.json'), JSON.stringify(coreMemory))
  if (pluginSet) writePluginSet(temporary, pluginSet)
  node.files = NODE_FILES.filter(name => existsSync(join(temporary, name)))
  writeFileSync(join(temporary, 'node.json'), JSON.stringify(node))
  renameSync(temporary, join(root, id))
  return node
}

/** Restore only this immutable node's files; never copy the source line's current directory. */
export function restoreStoryNode(
  source: string,
  nodeId: string,
  target: string,
  packHash: string,
  options?: { readonly allowedPackHashes?: ReadonlySet<string>; readonly allowRevisionRestore?: boolean },
): StoryNode {
  const node = readStoryNodes(source).find(n => n.id === storyId(nodeId))
  if (
    !node ||
    (node.packHash !== packHash &&
      options?.allowRevisionRestore !== true &&
      !options?.allowedPackHashes?.has(node.packHash))
  )
    throw new Error('节点不存在或游戏包内容不同。')
  mkdirSync(target, { recursive: true })
  if (readdirSync(target).length) throw new Error('新故事线目录必须为空。')
  const origin = join(source, 'story-nodes', node.id)
  for (const name of node.files) {
    if (!existsSync(join(origin, name))) throw new Error('完整节点文件缺失，拒绝恢复。')
  }
  assertStoryPosition(node, readStoryPosition(origin))
  for (const name of node.files) copyFileSync(join(origin, name), join(target, name))
  writeFileSync(
    join(target, 'rebuild-memory.json'),
    JSON.stringify({
      headSeq: node.headSeq,
      packHash: node.packHash,
      ...(node.manifestHash === undefined ? {} : { manifestHash: node.manifestHash }),
      ...(node.memoryProvider === undefined ? {} : { memoryProvider: node.memoryProvider }),
    }),
  )
  return node
}
