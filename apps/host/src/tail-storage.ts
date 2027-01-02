import {
  existsSync,
  createReadStream,
  createWriteStream,
  statSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readSync,
  openSync,
  closeSync,
  fsyncSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  lstatSync,
  rmdirSync,
  readdirSync,
  copyFileSync,
  realpathSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { backup, DatabaseSync } from 'node:sqlite'
import { pipeline } from 'node:stream/promises'
import { constants, createZstdCompress, createZstdDecompress } from 'node:zlib'
import { worldAddressKey, type WorldAddress } from '@perspectra/sdk/contracts'
import { hasActiveDeferredClaim } from '@perspectra/core'
import { PACK_UPGRADED_EVENT, sqliteFilePath } from '@perspectra/core/store'
import { isRevisionHash } from './runtime/revision-store.ts'
import { assertExternalHistoryPaired } from './external-history.ts'

export interface TailSelection {
  directory: string
  version: string
  tail: TailRecord | null
}
export interface TailCandidate {
  id: string
  directory: string
  headSeq: number
  tick: number
}
export interface TailRecord {
  id: string
  packHash?: string
  manifestHash?: string
  base: string
  /** Binds this managed base ID to the exact file list. Unmarked saves are never reclaimed. */
  baseDigest?: string
  /** `texts` is one turn of several inputs, such as a line said with an action; none is a wait. */
  input: { text: string } | { texts: string[] } | { activity: unknown }
  environment: string
  headSeq: number
  tick: number
  activityRandom: number[]
  /** Recorded only when the round was played with story pacing switched off. */
  pacing?: false
  candidates?: TailCandidate[]
  selected?: string
}
const id = /^[a-f0-9-]{36}$/
export function readTailSelection(root: string): TailSelection | undefined {
  const path = join(root, 'current-world.json')
  if (!existsSync(path)) return undefined
  const value = JSON.parse(readFileSync(path, 'utf8')) as TailSelection
  if (
    !value ||
    !id.test(value.version) ||
    !(value.directory === '.' || /^\.tail\/results\/[a-f0-9-]{36}$/.test(value.directory)) ||
    (value.tail !== null &&
      (!value.tail ||
        !id.test(value.tail.id) ||
        (value.tail.packHash !== undefined && !isRevisionHash(value.tail.packHash)) ||
        (value.tail.manifestHash !== undefined && !isRevisionHash(value.tail.manifestHash)) ||
        !id.test(value.tail.base) ||
        typeof value.tail.environment !== 'string' ||
        !Number.isSafeInteger(value.tail.headSeq) ||
        !Number.isSafeInteger(value.tail.tick) ||
        !Array.isArray(value.tail.activityRandom) ||
        value.tail.activityRandom.some(n => typeof n !== 'number' || n < 0 || n >= 1) ||
        (value.tail.pacing !== undefined && value.tail.pacing !== false) ||
        !value.tail.input ||
        Object.keys(value.tail.input).length !== 1 ||
        !(
          ('text' in value.tail.input && typeof value.tail.input.text === 'string') ||
          ('texts' in value.tail.input &&
            Array.isArray(value.tail.input.texts) &&
            value.tail.input.texts.every(text => typeof text === 'string')) ||
          'activity' in value.tail.input
        )))
  )
    throw new Error('当前世界记录损坏，拒绝恢复。')
  if (
    value.tail?.candidates &&
    (!Array.isArray(value.tail.candidates) ||
      !value.tail.candidates.length ||
      value.tail.candidates.some(
        candidate =>
          !candidate ||
          !id.test(candidate.id) ||
          !(candidate.directory === '.' || /^\.tail\/results\/[a-f0-9-]{36}$/.test(candidate.directory)) ||
          !Number.isSafeInteger(candidate.headSeq) ||
          !Number.isSafeInteger(candidate.tick),
      ) ||
      new Set(value.tail.candidates.map(candidate => candidate.id)).size !== value.tail.candidates.length ||
      !value.tail.candidates.some(
        candidate =>
          candidate.id === value.tail!.selected &&
          candidate.directory === value.directory &&
          candidate.headSeq === value.tail!.headSeq &&
          candidate.tick === value.tail!.tick,
      ))
  )
    throw new Error('末端候选记录损坏，拒绝恢复。')
  const directory = resolve(root, value.directory)
  if (!existsSync(join(directory, 'world.sqlite'))) throw new Error('当前世界文件缺失，拒绝初始化。')
  if (realpathSync(directory) !== directory) throw new Error('当前世界目录不能使用链接。')
  return value
}
export function currentWorldDirectory(root: string): string {
  return resolve(root, readTailSelection(root)?.directory ?? '.')
}
export function invalidateTailSelection(root: string): boolean {
  const selection = readTailSelection(root)
  if (!selection?.tail) return false
  durableJson(join(root, 'current-world.json'), { ...selection, tail: null })
  return true
}

/** Read the head and its latest upgrade in one SQLite snapshot, including on a selected candidate. */
export function readRevisionHead(directory: string, address: WorldAddress) {
  const db = new DatabaseSync(sqliteFilePath(join(directory, 'world.sqlite')), { readOnly: true })
  try {
    const row = db
      .prepare(
        `
      SELECT h.head_seq, a.manifest_hash, e.seq, e.event_version, e.data_json
      FROM heads h JOIN branch_activations a USING(address_key)
      LEFT JOIN events e ON e.address_key=h.address_key AND e.event_type=? AND e.seq<=h.head_seq
      WHERE h.address_key=? ORDER BY e.seq DESC LIMIT 1`,
      )
      .get(PACK_UPGRADED_EVENT, worldAddressKey(address))
    if (!row || (row.seq !== null && row.event_version !== 1)) throw new Error('世界分支缺少有效的修订记录。')
    const activeManifestHash: unknown =
      row.seq === null ? row.manifest_hash : JSON.parse(String(row.data_json)).toManifestHash
    if (!isRevisionHash(activeManifestHash)) throw new Error('世界包修订清单哈希无效。')
    return { activeManifestHash, headSeq: Number(row.head_seq), lastUpgradeSeq: Number(row.seq) }
  } finally {
    db.close()
  }
}
export function durableJson(path: string, value: unknown): void {
  const temporary = path + '.' + randomUUID() + '.tmp'
  const fd = openSync(temporary, 'wx')
  try {
    writeFileSync(fd, JSON.stringify(value))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(temporary, path)
}
function flush(path: string): void {
  const fd = openSync(path, 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Reuse one buffer per snapshot, even when a single long-running database exceeds available memory. */
function fileDigest(path: string, buffer: Buffer): string {
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    let size: number
    while ((size = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, size))
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

/** One owner for the logical storyline, including its isolated candidate. */
export function ownStoryline(root: string): () => void {
  mkdirSync(root, { recursive: true })
  const path = join(root, '.runtime-owner.json'),
    token = randomUUID()
  const acquiring = join(root, '.runtime-acquiring')
  // Serialize stale-owner reclamation too: two starters must never remove each other's fresh marker.
  try {
    mkdirSync(acquiring)
  } catch {
    throw new Error('另一实例正在取得运行权限，或上次权限初始化未完成。')
  }
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(path, 'wx')
        try {
          writeFileSync(fd, JSON.stringify({ pid: process.pid, token }))
          fsyncSync(fd)
        } finally {
          closeSync(fd)
        }
        return () => {
          if (JSON.parse(readFileSync(path, 'utf8')).token === token) unlinkSync(path)
        }
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
        const prior = JSON.parse(readFileSync(path, 'utf8')) as { pid: number }
        if (!Number.isSafeInteger(prior.pid) || prior.pid <= 0) throw new Error('运行实例记录损坏。')
        try {
          process.kill(prior.pid, 0)
        } catch (cause) {
          if (cause instanceof Error && 'code' in cause && cause.code === 'ESRCH') {
            unlinkSync(path)
            continue
          }
          throw new Error('无法验证已有运行实例。')
        }
        throw new Error('同一故事线已有可写运行实例。')
      }
    }
    throw new Error('无法取得故事线运行权限。')
  } finally {
    rmdirSync(acquiring)
  }
}

export function assertSettled(
  directory: string,
  address: WorldAddress,
  message = '角色处理、必要投递或提交尚未完成。',
  purpose: 'history' | 'live' = 'history',
): { headSeq: number; tick: number } {
  const path = join(directory, 'world.sqlite')
  const db = new DatabaseSync(sqliteFilePath(path), { readOnly: true })
  try {
    if (purpose === 'history') assertExternalHistoryPaired(db)
    const key = worldAddressKey(address)
    if (
      db
        .prepare(
          `SELECT 1 FROM round_inbox WHERE address_key=? AND status IN ('pending','claimed')
      UNION ALL SELECT 1 FROM player_input_jobs WHERE address_key=? AND status IN ('received','prepared','dispatch_started','response_received','validated','round_enqueued')
      UNION ALL SELECT 1 FROM outbox WHERE address_key=? AND critical=1 AND delivery_status <> 'delivered'
      UNION ALL SELECT 1 FROM writer_leases WHERE address_key=? AND expires_at_ms>? LIMIT 1`,
        )
        .get(key, key, key, key, Date.now()) ||
      hasActiveDeferredClaim(path, address)
    )
      throw new Error(message)
    const head = db.prepare('SELECT head_seq,tick FROM heads WHERE address_key=?').get(key) as {
      head_seq: number
      tick: number
    }
    return { headSeq: head.head_seq, tick: head.tick }
  } finally {
    db.close()
  }
}

/** A plugin's own files, relative to the instance directory with forward slashes. */
function pluginFiles(directory: string, relative = 'plugins'): string[] {
  const path = join(directory, relative)
  if (!existsSync(path)) return []
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    const name = relative + '/' + entry.name
    return entry.isDirectory() ? pluginFiles(directory, name) : entry.isFile() ? [name] : []
  })
}

