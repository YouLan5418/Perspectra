import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { brandId, interactionPackageDescription } from '@perspectra/sdk/contracts'
import { runtimeManifestFromStored } from '@perspectra/core/kernel'
import { createItemCustodyTestPackage } from '../../../tests/fixtures/item-custody-package.ts'
import { writeFixture } from '../../../tests/fixtures/world-source.ts'
import { WorldPackCompilerV5, verifyCompiledWorldPackV5 } from './compiler.ts'
import { WORLD_PACK_LIMITS_PROFILE_V2 } from './contracts.ts'
import { parseCompiledWorldPackV5 } from './schema.ts'
import { adaptCompiledWorldPack, compileWorldPackSource } from './tooling.ts'

const compiler = new WorldPackCompilerV5()
const runtime = {
  address: {
    tenantId: brandId('tenant:m2', 'TenantId'),
    worldId: brandId('world:m2', 'WorldId'),
    branchId: brandId('branch:main', 'BranchId'),
  },
  principalId: 'player',
  sessionId: brandId('session:player', 'SessionId'),
}
const packages = [interactionPackageDescription(createItemCustodyTestPackage())]
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function directory() {
  const root = mkdtempSync(join(tmpdir(), 'pack-layer-'))
  roots.push(root)
  return root
}
const source = 'worldpack.source.json'
function write(root: string, file: string, data: unknown) {
  writeFileSync(join(root, file), typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data))
}
function fixture() {
  const root = directory()
  writeFixture(root, 'rainy-manor')
  return root
}
function layer(id: string, fields: object = {}, files: Record<string, unknown> = {}) {
  const root = directory()
  write(root, source, { schemaVersion: 'worldpack-layer/v1', packId: id, packVersion: '1.0.0', ...fields })
  for (const [file, data] of Object.entries(files)) write(root, file, data)
  return root
}
const room = 'location:living-room'
const hall = 'location:hall'
const attic = 'location:attic'
const living = { locationId: room, name: '客厅', exits: [hall] }
const access = { open: true, transparent: false }
const box = (entityId: string, parent: string) => ({
  entityId,
  kind: 'box',
  parent: { kind: 'entity', id: parent },
  access,
})
const cabinet = { entityId: 'z-cabinet', kind: 'box', locationId: room, access }
const template = { templateId: 'gift', kind: 'box', access }
const entityFile = (entities: unknown[], templates?: unknown[]) => ({
  schemaVersion: 'worldpack-entities/v2',
  entities,
  templates,
})
const locationFile = (...locations: unknown[]) => ({ schemaVersion: 'worldpack-locations/v1', locations })
const definition = { id: 'base:take', version: 1 }
const binding = { bindingId: 'take-gift', definition, config: {} }
const interactions = (version = 1) => ({
  schemaVersion: 'worldpack-interactions/v1',
  packages: [{ id: 'package:interactions-basic', version }],
  definitions: [definition],
})
function base() {
  const root = fixture()
  write(root, 'locations.json', locationFile(living, { locationId: hall, name: '门厅' }))
  write(root, 'entities.json', entityFile([cabinet], [{ templateId: 'base', kind: 'box' }]))
  return root
}
function entities(rows: unknown[], templates?: unknown[], id = 'items') {
  return layer(id, { entityFiles: ['entities.json'] }, { 'entities.json': entityFile(rows, templates) })
}
function extension() {
  return layer(
    'gifts',
    {
      locationFiles: ['locations.json'],
      entityFiles: ['entities.json'],
      documentFiles: ['documents.json'],
      interactionFile: 'interactions.json',
      markdownFiles: ['note.md'],
      assetFiles: ['gift.bin'],
      operationGrants: { characters: { 'character:player': { allow: ['open'] } } },
    },
    {
      'locations.json': locationFile({ ...living, exits: [hall, attic] }, { locationId: attic, name: '阁楼' }),
      'entities.json': entityFile(
        [{ ...box('b-box', cabinet.entityId), templateId: 'gift', interactionBindings: [binding] }],
        [template],
      ),
      'documents.json': {
        schemaVersion: 'worldpack-documents/v2',
        documents: [{ documentId: 'note', contentRef: 'note.md', usage: 'world_context', audience: 'public' }],
      },
      'interactions.json': interactions(),
      'note.md': '一张纸条。\r\n',
      'gift.bin': Buffer.from([4, 5]),
    },
  )
}
function fullLayer() {
  const root = fixture()
  const original = JSON.parse(readFileSync(join(root, source), 'utf8'))
  write(root, source, { ...original, packId: 'annex', memoryFiles: [], cognitionFiles: [], assetFiles: [] })
  write(root, 'characters.json', {
    schemaVersion: 'worldpack-characters/v3',
    characters: [
      { characterId: 'visitor', displayName: '访客', controllerClass: 'scripted', initialLocationId: 'annex' },
    ],
  })
  write(root, 'locations.json', locationFile({ locationId: 'annex', name: '别馆' }))
  write(root, 'scenes.json', {
    schemaVersion: 'worldpack-scenes/v2',
    scenes: [{ sceneId: 'visit', lifecycle: 'active', participantIds: ['visitor'], locationId: 'annex' }],
  })
  write(root, 'entities.json', entityFile([box('a-letter', 'b-box')]))
  write(root, 'interactions.json', interactions())
  write(root, 'reaction.json', { schemaVersion: 'worldpack-reaction/v1', mode: 'disabled' })
  return root
}

