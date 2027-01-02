import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  brandId,
  hashWorldJson,
  type CompiledWorldManifestV10,
  type EntitySpec,
  type FaultInjector,
  type WorldAddress,
  type WorldEventDraft,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { WorldApplication } from '../application/world-application.ts'
import { requireRuntimeManifest } from '../kernel/world-spec.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../../../../tests/fixtures/frozen-interaction-world.ts'
import {
  classifyManifestUpgrade,
  readStoredBranchIdentity,
  RoundInbox,
  WorldStore,
  WriterLeaseService,
  PACK_UPGRADED_EVENT,
  type UpgradeBranchManifestRequest,
} from './index.ts'
import { clockEvent, deferredEvent, mindPolicyEvent } from './world-store.ts'

const fixture = frozenInteractionWorld()
const { address, characters, interactionCatalog: catalog } = fixture.manifest
const locationId = 'location:room'
const actor = brandId('character:new', 'CharacterId')
const npc = characters[0]!.characterId
const access = { open: false, transparent: false }
const template = { templateId: 'cabinet', kind: 'cabinet', access }
const cabinet = { ...template, entityId: 'cabinet', locationId }
const fact = { factId: 'secret', proposition: 'secret', initialAudience: [npc] }
const document = { documentId: 'diary', initialAudience: [npc] }
const original: CompiledWorldManifestV10 = {
  ...fixture.manifest,
  entities: [...fixture.manifest.entities, cabinet],
  entityTemplates: [template],
  locations: [{ locationId, name: '旧房间', exits: ['location:next'] }, fixture.manifest.locations[1]!],
  contentPack: { ...fixture.manifest.contentPack, initialFacts: [fact], documents: [document] },
}
function revision(source: CompiledWorldManifestV10, version: string) {
  return {
    ...source,
    metadata: { title: '世界 ' + version, description: '描述' },
    contentPack: { ...source.contentPack, packVersion: version, packHash: hashWorldJson('test-pack', version) },
  }
}
const cosmetic = revision(original, '1.0.1')
const box = { templateId: 'box', kind: 'box', access: { open: false, transparent: true } }
function child(entityId: string, id: string): EntitySpec {
  return { entityId, kind: 'item', locationId, parent: { kind: 'entity', id } }
}
const additive: CompiledWorldManifestV10 = {
  ...revision(cosmetic, '1.1.0'),
  locations: [
    { ...original.locations[0]!, exits: ['location:next', 'garden'] },
    original.locations[1]!,
    { locationId: 'garden', name: '花园' },
  ],
  characters: [...characters, { ...characters[0]!, characterId: actor, lifecycle: 'incapacitated' }],
  entityTemplates: [template, box],
  entities: [
    ...original.entities,
    child('a-letter', 'z-box'),
    { ...child('z-box', 'cabinet'), ...box },
    { entityId: 'bag', kind: 'bag', locationId, parent: { kind: 'character', id: actor } },
  ],
  scenes: [
    ...original.scenes,
    { sceneId: 'garden', locationId: 'garden', lifecycle: 'created', participantIds: [actor] },
  ],
  interactionCatalog: {
    ...catalog,
    bindings: [
      ...catalog.bindings,
      { ...catalog.bindings[0]!, bindingId: 'new-binding', targetRef: { kind: 'entity', id: 'bag' } },
    ],
  },
  contentPack: {
    ...revision(cosmetic, '1.1.0').contentPack,
    initialFacts: [fact, { ...fact, factId: 'new' }],
    memory: [
      { characterId: npc, initialAttention: ['旧关注'] },
      { characterId: actor, initialAttention: ['新关注'] },
    ],
    composedLayers: [{ packId: 'layer', packVersion: '1', packHash: hashWorldJson('layer', 1) }],
  },
}
const hash = (m: WorldJsonValue) => hashWorldJson('compiled-world-manifest', m)
const event = (eventType: string, data: WorldJsonValue = {}): WorldEventDraft => ({ eventType, eventVersion: 1, data })
const ids = (key: string) => ({
  transactionId: brandId('tx:' + key, 'TransactionId'),
  roundId: brandId('round:' + key, 'InteractionRoundId'),
  correlationId: key,
})
const genesisEvents = [
  ...fixture.genesisEvents.map(row =>
    row.eventType === 'world.manifest-locked'
      ? event(row.eventType, { manifestHash: hash(original), genesisPlanHash: original.genesisPlanHash })
      : row,
  ),
  event('entity.upsert', cabinet),
]
const activation = {
  address,
  manifest: original,
  manifestHash: hash(original),
  genesisEvents,
  genesisHash: hashWorldJson('world-genesis-plan', genesisEvents),
  ...ids('start'),
}
const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})
function database(fault?: FaultInjector) {
  const dir = mkdtempSync(join(tmpdir(), 'manifest-revisions-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'world.sqlite')
  const store = new WorldStore(path, fault)
  cleanup.push(() => store.close())
  const db = new DatabaseSync(path)
  cleanup.push(() => db.close())
  const initial = store.activateBranch(activation)
  return { store, path, db, initial, dir }
}
function request(
  store: WorldStore,
  toManifest: WorldJsonValue = cosmetic,
  key = 'upgrade',
  branch = address,
): UpgradeBranchManifestRequest {
  const { headSeq, tick } = store.head(branch)
  return {
    address: branch,
    expectedHeadSeq: headSeq,
    expectedTick: tick,
    fromManifestHash: store.readManifest(branch)!.manifestHash,
    toManifest,
    toManifestHash: hash(toManifest),
    ...ids(key),
  }
}
function round(store: WorldStore, branch: WorldAddress, draft: WorldEventDraft) {
  const { headSeq, tick } = store.head(branch)
  return {
    address: branch,
    ...ids('commit:' + branch.branchId),
    expectedHeadSeq: headSeq,
    expectedTick: tick,
    nextTick: tick + 1,
    events: [draft],
    outbox: [],
  }
}

describe('冷升级差异与增量初始化', () => {
  it('拒绝非 v10、无包哈希、缺少结构和重复标识', () => {
    for (const invalid of [
      { ...original, schemaVersion: 9 },
      { ...original, contentPack: { ...original.contentPack, packHash: 'bad' } },
      { ...original, entities: null },
      { ...original, characters: [...characters, ...characters] },
    ]) {
      expect(() => classifyManifestUpgrade(original, invalid)).toThrow()
      expect(() => classifyManifestUpgrade(invalid, original)).toThrow()
    }
  })
  it('相同清单和纯展示修改不重放创世', () => {
    expect(classifyManifestUpgrade(original, original)).toMatchObject({
      compatible: true,
      kind: 'unchanged',
      issues: [],
      initialEvents: [],
    })
    expect(
      classifyManifestUpgrade(original, {
        ...cosmetic,
        characters: characters.map(c => ({ ...c, name: '改名', pronouns: '她', portrayal: '新文案' })),
        entities: cosmetic.entities.map(e => ({ ...e, name: '旧杯' })),
        locations: cosmetic.locations.map(l => ({ ...l, name: '新名字' })),
      }),
    ).toMatchObject({ kind: 'cosmetic', compatible: true, initialEvents: [] })
  })
  it('先创建角色和容器，再初始化持有物和子项，旧角色不重复写入关注', () => {
    const plan = classifyManifestUpgrade(original, additive)
    expect(plan).toMatchObject({
      kind: 'additive',
      compatible: true,
      issues: [],
      addedEntityIds: ['a-letter', 'bag', 'z-box'],
      addedLocationIds: ['garden'],
      addedTemplateIds: ['box'],
      addedCharacterIds: [actor],
      revisionId: 'rev:' + hash(additive).slice(7, 23),
    })
    expect(plan.initialEvents.map(e => e.eventType)).toEqual([
      'location.upsert',
      'character.created',
      'character.lifecycle-changed',
      mindPolicyEvent,
      'entity.upsert',
      'entity.upsert',
      'entity.upsert',
      'scene.upsert',
    ])
    expect(plan.initialEvents[1]!.data).toMatchObject({ characterId: actor, lifecycleState: 'active' })
    expect(plan.initialEvents[2]!.data).toMatchObject({ characterId: actor, lifecycleState: 'incapacitated' })
    expect(plan.initialEvents[3]!.data).toMatchObject({ actorId: actor, summary: '新关注' })
    expect(plan.initialEvents.slice(4, 7).map(e => e.data)).toMatchObject([
      { entityId: 'bag' },
      { entityId: 'z-box' },
      { entityId: 'a-letter' },
    ])
    expect(
      classifyManifestUpgrade(original, { ...additive, entities: [...additive.entities].reverse() }).initialEvents,
    ).toEqual(plan.initialEvents)
  })
  it('单独增加事实、文档、出口、交互、模板或层均属于结构升级', () => {
    const pack = original.contentPack
    for (const change of [
      { contentPack: { ...pack, initialFacts: additive.contentPack.initialFacts } },
      { contentPack: { ...pack, documents: [document, { ...document, documentId: 'extra' }] } },
      { contentPack: { ...pack, composedLayers: additive.contentPack.composedLayers! } },
      { locations: [original.locations[0]!, { ...original.locations[1]!, exits: [locationId] }] },
      {
        interactionCatalog: {
          ...catalog,
          definitions: [...catalog.definitions, { ...catalog.definitions[0]!, ref: { id: 'extra', version: 1 } }],
        },
      },
      { entityTemplates: [template, box] },
    ])
      expect(classifyManifestUpgrade(original, { ...original, ...change })).toMatchObject({
        kind: 'additive',
        initialEvents: [],
      })
  })
  const replaceCabinet = (changes: Record<string, WorldJsonValue>) => ({
    entities: [...fixture.manifest.entities, { ...cabinet, ...changes }],
  })
  const extra = (...items: EntitySpec[]) => ({ entities: [...original.entities, ...items] })
  const exits = (values: string[]) => ({
    locations: [{ ...original.locations[0]!, exits: values }, original.locations[1]!],
  })
  const packChange = (change: Record<string, WorldJsonValue>) => ({
    contentPack: { ...original.contentPack, ...change },
  })
  const changes: Record<string, WorldJsonValue> = {
    address: { address: { ...address, branchId: 'another' } },
    packId: packChange({ packId: 'other' }),
    timeMode: { timeMode: 'REALTIME' },
    ...Object.fromEntries(
      [
        'rulebook',
        'registries',
        'runtimePolicy',
        'actionGroupPolicy',
        'manifestationPolicy',
        'reactionPolicy',
        'playerInputPolicy',
      ].map(key => [key, { [key]: { version: 'changed' } }]),
    ),
    player: { playerBindings: [] },
    location: { locations: original.locations.slice(1) },
    character: { characters: characters.slice(1) },
    controller: { characters: [{ ...characters[0]!, controllerClass: 'manual' }, ...characters.slice(1)] },
    scene: { scenes: [{ ...original.scenes[0]!, locationId: 'location:next' }] },
    entity: { entities: fixture.manifest.entities },
    template: { entityTemplates: [] },
    templateId: replaceCabinet({ templateId: 'other' }),
    container: {
      entities: [
        ...fixture.manifest.entities,
        { entityId: 'cabinet', kind: 'cabinet', locationId, templateId: 'cabinet' },
      ],
    },
    parent: replaceCabinet({ parent: { kind: 'character', id: npc } }),
    entityLocation: replaceCabinet({ locationId: 'location:next' }),
    transparent: { entityTemplates: [{ ...template, access: box.access }] },
    templateAccess: { entityTemplates: [{ templateId: 'cabinet', kind: 'cabinet' }] },
    factRemoved: packChange({ initialFacts: [] }),
    factAudience: packChange({ initialFacts: [{ ...fact, initialAudience: [npc, characters[1]!.characterId] }] }),
    documentAudience: packChange({ documents: [{ ...document, initialAudience: [npc, characters[1]!.characterId] }] }),
    documentPublic: packChange({ documents: [{ documentId: 'diary', audience: 'public', characterIds: [] }] }),
    documentCharacters: packChange({
      documents: [{ documentId: 'diary', characterIds: [characters[1]!.characterId] }],
    }),
    definition: { interactionCatalog: { ...catalog, definitions: [] } },
    binding: { interactionCatalog: { ...catalog, bindings: catalog.bindings.slice(1) } },
    exitRemoved: exits([]),
    self: exits(['location:next', locationId]),
    unknownExit: exits(['location:next', 'missing']),
    unknownParent: extra(child('new', 'missing')),
    nonContainer: extra(child('new', 'entity:cup')),
    unknownActor: extra({ ...child('new', 'a'), parent: { kind: 'character', id: 'missing' } }),
    unknownTemplate: extra({ ...child('new', 'cabinet'), templateId: 'missing' }),
    cycle: extra({ ...child('a', 'b'), access }, { ...child('b', 'a'), access }),
    depth: extra(
      ...Array.from({ length: 5 }, (_, i) => ({ ...child('n' + i, i ? 'n' + (i - 1) : 'cabinet'), access })),
    ),
    children: extra(...Array.from({ length: 65 }, (_, i) => child('n' + i, 'cabinet'))),
  }
  it.each(Object.keys(changes))('拒绝破坏性变更 %s', key => {
    const plan = classifyManifestUpgrade(original, { ...original, ...(changes[key] as Record<string, WorldJsonValue>) })
    expect(plan).toMatchObject({ kind: 'breaking', compatible: false, initialEvents: [] })
    expect(plan.issues[0]?.path).toBeTruthy()
  })
  it('容量以存活子项为准，处理移出、销毁、既有父容器被删除与动态 ID 冲突', () => {
    const live = Array.from({ length: 64 }, (_, i) => event('entity.created', child('dynamic' + i, 'cabinet')))
    const target = { ...original, ...extra(child('new', 'cabinet')) }
    const classify = (...more: WorldEventDraft[]) => classifyManifestUpgrade(original, target, [...live, ...more]).kind
    expect(classify()).toBe('breaking')
    expect(classify(event('entity.removed', { entityId: 'dynamic0' }))).toBe('additive')
    expect(
      classify(event('entity.reparented', { entityId: 'dynamic0', toParent: { kind: 'location', id: locationId } })),
    ).toBe('additive')
    expect(classifyManifestUpgrade(original, target, [event('entity.removed', { entityId: 'cabinet' })]).kind).toBe(
      'breaking',
    )
    expect(classifyManifestUpgrade(original, target, [event('entity.created', child('new', 'cabinet'))]).kind).toBe(
      'breaking',
    )
  })
})

describe('修订持久化与分叉', () => {
  it('连续升级按前缀读取、幂等重放、审计、只读存档识别和完整校验', () => {
    const { store, path, db, initial } = database()
    expect(readStoredBranchIdentity(path)).toMatchObject({
      address,
      revisionCount: 1,
      activeManifestHash: hash(original),
    })
    const first = request(store)
    const result = store.upgradeBranchManifest(first)
    expect(result).toMatchObject({ status: 'upgraded', upgradeKind: 'cosmetic', tick: 1, headSeq: initial.headSeq + 1 })
    const firstEvent = store.readEvents(address).at(-1)!
    expect(firstEvent.data).toEqual({
      fromManifestHash: hash(original),
      toManifestHash: hash(cosmetic),
      fromPackHash: original.contentPack.packHash,
      toPackHash: cosmetic.contentPack.packHash,
      revisionId: result.revisionId,
      upgradeKind: 'cosmetic',
    })
    const second = {
      ...request(store, additive, 'second'),
      additionalInitialEvents: [event('location.upsert', additive.locations[2]!)],
    }
    const next = store.upgradeBranchManifest(second)
    const events = store.readEventsRange(address, result.headSeq, next.headSeq)
    expect(events[0]).toMatchObject({
      eventType: PACK_UPGRADED_EVENT,
      eventVersion: 1,
      data: { addedTemplateIds: ['box'], layers: additive.contentPack.composedLayers },
    })
    expect(events.every(e => e.transactionId === second.transactionId && e.tick === 2)).toBe(true)
    expect(events.at(-1)).toMatchObject(second.additionalInitialEvents[0]!)
    expect(store.readManifest(address)?.manifest).toEqual(additive)
    expect(WorldStore.readFreshManifest(store, address, initial.headSeq)?.manifest).toEqual(original)
    expect(requireRuntimeManifest(store, address, result.headSeq).manifest).toEqual(cosmetic)
    expect(store.readManifest(address, result.headSeq + 1)?.manifest).toEqual(additive)
    expect(store.manifestRevisions(address)).toMatchObject([
      { seq: 0, tick: 0, upgradeKind: 'genesis', manifestHash: hash(original) },
      { seq: result.headSeq, tick: 1, upgradeKind: 'cosmetic', manifestHash: hash(cosmetic) },
      {
        seq: result.headSeq + 1,
        tick: 2,
        upgradeKind: 'additive',
        manifestHash: hash(additive),
        layers: additive.contentPack.composedLayers,
      },
    ])
    expect(store.manifestRevisions(address, result.headSeq)).toHaveLength(2)
    expect(store.upgradeBranchManifest(first)).toEqual({ ...result, status: 'already_upgraded' })
    expect(() => store.upgradeBranchManifest({ ...second, additionalInitialEvents: [] })).toThrow('transactionId')
    expect(store.activateBranch(activation)).toEqual({ ...initial, status: 'already_active' })
    expect(store.verifyBranchIntegrity(address)).toMatchObject({ headSeq: next.headSeq, tick: 2, roundCount: 3 })
    expect(readStoredBranchIdentity(path)).toEqual({
      address,
      headSeq: next.headSeq,
      tick: 2,
      genesisManifestHash: hash(original),
      activeManifestHash: hash(additive),
      activePackHash: additive.contentPack.packHash,
      packId: original.contentPack.packId,
      revisionCount: 3,
    })
    expect(readStoredBranchIdentity(db)).toEqual(readStoredBranchIdentity(path))
    expect(
      db.prepare("SELECT count(*) AS n FROM branch_audit_events WHERE operation='branch.manifest-upgraded'").get()?.n,
    ).toBe(2)
  })
  it('禁止借普通回合、创世或额外初始化写入保留事件', async () => {
    const { store, initial } = database()
    const bad = event(PACK_UPGRADED_EVENT)
    await expect(store.commitRound(round(store, address, bad))).rejects.toThrow('owned by the core')
    expect(() =>
      store.activateBranch({
        ...activation,
        genesisEvents: [bad],
        genesisHash: hashWorldJson('world-genesis-plan', [bad]),
      }),
    ).toThrow('owned by the core')
    for (const name of [
      PACK_UPGRADED_EVENT,
      clockEvent,
      deferredEvent,
      mindPolicyEvent,
      'world.tick-advanced',
      'unknown.event',
    ])
      expect(() => store.upgradeBranchManifest({ ...request(store), additionalInitialEvents: [event(name)] })).toThrow(
        /owned by the core|not locked/,
      )
    expect(store.head(address).headSeq).toBe(initial.headSeq)
  })
  it.each(['store.after-event-insert', 'store.before-commit'])('故障 %s 回滚清单、事件、回执、审计、头', point => {
    const { store, db } = database({
      hit: stage => {
        if (stage === point) throw new Error('模拟故障')
      },
    })
    const snapshot = () =>
      ['world_manifests', 'events', 'round_commits', 'branch_audit_events', 'heads'].map(table =>
        db.prepare('SELECT * FROM ' + table).all(),
      )
    const before = snapshot()
    expect(() => store.upgradeBranchManifest(request(store, additive))).toThrow('模拟故障')
    expect(snapshot()).toEqual(before)
    expect(store.verifyBranchIntegrity(address).tick).toBe(0)
  })
  it('过期头、错误哈希、破坏性变更、未变化、目标字节冲突和待处理玩家工作均不得升级', () => {
    const { store, db, path } = database()
    const head = store.head(address)
    const events = store.readEvents(address)
    const req = request(store)
    for (const invalid of [
      { ...req, expectedHeadSeq: 1 },
      { ...req, expectedTick: 1 },
      { ...req, fromManifestHash: hash(additive) },
      { ...req, toManifestHash: hash(additive) },
      request(store, { ...cosmetic, characters: [] }),
      request(store, original),
    ]) {
      expect(() => store.upgradeBranchManifest(invalid)).toThrow()
    }
    db.prepare("INSERT INTO world_manifests VALUES (?, '{}')").run(hash(cosmetic))
    expect(() => store.upgradeBranchManifest(req)).toThrow('different bytes')
    const inbox = new RoundInbox(path)
    cleanup.push(() => inbox.close())
    inbox.enqueue(
      {
        address,
        idempotencyKey: 'pending',
        principalId: 'principal:player',
        input: { type: 'speak' },
        correlationId: 'pending',
      },
      2,
    )
    expect(() => store.upgradeBranchManifest(req)).toThrow('pending player work')
    expect(store.head(address)).toEqual(head)
    expect(store.readEvents(address)).toEqual(events)
  })
  it('租约栅栏和待投递的关键消息阻止升级', async () => {
    const { store, path } = database()
    const leases = new WriterLeaseService(path)
    cleanup.push(() => leases.close())
    const token = leases.acquire(address, 'writer').fencingToken
    expect(() => store.upgradeBranchManifest(request(store))).toThrow('lease')
    await store.commitRound({
      ...round(store, address, event('location.upsert', original.locations[0]!)),
      writerFencingToken: token,
      outbox: [
        {
          deliveryId: brandId('delivery:critical', 'DeliveryId'),
          sessionId: original.playerBindings[0]!.sessionId,
          payload: {},
          critical: true,
        },
      ],
    })
    const before = store.head(address)
    expect(() => store.upgradeBranchManifest({ ...request(store), writerFencingToken: token })).toThrow(
      'critical delivery',
    )
    expect(store.head(address)).toEqual(before)
  })
  it('先分叉、后分叉及多层分叉均只继承切点之前的升级', async () => {
    const { store, path } = database()
    const branch = (name: string) => ({ ...address, branchId: brandId(name, 'BranchId') })
    const b = branch('B'),
      c = branch('C'),
      d = branch('D'),
      e = branch('E')
    const open = event('entity.access-changed', { entityId: 'cabinet', fromOpen: false, toOpen: true })
    const seq1 = (await store.commitRound(round(store, address, open))).headSeq
    store.forkBranch(address, b, seq1)
    const upgrade = store.upgradeBranchManifest(request(store, additive))
    expect(store.readManifest(address)?.manifest).toEqual(additive)
    expect(store.readEvents(address)).toContainEqual(
      expect.objectContaining({ eventType: 'entity.upsert', data: expect.objectContaining({ entityId: 'z-box' }) }),
    )
    expect(() => store.forkBranch(address, c, seq1 + 1)).toThrow('complete transaction')
    store.forkBranch(address, c, seq1)
    store.forkBranch(address, d, upgrade.headSeq)
    store.forkBranch(d, e, seq1)
    expect(() => readStoredBranchIdentity(path)).toThrow('single')
    for (const old of [b, c, e]) {
      expect(store.readManifest(old)?.manifest).toEqual(original)
      expect(store.manifestRevisions(old)).toHaveLength(1)
      expect(store.readEvents(old)).toEqual(store.readEvents(address, seq1))
      expect(store.verifyBranchIntegrity(old).headSeq).toBe(seq1)
    }
    expect(store.readManifest(d)?.manifest).toEqual(additive)
    expect(store.verifyBranchIntegrity(d).headSeq).toBe(upgrade.headSeq)
    await expect(store.commitRound(round(store, b, event('not.locked')))).rejects.toThrow('not locked')
    await store.commitRound(
      round(store, b, event('entity.access-changed', { entityId: 'cabinet', fromOpen: true, toOpen: false })),
    )
    expect(store.verifyBranchIntegrity(b).headSeq).toBe(seq1 + 1)
    expect(store.readManifest(b)?.manifest).toEqual(original)
  })
  it('子分支独立升级，祖先的下一次升级不会改变子分支的修订链', () => {
    const { store } = database()
    const childAddress = { ...address, branchId: brandId('independent', 'BranchId') }
    const first = store.upgradeBranchManifest(request(store))
    store.forkBranch(address, childAddress, first.headSeq)
    store.upgradeBranchManifest(request(store, additive, 'parent'))
    const local = revision(cosmetic, '1.0.2')
    store.upgradeBranchManifest(request(store, local, 'local', childAddress))
    expect(store.manifestRevisions(childAddress).map(item => item.manifestHash)).toEqual([
      hash(original),
      hash(cosmetic),
      hash(local),
    ])
    expect(store.readManifest(childAddress, first.headSeq)?.manifest).toEqual(cosmetic)
    expect(store.readManifest(childAddress)?.manifest).toEqual(local)
    expect(store.readManifest(address)?.manifest).toEqual(additive)
    expect(store.verifyBranchIntegrity(childAddress).tick).toBe(2)
  })
  it.each([0, 1, 2])('拒绝第 %i 个修订的字节篡改', index => {
    const { store, db } = database()
    store.upgradeBranchManifest(request(store))
    store.upgradeBranchManifest(request(store, additive, 'second'))
    db.prepare("UPDATE world_manifests SET manifest_json=manifest_json || ' ' WHERE manifest_hash=?").run(
      store.manifestRevisions(address)[index]!.manifestHash,
    )
    expect(() => store.verifyBranchIntegrity(address)).toThrow('manifest hash')
  })
  it.each(['fromManifestHash', 'fromPackHash', 'toManifestHash', 'toPackHash'])(
    '即使重算事件哈希，仍拒绝断开的 %s',
    field => {
      const { store, db } = database()
      store.upgradeBranchManifest(request(store))
      const { eventHash: oldHash, ...envelope } = store.readEvents(address).at(-1)!
      const data = { ...(envelope.data as Record<string, WorldJsonValue>), [field]: hash(additive) }
      const newHash = hashWorldJson('world-event-envelope', { ...envelope, data })
      db.prepare('UPDATE events SET event_hash=?,data_json=? WHERE event_hash=?').run(
        newHash,
        JSON.stringify(data),
        oldHash,
      )
      db.prepare('UPDATE heads SET event_hash=?').run(newHash)
      expect(() => store.verifyBranchIntegrity(address)).toThrow(/manifest (revision|is missing)/)
    },
  )
  it('冷升级必须通过分支控制和运行代际校验', () => {
    const { store, db } = database()
    const req = request(store)
    db.exec("UPDATE branch_controls SET admission_state='draining'")
    expect(() => store.upgradeBranchManifest(req)).toThrow('draining')
    db.exec("UPDATE branch_controls SET admission_state='open',runtime_phase='quarantined'")
    expect(() => store.upgradeBranchManifest(req)).toThrow('quarantined')
    db.exec("UPDATE branch_controls SET runtime_phase='active'")
    store.retireRuntime()
    expect(() => store.upgradeBranchManifest(req)).toThrow('expired')
    expect(store.head(address).tick).toBe(0)
  })
  it('应用协调租约，重开生效修订并拒绝普通激活切包', async () => {
    const { dir, path, store } = database()
    const app = new WorldApplication({
      worldPath: path,
      sessionPath: join(dir, 'session.sqlite'),
      memoryPath: join(dir, 'memory.sqlite'),
      interactionPackages: [basicInteractionPackage],
    })
    cleanup.push(() => app.close())
    expect(app.activate(activation).status).toBe('already_active')
    const changed = { ...original, contentPack: { ...original.contentPack, packHash: cosmetic.contentPack.packHash } }
    expect(() => app.activate({ ...activation, manifest: changed, manifestHash: hash(changed) })).toThrow(
      'different packHash',
    )
    const req = request(store)
    const result = await app.upgradeBranchManifest(req)
    expect((await app.upgradeBranchManifest(req)).status).toBe('already_upgraded')
    expect(app.readManifest(address, req.expectedHeadSeq)?.manifest).toEqual(original)
    expect(app.manifestRevisions(address)).toHaveLength(2)
    expect(app.activate({ ...activation, manifest: cosmetic, manifestHash: hash(cosmetic) }).status).toBe(
      'already_active',
    )
    expect(() => app.activate(activation)).toThrow('another manifest')
    expect((await app.head(address)).headSeq).toBe(result.headSeq)
  })
})