interface SnapshotFile {
  name: string
  digest: string
  zstd?: { bytes: number; digest: string }
}

const sqliteName = /^(world|session|memory|context)\.sqlite$/
const archiveName = /^memory-core\/[A-Za-z0-9_-]+\.json$/
const blockSize = 512 * 1024
function compressionChunkSize(bytes: number) {
  return Math.min(blockSize, Math.max(bytes, 4096))
}
function storedName(file: SnapshotFile) {
  return file.zstd ? file.name + '.zst' : file.name
}

/** Read a settled file or an isolated SQLite backup. Never modify the source. */
async function compressBackup(
  source: string,
  target: string,
  name: string,
  revision?: DatabaseRevision,
): Promise<SnapshotFile | undefined> {
  const path = join(source, name)
  const bytes = statSync(path).size
  if (!bytes) return
  const chunkSize = compressionChunkSize(bytes)
  const packed = join(target, name) + '.zst'
  const raw = createHash('sha256')
  const input = createReadStream(path, { highWaterMark: chunkSize })
  let read = 0
  input.on('data', chunk => {
    read += chunk.length
    raw.update(chunk)
  })
  const encoded = createHash('sha256')
  const compressor = createZstdCompress({
    chunkSize,
    params: { [constants.ZSTD_c_compressionLevel]: 1, [constants.ZSTD_c_checksumFlag]: 1 },
  })
  let chunks: Buffer[] | undefined = revision ? [] : undefined
  let length = 0
  compressor.on('data', (chunk: Buffer) => {
    encoded.update(chunk)
    length += chunk.length
    if (length > 8 * 1024 * 1024) chunks = undefined
    chunks?.push(chunk)
  })
  await pipeline(input, compressor, createWriteStream(packed, { flags: 'wx', flush: true }))
  if (read !== bytes) throw new Error('回合起点备份长度已改变。')
  if (length !== statSync(packed).size) throw new Error('回合起点压缩长度已改变。')
  if (length >= bytes) {
    unlinkSync(packed)
    return
  }
  const file = { name, digest: raw.digest('hex'), zstd: { bytes, digest: encoded.digest('hex') } }
  if (revision && chunks) revision.packed = { file, bytes: Buffer.concat(chunks, length) }
  return file
}

