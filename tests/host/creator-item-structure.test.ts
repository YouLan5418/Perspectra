import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { interactionPackageDescription } from '@perspectra/sdk/contracts'
import { createItemCustodyTestPackage } from '../fixtures/item-custody-package.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { compileWorldPackSource } from '../../packages/world-pack/src/tooling.ts'
import { readProject, EditConflict } from '../../apps/host/src/editor/project.ts'
import { saveRecord, worldRecords } from '../../apps/host/src/editor/world-records.ts'

let temp: string
let source: string
const packages = [interactionPackageDescription(createItemCustodyTestPackage())]

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'perspectra-creator-item-structure-'))
  source = join(temp, 'source')
  writeFixture(source, 'rainy-manor')
  const manifestPath = join(source, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.entityFiles = ['entities.json', 'nested-entities.json']
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  const locationsPath = join(source, 'locations.json')
  const locations = JSON.parse(readFileSync(locationsPath, 'utf8'))
  locations.locations.push({ locationId: 'location:library', name: '书房' })
  writeFileSync(locationsPath, JSON.stringify(locations, null, 2) + '\n')

  const entitiesPath = join(source, 'entities.json')
  const entities = JSON.parse(readFileSync(entitiesPath, 'utf8'))
  entities.entities.push({
    entityId: 'entity:bag',
    kind: 'bag',
    name: '旧帆布袋',
    parent: { kind: 'character', id: 'character:player' },
    access: { open: false, transparent: false },
    templateId: 'satchel',
    interactionBindings: [{ bindingId: 'binding:bag-take', definition: { id: 'base:take', version: 1 }, config: {} }],
  })
  writeFileSync(entitiesPath, JSON.stringify(entities, null, 2) + '\n')
  writeFileSync(
    join(source, 'nested-entities.json'),
    JSON.stringify(
      {
        schemaVersion: 'worldpack-entities/v2',
        entities: [
          {
            entityId: 'entity:pocket',
            kind: 'pocket',
            name: '内袋',
            parent: { kind: 'entity', id: 'entity:bag' },
            access: { open: true, transparent: true },
          },
          {
            entityId: 'entity:case',
            kind: 'case',
            parent: { kind: 'entity', id: 'entity:pocket' },
            access: { open: false, transparent: true },
          },
          {
            entityId: 'entity:inner',
            kind: 'inner-case',
            parent: { kind: 'entity', id: 'entity:case' },
            access: { open: true, transparent: false },
          },
          { entityId: 'entity:small-key', kind: 'key', name: '小钥匙', parent: { kind: 'entity', id: 'entity:inner' } },
        ],
        templates: [
          {
            templateId: 'satchel',
            kind: 'bag',
            name: '帆布袋模板',
            access: { open: false, transparent: false },
          },
        ],
      },
      null,
      2,
    ) + '\n',
  )
  writeFileSync(
    join(source, 'interactions.json'),
    JSON.stringify(
      {
        schemaVersion: 'worldpack-interactions/v1',
        packages: [{ id: 'package:interactions-basic', version: 1 }],
        definitions: [{ id: 'base:take', version: 1 }],
        relationBindings: [],
      },
      null,
      2,
    ) + '\n',
  )
})

afterEach(() => rmSync(temp, { recursive: true, force: true }))

const item = (id: string) => worldRecords(source).records.find(record => record.kind === 'item' && record.id === id)!
const readEntityFile = (file: string) => JSON.parse(readFileSync(join(source, file), 'utf8'))

it('keeps the pack readable when an author tries to clear the only source of an inherited location', () => {
  const actor = worldRecords(source).records.find(r => r.kind === 'character' && r.id === 'character:player')!
  const before = readFileSync(join(source, actor.file))
  expect(() =>
    saveRecord(source, { kind: 'character', id: actor.id, base: actor.values, values: { initialLocationId: '' } }),
  ).toThrow(/物品/)
  expect(readFileSync(join(source, actor.file))).toEqual(before)
  expect(item('entity:small-key').values.locationId).toBe(actor.values.initialLocationId)
})