it('省略 layers 和空数组保留旧包、清单与创世计划的完整字节', async () => {
  const root = fixture()
  const original = await compiler.compile(root)
  const spec = adaptCompiledWorldPack(original, runtime)
  expect(original.packHash).toBe('sha256:4051345ab9179b464a3aa464c349d58c3984de10c03dbd719b41d7db22359548')
  expect(spec.manifestHash).toBe('sha256:5579f58edfd17dd8aa9ff3ab7aad4f46210870adb996cdb8df6ae7e746c5ded5')
  expect(spec.genesisHash).toBe('sha256:2ed690dab596cea4a10efb244a4b1d388bd83013adc8534f7295348f3609a68f')
  for (const pack of [
    await compileWorldPackSource(root),
    await compileWorldPackSource(root, [], { layers: [] }),
    await compiler.compileComposite(root, []),
  ]) {
    const adapted = adaptCompiledWorldPack(pack, runtime)
    expect(pack).not.toHaveProperty('composedLayers')
    expect(adapted.manifest.contentPack).not.toHaveProperty('composedLayers')
    expect(JSON.stringify([pack, adapted])).toBe(JSON.stringify([original, spec]))
  }
})

it('精简层与完整 V5 层只生成一个可验证、可重读的不可变修订，支持跨层前向引用', async () => {
  const root = base(),
    first = extension(),
    second = fullLayer()
  const single = await compileWorldPackSource(root, packages, { layers: [first] })
  expect(single.composedLayers).toHaveLength(1)
  expect(single.content.entities[0]).toMatchObject({ entityId: 'b-box', locationId: room, templateId: 'gift' })
  expect(single.content.locations.find(row => row.locationId === room)?.exits).toEqual([attic, hall])
  expect(single.content.markdown[0]?.text).toBe('一张纸条。\n')
  expect(single.content.documents[0]?.documentId).toBe('note')
  const pack = await compileWorldPackSource(root, packages, { layers: [first, second] })
  expect(verifyCompiledWorldPackV5(JSON.parse(JSON.stringify(pack)))).toEqual(pack)
  const spec = adaptCompiledWorldPack(pack, runtime)
  expect(Object.isFrozen(pack.content.entities[0])).toBe(true)
  expect(Object.isFrozen(spec.manifest.contentPack.composedLayers?.[0])).toBe(true)
  expect(spec.manifest.contentPack.composedLayers).toEqual(pack.composedLayers)
  expect(runtimeManifestFromStored(spec.manifest)).toEqual(spec.manifest)
  expect(spec.manifest.entityTemplates).toContainEqual(template)
  expect(spec.manifest.entities[0]).toMatchObject({ entityId: 'a-letter', locationId: room })
  expect(spec.genesisEvents.filter(row => row.eventType === 'entity.upsert').map(row => row.data)).toEqual(
    [...pack.content.entities].reverse(),
  )
  expect(pack.reaction.mode).toBe('responsive')
  expect(pack.content.playerSlots).toHaveLength(1)
  expect(pack.interactions.packages).toHaveLength(1)
  expect(pack.interactions.bindings).toMatchObject([{ bindingId: 'take-gift', targetRef: { id: 'b-box' } }])
  const again = await compiler.compileComposite(root, [first, second], {
    limitsProfile: WORLD_PACK_LIMITS_PROFILE_V2,
    interactionPackages: packages,
  })
  expect(JSON.stringify([again, adaptCompiledWorldPack(again, runtime)])).toBe(JSON.stringify([pack, spec]))
  const reversed = await compileWorldPackSource(root, packages, { layers: [second, first] })
  expect(reversed.composedLayers).toEqual([...pack.composedLayers!].reverse())
  expect(reversed.packHash).not.toBe(pack.packHash)
  expect(reversed.content).toEqual(pack.content)
})