function baseDigest(base: string, raw: string | Buffer) {
  return createHash('sha256').update(basename(base)).update('\0').update(raw).digest('hex')
}

function snapshotFiles(base: string, expected?: string): SnapshotFile[] {
  const raw = readFileSync(join(base, 'snapshot.json'))
  if (expected !== undefined && baseDigest(base, raw) !== expected) throw new Error('回合起点清单损坏。')
  const { files } = JSON.parse(raw.toString('utf8')) as { files: SnapshotFile[] }
  if (
    !files.some(file => file.name === 'world.sqlite') ||
    !files.some(file => file.name === 'memory-aliases.json') ||
    new Set(files.map(file => file.name)).size !== files.length
  )
    throw new Error('回合起点不完整。')
  for (const { name, zstd } of files) {
    if (
      zstd !== undefined &&
      ((!sqliteName.test(name) && !archiveName.test(name)) ||
        !Number.isSafeInteger(zstd?.bytes) ||
        zstd.bytes < 1 ||
        !/^[0-9a-f]{64}$/.test(zstd.digest))
    )
      throw new Error('回合起点清单损坏。')
    if (
      !sqliteName.test(name) &&
      name !== 'memory-aliases.json' &&
      !archiveName.test(name) &&
      !(/^plugins\/[^\\:]+$/.test(name) && !name.split('/').some(part => ['', '.', '..'].includes(part)))
    )
      throw new Error('回合起点文件损坏。')
  }
  return files
}

