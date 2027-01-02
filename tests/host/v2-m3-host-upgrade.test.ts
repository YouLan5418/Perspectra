import { randomUUID } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { readStoredBranchIdentity, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { brandId } from '@perspectra/sdk/contracts'
import { frontendActionRequest } from '@perspectra/frontend'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { committedStatusTruth, statusData } from '../../apps/host/src/gameplay/status-state.ts'
import { FrontendActions, projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { inspectPackUpgrade, upgradeWorldSave } from '../../apps/host/src/runtime/pack-upgrade.ts'
import { RevisionStore } from '../../apps/host/src/runtime/revision-store.ts'
import { WorldHostRuntime, type WorldHostOptions } from '../../apps/host/src/runtime/world-runtime.ts'
import { preflightSave } from '../../apps/host/src/save-preflight.ts'
import { readTailSelection } from '../../apps/host/src/tail-storage.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { fakeModels } from '../support/fake-provider.ts'

const cabinet = {
  entityId: 'cabinet',
  kind: '柜子',
  locationId: 'location:start',
  access: { open: true, transparent: false },
}
const template = { templateId: 'wood-box', kind: '透明木盒', access: { open: false, transparent: true } }
const box = { ...template, entityId: 'box', parent: { kind: 'entity', id: 'cabinet' } }
const entities = (rows: unknown[], templates?: unknown[]) => ({
  schemaVersion: 'worldpack-entities/v2',
  entities: rows,
  templates,
})
const gameplay = 'scripts/gameplay.cjs'
const status = 'scripts/status.js'
const source = 'worldpack.source.json'
const worldId = brandId('world:perspectra:' + randomUUID(), 'WorldId')
function script(extra = false) {
  return `
const schema = { type:'object',properties:{},required:[],additionalProperties:false }
const operation = (id,label,targetId) => ({
  id,argumentSchema:schema,resultSchema:schema,
  offer:()=>[{id,label,targetId,parameters:{}}],
  resolve:()=>({status:'accepted',outcome:{},effects:[
    {kind:'status',changes:[{key:'door-checked',holderId:null,value:true}],reveals:[],description:'检查了柜门。'},
    {kind:'component',changes:[{key:'seal',target:{kind:'entity',id:'cabinet'},value:'intact'}]},
  ]}),
  ui:{label,group:'调查',targetKind:'entity'},
})
module.exports = {
  id:'cabinet-test',version:'1',dataVersion:1,requiredServices:['status'],configSchema:schema,
  states:[
    {key:'door-checked',label:'已检查',type:'boolean',owner:'public',alwaysKnown:true},
    {key:'energy',label:'体力',type:'number',owner:'character'},
    ${extra ? "{key:'box-count',label:'箱子数量',type:'number',owner:'public'}," : ''}
  ],
  initializeState:({characterIds})=>({
    public:{'door-checked':false,${extra ? "'box-count':1" : ''}},
    characters:Object.fromEntries(characterIds.map(id=>[id,{energy:${extra ? 5 : 3}}])),
  }),
  components:[{key:'seal',label:'封条',type:'string',scope:'entity'}],
  operations:[operation('test:door','检查柜门','cabinet'),${extra ? "operation('test:box','看看木盒','box')" : ''}]
}`
}
function legacy(extra = false) {
  return `const statusScript = {
    definition:{statuses:[
      {key:'visits',label:'拜访',type:'number',owner:'character'},
      ${extra ? "{key:'season',label:'季节',type:'string',owner:'public'}" : ''}
    ],operations:[]},
    initialize:ids=>({public:{${extra ? "season:'春'" : ''}},characters:Object.fromEntries(ids.map(id=>[id,{visits:0}]))}),
  }`
}
function upgradeComposition() {
  return assembleRoleplay({
    llm: { id: 'upgrade-test', version: '1.0.0', open: async () => ({ send: async () => ({ decision: 'abstain' }) }) },
  })
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'host-upgrade-'))
  const packPath = join(root, 'pack'),
    dataDirectory = join(root, 'save'),
    revisionStoreDirectory = join(root, 'revisions')
  const runtimes: WorldHostRuntime[] = []
  onTestFinished(async () => {
    for (const runtime of runtimes) await runtime.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  writeFixture(packPath, 'porch-note')
  const write = (file: string, value: unknown) =>
    writeFileSync(join(packPath, file), typeof value === 'string' ? value : JSON.stringify(value))
  const text = (file: string) => readFileSync(join(packPath, file), 'utf8')
  const json = (file: string) => JSON.parse(text(file))
  write(source, {
    ...json(source),
    plugins: { 'pack-scripts': {} },
    assetFiles: [gameplay, status],
    scripts: { gameplay: { entry: gameplay } },
  })
  write('world.json', {
    ...json('world.json'),
    initialFacts: [
      { factId: 'secret', proposition: { text: '钥匙在门口。' }, initialAudience: ['character:companion'] },
    ],
  })
  write('entities.json', entities([cabinet]))
  write('scenes.json', { ...json('scenes.json'), scenes: json('scenes.json').scenes.slice(0, 1) })
  write(gameplay, script())
  write(status, legacy())
  const composition = upgradeComposition()
  const options = { packPath, dataDirectory, composition }
  const open = async (overrides: Partial<WorldHostOptions> = {}) => {
    const runtime = await WorldHostRuntime.create({
      ...options,
      models: fakeModels('http://127.0.0.1:1/v1/chat/completions'),
      ...overrides,
    })
    runtimes.push(runtime)
    return runtime
  }
  const database = join(dataDirectory, 'world.sqlite')
  const identity = () => readStoredBranchIdentity(database)
  function history() {
    const { address } = identity()
    const store = new WorldStore(database)
    try {
      const integrity = store.verifyBranchIntegrity(address)
      return {
        integrity,
        events: store.readEvents(address),
        revisions: store.manifestRevisions(address),
        manifest: store.readManifest(address)!.manifest,
      }
    } finally {
      store.close()
    }
  }
  const bytes = () =>
    ['world.sqlite', 'plugin-set.json', 'current-world.json'].map(name => readFileSync(join(dataDirectory, name)))
  return {
    root,
    packPath,
    dataDirectory,
    options,
    revisionStoreDirectory,
    open,
    write,
    text,
    json,
    history,
    identity,
    bytes,
  }
}
async function checkDoor(runtime: WorldHostRuntime) {
  const action = projectPlayerView(await runtime.state()).actions.find(row => row.label === '检查柜门')!
  const view = await new FrontendActions(runtime).perform(
    frontendActionRequest({
      requestId: randomUUID(),
      actionId: randomUUID(),
      operation: 'perform',
      payload: { optionId: action.id },
    }),
  )
  expect(view.status).toBe('ready')
}

it('keeps the permanent address and conversation through a cosmetic upgrade and saves the active node', async () => {
  const f = fixture()
  const first = await f.open({ worldId })
  await first.submit('我们一起去看看那只柜子。')
  const transcript = (await first.state()).transcript
  expect(JSON.stringify(transcript)).toContain('看看那只柜子')
  await first.close()
  const old = f.identity()
  expect(old.address.worldId).toBe(worldId)
  f.write('world.json', { ...f.json('world.json'), title: '门廊新记' })
  await expect(preflightSave(f.packPath, f.dataDirectory)).rejects.toThrow('世界包与存档中的世界不一致')
  expect((await inspectPackUpgrade(f.options)).plan.kind).toBe('cosmetic')
  const next = await f.open({ allowPackUpgrade: true, worldId: brandId('world:ignored', 'WorldId') })
  expect(next.address).toEqual(old.address)
  expect((await next.state()).transcript).toEqual(transcript)
  const active = f.identity()
  expect(active.activePackHash).not.toBe(old.activePackHash)
  expect(await next.saveNode('新修订')).toMatchObject({
    worldId,
    packHash: active.activePackHash,
    manifestHash: active.activeManifestHash,
  })
})

it('atomically fills only missing native and legacy state slots and reopens the active revision', async () => {
  const f = fixture()
  const revisionStoreDirectory = f.revisionStoreDirectory
  const first = await f.open({ revisionStoreDirectory })
  await checkDoor(first)
  await first.close()
  const old = f.identity()
  expect(committedStatusTruth(f.history().events).public['door-checked']).toBe(true)
  f.write('entities.json', entities([cabinet, box], [template]))
  f.write(gameplay, script(true))
  f.write(status, legacy(true))
  const characters = f.json('characters.json')
  characters.characters.push({ ...characters.characters[1], characterId: 'visitor', displayName: '访客' })
  f.write('characters.json', characters)
  const before = f.bytes()
  const preview = await preflightSave(f.packPath, f.dataDirectory, { allowUpgrade: true })
  expect(preview.upgrade).toMatchObject({ kind: 'additive', fromPackHash: old.activePackHash, compatible: true })
  expect(f.bytes()).toEqual(before)
  const next = await f.open({ allowPackUpgrade: true, revisionStoreDirectory })
  expect(next.address).toEqual(old.address)
  const view = projectPlayerView(await next.state())
  expect(view.items?.map(row => row.id)).toContain('box')
  expect(view.actions.map(row => row.label)).toContain('看看木盒')
  await next.close()
  const active = f.identity()
  const { events, revisions, integrity, manifest } = f.history()
  expect(integrity.headSeq).toBe(active.headSeq)
  expect(revisions).toHaveLength(2)
  expect(manifest).toMatchObject({ entityTemplates: [template] })
  const changes = events.slice(old.headSeq)
  expect(changes[0]).toMatchObject({ eventType: 'pack.upgraded', eventVersion: 1, data: { upgradeKind: 'additive' } })
  const initial = changes.filter(row => row.eventType === 'status.updated')
  expect(initial.flatMap(row => statusData(row).reveals).every(row => row.holderId === 'visitor')).toBe(true)
  expect(initial.every(row => row.transactionId === changes[0]!.transactionId)).toBe(true)
  const slots = initial.flatMap(row => statusData(row).changes)
  expect(slots).toHaveLength(4)
  expect(slots).toEqual(
    expect.arrayContaining([
      { holderId: null, key: 'box-count', value: 1 },
      { holderId: 'visitor', key: 'energy', value: 5 },
      { holderId: null, key: 'season', value: '春' },
      { holderId: 'visitor', key: 'visits', value: 0 },
    ]),
  )
  expect(committedStatusTruth(events)).toMatchObject({
    public: { 'door-checked': true },
    characters: { 'character:player': { energy: 3 } },
  })
  const store = new RevisionStore(revisionStoreDirectory)
  for (const revision of [old, active])
    expect(store.readMetadata(revision.activePackHash)?.manifestHash).toBe(revision.activeManifestHash)
  expect(await preflightSave(f.packPath, f.dataDirectory)).toMatchObject({
    kind: 'resume',
    activePackHash: active.activePackHash,
    revisionCount: 2,
  })
  await (await f.open()).close()
  expect(f.identity()).toEqual(active)
  const unchanged = f.bytes()
  await expect(upgradeWorldSave(f.options)).rejects.toThrow('无需升级')
  expect(f.bytes()).toEqual(unchanged)
  f.write('world.json', { ...f.json('world.json'), title: '第三版' })
  const upgrade = await upgradeWorldSave(f.options)
  expect(upgrade.fromManifestHash).toBe(active.activeManifestHash)
  expect(f.identity()).toMatchObject({
    revisionCount: 3,
    address: old.address,
    activeManifestHash: upgrade.toManifestHash,
  })
  await (await f.open()).close()
  expect(f.history().revisions).toHaveLength(3)
})

it('rejects destructive edits through all three entry points without touching the save', async () => {
  const f = fixture()
  const first = await f.open()
  await checkDoor(first)
  await first.close()
  expect(f.history().events.some(row => row.eventType === 'component.updated')).toBe(true)
  const old = f.identity(),
    before = f.bytes()
  const cases: [string, unknown, RegExp][] = [
    ['entities.json', entities([]), /不能删除已有条目/],
    [
      'locations.json',
      { ...f.json('locations.json'), locations: f.json('locations.json').locations.slice(0, 1) },
      /不能删除已有条目/,
    ],
    [gameplay, script().replace("key:'energy'", "key:'stamina'"), /energy/],
    [gameplay, script().replace('dataVersion:1', 'dataVersion:2'), /dataVersion/],
    [gameplay, script().replace("key:'seal',label", "key:'mark',label"), /COMPONENT_NOT_OWNED/],
    [
      source,
      { ...f.json(source), operationGrants: { default: { allow: ['test:removed'] } } },
      /GRANT_OPERATION_MISSING/,
    ],
    [gameplay, script().replace("type:'boolean'", "type:'number'"), /door-checked/],
    [gameplay, script().replace("owner:'public'", "owner:'character'"), /door-checked/],
    [gameplay, script().replace("type:'string'", "type:'number'"), /COMPONENT_VALUE_INVALID/],
    [gameplay, script().replace("scope:'entity'", "scope:'location'"), /COMPONENT_TARGET_INVALID/],
    [status, legacy().replace("type:'number'", "type:'string'"), /visits/],
    [
      'world.json',
      {
        ...f.json('world.json'),
        initialFacts: [
          { ...f.json('world.json').initialFacts[0], initialAudience: ['character:companion', 'character:player'] },
        ],
      },
      /不能扩大私密受众/,
    ],
    [source, { ...f.json(source), packId: 'pack:unrelated' }, /不同世界包/],
  ]
  for (const [file, change, reason] of cases) {
    const original = f.text(file)
    f.write(file, change)
    expect((await inspectPackUpgrade(f.options)).compatible).toBe(false)
    await expect(preflightSave(f.packPath, f.dataDirectory, { allowUpgrade: true })).rejects.toThrow(reason)
    await expect(upgradeWorldSave(f.options)).rejects.toThrow(reason)
    await expect(f.open({ allowPackUpgrade: true })).rejects.toThrow(reason)
    expect(f.identity()).toEqual(old)
    expect(f.bytes()).toEqual(before)
    f.write(file, original)
  }
}, 60000)

it('invalidates the previous tail on cold open and fences off mounted saves', async () => {
  const f = fixture()
  const first = await f.open()
  const { tailRound } = await first.submit('留在这里。')
  expect(tailRound?.canRegenerate).toBe(true)
  f.write('entities.json', entities([cabinet, box], [template]))
  await expect(upgradeWorldSave(f.options)).rejects.toThrow('已有可写运行实例')
  await first.close()
  const next = await f.open({ allowPackUpgrade: true })
  expect(readTailSelection(f.dataDirectory)?.tail).toBeNull()
  expect((await next.state()).tailRound).toMatchObject({ id: null, canRegenerate: false })
  await expect(next.regenerate(tailRound!.id!, randomUUID())).rejects.toThrow('旧回合候选已失效')
})

it('archives and mounts an ordered layer with its own entities and templates', async () => {
  const f = fixture()
  await (await f.open()).close()
  const old = f.identity()
  const layer = join(f.root, 'mod')
  mkdirSync(layer)
  writeFileSync(
    join(layer, source),
    JSON.stringify({
      schemaVersion: 'worldpack-layer/v1',
      packId: 'gifts',
      packVersion: '1.0.0',
      entityFiles: ['entities.json'],
    }),
  )
  writeFileSync(join(layer, 'entities.json'), JSON.stringify(entities([box], [template])))
  const layers = [layer]
  const preview = await preflightSave(f.packPath, f.dataDirectory, { allowUpgrade: true, layers })
  const next = await f.open({
    allowPackUpgrade: true,
    layerPaths: layers,
    revisionStoreDirectory: f.revisionStoreDirectory,
  })
  expect(projectPlayerView(await next.state()).items?.map(row => row.id)).toContain('box')
  await next.close()
  expect(f.history().manifest).toMatchObject({
    entityTemplates: [template],
    contentPack: { composedLayers: [{ packId: 'gifts' }] },
  })
  expect(f.identity().activePackHash).toBe(preview.upgrade!.toPackHash)
  const revisionStore = new RevisionStore(f.revisionStoreDirectory)
  expect(revisionStore.readMetadata(f.identity().activePackHash)?.files.map(row => row.path)).toContain(
    '.layers/0/entities.json',
  )
  await (await f.open({ layerPaths: layers })).close()
  expect(f.identity().address).toEqual(old.address)
})

it('allows a standalone cold upgrade to archive an independently verified previous pack', async () => {
  const f = fixture()
  await (await f.open()).close()
  const previousPackPath = join(f.root, 'before')
  cpSync(f.packPath, previousPackPath, { recursive: true })
  f.write('world.json', { ...f.json('world.json'), title: '门廊新记' })
  const revisionStore = new RevisionStore(f.revisionStoreDirectory)
  const leases = new WriterLeaseService(join(f.dataDirectory, 'world.sqlite'))
  const { address } = f.identity()
  try {
    const lease = leases.acquire(address, 'test:writer')
    await expect(upgradeWorldSave(f.options)).rejects.toThrow('世界尚未静止')
    leases.release(address, lease.ownerId, lease.fencingToken)
  } finally {
    leases.close()
  }
  const record = join(f.dataDirectory, 'plugin-set.json')
  const saved = JSON.parse(readFileSync(record, 'utf8'))
  writeFileSync(record, JSON.stringify({ ...saved, custom: 'keep' }))
  const result = await upgradeWorldSave({ ...f.options, previousPackPath, revisionStore })
  expect(JSON.parse(readFileSync(record, 'utf8'))).toMatchObject({ seams: saved.seams, custom: 'keep' })
  expect(result).toMatchObject({ upgraded: true, upgradeKind: 'cosmetic', invalidatedTail: false })
  expect(revisionStore.has(result.fromPackHash)).toBe(true)
  expect(revisionStore.has(result.toPackHash)).toBe(true)
})

it('loads layer-owned gameplay scripts and rejects ambiguous duplicate asset files across layers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'host-layer-script-'))
  const basePath = join(root, 'base')
  const modPath = join(root, 'mod')
  const dataDirectory = join(root, 'save')
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  writeFixture(basePath, 'porch-note')
  const baseSource = JSON.parse(readFileSync(join(basePath, source), 'utf8'))
  writeFileSync(join(basePath, source), JSON.stringify({ ...baseSource, plugins: {}, assetFiles: [] }))
  writeFileSync(join(basePath, 'entities.json'), JSON.stringify(entities([cabinet])))

  mkdirSync(join(modPath, 'scripts'), { recursive: true })
  writeFileSync(
    join(modPath, source),
    JSON.stringify({
      schemaVersion: 'worldpack-layer/v1',
      packId: 'mod-gameplay',
      packVersion: '1.0.0',
      entityFiles: ['entities.json'],
      assetFiles: [gameplay],
      scripts: { gameplay: { entry: gameplay, config: {} } },
    }),
  )
  writeFileSync(join(modPath, 'entities.json'), JSON.stringify(entities([box], [template])))
  writeFileSync(join(modPath, gameplay), script())

  const options = {
    packPath: basePath,
    layerPaths: [modPath],
    dataDirectory,
    worldId,
    models: fakeModels('http://127.0.0.1:9/v1/chat/completions'),
    composition: upgradeComposition(),
    tailBackup: false,
  }
  // 冷启动后仍能加载同一操作，恢复既有事实，未揭示的封条不能进入玩家视图。
  for (const phase of ['create', 'reopen']) {
    const runtime = await WorldHostRuntime.create(options)
    try {
      if (phase === 'create') await checkDoor(runtime)
      const view = projectPlayerView(await runtime.state())
      expect(view.actions.some(action => action.label === '检查柜门')).toBe(true)
      expect(view.components).toBeUndefined()
      const store = new WorldStore(join(dataDirectory, 'world.sqlite'))
      try {
        const events = store.readEvents(runtime.address)
        expect(committedStatusTruth(events)).toMatchObject({ public: { 'door-checked': true } })
        const updates = events.filter(event => event.eventType === 'component.updated')
        expect(updates.map(event => event.data)).toMatchObject([
          { changes: [{ key: 'seal', target: { kind: 'entity', id: 'cabinet' }, value: 'intact' }] },
        ])
      } finally {
        store.close()
      }
    } finally {
      await runtime.close()
    }
  }

  // 基础包中未声明的同名脚本不能遮蔽扩展层脚本。
  mkdirSync(join(basePath, 'scripts'), { recursive: true })
  writeFileSync(join(basePath, gameplay), script(true))
  await expect(WorldHostRuntime.create(options)).rejects.toThrow('同时出现在多个层目录')
})
