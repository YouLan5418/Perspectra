import { createReadStream } from 'node:fs'
import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { afterEach, expect, it, vi } from 'vitest'
import { extractPack } from '../../apps/launcher/backend/zip-pack.ts'

const MiB = 1024 * 1024
const manifest = '包/worldpack.source.json'
const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

interface Entry {
  path: string
  data: Buffer
  deflate?: boolean
  crc?: number
  size?: number
}

async function archive(entries: Entry[], comment = 0) {
  const root = await mkdtemp(join(tmpdir(), 'launcher-zip-'))
  roots.push(root)
  const zip = join(root, 'game.zip')
  const target = join(root, 'out')
  const file = await open(zip, 'wx')
  try {
    const directory: Buffer[] = []
    let offset = 0
    for (const entry of entries) {
      const name = Buffer.from(entry.path)
      const packed = entry.deflate ? deflateRawSync(entry.data) : entry.data
      const header = Buffer.alloc(30)
      header.writeUInt32LE(0x04034b50)
      header.writeUInt16LE(20, 4)
      header.writeUInt16LE(0x800, 6)
      header.writeUInt16LE(entry.deflate ? 8 : 0, 8)
      header.writeUInt32LE(entry.crc ?? crc32(entry.data), 14)
      header.writeUInt32LE(packed.length, 18)
      header.writeUInt32LE(entry.size ?? entry.data.length, 22)
      header.writeUInt16LE(name.length, 26)
      const record = Buffer.alloc(46)
      record.writeUInt32LE(0x02014b50)
      header.copy(record, 6, 4, 30)
      record.writeUInt32LE(offset, 42)
      directory.push(record, name)
      await file.writeFile(header)
      await file.writeFile(name)
      await file.writeFile(packed)
      offset += header.length + name.length + packed.length
    }
    const index = Buffer.concat(directory)
    const end = Buffer.alloc(22 + comment)
    end.writeUInt32LE(0x06054b50)
    end.writeUInt16LE(entries.length, 8)
    end.writeUInt16LE(entries.length, 10)
    end.writeUInt32LE(index.length, 12)
    end.writeUInt32LE(offset, 16)
    end.writeUInt16LE(comment, 20)
    await file.writeFile(index)
    await file.writeFile(end)
  } finally {
    await file.close()
  }
  return { zip, target }
}

it('extracts stored and deflated assets with bounded reads, including a maximal ZIP comment', async () => {
  const stored = Buffer.alloc(6 * MiB, 42)
  const compressed = Buffer.alloc(2 * MiB, 17)
  const { zip, target } = await archive(
    [
      { path: manifest, data: Buffer.from('{}') },
      { path: '包/empty', data: Buffer.alloc(0) },
      { path: '包/stored', data: stored },
      { path: '包/deflated', data: compressed, deflate: true },
    ],
    65535,
  )
  const probe = await open(zip, 'r')
  const proto = Object.getPrototypeOf(probe) as typeof probe
  await probe.close()
  const reads = vi.spyOn(proto, 'read')
  const dir = await extractPack(zip, target)
  const lengths = reads.mock.calls.map(args => Number((args as unknown[])[2]))
  reads.mockRestore()
  expect(dir).toBe(join(target, '包'))
  expect((await stat(join(dir, 'empty'))).size).toBe(0)
  for (const [name, expected] of [
    ['stored', stored],
    ['deflated', compressed],
  ] as const) {
    let crc = 0
    for await (const bytes of createReadStream(join(dir, name))) crc = crc32(bytes, crc)
    expect(crc).toBe(crc32(expected))
  }
  expect(lengths.length).toBeGreaterThan(0)
  expect(Math.max(...lengths)).toBeLessThanOrEqual(128 * 1024)
})

it.each([{ crc: 1 }, { size: 3 }, { size: 500000 }])(
  'rejects a bad Deflate entry without leaving partial output (%j)',
  async override => {
    const { zip, target } = await archive([
      { path: manifest, data: Buffer.alloc(250000, 98), deflate: true, ...override },
    ])
    await expect(extractPack(zip, target)).rejects.toThrow('ZIP 格式无效')
    await expect(stat(join(target, manifest))).rejects.toMatchObject({ code: 'ENOENT' })
  },
)

it('never removes or overwrites a preexisting file on a failed exclusive open', async () => {
  const { zip, target } = await archive([{ path: manifest, data: Buffer.from('{}'), deflate: true }])
  await extractPack(zip, target)
  const existing = join(target, manifest)
  await writeFile(existing, 'previous')
  await expect(extractPack(zip, target)).rejects.toMatchObject({ code: 'EEXIST' })
  expect(await readFile(existing, 'utf8')).toBe('previous')
})