it('reads multi-file parent chains and templates, then compiles inferred locations without writing them back', async () => {
  const records = worldRecords(source)
  const bag = records.records.find(record => record.kind === 'item' && record.id === 'entity:bag')!
  const pocket = records.records.find(record => record.kind === 'item' && record.id === 'entity:pocket')!
  const key = records.records.find(record => record.kind === 'item' && record.id === 'entity:small-key')!
  expect(bag.values).toMatchObject({
    locationId: 'location:living-room',
    holderId: 'character:player',
    containerId: '',
    access: 'closed-opaque',
    templateId: 'satchel',
  })
  expect(pocket.values).toMatchObject({ locationId: 'location:living-room', containerId: 'entity:bag' })
  expect(key.values).toMatchObject({ locationId: 'location:living-room', containerId: 'entity:inner' })
  expect(records.templates).toEqual([
    {
      templateId: 'satchel',
      kind: 'bag',
      name: '帆布袋模板',
      access: { open: false, transparent: false },
      file: 'nested-entities.json',
    },
  ])
  expect(readProject(source).items).toContainEqual({ id: 'entity:small-key', name: '小钥匙' })
  const compiled = await compileWorldPackSource(source, packages)
  expect(compiled.content.entities.find(entity => entity.entityId === 'entity:small-key')?.locationId).toBe(
    'location:living-room',
  )
  expect(
    readEntityFile('nested-entities.json').entities.every(
      (entity: Record<string, unknown>) => !('locationId' in entity),
    ),
  ).toBe(true)
})

it('supports partial rename and undo while preserving templates, bindings, parent, and container access', async () => {
  const bag = item('entity:bag')
  const saved = saveRecord(source, {
    kind: 'item',
    id: bag.id,
    base: bag.values,
    values: { name: '新帆布袋' },
    withUndo: true,
  })
  expect(saved.saved.values).toMatchObject({ name: '新帆布袋', locationId: 'location:living-room' })
  expect(
    readEntityFile('entities.json').entities.find((row: Record<string, unknown>) => row.entityId === bag.id),
  ).toMatchObject({
    parent: { kind: 'character', id: 'character:player' },
    access: { open: false, transparent: false },
    templateId: 'satchel',
    interactionBindings: [{ bindingId: 'binding:bag-take', definition: { id: 'base:take', version: 1 }, config: {} }],
  })
  expect(saved.undo).toBeDefined()
  expect(saveRecord(source, saved.undo!).saved.values.name).toBe('旧帆布袋')
  expect((await compileWorldPackSource(source, packages)).content.entities).toHaveLength(
    worldRecords(source).records.filter(record => record.kind === 'item').length,
  )
})

it('moves nested items only when their parent and effective location agree, then writes a location on detach', async () => {
  const key = item('entity:small-key')
  expect(() =>
    saveRecord(source, {
      kind: 'item',
      id: key.id,
      base: key.values,
      values: { locationId: 'location:back-room' },
    }),
  ).toThrow('物品地点必须与所选保管人或容器所在地点一致')

  const detached = saveRecord(source, {
    kind: 'item',
    id: key.id,
    base: key.values,
    values: { holderId: '', containerId: '', locationId: 'location:living-room' },
    withUndo: true,
  })
  expect(detached.saved.values).toMatchObject({ locationId: 'location:living-room', holderId: '', containerId: '' })
  expect(
    readEntityFile('nested-entities.json').entities.find((row: Record<string, unknown>) => row.entityId === key.id),
  ).toMatchObject({ locationId: 'location:living-room' })
  expect(
    readEntityFile('nested-entities.json').entities.find((row: Record<string, unknown>) => row.entityId === key.id),
  ).not.toHaveProperty('parent')
  const moved = saveRecord(source, {
    kind: 'item',
    id: key.id,
    base: detached.saved.values,
    values: { locationId: 'location:library' },
    withUndo: true,
  })
  expect(moved.saved.values).toMatchObject({ locationId: 'location:library', holderId: '', containerId: '' })
  expect(
    readEntityFile('nested-entities.json').entities.find((row: Record<string, unknown>) => row.entityId === key.id),
  ).toMatchObject({
    locationId: 'location:library',
  })
  expect(
    readEntityFile('nested-entities.json').entities.find((row: Record<string, unknown>) => row.entityId === key.id),
  ).not.toHaveProperty('parent')
  expect(
    (await compileWorldPackSource(source, packages)).content.entities.find(entity => entity.entityId === key.id)
      ?.locationId,
  ).toBe('location:library')
  saveRecord(source, moved.undo!)
  saveRecord(source, detached.undo!)
  expect(item(key.id).values.containerId).toBe('entity:inner')
})