const databases = ['world.sqlite', 'session.sqlite', 'memory.sqlite', 'context.sqlite']
interface DatabaseRevision {
  version: number
  packed?: { file: SnapshotFile; bytes: Buffer }
}

/** One read-only observer per live file. A version is meaningful only on that very connection. */
export class TailSnapshotCache {
  readonly #files = new Map<string, { db: DatabaseSync; identity: string; revision: DatabaseRevision }>()
  #settled: DatabaseRevision | undefined

  constructor(readonly directory: string) {}

  #observe(name: string): DatabaseRevision | undefined {
    const path = join(this.directory, name)
    const info = statSync(path, { bigint: true, throwIfNoEntry: false })
    const identity = info && String(info.dev) + '/' + String(info.ino)
    let entry = this.#files.get(name)
    if (entry && entry.identity !== identity) {
      entry.db.close()
      this.#files.delete(name)
      entry = undefined
    }
    if (!identity) return
    if (!entry) {
      entry = { identity, db: new DatabaseSync(sqliteFilePath(path), { readOnly: true }), revision: { version: -1 } }
      this.#files.set(name, entry)
    }
    const version = Number(entry.db.prepare('PRAGMA data_version').get()?.data_version)
    if (version !== entry.revision.version) entry.revision = { version }
    return entry.revision
  }

  capture(directory: string) {
    if (directory !== this.directory) throw new Error('回合起点不属于当前实例。')
    const view = new Map<string, DatabaseRevision>()
    for (const name of databases) {
      const current = this.#observe(name)
      if (current) view.set(name, current)
    }
    return view
  }

  settled(address: WorldAddress) {
    const world = this.#observe('world.sqlite')
    const head = assertSettled(this.directory, address, undefined, 'live')
    this.#settled = world
    return head
  }
  stillSettled() {
    return this.#settled !== undefined && this.#settled === this.#observe('world.sqlite')
  }

  /** Only databases are staged. The live aliases, plugins and archives are read at actual admission. */
  async prepare() {
    if (!this.stillSettled()) return
    const pending = [...this.capture(this.directory)].filter(([, revision]) => !revision.packed)
    if (!pending.length) return
    const target = mkdtempSync(join(tmpdir(), 'perspectra-tail-'))
    try {
      const results = await Promise.allSettled(
        pending.map(([name, revision]) => packDatabase(this.directory, target, name, revision)),
      )
      for (const result of results) if (result.status === 'rejected') throw result.reason
    } finally {
      for (const [name] of pending) {
        for (const leaf of [name, name + '.zst']) {
          const path = join(target, leaf)
          if (existsSync(path)) unlinkSync(path)
        }
      }
      rmdirSync(target)
    }
  }

  close() {
    this.#settled = undefined
    for (const { db } of this.#files.values()) db.close()
    this.#files.clear()
  }
}

