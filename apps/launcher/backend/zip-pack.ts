import { mkdir, open, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'

const MiB = 1024 * 1024
const invalid = () => new Error('ZIP 格式无效或不受支持，请使用普通 ZIP（存储或 Deflate）重新打包。')

// 仅解析单卷 ZIP32。只按校验后的中央目录名称创建普通文件，不恢复链接和权限。
export async function extractPack(path: string, target: string): Promise<string> {
  const file = await open(path, 'r')
  let bytes: Buffer
  try {
    const size = (await file.stat()).size
    if (size > 256 * MiB) throw new Error('ZIP 文件超过 256 MiB。')
    bytes = Buffer.alloc(size)
    const { bytesRead } = await file.read(bytes, 0, size, 0)
    if (bytesRead !== size) throw invalid()
  } finally {
    await file.close()
  }
  let end = bytes.length - 22
  while (
    end >= Math.max(0, bytes.length - 65557) &&
    (bytes.readUInt32LE(end) !== 0x06054b50 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length)
  )
    end--
  if (end < Math.max(0, bytes.length - 65557) || bytes.readUInt32LE(end + 4) !== 0) throw invalid()
  const count = bytes.readUInt16LE(end + 10)
  if (count > 10000) throw new Error('ZIP 内文件和目录不能超过 10000 项。')
  let cursor = bytes.readUInt32LE(end + 16),
    total = 0,
    compressedTotal = 0
  if (bytes.readUInt16LE(end + 8) !== count || cursor + bytes.readUInt32LE(end + 12) !== end) throw invalid()
  const names = new Set<string>(),
    roots: string[] = []
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) throw invalid()
    const flags = bytes.readUInt16LE(cursor + 8),
      method = bytes.readUInt16LE(cursor + 10),
      crc = bytes.readUInt32LE(cursor + 16),
      packed = bytes.readUInt32LE(cursor + 20),
      size = bytes.readUInt32LE(cursor + 24),
      length = bytes.readUInt16LE(cursor + 28),
      offset = bytes.readUInt32LE(cursor + 42),
      mode = bytes.readUInt32LE(cursor + 38) >>> 28
    if (
      flags & 1 ||
      ![0, 8].includes(method) ||
      ![0, 4, 8].includes(mode) ||
      length > 1024 ||
      offset + 30 > cursor ||
      bytes.readUInt32LE(offset) !== 0x04034b50
    )
      throw invalid()
    const raw = bytes.subarray(cursor + 46, cursor + 46 + length)
    cursor += 46 + length + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32)
    const start = offset + 30 + length + bytes.readUInt16LE(offset + 28)
    if (
      cursor > end ||
      start + packed > bytes.readUInt32LE(end + 16) ||
      bytes.readUInt16LE(offset + 26) !== length ||
      !raw.equals(bytes.subarray(offset + 30, offset + 30 + length)) ||
      bytes.readUInt16LE(offset + 8) !== method ||
      bytes.readUInt16LE(offset + 6) !== flags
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
    if (size > 128 * MiB || total > 512 * MiB || compressedTotal > bytes.length)
      throw new Error('ZIP 解压大小超过限制或文件数据重叠。')
    if (directory) {
      if (size !== 0) throw invalid()
      continue
    }
    const input = bytes.subarray(start, start + packed)
    let data: Buffer
    try {
      data = method === 0 ? input : inflateRawSync(input, { maxOutputLength: Math.max(1, size) })
    } catch {
      throw invalid()
    }
    if (data.length !== size || crc32(data) !== crc) throw invalid()
    const dest = join(target, ...parts)
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, data, { flag: 'wx' })
    if (parts.length <= 2 && parts.at(-1) === 'worldpack.source.json') roots.push(dirname(dest))
  }
  if (cursor !== end) throw invalid()
  if (roots.length !== 1) throw new Error('请在 ZIP 根目录或单层子目录中放置唯一的 v5 世界包 worldpack.source.json。')
  return roots[0]!
}
