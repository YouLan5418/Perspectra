import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { brandId, isJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import { runtimeManifestFromStored } from '@perspectra/core/kernel'
import { writeFixture } from '../../../tests/fixtures/world-source.ts'
import { WorldPackCompilerV5, canonicalWorldPackBytesV5 } from './compiler.ts'

const compiler = new WorldPackCompilerV5()
const options = {
  address: {
    tenantId: brandId('tenant:m2', 'TenantId'),
    worldId: brandId('world:m2', 'WorldId'),
    branchId: brandId('branch:main', 'BranchId'),
  },
  principalId: 'player',
  sessionId: brandId('session:player', 'SessionId'),
}
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function source() {
  const root = await mkdtemp(join(tmpdir(), 'pack-m2-'))
  roots.push(root)
  writeFixture(root, 'rainy-manor')
  return root
}

it('未声明空间能力的 v5 旧包保持原始哈希与 JSON 字节', async () => {
  const pack = await compiler.compile(await source())
  const spec = compiler.adaptToWorldSpec(pack, options)
  const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
  // 固定在 Wave 0（48575394）编译得到的原始字节，覆盖非规范化的键序与创世事件顺序。
  expect(pack.packHash).toBe('sha256:4051345ab9179b464a3aa464c349d58c3984de10c03dbd719b41d7db22359548')
  expect(spec.manifestHash).toBe('sha256:5579f58edfd17dd8aa9ff3ab7aad4f46210870adb996cdb8df6ae7e746c5ded5')
  expect(spec.genesisHash).toBe('sha256:2ed690dab596cea4a10efb244a4b1d388bd83013adc8534f7295348f3609a68f')
  expect(digest(canonicalWorldPackBytesV5(pack))).toBe(
    'fc6d39bd61b5d6bf1b89a82434b322bbdcbdbd1f59b0279d189bc75917bddf00',
  )
  expect(digest(JSON.stringify([pack, spec]))).toBe('6ef10edc19bb11d472031dc99afa03a2cc1bd56e7c089f7cf6b7e307cf1b1f07')
  expect(runtimeManifestFromStored(spec.manifest)).toEqual(spec.manifest)
  expect(spec.manifest).not.toHaveProperty('entityTemplates')
  expect(spec.manifest.locations[0]).not.toHaveProperty('exits')
  expect(spec.manifest.entities[0]).not.toHaveProperty('parent')
})

const room = 'location:living-room'
const hall = 'location:hall'
const access = { open: false, transparent: true }
const template = { templateId: 'gift', kind: 'box', name: '礼盒', access }
const locations = [
  { locationId: room, name: '客厅', exits: [hall] },
  { locationId: hall, name: '门厅', exits: [] },
]
const container = (entityId: string, parent?: string) => ({
  entityId,
  kind: 'box',
  locationId: room,
  access,
  ...(parent ? { parent: { kind: 'entity', id: parent } } : {}),
})
const letter = { entityId: 'a', kind: 'letter', locationId: room, parent: { kind: 'entity', id: 'b' } }
const entities = [
  letter,
  { ...container('b', 'c'), templateId: 'gift' },
  { ...container('c'), parent: { kind: 'character', id: 'character:player' } },
]
type Features = { locations?: unknown[]; entities?: unknown[]; entityTemplates?: unknown[] }

async function writeFeatures(root: string, features: Features) {
  await writeFile(
    join(root, 'locations.json'),
    JSON.stringify({ schemaVersion: 'worldpack-locations/v1', locations: features.locations ?? locations }),
  )
  await writeFile(
    join(root, 'entities.json'),
    JSON.stringify({
      schemaVersion: 'worldpack-entities/v2',
      entities: features.entities ?? entities,
      templates: features.entityTemplates ?? [template],
    }),
  )
}

it('保留单向出口、孤岛和模板，按父子拓扑顺序发射创世事件', async () => {
  const root = await source()
  await writeFeatures(root, {})
  const pack = await compiler.compile(root)
  const { manifest, genesisEvents } = compiler.adaptToWorldSpec(
    JSON.parse(Buffer.from(canonicalWorldPackBytesV5(pack)).toString()),
    options,
  )
  expect(runtimeManifestFromStored(manifest)).toEqual(manifest)
  expect(manifest.locations).toEqual([locations[1], locations[0]])
  expect(manifest.entityTemplates).toEqual([template])
  expect(manifest.entities).toEqual(entities)
  const upserts = genesisEvents.filter(row => row.eventType === 'entity.upsert')
  expect(upserts).toEqual([...entities].reverse().map(data => ({ eventType: 'entity.upsert', eventVersion: 1, data })))
  const holderIndex = genesisEvents.findIndex(
    row =>
      row.eventType === 'character.created' && isJsonObject(row.data) && row.data.characterId === 'character:player',
  )
  expect(holderIndex).toBeGreaterThanOrEqual(0)
  expect(holderIndex).toBeLessThan(genesisEvents.indexOf(upserts[0]!))
})

it('跨分片解析初始持有、嵌套地点、出口和模板，合并后再次检查模板唯一性', async () => {
  const root = await source()
  const file = join(root, 'worldpack.source.json')
  const original = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(
    file,
    JSON.stringify({
      ...original,
      entityFiles: ['entities.json', 'more.json'],
      locationFiles: ['locations.json', 'hall.json'],
    }),
  )
  await writeFile(
    join(root, 'hall.json'),
    JSON.stringify({ schemaVersion: 'worldpack-locations/v1', locations: [locations[1]] }),
  )
  const rows = entities.map(({ locationId: _locationId, ...row }) => row)
  const first = { locations: [locations[0]], entities: rows.slice(0, 2), entityTemplates: [] }
  await writeFeatures(root, first)
  await writeFile(
    join(root, 'more.json'),
    JSON.stringify({ schemaVersion: 'worldpack-entities/v2', entities: rows.slice(2), templates: [template] }),
  )
  const { manifest } = compiler.adaptToWorldSpec(await compiler.compile(root), options)
  expect(runtimeManifestFromStored(manifest).entities).toEqual(entities)
  await writeFeatures(root, { ...first, entityTemplates: [template] })
  await expect(compiler.compile(root)).rejects.toThrow(/duplicate/)
})

const chain = (edges: number) =>
  Array.from({ length: edges + 1 }, (_, i) => container(String(i), i ? String(i - 1) : undefined))
const children = (count: number) => [
  container('box'),
  ...Array.from({ length: count }, (_, i) => container('item-' + i, 'box')),
]
const templates = (count: number) => Array.from({ length: count }, (_, i) => ({ ...template, templateId: String(i) }))
it('允许四层、64 个直接子项和 128 个模板，直接地点可推导 locationId', async () => {
  const root = await source()
  const rows = [
    ...chain(4),
    ...children(64),
    { entityId: 'ground', kind: 'key', parent: { kind: 'location', id: room } },
  ]
  await writeFeatures(root, { entities: rows, entityTemplates: templates(128) })
  const { manifest } = compiler.adaptToWorldSpec(await compiler.compile(root), options)
  expect(runtimeManifestFromStored(manifest).entities.find(row => row.entityId === 'ground')?.locationId).toBe(room)
})

const exits = (...ids: string[]) => ({ locations: [{ ...locations[0], exits: ids }, locations[1]] })
const invalid: [string, Features, RegExp][] = [
  ['无效出口', exits('missing'), /exit/],
  ['自环出口', exits(room), /exit/],
  ['重复出口', exits(hall, hall), /duplicate/],
  ['无效模板引用', { entityTemplates: [] }, /template/],
  ['重复模板', { entityTemplates: [template, template] }, /duplicate/],
  ['模板超限', { entityTemplates: templates(129) }, /128/],
  ['模板未知字段', { entityTemplates: [{ ...template, extra: 1 }] }, /extra/],
  ['模板几何错误', { entityTemplates: [{ ...template, access: { ...access, transparent: 0 } }] }, /boolean/],
  ['几何错误', { entities: [{ ...container('b'), access: { ...access, open: 1 } }] }, /boolean/],
  ['非容器', { entities: [letter, { entityId: 'b', kind: 'key', locationId: room }] }, /container/],
  ['父实体缺失', { entities: [letter] }, /parent/],
  ['父角色缺失', { entities: [{ ...letter, parent: { kind: 'character', id: 'missing' } }] }, /character|parent/],
  ['地点不一致', { entities: [{ ...letter, parent: { kind: 'location', id: hall } }] }, /location/],
  ['自引用', { entities: [container('b', 'b')] }, /cyclic/],
  ['循环', { entities: [container('a', 'b'), container('b', 'a')] }, /cyclic/],
  ['超出四层', { entities: chain(5) }, /depth/],
  ['子项超限', { entities: children(65) }, /64/],
]
it.each(invalid)('编译与存档读取均拒绝%s', async (_, features, error) => {
  const root = await source()
  const { manifest } = compiler.adaptToWorldSpec(await compiler.compile(root), options)
  await writeFeatures(root, features)
  await expect(compiler.compile(root)).rejects.toThrow(error)
  const stored = { ...manifest, locations, entities, entityTemplates: [template], ...features }
  expect(() => runtimeManifestFromStored(stored as WorldJsonValue)).toThrow(error)
})
