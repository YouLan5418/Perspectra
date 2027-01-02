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
import {
  brandId,
  hashWorldJson,
  jsonHashAt,
  worldAddressKey,
  type SessionId,
  type WorldAddress,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import {
  PACK_UPGRADED_EVENT,
  readPragmaInteger,
  sqliteFilePath,
  supportsNoticeSchema,
  WORLD_APPLICATION_ID,
  WORLD_SCHEMA_VERSION,
  SessionDeliveryAdapter,
  WorldOutbox,
  WorldStore,
} from '@perspectra/core/store'
import { runtimeManifestFromStored } from '@perspectra/core/kernel'
import { WorldExecutionEngine, type WorldRoundSnapshot } from '@perspectra/core'
import { createWorldInstanceScope } from '@perspectra/core/runtime'
import { Context } from '@deepseek-ai/cordis'
import { GameplayRuntime } from './gameplay/gameplay-runtime.ts'
import { isRevisionHash, type RevisionPackResolver } from './runtime/revision-store.ts'
import { compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { interactionPackageDescription } from '@perspectra/sdk/contracts'
import { CORE_MEMORY_ID } from './official-bundle.ts'
import { createWorldReader } from './runtime/world-reader.ts'
import { ActivityStateRules } from './gameplay/activity-state.ts'
import { OperationRegistry } from './gameplay/operation-registry.ts'
import { availableGameplayServices } from './gameplay/required-services.ts'
import { loadStatusSource } from './runtime/status-source.ts'
import { preflightGameplay, preflightStatus } from './runtime/gameplay-preflight.ts'
import {
  assertSavedPackContent,
  generatedStatusModuleSources,
  loadPackContent,
  type PackContent,
} from './runtime/pack-content.ts'
import { PLUGIN_SET_FILE, readPluginSet } from './runtime/plugin-set.ts'
import { readActivityDefinition } from './official-pack-metadata.ts'
import { loadActivitySource } from './runtime/activity-source.ts'
import { assertSavedOperationBindings, collectOperationBindings } from './runtime/operation-binding-recovery.ts'
import { assembleRoleplay, type WorldComposition } from './official-bundle.ts'
import { preflightCompiledSave } from './save-preflight.ts'
import {
  checkStoryVersion,
  readStoryNodes,
  restoreStoryNode,
  storyId,
  validStoryRevision,
  type StoryNode,
} from './story-nodes.ts'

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
      .filter(key => !['schemaVersion', 'memoryProvider', 'noticeCursor', 'manifestHash', 'worldId'].includes(key))
      .sort()
      .join(',') !== 'createdAt,files,headSeq,id,packHash,parentNodeId,tick,title' ||
    !(meta.memoryProvider === undefined || typeof meta.memoryProvider === 'string') ||
    typeof meta.title !== 'string' ||
    !meta.title.trim() ||
    meta.title.length > 80 ||
    typeof meta.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(meta.createdAt)) ||
    !isRevisionHash(meta.packHash) ||
    !validStoryRevision(meta) ||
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
export interface StoryRevisionOptions {
  readonly resolveRevisionPack?: RevisionPackResolver
}

/** Only a single, self-contained branch may be transferred. Follow its committed prefix from Genesis. */
export function readSnapshotRevision(directory: string) {
  const db = new DatabaseSync(sqliteFilePath(join(directory, 'world.sqlite')), { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF; BEGIN')
    const version = readPragmaInteger(db, 'user_version')
    if (
      readPragmaInteger(db, 'application_id') !== WORLD_APPLICATION_ID ||
      version < 1 ||
      (version > WORLD_SCHEMA_VERSION && !supportsNoticeSchema(db, version))
    )
      throw new Error('故事线数据库标识或版本不符。')
    const branches = db
      .prepare(
        `SELECT b.*, h.head_seq, a.manifest_hash FROM branches b
      LEFT JOIN heads h USING(address_key) LEFT JOIN branch_activations a USING(address_key) LIMIT 2`,
      )
      .all()
    if (
      branches.length !== 1 ||
      branches[0]!.parent_address_key !== null ||
      !Number.isSafeInteger(branches[0]!.head_seq) ||
      db.prepare('SELECT count(*) AS n FROM branch_activations').get()?.n !== 1
    )
      throw new Error('故事节点需要唯一已激活的世界分支。')
    const branch = branches[0]!
    const address: WorldAddress = {
      tenantId: brandId(String(branch.tenant_id), 'TenantId'),
      worldId: brandId(String(branch.world_id), 'WorldId'),
      branchId: brandId(String(branch.branch_id), 'BranchId'),
    }
    const key = worldAddressKey(address)
    if (key !== branch.address_key) throw new Error('故事节点的世界分支不一致。')
    const lookup = db.prepare('SELECT manifest_json FROM world_manifests WHERE manifest_hash=?')
    function readManifest(hash: unknown) {
      const activeManifestHash = jsonHashAt(hash, 'manifestHash')
      const record = lookup.get(activeManifestHash)
      if (!record) throw new Error('故事节点缺少所需修订清单。')
      const manifest = runtimeManifestFromStored(JSON.parse(String(record.manifest_json)))
      if (
        hashWorldJson('compiled-world-manifest', manifest) !== activeManifestHash ||
        worldAddressKey(manifest.address) !== key
      )
        throw new Error('故事节点的修订清单摘要或世界地址不一致。')
      return {
        manifest,
        activeManifestHash,
        activePackHash: jsonHashAt(manifest.contentPack?.packHash, 'contentPack.packHash'),
      }
    }
    let current = readManifest(branch.manifest_hash)
    let hasUpgrades = false
    for (const row of db
      .prepare(
        `SELECT event_version, data_json FROM events
        WHERE address_key=? AND event_type=? AND seq<=? ORDER BY seq`,
      )
      .iterate(key, PACK_UPGRADED_EVENT, branch.head_seq!)) {
      const data = object(JSON.parse(String(row.data_json)))
      if (
        row.event_version !== 1 ||
        data.fromManifestHash !== current.activeManifestHash ||
        data.fromPackHash !== current.activePackHash ||
        data.fromPackHash === data.toPackHash ||
        (data.upgradeKind !== 'cosmetic' && data.upgradeKind !== 'additive') ||
        typeof data.revisionId !== 'string' ||
        !data.revisionId.trim()
      )
        throw new Error('故事节点的修订升级链不一致。')
      const next = readManifest(data.toManifestHash)
      if (
        data.toPackHash !== next.activePackHash ||
        next.manifest.contentPack.packId !== current.manifest.contentPack.packId
      )
        throw new Error('故事节点的升级目标与修订清单不一致。')
      current = next
      hasUpgrades = true
    }
    return { address, ...current, hasUpgrades }
  } finally {
    db.close()
  }
}

async function compileStoryPack(path: string, composition: WorldComposition) {
  return (await compileWorldPackSource(
    path,
    composition.interactionPackages.map(interactionPackageDescription),
  )) as CompiledWorldPackV5
}

/** A resolver supplies a directory, never authority to relabel a different compiled pack. */
export async function requireRevisionPack(
  hash: string,
  composition: WorldComposition,
  options: StoryRevisionOptions | undefined,
  message: string,
) {
  const path = options?.resolveRevisionPack?.(hash)
  if (!path || (await compileStoryPack(path, composition)).packHash !== hash) throw new Error(message)
  return path
}

/** The old gameplay preflight reads only the Genesis manifest. Validate the same plugin state against the active one. */
async function preflightUpgradedGameplay(
  directory: string,
  revision: ReturnType<typeof readSnapshotRevision>,
  content: PackContent | undefined,
  composition: WorldComposition,
): Promise<WorldRoundSnapshot> {
  const saved = readPluginSet(directory)
  if (!saved) throw new Error('已有世界缺少 plugin-set.json 插件数据兼容记录。')
  assertSavedPackContent(saved, content?.compatibility ?? {})
  const availableServices = availableGameplayServices(composition.mechanisms)
  await preflightGameplay(directory, directory, content, availableServices, { skipHistory: true })
  const { address, manifest, activeManifestHash: manifestHash } = revision
  const store = new WorldStore(join(directory, 'world.sqlite'))
  let snapshot: WorldRoundSnapshot
  try {
    snapshot = {
      head: store.head(address),
      manifest,
      manifestHash,
      events: store.readEvents(address),
      prior: undefined,
    }
  } finally {
    store.close()
  }
  for (const [id, { record }] of Object.entries(content?.compatibility ?? {})) {
    if (saved.gameplayData?.[id]) continue
    if (
      snapshot.events.some(({ eventType, data }) => {
        if (eventType === 'activity.updated')
          return record.activities.some(activity => activity.key === object(data).activityKey)
        if (eventType !== 'status.updated') return false
        const changes = object(data).changes
        return (
          Array.isArray(changes) &&
          changes.some(change => record.statuses.some(status => status.key === object(change).key))
        )
      })
    )
      throw new Error(id + ' 插件已有持久状态，但 plugin-set.json 缺少必要的数据兼容记录。')
  }
  if (!content?.gameplay.length) return snapshot
  const scope = await createWorldInstanceScope(new Context())
  const engine = new WorldExecutionEngine({
    scope,
    characters: manifest.characters.map(row => row.characterId),
    settle: async () => undefined,
  })
  const runtime = new GameplayRuntime({
    scope,
    manifest,
    engine,
    availableServices,
    read: async () => snapshot,
    execute: async (_owner, _actor, adjudicate) => {
      adjudicate(snapshot)
      return undefined
    },
  })
  try {
    for (const definition of content.gameplay) runtime.register(definition, content.configs.get(definition) ?? {})
    await runtime.preflightRecovery()
  } finally {
    runtime.close()
    engine.close()
    await scope.close()
  }
  return snapshot
}

/** Validate a disposable copy, never migrate or write the sender's immutable node. */
export async function validateStorySnapshot(
  directory: string,
  node: StoryNode,
  packPath: string,
  composition: WorldComposition,
  parent?: StoryNode,
  options?: StoryRevisionOptions,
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
  const revision = readSnapshotRevision(directory)
  const { address, activeManifestHash, activePackHash, hasUpgrades } = revision
  if (node.manifestHash !== undefined && node.manifestHash !== activeManifestHash)
    throw new Error('分享节点的生效清单不一致。')
  if (node.worldId !== undefined && node.worldId !== address.worldId) throw new Error('分享节点的世界标识不一致。')
  const mismatch = '分享节点与当前游戏包内容不同。'
  if (activePackHash !== node.packHash) throw new Error(mismatch)
  let pack = await compileStoryPack(packPath, composition)
  if (pack.packHash !== node.packHash) {
    let compatible = false
    if (!hasUpgrades && pack.scripts?.gameplay) {
      try {
        compatible = preflightCompiledSave(pack, directory, packPath).activationPackHash === node.packHash
      } catch (cause) {
        if (!options?.resolveRevisionPack) throw new Error(mismatch, { cause })
      }
    }
    if (!compatible) {
      const resolved = options?.resolveRevisionPack?.(node.packHash)
      if (!resolved) throw new Error(mismatch)
      packPath = resolved
      pack = await compileStoryPack(packPath, composition)
      if (pack.packHash !== node.packHash) throw new Error(mismatch)
    }
  }
  if (!hasUpgrades && pack.packHash === node.packHash) preflightCompiledSave(pack, directory, packPath)
  const generated = loadPackContent(packPath, pack, composition.mechanisms.content, composition.mechanisms.packPlugins)
  let playerSessions: readonly SessionId[]
  try {
    const saved = readPluginSet(directory)
    const recovered = hasUpgrades
      ? await preflightUpgradedGameplay(directory, revision, generated, composition)
      : await preflightGameplay(directory, directory, generated, availableGameplayServices(composition.mechanisms))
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
  assertStoryPosition(node, readStoryPosition(directory, worldAddressKey(address), parent))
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
  options?: StoryRevisionOptions,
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
    await validateStorySnapshot(check, node, packPath, composition, undefined, options)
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
  options?: StoryRevisionOptions,
): Promise<{ id: string; node: StoryNode }> {
  const shared = decode(path)
  if (shared.node.packHash !== packHash)
    packPath = await requireRevisionPack(
      shared.node.packHash,
      composition,
      options,
      '故事线需要内容完全相同的游戏包；请先载入对应游戏包。',
    )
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
    await validateStorySnapshot(check, node, packPath, composition, undefined, options)
    rmSync(check, { recursive: true, force: true })
    writeFileSync(join(nodeRoot, 'node.json'), JSON.stringify(node))
    restoreStoryNode(temporary, node.id, join(temporary, '.runtime'), node.packHash)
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