async function packDatabase(directory: string, target: string, name: string, revision?: DatabaseRevision) {
  if (revision?.packed) {
    const { file, bytes } = revision.packed
    writeFileSync(join(target, storedName(file)), bytes, { flag: 'wx', flush: true })
    return file
  }
  const db = new DatabaseSync(sqliteFilePath(join(directory, name)), { readOnly: true })
  try {
    await backup(db, sqliteFilePath(join(target, name)))
  } finally {
    db.close()
  }
  const file = await compressBackup(target, target, name, revision)
  if (file) unlinkSync(join(target, name))
  return file
}

/** Backups include installed cognition and plugin data, never live WAL main files or diagnostic traces. */
export async function snapshotTail(
  directory: string,
  target: string,
  address: WorldAddress,
  aliases: unknown,
  cache?: TailSnapshotCache,
) {
  const revisions = cache?.capture(directory)
  const head = assertSettled(directory, address)
  // A managed base belongs to exactly one new snapshot. Never reuse a caller's directory.
  const parent = resolve(dirname(target))
  let existing = parent
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing)
  if (realpathSync(existing) !== existing) throw new Error('回合起点目录不能使用链接。')
  if (existing !== parent) mkdirSync(parent, { recursive: true })
  mkdirSync(target)
  const files = revisions ? [...revisions.keys()] : databases.filter(name => existsSync(join(directory, name)))
  const core = join(directory, 'memory-core')
  if (existsSync(core)) {
    const archives = readdirSync(core)
      .map(n => 'memory-core/' + n)
      .filter(n => archiveName.test(n))
    if (archives.length) mkdirSync(join(target, 'memory-core'))
    files.push(...archives)
  }
  const packed = new Map<string, SnapshotFile>()
  // Keep at most four compression streams, even with hundreds of installed character archives.
  const pending = files.values()
  async function copyFiles() {
    for (const name of pending) {
      const sqlite = sqliteName.test(name)
      const file = sqlite
        ? await packDatabase(directory, target, name, revisions?.get(name))
        : await compressBackup(directory, target, name)
      if (file) packed.set(name, file)
      else if (!sqlite) copyFileSync(join(directory, name), join(target, name))
    }
  }
  // Even on failure, wait for all active backups before releasing the hold.
  const copies = await Promise.allSettled(Array.from({ length: Math.min(4, files.length) }, copyFiles))
  for (const copy of copies) if (copy.status === 'rejected') throw copy.reason
  durableJson(join(target, 'memory-aliases.json'), aliases)
  files.push('memory-aliases.json')
  for (const name of pluginFiles(directory)) {
    mkdirSync(dirname(join(target, name)), { recursive: true })
    copyFileSync(join(directory, name), join(target, name))
    files.push(name)
  }
  const buffer = Buffer.allocUnsafe(blockSize)
  const manifest = {
    files: files.map(name => {
      const compressed = packed.get(name)
      if (compressed) return compressed
      const path = join(target, name)
      flush(path)
      return { name, digest: fileDigest(path, buffer) }
    }),
  }
  if (cache && revisions) {
    const current = cache.capture(directory)
    if (current.size !== revisions.size || [...revisions].some(([name, revision]) => current.get(name) !== revision))
      throw new Error('快照期间数据库发生变化，请重试。')
  }
  durableJson(join(target, 'snapshot.json'), manifest)
  return { ...head, baseDigest: baseDigest(target, JSON.stringify(manifest)) }
}
export function flushTailData(directory: string): void {
  for (const name of ['world.sqlite', 'session.sqlite', 'memory.sqlite', 'context.sqlite', 'memory-aliases.json']) {
    const path = join(directory, name)
    if (existsSync(path)) flush(path)
    if (name.endsWith('.sqlite') && existsSync(path + '-wal')) flush(path + '-wal')
  }
  const core = join(directory, 'memory-core')
  if (existsSync(core))
    for (const name of readdirSync(core).filter(n => /^[A-Za-z0-9_-]+\.json$/.test(n))) flush(join(core, name))
  for (const name of pluginFiles(directory)) flush(join(directory, name))
}
export async function restoreTail(base: string, target: string, expected?: string): Promise<void> {
  const files = snapshotFiles(base, expected)
  mkdirSync(target, { recursive: true })
  if (readdirSync(target).length) throw new Error('候选目录必须为空。')
  const buffer = Buffer.allocUnsafe(blockSize)
  for (const file of files) {
    const input = join(base, storedName(file))
    if (fileDigest(input, buffer) !== (file.zstd?.digest ?? file.digest)) throw new Error('回合起点文件损坏。')
    const output = join(target, file.name)
    mkdirSync(dirname(output), { recursive: true })
    if (!file.zstd) {
      copyFileSync(input, output)
      continue
    }
    const raw = createHash('sha256')
    let remaining = file.zstd.bytes
    const chunkSize = compressionChunkSize(remaining)
    await pipeline(
      createReadStream(input, { highWaterMark: chunkSize }),
      createZstdDecompress({ chunkSize }),
      async function* (chunks) {
        for await (const chunk of chunks) {
          remaining -= chunk.length
          if (remaining < 0) throw new Error('回合起点文件损坏。')
          raw.update(chunk)
          yield chunk
        }
      },
      createWriteStream(output, { flags: 'wx' }),
    )
    if (remaining !== 0 || raw.digest('hex') !== file.digest) throw new Error('回合起点文件损坏。')
  }
  assertExternalHistoryPaired(target)
}

