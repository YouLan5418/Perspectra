import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export type RevisionPackResolver = (packHash: string) => string | undefined

interface RevisionIdentity {
  readonly packId: string
  readonly packVersion: string
  readonly packHash: string
  readonly manifestHash?: string
}
interface RevisionFile {
  readonly path: string
  readonly sha256: string
  readonly size: number
}
export interface RevisionEntry extends RevisionIdentity {
  readonly schemaVersion: 1
  readonly storedAt: string
  readonly files: readonly RevisionFile[]
}

const MAX_FILE = 256 * 1024 * 1024
const MAX_TOTAL = 4 * 1024 ** 3
const MAX_METADATA = 16 * 1024 * 1024
const MAX_FILES = 65536

export function isRevisionHash(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value)
}
function checkIdentity(value: RevisionIdentity) {
  if (
    !value ||
    typeof value.packId !== 'string' ||
    !value.packId.trim() ||
    typeof value.packVersion !== 'string' ||
    !value.packVersion.trim() ||
    !isRevisionHash(value.packHash) ||
    (value.manifestHash !== undefined && !isRevisionHash(value.manifestHash))
  )
    throw new TypeError('世界包修订标识或哈希无效。')
}
function checkPath(path: string) {
  if (
    typeof path !== 'string' ||
    path
      .split('/')
      .some(
        part =>
          !part ||
          part.includes('\0') ||
          /[\\:]|[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part),
      )
  )
    throw new TypeError('修订文件路径无效。')
}
function readRegular(path: string, limit: number): Buffer {
  if (!lstatSync(path).isFile()) throw new Error('修订文件必须是普通文件。')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > limit) throw new Error('修订文件超过大小限制或尺寸不符。')
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!count) throw new Error('修订文件不完整。')
      offset += count
    }
    if (fstatSync(fd).size !== offset) throw new Error('读取期间修订文件大小发生变化。')
    return bytes
  } finally {
    closeSync(fd)
  }
}
function* filesIn(directory: string, skipRoot?: string, prefix = ''): Generator<string> {
  if (!lstatSync(directory).isDirectory()) throw new Error('修订目录无效或使用了链接。')
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = prefix + entry.name
    const full = join(directory, entry.name)
    if (full === skipRoot) continue
    if (entry.isDirectory()) yield* filesIn(full, skipRoot, path + '/')
    else if (entry.isFile()) yield path
    else if (!skipRoot) throw new Error('修订目录包含链接或非普通文件。')
  }
}
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** The compiler supplies the pack identity. The file inventory also covers undeclared assets and composed sources. */
export class RevisionStore {
  readonly #root: string
  constructor(root: string) {
    this.#root = resolve(root)
  }
  #directory(packHash: string) {
    if (!isRevisionHash(packHash)) throw new TypeError('世界包修订哈希无效。')
    return join(this.#root, packHash.slice(7))
  }

  async storePack(
    packPath: string,
    metadata: RevisionIdentity & {
      readonly extraFiles?: Readonly<Record<string, Buffer | string>>
    },
  ): Promise<RevisionEntry> {
    checkIdentity(metadata)
    const { extraFiles = {}, packId, packVersion, packHash, manifestHash } = metadata
    const existing = this.readMetadata(packHash)
    if (existing) return existing
    const target = this.#directory(packHash)
    const temporary = join(this.#root, '.tmp-' + randomUUID())
    const pack = join(temporary, 'pack')
    mkdirSync(this.#root, { recursive: true })
    mkdirSync(temporary)
    try {
      mkdirSync(pack)
      const files: RevisionFile[] = []
      let total = 0
      function add(path: string, content: Buffer | string) {
        checkPath(path)
        const size = Buffer.byteLength(content)
        total += size
        if (files.length >= MAX_FILES || size > MAX_FILE || total > MAX_TOTAL)
          throw new Error('修订文件数量或大小超过限制。')
        const bytes = typeof content === 'string' ? Buffer.from(content) : content
        const destination = join(pack, path)
        mkdirSync(dirname(destination), { recursive: true })
        writeFileSync(destination, bytes, { flag: 'wx' })
        files.push({ path, sha256: digest(bytes), size })
      }
      const source = resolve(packPath)
      if (source === this.#root) throw new Error('修订库不能用作源包。')
      for (const path of filesIn(source, this.#root)) {
        if (!Object.hasOwn(extraFiles, path)) add(path, readRegular(join(source, path), MAX_FILE))
      }
      for (const [path, content] of Object.entries(extraFiles)) add(path, content)
      const entry: RevisionEntry = {
        schemaVersion: 1,
        packId,
        packVersion,
        packHash,
        ...(manifestHash === undefined ? {} : { manifestHash }),
        storedAt: new Date().toISOString(),
        files,
      }
      const json = JSON.stringify(entry)
      if (Buffer.byteLength(json) > MAX_METADATA) throw new Error('修订清单超过大小限制。')
      writeFileSync(join(temporary, 'revision.json'), json, { flag: 'wx' })
      try {
        renameSync(temporary, target)
      } catch (error) {
        const winner = this.readMetadata(packHash)
        if (!winner) throw error
        return winner
      }
      return entry
    } finally {
      rmSync(temporary, { recursive: true, force: true })
    }
  }

  readMetadata(packHash: string): RevisionEntry | undefined {
    const directory = this.#directory(packHash)
    const stat = lstatSync(directory, { throwIfNoEntry: false })
    if (!stat) return
    if (!stat.isDirectory()) throw new Error('修订目录无效或使用了链接。')
    const raw = readRegular(join(directory, 'revision.json'), MAX_METADATA)
    const entry = JSON.parse(raw.toString('utf8')) as RevisionEntry
    checkIdentity(entry)
    if (
      entry.schemaVersion !== 1 ||
      entry.packHash !== packHash ||
      typeof entry.storedAt !== 'string' ||
      !Number.isFinite(Date.parse(entry.storedAt)) ||
      !Array.isArray(entry.files) ||
      entry.files.length > MAX_FILES
    )
      throw new Error('世界包修订清单损坏。')
    const expected = new Map(entry.files.map(file => [file.path, file]))
    if (expected.size !== entry.files.length) throw new Error('修订文件清单重复。')
    const pack = join(directory, 'pack')
    let total = 0
    for (const path of filesIn(pack)) {
      const file = expected.get(path)
      if (
        !file ||
        !Number.isSafeInteger(file.size) ||
        file.size < 0 ||
        file.size > MAX_FILE ||
        (total += file.size) > MAX_TOTAL
      )
        throw new Error('修订文件清单或尺寸不符。')
      const bytes = readRegular(join(pack, path), file.size)
      if (bytes.length !== file.size || digest(bytes) !== file.sha256) throw new Error('修订文件摘要校验失败。')
      expected.delete(path)
    }
    if (expected.size) throw new Error('修订文件缺失。')
    return entry
  }

  resolvePackDirectory(packHash: string): string | undefined {
    if (this.readMetadata(packHash)) return join(this.#directory(packHash), 'pack')
    return undefined
  }
  has(packHash: string): boolean {
    return this.readMetadata(packHash) !== undefined
  }
  list(): RevisionEntry[] {
    if (!lstatSync(this.#root, { throwIfNoEntry: false })) return []
    const entries: RevisionEntry[] = []
    for (const name of readdirSync(this.#root)) {
      if (!/^[a-f0-9]{64}$/.test(name)) continue
      const entry = this.readMetadata('sha256:' + name)
      if (entry) entries.push(entry)
    }
    return entries
  }
}