it('层指纹不依赖目录，覆盖清单、JSON 空白、原始换行和资产字节', async () => {
  const root = base(),
    first = extension()
  const compile = (dir: string) => compileWorldPackSource(root, packages, { layers: [dir] })
  let previous = await compile(first)
  expect(await compile(extension())).toEqual(previous)
  for (const file of [source, 'entities.json', 'note.md', 'gift.bin']) {
    if (file === 'note.md') write(first, file, '一张纸条。\n')
    else appendFileSync(join(first, file), ' ')
    const next = await compile(first)
    expect(next.composedLayers?.[0]?.packHash).not.toBe(previous.composedLayers?.[0]?.packHash)
    expect(next.packHash).not.toBe(previous.packHash)
    previous = next
  }
})

it('合并同一主体的独立操作、服务、插件及兼容的版本要求', async () => {
  const a = layer('a', {
    plugins: { demo: { version: '1.4.0' } },
    services: { scheduler: 's' },
    requiresPlugins: [{ id: 'demo', version: '^1.2.0', optional: true }],
    operationGrants: {
      characters: { 'character:player': { allow: ['look'] } },
      groups: { party: { members: ['character:aru'], deny: ['exit'] } },
    },
  })
  const b = layer(
    'b',
    {
      schemaVersion: 'worldpack-source/v5',
      plugins: { demo: { version: '1.4.0' }, more: {} },
      services: { scheduler: 's', llm: 'm' },
      requiresPlugins: [{ id: 'demo', version: '>=1.3.0' }],
      assetFiles: ['game.js'],
      scripts: { gameplay: { entry: 'game.js' } },
      operationGrants: {
        characters: { 'character:player': { allow: ['enter', 'look'] } },
        groups: { party: { members: ['character:aru'], allow: ['look'] } },
      },
    },
    { 'game.js': '// source only' },
  )
  const pack = await compiler.compileComposite(base(), [a, b])
  expect(pack.plugins).toMatchObject({ demo: { version: '1.4.0' }, more: {} })
  expect(pack.services).toEqual({ scheduler: 's', llm: 'm' })
  expect(pack.requiresPlugins).toEqual([{ id: 'demo', version: '^1.3.0' }])
  expect(pack.operationGrants?.characters?.['character:player']).toEqual({ allow: ['enter', 'look'] })
  expect(pack.operationGrants?.groups?.party).toEqual({ members: ['character:aru'], deny: ['exit'], allow: ['look'] })
  expect(pack.scripts?.gameplay.entry).toBe('game.js')
})

const fileLayer = (field: string, data: unknown, id = 'layer') =>
  layer(id, { [field]: ['data.json'] }, { 'data.json': data })
const script = (id: string) =>
  layer(id, { assetFiles: [id], scripts: { gameplay: { entry: id } } }, { [id]: '// locked' })
const select = (id: string, version: number) =>
  layer(id, { interactionFile: 'i.json' }, { 'i.json': interactions(version) })