/** Take names from the actual directory, using the bound manifest only to verify a complete, unchanged set. */
function verifiedBase(base: string, digest: string, buffer: Buffer) {
  if (
    realpathSync.native(base) !== base ||
    !lstatSync(base).isDirectory() ||
    !lstatSync(join(base, 'snapshot.json')).isFile()
  )
    return
  const files = snapshotFiles(base, digest)
  const expected = new Map(files.map(file => [storedName(file), file.zstd?.digest ?? file.digest]))
  const leaves: string[] = [],
    folders: string[] = []
  function matches(directory: string, prefix: string): boolean {
    const entries = readdirSync(directory, { withFileTypes: true })
    if (!entries.length) return false
    for (const entry of entries) {
      const relative = prefix + entry.name
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (![...expected.keys()].some(name => name.startsWith(relative + '/')) || !matches(path, relative + '/'))
          return false
        folders.push(relative)
      } else {
        if (!entry.isFile() || lstatSync(path).nlink !== 1) return false
        if (relative === 'snapshot.json') continue
        const digest = expected.get(relative)
        if (!digest || fileDigest(path, buffer) !== digest) return false
        expected.delete(relative)
        leaves.push(relative)
      }
    }
    return true
  }
  return matches(base, '') && !expected.size ? { leaves, folders } : undefined
}

export type TailBase = Pick<TailRecord, 'base' | 'baseDigest' | 'headSeq' | 'tick'>