it('creates an item in a new entity file with source parent fields only', async () => {
  const manifestPath = join(source, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.entityFiles = []
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  const created = saveRecord(source, {
    kind: 'item',
    base: null,
    values: {
      name: '银钥匙',
      kind: 'key',
      locationId: 'location:living-room',
      holderId: 'character:player',
      containerId: '',
      access: '',
      templateId: '',
    },
  }).saved
  expect(created.values).toMatchObject({
    holderId: 'character:player',
    containerId: '',
    locationId: 'location:living-room',
  })
  const stored = readEntityFile(created.file).entities.find(
    (row: Record<string, unknown>) => row.entityId === created.id,
  )
  expect(stored).toMatchObject({ parent: { kind: 'character', id: 'character:player' } })
  expect(stored).not.toHaveProperty('holderId')
  expect(stored).not.toHaveProperty('containerId')
  expect(
    (await compileWorldPackSource(source, packages)).content.entities.find(entity => entity.entityId === created.id),
  ).toBeDefined()
})

it('rejects invalid access, unknown templates, non-containers, deep containers, and unsafe removal without writing', () => {
  const key = item('entity:small-key')
  const before = readFileSync(join(source, key.file))
  expect(() =>
    saveRecord(source, { kind: 'item', id: key.id, base: key.values, values: { access: 'open-clear' } }),
  ).toThrow('容器状态无效')
  expect(() =>
    saveRecord(source, { kind: 'item', id: key.id, base: key.values, values: { templateId: 'unknown' } }),
  ).toThrow('未知模板')
  expect(() =>
    saveRecord(source, { kind: 'item', id: key.id, base: key.values, values: { containerId: 'entity:brass-key' } }),
  ).toThrow('不适用的引用')
  const inner = item('entity:inner')
  expect(() => saveRecord(source, { kind: 'item', id: inner.id, base: inner.values, values: { access: '' } })).toThrow(
    '不是容器',
  )
  expect(() =>
    saveRecord(source, {
      kind: 'item',
      base: null,
      values: {
        name: '超深容器',
        kind: 'deep-box',
        locationId: 'location:living-room',
        holderId: '',
        containerId: 'entity:inner',
        access: 'closed-opaque',
        templateId: '',
      },
    }),
  ).toThrow('嵌套超过四层')
  expect(readFileSync(join(source, key.file))).toEqual(before)
})

it('reports a three-field placement conflict and blocks old-client movement of a nested item', () => {
  const key = item('entity:small-key')
  const base = key.values
  saveRecord(source, {
    kind: 'item',
    id: key.id,
    base,
    values: { locationId: 'location:living-room', holderId: 'character:player', containerId: '' },
  })
  let conflict: unknown
  try {
    saveRecord(source, {
      kind: 'item',
      id: key.id,
      base,
      values: { locationId: 'location:living-room', holderId: '', containerId: 'entity:case' },
    })
  } catch (error) {
    conflict = error
  }
  expect(conflict).toBeInstanceOf(EditConflict)
  expect((conflict as EditConflict).field).toBe(key.id + '/placement')
  expect((conflict as EditConflict).details().current).toEqual({
    locationId: 'location:living-room',
    holderId: 'character:player',
    containerId: '',
  })
  expect(() =>
    saveRecord(source, {
      kind: 'item',
      id: key.id,
      base: { locationId: 'location:living-room' },
      values: { locationId: 'location:library' },
    }),
  ).toThrow(EditConflict)
})