const grant = (key: string) => ({ operationGrants: { characters: { 'character:player': { [key]: ['enter'] } } } })
const assertion = {
  schemaVersion: 'worldpack-assertions/v1',
  assertions: [{ assertionId: 'x', assertionType: 'test', parameters: {} }],
}
const doc = {
  schemaVersion: 'worldpack-documents/v2',
  documents: [{ documentId: 'x', contentRef: 'x.md', audience: 'public', usage: 'world_context' }],
}
const conflicts: [string, () => string[]][] = [
  ['packId', () => [layer('pack:rainy-manor')]],
  ['packId', () => [layer('same'), layer('same')]],
  ['locations', () => [fileLayer('locationFiles', locationFile({ ...living, name: '新客厅', exits: [hall, attic] }))]],
  ['locations', () => [fileLayer('locationFiles', locationFile({ ...living, exits: [attic] }))]],
  ['locations', () => [fileLayer('locationFiles', locationFile({ ...living, exits: [] }))]],
  ['entities', () => [entities([cabinet])]],
  ['entityTemplates', () => [entities([], [{ ...template, templateId: 'base' }])]],
  [
    'characters',
    () => [
      fileLayer('characterFiles', {
        schemaVersion: 'worldpack-characters/v3',
        characters: [{ characterId: 'character:player', displayName: '玩家', controllerClass: 'manual' }],
      }),
    ],
  ],
  [
    'scenes',
    () => [
      fileLayer('sceneFiles', {
        schemaVersion: 'worldpack-scenes/v2',
        scenes: [{ sceneId: 'scene:living-room', lifecycle: 'created', participantIds: [] }],
      }),
    ],
  ],
  [
    'cognition',
    () => [
      fileLayer('cognitionFiles', {
        schemaVersion: 'worldpack-cognition/v2',
        characters: [{ characterId: 'character:aru', initialAttention: ['来客'] }],
      }),
    ],
  ],
  [
    'memory',
    () => [
      fileLayer('memoryFiles', {
        schemaVersion: 'worldpack-memory/v2',
        characters: [{ characterId: 'character:aru', profile: 'deep' }],
      }),
    ],
  ],
  ['documents', () => [fileLayer('documentFiles', doc, 'a'), fileLayer('documentFiles', doc, 'b')]],
  [
    'acceptanceAssertions',
    () => [fileLayer('assertionFiles', assertion, 'a'), fileLayer('assertionFiles', assertion, 'b')],
  ],
  ['markdown/assets', () => [extension(), layer('b', { assetFiles: ['Gift.bin'] }, { 'Gift.bin': 'data' })]],
  ['markdown/assets', () => [extension(), layer('b', { markdownFiles: ['note.md'] }, { 'note.md': 'text' })]],
  ['scripts.gameplay', () => [script('a'), script('b')]],
  ['plugins', () => [layer('a', { plugins: { 'official-dice': { version: '1.0.0' } } })]],
  ['services', () => [layer('a', { services: { memory: 'm' } }), layer('b', { services: { memory: 'n' } })]],
  [
    'requiresPlugins',
    () => [
      layer('a', { requiresPlugins: [{ id: 'dice', version: '^0.1.0' }] }),
      layer('b', { requiresPlugins: [{ id: 'dice', version: '0.2.1' }] }),
    ],
  ],
  ['operationGrants', () => [layer('a', grant('allow')), layer('b', grant('deny'))]],
  [
    'operationGrants',
    () =>
      ['allow', 'deny'].map(key =>
        layer(key, {
          operationGrants: { groups: { party: { members: ['character:aru'], [key]: ['enter'] } } },
        }),
      ),
  ],
  ['interactions/packages', () => [select('a', 1), select('b', 2)]],
  ['bindings', () => [extension(), entities([{ ...box('other', cabinet.entityId), interactionBindings: [binding] }])]],
]
it.each(conflicts)('拒绝跨层冲突 %s', async (field, make) => {
  await expect(compiler.compileComposite(base(), make())).rejects.toMatchObject({
    name: 'WorldPackContractError',
    diagnostics: [{ code: 'PACK_SOURCE_INVALID', message: expect.stringContaining(field) }],
  })
})

