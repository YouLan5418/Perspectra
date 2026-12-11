import { createHash } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { brandId } from '@perspectra/sdk/contracts'
import { DirectorAssets, directorAssetBindings } from '../../apps/host/src/runtime/director-assets.ts'

function png(width: number, height: number, color = 6) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = color
  const chunk = (type: string, contents: Buffer) => {
    const size = Buffer.alloc(4),
      sum = Buffer.alloc(4),
      name = Buffer.from(type)
    size.writeUInt32BE(contents.length)
    sum.writeUInt32BE(crc32(Buffer.concat([name, contents])))
    return Buffer.concat([size, name, contents, sum])
  }
  const rows = Buffer.alloc(height * (1 + width * (color === 6 ? 4 : 3)), 0)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
const characterId = 'character:director-test-guide'
const address = {
  tenantId: brandId('tenant:test', 'TenantId'),
  worldId: brandId('world:test', 'WorldId'),
  branchId: brandId('branch:test', 'BranchId'),
}
function configured(bytes: Buffer) {
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const records = directorAssetBindings([
    {
      id: 'test-portrait',
      characterId,
      capabilityId: 'test-art',
      version: '1.0.0',
      method: 'verify',
      operation: 'art-verify',
      sha256,
    },
  ])
  return new DirectorAssets(
    address,
    'save-instance',
    records,
    [{ id: 'test-portrait', png: bytes }],
    new Map([[characterId, 14]]),
  )
}
it('admits only digest-matched bounded, static RGBA8 PNG even when the operator purposely registered another format', () => {
  expect(configured(png(32, 32)).enabled).toBe(true)
  expect(configured(png(257, 32)).enabled).toBe(false)
  expect(configured(png(32, 32, 2)).enabled).toBe(false)
  expect(configured(Buffer.from('public fixture without PNG encoding')).enabled).toBe(false)
  expect(configured(Buffer.alloc(24 * 1024 + 1)).enabled).toBe(false)
})
