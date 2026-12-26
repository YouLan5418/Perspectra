import { mkdir, open, unlink, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw } from 'node:zlib'

const MiB = 1024 * 1024
const invalid = () => new Error('ZIP 格式无效或不受支持，请使用普通 ZIP（存储或 Deflate）重新打包。')

async function readRange(file: FileHandle, offset: number, length: number) {
  const buffer = Buffer.alloc(length)
  for (let done = 0; done < length; ) {
    const { bytesRead } = await file.read(buffer, done, length - done, offset + done)
    if (!bytesRead) throw invalid()
    done += bytesRead
  }
  return buffer
}

async function extractEntry(
  file: FileHandle,
  dest: string,
  entry: {
    start: number
    packed: number
    method: number
    size: number
    crc: number
  },
) {
  const { start, packed, method, size, crc } = entry
  async function* input() {
    const block = 64 * 1024
    for (let pos = 0; pos < packed; pos += block)
      yield await readRange(file, start + pos, Math.min(block, packed - pos))
  }

  await mkdir(dirname(dest), { recursive: true })
  const output = await open(dest, 'wx')
  const consume = async (chunks: AsyncIterable<Buffer>) => {
    let written = 0,
      checksum = 0
    for await (const chunk of chunks) {
      written += chunk.length
      if (written > size) throw invalid()
      checksum = crc32(chunk, checksum)
      await output.writeFile(chunk)
    }
    if (written !== size || checksum !== crc) throw invalid()
  }
  try {
    try {
      if (method === 0) await consume(input())
      else await pipeline(input(), createInflateRaw(), consume)
    } finally {
      await output.close()
    }
  } catch (error) {
    // Only remove a file this invocation successfully created, after releasing the Windows handle.
    await unlink(dest)
    if ((error as NodeJS.ErrnoException).code?.startsWith('Z_')) throw invalid()
    throw error
  }
}

// 仅解析单卷 ZIP32。只按校验后的中央目录名称创建普通文件，不恢复链接和权限。
export async function extractPack(path: string, target: string): Promise<string> {
  const file = await open(path, 'r')
  try {
    const size = (await file.stat()).size
    if (size > 256 * MiB) throw new Error('ZIP 文件超过 256 MiB。')
    return await extractArchive(file, size, target)
  } finally {
    await file.close()
  }
}

async function extractArchive(file: FileHandle, archiveSize: number, target: string) {
  // End record plus the longest possible ZIP32 archive comment.
  const tailStart = Math.max(0, archiveSize - (22 + 0xffff))
  const tail = await readRange(file, tailStart, archiveSize - tailStart)
  let record = tail.length - 22
  while (
    record >= 0 &&
    (tail.readUInt32LE(record) !== 0x06054b50 || record + 22 + tail.readUInt16LE(record + 20) !== tail.length)
  )
    record--
  if (record < 0 || tail.readUInt32LE(record + 4) !== 0) throw invalid()
  const end = tailStart + record
  const count = tail.readUInt16LE(record + 10)
  if (count > 10000) throw new Error('ZIP 内文件和目录不能超过 10000 项。')
  const directoryStart = tail.readUInt32LE(record + 16)
  let cursor = directoryStart,
    total = 0,
    compressedTotal = 0
  if (tail.readUInt16LE(record + 8) !== count || cursor + tail.readUInt32LE(record + 12) !== end) throw invalid()
  const names = new Set<string>(),
    roots: string[] = []
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end) throw invalid()
    const header = await readRange(file, cursor, Math.min(46 + 1024, end - cursor))
    if (header.readUInt32LE(0) !== 0x02014b50) throw invalid()
    const flags = header.readUInt16LE(8),
      method = header.readUInt16LE(10),
      crc = header.readUInt32LE(16),
      packed = header.readUInt32LE(20),
      size = header.readUInt32LE(24),
      length = header.readUInt16LE(28),
      offset = header.readUInt32LE(42),
      mode = header.readUInt32LE(38) >>> 28
    cursor += 46 + length + header.readUInt16LE(30) + header.readUInt16LE(32)
    if (
      flags & 1 ||
      ![0, 8].includes(method) ||
      ![0, 4, 8].includes(mode) ||
      length > 1024 ||
      cursor > end ||
      offset + 30 + length > directoryStart
    )
      throw invalid()
    const raw = header.subarray(46, 46 + length)
    const local = await readRange(file, offset, 30 + length)
    const start = offset + 30 + length + local.readUInt16LE(28)
    if (
      local.readUInt32LE(0) !== 0x04034b50 ||
      start + packed > directoryStart ||
      local.readUInt16LE(26) !== length ||
      !raw.equals(local.subarray(30)) ||
      local.readUInt16LE(8) !== method ||
      local.readUInt16LE(6) !== flags
    )
      throw invalid()
    let name: string
    try {
      name = decoder.decode(raw)
    } catch {
      throw invalid()
    }
    const directory = name.endsWith('/')
    const parts = (directory ? name.slice(0, -1) : name).split('/')
    const key = parts.join('/').toLowerCase()
    if (
      names.has(key) ||
      parts.length > 64 ||
      parts.some(
        part =>
          !part ||
          /[\\:<>"|?*\p{Cc}]|[. ]$/u.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
    )
      throw new Error('ZIP 包含不安全或重复的文件路径。')
    names.add(key)
    total += size
    compressedTotal += packed
    if (size > 128 * MiB || total > 512 * MiB || compressedTotal > archiveSize)
      throw new Error('ZIP 解压大小超过限制或文件数据重叠。')
    if (directory) {
      if (size !== 0) throw invalid()
      continue
    }
    const dest = join(target, ...parts)
    await extractEntry(file, dest, { start, packed, method, size, crc })
    if (parts.length <= 2 && parts.at(-1) === 'worldpack.source.json') roots.push(dirname(dest))
  }
  if (cursor !== end) throw invalid()
  if (roots.length !== 1) throw new Error('请在 ZIP 根目录或单层子目录中放置唯一的 v5 世界包 worldpack.source.json。')
  return roots[0]!
}