const invalid: [string, () => string[], RegExp][] = [
  [
    '地点描述',
    () => [fileLayer('locationFiles', locationFile({ ...living, description: '替换', exits: [attic, hall] }))],
    /description.*location:living-room/,
  ],
  ['目录逃逸', () => [layer('escape', { assetFiles: ['../world.json'] })], /unsafe/],
  ['非增量字段', () => [layer('world', { worldFile: 'world.json' })], /reserved/],
  ['未知字段', () => [layer('bad', { unknown: true })], /unknown/],
  ['过多层', () => Array<string>(33).fill('missing'), /32/],
  ['出口', () => [fileLayer('locationFiles', locationFile({ ...living, exits: [hall, 'missing'] }))], /exit/],
  ['模板', () => [entities([{ ...box('item', cabinet.entityId), templateId: 'missing' }])], /template/],
  ['父实体', () => [entities([{ ...box('item', 'missing'), locationId: room }])], /parent/],
  [
    '循环',
    () => [entities([{ ...box('a', 'b'), locationId: room }]), entities([box('b', 'a')], [], 'second')],
    /cyclic/,
  ],
  [
    '深度',
    () => [
      entities([box('a', cabinet.entityId), box('b', 'a')]),
      entities([box('c', 'b'), box('d', 'c'), box('e', 'd')], [], 'second'),
    ],
    /depth/,
  ],
  ['直接子项', () => [entities(Array.from({ length: 65 }, (_, i) => box('child' + i, cabinet.entityId)))], /64/],
  ['授权主体', () => [layer('grant', { operationGrants: { characters: { ghost: { allow: ['look'] } } } })], /ghost/],
  [
    '空认知条目的角色',
    () => [
      fileLayer('cognitionFiles', { schemaVersion: 'worldpack-cognition/v2', characters: [{ characterId: 'ghost' }] }),
    ],
    /ghost/,
  ],
  ['单个文件', () => [layer('large', { markdownFiles: ['text'] }, { text: 'a'.repeat(256 * 1024 + 1) })], /file limit/],
  [
    '跨层总预算',
    () => ['a', 'b'].map(id => layer(id, { assetFiles: [id] }, { [id]: Buffer.alloc(8 * 1024 * 1024) })),
    /declared bytes/,
  ],
]
it.each(invalid)('拒绝无效的%s', async (_, make, pattern) => {
  await expect(compiler.compileComposite(base(), make())).rejects.toThrow(pattern)
})

it('扩展层可引用基础包角色，空认知不覆盖已有种子', async () => {
  const root = base()
  const original = await compiler.compile(root)
  const actor = 'character:aru'
  const pack = await compiler.compileComposite(root, [
    entities([{ ...box('held', actor), parent: { kind: 'character', id: actor } }]),
    fileLayer('cognitionFiles', { schemaVersion: 'worldpack-cognition/v2', characters: [{ characterId: actor }] }),
  ])
  expect(pack.content.cognition).toEqual(original.content.cognition)
  expect(pack.content.entities.find(row => row.entityId === 'held')?.locationId).toBe(room)
  expect(runtimeManifestFromStored(adaptCompiledWorldPack(pack, runtime).manifest).entities).toEqual(
    pack.content.entities,
  )
})

it('重读编译包拒绝空、超限、重复、错误格式和篡改的层指纹', async () => {
  const pack = await compiler.compileComposite(base(), [layer('a')])
  const first = pack.composedLayers![0]!
  for (const composedLayers of [
    [],
    Array(33).fill(first),
    [first, first],
    [{ ...first, packId: pack.packId }],
    [{ ...first, packHash: 'sha256:1' }],
    [{ ...first, packVersion: 'latest' }],
    [{ ...first, packId: '' }],
    [{ ...first, extra: true }],
    [{ packId: 'a' }],
  ]) {
    expect(() => parseCompiledWorldPackV5({ ...pack, composedLayers })).toThrow(/composedLayers/)
  }
  expect(() => verifyCompiledWorldPackV5({ ...pack, composedLayers: [{ ...first, packVersion: '1.0.1' }] })).toThrow(
    /packHash/,
  )
})