/** Under exclusive storyline ownership, retire one known predecessor or a never-published attempt. */
export function retireTailBase(root: string, old: TailBase, current: TailSelection, address: WorldAddress): boolean {
  if (!old.baseDigest || !id.test(old.base) || old.base === current.tail?.base) return false
  const parent = join(root, '.tail', 'bases')
  const base = join(parent, old.base)
  try {
    const buffer = Buffer.allocUnsafe(blockSize)
    if (current.tail) {
      const next = current.tail
      if (!next.baseDigest || !id.test(next.base) || !verifiedBase(join(parent, next.base), next.baseDigest, buffer))
        return false
    } else {
      // Never discard an interrupted attempt if the world advanced or work is still in flight.
      const head = assertSettled(resolve(root, current.directory), address)
      if (head.headSeq !== old.headSeq || head.tick !== old.tick) return false
    }
    const tree = verifiedBase(base, old.baseDigest, buffer)
    if (!tree) return false
    if (!readFileSync(join(root, 'current-world.json')).equals(Buffer.from(JSON.stringify(current)))) return false
    const retired = join(parent, '.retired-' + randomUUID())
    renameSync(base, retired)
    if (realpathSync.native(retired) !== retired || !lstatSync(retired).isDirectory()) return false
    for (const leaf of tree.leaves) {
      const path = join(retired, leaf)
      const info = lstatSync(path)
      if (realpathSync.native(path) !== path || !info.isFile() || info.nlink !== 1) return false
      unlinkSync(path)
    }
    for (const folder of tree.folders) rmdirSync(join(retired, folder))
    unlinkSync(join(retired, 'snapshot.json'))
    rmdirSync(retired)
    return true
  } catch {
    // A committed turn cannot be reported as failed because optional reclamation failed.
    process.emitWarning('无法回收内部回合起点，已停止清理。')
    return false
  }
}

// Only retire published results of the verified predecessor while holding the storyline lock.
// Never infer ownership by scanning the results directory.
export function retireTailResults(root: string, old: TailRecord, current: TailSelection, address: WorldAddress) {
  const live = new Set([current.directory, ...(current.tail?.candidates ?? []).map(c => c.directory)])
  for (const candidate of old.candidates ?? []) {
    const { directory } = candidate
    if (live.has(directory) || !/^\.tail\/results\/[a-f0-9-]{36}$/.test(directory)) continue
    try {
      const path = resolve(root, directory)
      if (realpathSync.native(path) !== path || !lstatSync(path).isDirectory()) continue
      // Plugin state and unrecognized files must be retained, even in a managed candidate.
      const leaves: string[] = []
      const folders: string[] = []
      function knownFiles(dir: string, memory = false): boolean {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const name = entry.name
          const file = join(dir, name)
          if (!memory && name === 'memory-core' && entry.isDirectory()) {
            if (!knownFiles(file, true)) return false
            folders.push(name)
            continue
          }
          if (!entry.isFile() || lstatSync(file).nlink !== 1) return false
          if (memory) {
            if (
              !archiveName.test('memory-core/' + name) &&
              name !== 'aliases.index' &&
              !/^(?:background-builds|utility-attempts|(?:recall|compaction|model)-trace)(?:\.prev)?\.jsonl$/.test(name)
            )
              return false
          } else if (
            !['.managed-result.json', 'memory-aliases.json'].includes(name) &&
            !sqliteName.test(name.replace(/-(?:wal|shm)$/, '')) &&
            !/^world\.sqlite\.audit\.sqlite(?:-wal|-shm)?$/.test(name)
          )
            return false
          leaves.push(memory ? join('memory-core', name) : name)
        }
        return true
      }
      const marker = join(path, '.managed-result.json')
      if (
        !existsSync(marker) ||
        !lstatSync(marker).isFile() ||
        JSON.parse(readFileSync(marker, 'utf8')).version !== basename(path)
      )
        continue
      if (!lstatSync(join(path, 'world.sqlite')).isFile()) continue
      const head = assertSettled(path, address)
      if (!knownFiles(path)) continue
      if (head.headSeq !== candidate.headSeq || head.tick !== candidate.tick) continue
      if (!readFileSync(join(root, 'current-world.json')).equals(Buffer.from(JSON.stringify(current)))) return
      const retired = join(dirname(path), '.retired-' + randomUUID())
      renameSync(path, retired)
      if (realpathSync.native(retired) !== retired || !lstatSync(retired).isDirectory()) return
      for (const name of leaves) {
        const file = join(retired, name)
        if (realpathSync.native(file) !== file || !lstatSync(file).isFile()) return
        unlinkSync(file)
      }
      for (const folder of folders) rmdirSync(join(retired, folder))
      rmdirSync(retired)
    } catch {
      process.emitWarning('旧回合候选暂未回收，当前世界已保留。')
    }
  }
}
