import { assertStoryPosition, readStoryPosition } from './story-position.ts'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { brandId, type SessionId, type WorldAddress, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { sqliteFilePath, SessionDeliveryAdapter, WorldOutbox, WorldStore } from '@perspectra/core/store'
import { compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { interactionPackageDescription } from '@perspectra/sdk/contracts'
import { CORE_MEMORY_ID } from './official-bundle.ts'
import { createWorldReader } from './runtime/world-reader.ts'
import { ActivityStateRules } from './gameplay/activity-state.ts'
import { OperationRegistry } from './gameplay/operation-registry.ts'
import { availableGameplayServices } from './gameplay/required-services.ts'
import { loadStatusSource } from './runtime/status-source.ts'
import { preflightGameplay, preflightStatus } from './runtime/gameplay-preflight.ts'
import { assertSavedPackContent, generatedStatusModuleSources, loadPackContent } from './runtime/pack-content.ts'
import { PLUGIN_SET_FILE, readPluginSet } from './runtime/plugin-set.ts'
import { readActivityDefinition } from './official-pack-metadata.ts'
import { loadActivitySource } from './runtime/activity-source.ts'
import { assertSavedOperationBindings, collectOperationBindings } from './runtime/operation-binding-recovery.ts'
import { assembleRoleplay, type WorldComposition } from './official-bundle.ts'
import { preflightCompiledSave } from './save-preflight.ts'
import { checkStoryVersion, readStoryNodes, restoreStoryNode, storyId, type StoryNode } from './story-nodes.ts'

// A bounded JSON container replaces ZIP extraction. Only these literal filenames can be written.
const SHARE_FILES = ['world.sqlite', 'session.sqlite', 'memory-aliases.json', 'core-memory.json', PLUGIN_SET_FILE]
const MAX_FILE = 64 * 1024 * 1024,
  MAX_TOTAL = 96 * 1024 * 1024,
  MAX_CONTAINER = 129 * 1024 * 1024
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('故事线文件格式无效。')
  return value as Record<string, unknown>
}
function boundedRead(path: string, limit: number): Buffer {
  if (!lstatSync(path).isFile()) throw new Error('故事线文件必须是普通文件。')
  const fd = openSync(path, 'r')
  try {
    if (fstatSync(fd).size > limit) throw new Error('故事线文件超过当前大小限制。')
    const chunks: Buffer[] = []
    let total = 0
    while (true) {
      const chunk = Buffer.alloc(Math.min(1024 * 1024, limit - total + 1))
      const count = readSync(fd, chunk, 0, chunk.length, null)
      if (!count) return Buffer.concat(chunks, total)
      total += count
      if (total > limit) throw new Error('故事线文件超过当前大小限制。')
      chunks.push(chunk.subarray(0, count))
    }
  } finally {
    closeSync(fd)
  }
}
function decode(path: string): { node: StoryNode; files: Record<string, Buffer> } {
  let raw: Record<string, unknown>
  try {
    raw = object(JSON.parse(boundedRead(path, MAX_CONTAINER).toString('utf8')))
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('故事线文件不完整或不是有效 JSON。')
    throw error
  }
  checkStoryVersion(raw.schemaVersion)
  if (
    raw.kind !== 'perspectra-story-node' ||
    Object.keys(raw)
      .filter(k => k !== 'schemaVersion')
      .sort()
      .join(',') !== 'files,kind,node'
  )
    throw new Error('不是支持的单节点故事线文件。')
  const meta = object(raw.node),
    files = object(raw.files)
  checkStoryVersion(meta.schemaVersion)
  if (
    Object.keys(meta)
      .filter(key => key !== 'schemaVersion' && key !== 'memoryProvider' && key !== 'noticeCursor')
      .sort()
      .join(',') !== 'createdAt,files,headSeq,id,packHash,parentNodeId,tick,title' ||
    !(meta.memoryProvider === undefined || typeof meta.memoryProvider === 'string') ||
    typeof meta.title !== 'string' ||
    !meta.title.trim() ||
    meta.title.length > 80 ||
    typeof meta.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(meta.createdAt)) ||
    typeof meta.packHash !== 'string' ||
    !Number.isSafeInteger(meta.headSeq) ||
    Number(meta.headSeq) < 0 ||
    !Number.isSafeInteger(meta.tick) ||
    Number(meta.tick) < 0 ||
    !Array.isArray(meta.files) ||
    !meta.files.includes('world.sqlite') ||
    !meta.files.includes('session.sqlite') ||
    !meta.files.includes('memory-aliases.json') ||
    new Set(meta.files).size !== meta.files.length ||
    meta.files.some(name => typeof name !== 'string' || !SHARE_FILES.includes(name)) ||
    Object.keys(files).sort().join(',') !== [...meta.files].sort().join(',')
  )
    throw new Error('故事线节点或文件清单无效。')
  storyId(meta.id)
  if (meta.parentNodeId !== null) storyId(meta.parentNodeId)
  const decoded: Record<string, Buffer> = {}
  let total = 0
  for (const name of meta.files as string[]) {
    const text = files[name]
    if (
      typeof text !== 'string' ||
      text.length > Math.ceil(MAX_FILE / 3) * 4 ||
      text.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(text)
    )
      throw new Error('故事线文件内容编码无效或过大。')
    const bytes = Buffer.from(text, 'base64')
    total += bytes.length
    if (bytes.length > MAX_FILE || total > MAX_TOTAL || bytes.toString('base64') !== text)
      throw new Error('故事线文件内容过大或编码无效。')
    decoded[name] = bytes
  }
  return { node: meta as unknown as StoryNode, files: decoded }
}
/** Validate a disposable copy, never migrate or write the sender's immutable node. */
export async function validateStorySnapshot(
  directory: string,
  node: StoryNode,
  packPath: string,
  composition: WorldComposition,
  parent?: StoryNode,
): Promise<void> {
  for (const name of node.files.filter(name => name.endsWith('.sqlite'))) {
    const db = new DatabaseSync(sqliteFilePath(join(directory, name)), { readOnly: true })
    try {
      db.exec('PRAGMA trusted_schema=OFF')
      if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new Error('故事线数据库损坏。')
    } finally {
      db.close()
    }
  }
  if (!node.files.includes('session.sqlite')) throw new Error('分享节点缺少必要的会话文件。')
  const pack = (await compileWorldPackSource(
    packPath,
    composition.interactionPackages.map(interactionPackageDescription),
  )) as CompiledWorldPackV5
  const preflight = preflightCompiledSave(pack, directory, packPath)
  if ((preflight.activationPackHash ?? preflight.packHash) !== node.packHash)
    throw new Error('分享节点与当前游戏包内容不同。')
  const generated = loadPackContent(packPath, pack, composition.mechanisms.content, composition.mechanisms.packPlugins)
  let playerSessions: readonly SessionId[]
  try {
    const saved = readPluginSet(directory)
    const recovered = await preflightGameplay(
      directory,
      directory,
      generated,
      availableGameplayServices(composition.mechanisms),
    )
    if (saved?.operationBindings) {
      const sources = loadActivitySource(packPath, pack, generated?.activities)
      const activities = sources?.entries.map(entry =>
        'activity' in entry
          ? {
              key: entry.key,
              definition: entry.activity.definition,
              ...(entry.activity.phases && { phases: entry.activity.phases }),
            }
          : { key: entry.key, definition: readActivityDefinition(entry) },
      )
      const bindings = collectOperationBindings(generated?.gameplay, activities)
      assertSavedOperationBindings(saved.operationBindings, bindings)
      if (recovered)
        new OperationRegistry(recovered.manifest).preflightBindings(bindings, generated?.gameplay ?? [], 'snapshot')
    }
    playerSessions = recovered?.manifest.playerBindings.map(binding => binding.sessionId) ?? []
    await preflightStatus(
      recovered,
      loadStatusSource(packPath, pack, generated && generatedStatusModuleSources(generated)),
      composition.mechanisms.status,
      directory,
    )
  } finally {
    generated?.close()
  }
  const address: WorldAddress = {
    tenantId: brandId('tenant:web-playtest', 'TenantId'),
    worldId: brandId('world:web-playtest:' + node.packHash.slice(7, 23), 'WorldId'),
    branchId: brandId('branch:main', 'BranchId'),
  }
  assertStoryPosition(node, readStoryPosition(directory, undefined, parent))
  const store = new WorldStore(join(directory, 'world.sqlite'))
  try {
    const report = store.verifyBranchIntegrity(address)
    if (report.headSeq !== node.headSeq || report.tick !== node.tick) throw new Error('分享节点时刻与数据库不一致。')
  } finally {
    store.close()
  }
  const session = new SessionDeliveryAdapter(join(directory, 'session.sqlite'))
  try {
    const outbox = new WorldOutbox(join(directory, 'world.sqlite'))
    try {
      // A shared story has one branch. Unlike a live multi-branch mount it
      // cannot contain receipts for another producer or an unrelated session.
      outbox.verifySession(address, 'story-share:validate', session, [
        ...playerSessions,
        ...session.deliveryBindings().map(row => row.sessionId),
      ])
    } finally {
      outbox.close()
    }
  } finally {
    session.close()
  }
  const db = new DatabaseSync(sqliteFilePath(join(directory, 'world.sqlite')), { readOnly: true })
  try {
    if (
      db
        .prepare(
          `SELECT 1 FROM writer_leases WHERE expires_at_ms>? UNION ALL
      SELECT 1 FROM round_inbox WHERE status IN ('pending','claimed') UNION ALL
      SELECT 1 FROM player_input_jobs WHERE status IN ('received','prepared','dispatch_started','response_received','validated','round_enqueued') UNION ALL
      SELECT 1 FROM outbox WHERE critical=1 AND delivery_status<>'delivered' LIMIT 1`,
        )
        .get(Date.now())
    )
      throw new Error('分享文件不是完整静止节点。')
  } finally {
    db.close()
  }
  // The status modules a content generator makes are part of the pack's status script, so the preflight checks them too.
  if (generated?.activities.length) {
    const store = new WorldStore(join(directory, 'world.sqlite'))
    try {
      const events = store.readEvents(address)
      const playerId = String(pack.content.playerSlots[0]!.characterId)
      for (const { key, activity } of generated.activities)
        new ActivityStateRules(activity.definition, playerId, key, activity.phases).state(events)
    } finally {
      store.close()
    }
  }
  if (node.files.includes(PLUGIN_SET_FILE)) {
    const saved = readPluginSet(directory)
    if (!saved) throw new Error('故事线节点缺少插件数据兼容记录。')
    assertSavedPackContent(saved, generated?.compatibility ?? {})
  }
  const aliases = object(JSON.parse(readFileSync(join(directory, 'memory-aliases.json'), 'utf8')))
  const actors = pack.content.characters
    .filter(character => character.controllerClass !== 'manual' && (character.lifecycle ?? 'active') === 'active')
    .map(character => character.characterId)
  if (Object.keys(aliases).some(actor => !actors.includes(actor as (typeof actors)[number])))
    throw new Error('身份历史包含游戏包之外的角色。')
  const { importCoreArchives } = await import('@perspectra/memory-core')
  await importCoreArchives(
    createWorldReader(join(directory, 'world.sqlite'), address),
    directory,
    address,
    node.files.includes('core-memory.json') && (node.memoryProvider ?? CORE_MEMORY_ID) === CORE_MEMORY_ID
      ? (object(JSON.parse(readFileSync(join(directory, 'core-memory.json'), 'utf8'))) as WorldJsonObject)
      : undefined,
    actors,
  )
}
export async function exportStoryNode(
  source: string,
  nodeId: string,
  destination: string,
  packPath: string,
  composition: WorldComposition = assembleRoleplay(),
): Promise<void> {
  if (extname(destination) !== '.perspectra-story') throw new Error('导出文件须使用 .perspectra-story 扩展名。')
  const original = readStoryNodes(source).find(node => node.id === storyId(nodeId))
  if (!original) throw new Error('节点不存在。')
  const node = { ...original, files: original.files.filter(name => SHARE_FILES.includes(name)) }
  const files: Record<string, string> = {}
  let total = 0
  for (const name of node.files) {
    const bytes = boundedRead(join(source, 'story-nodes', node.id, name), MAX_FILE)
    total += bytes.length
    if (total > MAX_TOTAL) throw new Error('节点超过当前分享大小限制。')
    files[name] = bytes.toString('base64')
  }
  const temporary = join(dirname(destination), '.' + randomUUID() + '.perspectra-story.tmp')
  const check = temporary + '.check'
  try {
    mkdirSync(check)
    for (const name of node.files) writeFileSync(join(check, name), Buffer.from(files[name]!, 'base64'))
    await validateStorySnapshot(check, node, packPath, composition)
    writeFileSync(
      temporary,
      JSON.stringify({ schemaVersion: 1, kind: 'perspectra-story-node', node: { ...node, schemaVersion: 1 }, files }),
      { flag: 'wx' },
    )
    renameSync(temporary, destination)
  } finally {
    rmSync(check, { recursive: true, force: true })
    rmSync(temporary, { force: true })
  }
}
/** Returns only after a complete standalone instance directory has been published. Index is caller-owned. */
export async function importStoryNode(
  path: string,
  instancesRoot: string,
  packPath: string,
  packHash: string,
  composition: WorldComposition = assembleRoleplay(),
): Promise<{ id: string; node: StoryNode }> {
  const shared = decode(path)
  if (shared.node.packHash !== packHash) throw new Error('故事线需要内容完全相同的游戏包；请先载入对应游戏包。')
  const id = randomUUID(),
    temporary = join(instancesRoot, '.' + id),
    target = join(instancesRoot, id)
  mkdirSync(temporary, { recursive: true })
  try {
    const node: StoryNode = { ...shared.node, schemaVersion: 1, id: randomUUID(), parentNodeId: null }
    const nodeRoot = join(temporary, 'story-nodes', node.id)
    mkdirSync(nodeRoot, { recursive: true })
    for (const name of node.files) writeFileSync(join(nodeRoot, name), shared.files[name]!)
    // The validation copy may run existing migrations; leave the immutable imported node bytes intact.
    const check = join(temporary, '.check')
    mkdirSync(check)
    for (const name of node.files) writeFileSync(join(check, name), shared.files[name]!)
    await validateStorySnapshot(check, node, packPath, composition)
    rmSync(check, { recursive: true, force: true })
    writeFileSync(join(nodeRoot, 'node.json'), JSON.stringify(node))
    restoreStoryNode(temporary, node.id, join(temporary, '.runtime'), packHash)
    for (const name of [...node.files, 'rebuild-memory.json'])
      renameSync(join(temporary, '.runtime', name), join(temporary, name))
    rmSync(join(temporary, '.runtime'), { recursive: true })
    renameSync(temporary, target)
    return { id, node }
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true })
    throw error
  }
}
