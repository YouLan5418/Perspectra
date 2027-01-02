import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { worldFactIndex } from '@perspectra/core/kernel'
import { WorldStore, readStoredBranchIdentity } from '@perspectra/core/store'
import { frontendActionRequest } from '@perspectra/frontend'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { FrontendActions, projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { RevisionStore } from '../../apps/host/src/runtime/revision-store.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { preflightSave } from '../../apps/host/src/save-preflight.ts'
import { restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { exportStoryNode, importStoryNode } from '../../apps/host/src/story-share.ts'
import { useModelInput } from '../support/decision-inputs.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { packFixture } from '../support/pack-fixture.ts'

const resolveInput = useModelInput()

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close()
})

const PLAYER = 'character:player'
const NPC = 'character:cheng'

/** 构造贯穿验收的 Rev 1（单柜子旧档）和 Rev 2（扩展透明盒模板、密信组件与开柜规则）。 */
function prepareM3AcceptanceWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'v2-m3-e2e-'))
  const pack = join(root, 'pack')
  const data = join(root, 'data')
  const revisionsDir = join(root, 'revisions')
  cpSync(packFixture('rpg-pack'), pack, { recursive: true })
  mkdirSync(data)
  mkdirSync(join(pack, 'scripts'), { recursive: true })

  // 固定两个连通房间与两名同场角色（玩家 + 同行 NPC）
  const locationsPath = join(pack, 'locations.json')
  const locationsDoc = JSON.parse(readFileSync(locationsPath, 'utf8')) as {
    schemaVersion: string
    locations: { locationId: string; name: string; exits?: string[] }[]
  }
  const rooms = [
    { locationId: 'location:inn', name: '旅店', exits: ['location:road'] },
    { locationId: 'location:road', name: '山路', exits: ['location:inn'] },
  ]
  locationsDoc.locations = rooms
  writeFileSync(locationsPath, JSON.stringify(locationsDoc, null, 2) + '\n')

  const charsPath = join(pack, 'characters.json')
  const charsDoc = JSON.parse(readFileSync(charsPath, 'utf8')) as {
    schemaVersion: string
    characters: { characterId: string; initialLocationId: string }[]
  }
  for (const ch of charsDoc.characters) {
    ch.initialLocationId = ch.characterId === PLAYER || ch.characterId === NPC ? 'location:inn' : 'location:road'
  }
  writeFileSync(charsPath, JSON.stringify(charsDoc, null, 2) + '\n')

  const scenesPath = join(pack, 'scenes.json')
  const scenesDoc = JSON.parse(readFileSync(scenesPath, 'utf8')) as {
    schemaVersion: string
    scenes: { sceneId: string; locationId: string; lifecycle: string; participantIds: string[] }[]
  }
  scenesDoc.scenes = rooms.map(room => {
    const participantIds = charsDoc.characters
      .filter(c => c.initialLocationId === room.locationId)
      .map(c => c.characterId)
      .sort()
    return {
      sceneId: room.locationId.replace('location:', 'scene:'),
      locationId: room.locationId,
      lifecycle: participantIds.length ? 'active' : 'created',
      participantIds,
    }
  })
  writeFileSync(scenesPath, JSON.stringify(scenesDoc, null, 2) + '\n')

  const sourcePath = join(pack, 'worldpack.source.json')
  const sourceDoc = JSON.parse(readFileSync(sourcePath, 'utf8'))
  sourceDoc.plugins = {}
  sourceDoc.assetFiles = (sourceDoc.assetFiles as string[]).filter(
    file => file !== 'rpg.json' && file !== 'scripts/status.js',
  )
  sourceDoc.assetFiles.push('scripts/gameplay.cjs')
  sourceDoc.scripts = { gameplay: { entry: 'scripts/gameplay.cjs', config: {} } }
  writeFileSync(sourcePath, JSON.stringify(sourceDoc, null, 2) + '\n')

  // Rev 1：房间里只有一只关闭的橡木柜，不含玻璃盒、密信或封口组件
  function writeRev1() {
    writeFileSync(
      join(pack, 'entities.json'),
      JSON.stringify(
        {
          schemaVersion: 'worldpack-entities/v2',
          entities: [
            {
              entityId: 'entity:cabinet',
              locationId: 'location:inn',
              kind: '橡木柜',
              name: '橡木柜',
              access: { open: false, transparent: false },
            },
          ],
        },
        null,
        2,
      ) + '\n',
    )
    writeFileSync(
      join(pack, 'scripts/gameplay.cjs'),
      `
module.exports = {
  id: 'm3-acceptance-gameplay',
  version: '1',
  dataVersion: 1,
  requiredServices: ['status'],
  configSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  states: [
    { key: 'visited-inn', label: '旅店检查', type: 'boolean', owner: 'public' },
  ],
  initializeState: ({ characterIds }) => ({
    public: { 'visited-inn': true },
    characters: Object.fromEntries(characterIds.map(id => [id, {}])),
  }),
  operations: [],
}
`,
    )
  }

  // Rev 2（增量升级）：追加透明木盒模板、柜内透明玻璃盒、盒内密信、封口组件、开柜与取信规则
  function writeRev2() {
    writeFileSync(
      join(pack, 'entities.json'),
      JSON.stringify(
        {
          schemaVersion: 'worldpack-entities/v2',
          templates: [
            {
              templateId: 'transparent-box',
              kind: '透明木盒',
              name: '透明木盒',
              access: { open: false, transparent: true },
            },
          ],
          entities: [
            {
              entityId: 'entity:cabinet',
              locationId: 'location:inn',
              kind: '橡木柜',
              name: '橡木柜',
              access: { open: false, transparent: false },
            },
            {
              entityId: 'entity:glass-box',
              locationId: 'location:inn',
              kind: '透明木盒',
              name: '透明木盒',
              templateId: 'transparent-box',
              parent: { kind: 'entity', id: 'entity:cabinet' },
              access: { open: false, transparent: true },
            },
            {
              entityId: 'entity:secret-letter',
              locationId: 'location:inn',
              kind: '火漆信封',
              name: '密信',
              parent: { kind: 'entity', id: 'entity:glass-box' },
            },
          ],
        },
        null,
        2,
      ) + '\n',
    )
    writeFileSync(
      join(pack, 'scripts/gameplay.cjs'),
      `
module.exports = {
  id: 'm3-acceptance-gameplay',
  version: '1',
  dataVersion: 1,
  requiredServices: ['status'],
  configSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  states: [
    { key: 'visited-inn', label: '旅店检查', type: 'boolean', owner: 'public' },
    { key: 'cabinet-unlocked', label: '柜锁已开', type: 'boolean', owner: 'public' },
  ],
  initializeState: ({ characterIds }) => ({
    public: { 'visited-inn': true, 'cabinet-unlocked': false },
    characters: Object.fromEntries(characterIds.map(id => [id, {}])),
  }),
  physicalEffects: {
    characters: ['character:player'],
    containers: ['entity:cabinet', 'entity:glass-box'],
    createTemplates: ['transparent-box'],
  },
  components: [
    {
      key: 'seal',
      label: '信件封装状态',
      scope: 'entity',
      type: 'string',
      entityIds: ['entity:secret-letter'],
      alwaysKnown: false,
    },
  ],
  operations: [
    {
      id: 'm3:open-cabinet',
      argumentSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      resultSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
      offer: ({ locationId }) => locationId === 'location:inn'
        ? [{ id: 'open:cabinet', label: '用钥匙打开橡木柜', targetId: 'entity:cabinet', parameters: {} }]
        : [],
      resolve: ({ actorId }) => ({
        status: 'accepted',
        outcome: { ok: true },
        effects: [
          { kind: 'status', changes: [{ key: 'cabinet-unlocked', holderId: null, value: true }], reveals: [{ observerId: actorId, holderId: null, key: 'cabinet-unlocked', value: true }] },
          { kind: 'object', op: 'set-access', entityId: 'entity:cabinet', open: true },
          {
            kind: 'component',
            changes: [{ target: { kind: 'entity', id: 'entity:secret-letter' }, key: 'seal', value: 'intact' }],
            reveals: [
              { observerId: actorId, target: { kind: 'entity', id: 'entity:secret-letter' }, key: 'seal' },
              { observerId: 'character:cheng', target: { kind: 'entity', id: 'entity:secret-letter' }, key: 'seal' },
            ],
          },
        ],
      }),
      ui: { label: '用钥匙打开橡木柜', group: '探索', targetKind: 'entity' },
    },
    {
      id: 'm3:take-letter',
      argumentSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      resultSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
      offer: ({ locationId }) => locationId === 'location:inn'
        ? [{ id: 'take:letter', label: '隔着盒盖取出密信', targetId: 'entity:secret-letter', parameters: {} }]
        : [],
      resolve: ({ actorId }) => ({
        status: 'accepted',
        outcome: { ok: true },
        effects: [
          { kind: 'object', op: 'reparent', entityId: 'entity:secret-letter', toParent: { kind: 'character', id: actorId } },
        ],
      }),
      ui: { label: '隔着盒盖取出密信', group: '探索', targetKind: 'entity' },
    },
  ],
}
`,
    )
  }

  // 破坏性包（删除既有 entity:cabinet）：必须被拒绝且原存档一字节不动
  function writeBreakingPack(targetDir: string) {
    cpSync(pack, targetDir, { recursive: true })
    writeFileSync(
      join(targetDir, 'entities.json'),
      JSON.stringify({ schemaVersion: 'worldpack-entities/v2', entities: [] }, null, 2) + '\n',
    )
  }

  writeRev1()
  return { root, pack, data, revisionsDir, writeRev1, writeRev2, writeBreakingPack }
}

it('runs full M3 acceptance: old single-cabinet save -> additive upgrade -> readStep inside transparent box -> blocked reach -> fork at pre-upgrade node under Rev 1', async () => {
  const f = prepareM3AcceptanceWorkspace()
  cleanups.push(() => rmSync(f.root, { recursive: true, force: true, maxRetries: 3 }))

  let allowNpcInspect = false
  let npcInspectTriggered = false
  const continuationToolContents: string[] = []
  const provider = await startFakeProvider('openai', call => {
    const input = resolveInput(call.body) as WorldJsonObject
    if (Array.isArray(input.evidence)) return { tool: { updates: [] } }
    const tools = Array.isArray(call.body.tools)
      ? (call.body.tools as { function?: { name?: string } }[])
          .map(item => item.function?.name)
          .filter((name): name is string => typeof name === 'string')
      : []
    const ctx = (input.context as WorldJsonObject | undefined) ?? input
    const actorId = (ctx.character as WorldJsonObject | undefined)?.characterId
    if (allowNpcInspect && actorId === NPC && !npcInspectTriggered && tools.includes('inspect_container')) {
      npcInspectTriggered = true
      return {
        calls: [
          { name: 'inspect_container', args: { entityId: 'entity:glass-box' } },
          { name: 'inspect_target', args: { targetKind: 'entity', targetId: 'entity:secret-letter' } },
        ],
      }
    }
    if (allowNpcInspect && actorId === NPC && input.continuation === true) {
      const messages = Array.isArray(call.body.messages)
        ? (call.body.messages as { role?: string; content?: unknown }[])
        : []
      for (const message of messages) {
        if (message.role === 'tool' && typeof message.content === 'string')
          continuationToolContents.push(message.content)
      }
      return {
        calls: [
          {
            name: 'express',
            args: {
              segments: [{ type: 'speech', text: '我透过透明木盒看到里面有一封完好的密信，但盒盖还关着拿不出来。' }],
              endTurn: true,
            },
          },
        ],
      }
    }
    return { text: 'abstain' }
  })
  cleanups.push(() => provider.close())

  const permanentWorldId = brandId('world:perspectra:m3-acceptance-01', 'WorldId')
  const models = fakeModels(provider.endpoint, 'openai', 'fixture', 'fixture-key', 'official')
  const revisions = new RevisionStore(f.revisionsDir)

  // === 1. 在 Rev 1（单柜子旧档）开局、游历、产生尾轮候选并保存升级前节点 nodeV1 ===
  const rev1Compiled = await compileWorldPackSource(f.pack, [])
  const runtimeV1 = await WorldHostRuntime.create({
    packPath: f.pack,
    dataDirectory: f.data,
    models,
    worldId: permanentWorldId,
    revisionStoreDirectory: f.revisionsDir,
    serialScheduling: true,
    storyNodes: true,
  })
  expect(runtimeV1.address.worldId).toBe(permanentWorldId)
  await runtimeV1.submit('房间里现在只有那只关着的橡木柜。')
  const stateV1 = await runtimeV1.state()
  expect(stateV1.tailRound?.id).not.toBeNull()
  expect(stateV1.tailRound?.canRegenerate).toBe(true)
  const oldTailId = stateV1.tailRound!.id!
  const nodeV1 = await runtimeV1.saveNode('升级前单柜子')
  expect(nodeV1.packHash).toBe(rev1Compiled.packHash)
  expect(nodeV1.worldId).toBe(permanentWorldId)
  expect(nodeV1.manifestHash).toMatch(/^sha256:[a-f0-9]{64}$/)
  await runtimeV1.close()

  // 确认 Rev 1 修订已自动归档至本地修订资源库
  expect(revisions.resolvePackDirectory(rev1Compiled.packHash)).toBeDefined()

  // === 2. 先验证破坏性升级必须拒绝且原档一字节不变 ===
  const breakingPackDir = join(f.root, 'breaking-pack')
  f.writeBreakingPack(breakingPackDir)
  const dbBeforeBreaking = readFileSync(join(f.data, 'world.sqlite'))
  const pluginSetBeforeBreaking = readFileSync(join(f.data, 'plugin-set.json'))
  const currentWorldBeforeBreaking = readFileSync(join(f.data, 'current-world.json'))
  await expect(preflightSave(breakingPackDir, f.data, { allowUpgrade: true })).rejects.toThrow()
  await expect(
    WorldHostRuntime.create({
      packPath: breakingPackDir,
      dataDirectory: f.data,
      models,
      revisionStoreDirectory: f.revisionsDir,
      allowPackUpgrade: true,
      serialScheduling: true,
    }),
  ).rejects.toThrow()
  expect(readFileSync(join(f.data, 'world.sqlite')).equals(dbBeforeBreaking)).toBe(true)
  expect(readFileSync(join(f.data, 'plugin-set.json')).equals(pluginSetBeforeBreaking)).toBe(true)
  expect(readFileSync(join(f.data, 'current-world.json')).equals(currentWorldBeforeBreaking)).toBe(true)

  // === 3. 升级世界包至 Rev 2（新增透明盒模板、密信组件与开柜/取信规则）并执行冷升级 ===
  f.writeRev2()
  const rev2Compiled = await compileWorldPackSource(f.pack, [])
  expect(rev2Compiled.packHash).not.toBe(rev1Compiled.packHash)
  const upgradePreflight = await preflightSave(f.pack, f.data, { allowUpgrade: true })
  expect(upgradePreflight.kind).toBe('resume')
  expect(upgradePreflight.worldId).toBe(permanentWorldId)
  expect(upgradePreflight.upgrade?.kind).toBe('additive')
  expect(upgradePreflight.upgrade?.compatible).toBe(true)

  const runtimeV2 = await WorldHostRuntime.create({
    packPath: f.pack,
    dataDirectory: f.data,
    models,
    revisionStoreDirectory: f.revisionsDir,
    allowPackUpgrade: true,
    serialScheduling: true,
    storyNodes: true,
  })
  cleanups.push(() => runtimeV2.close())
  // 永久 worldId 保持不变，旧尾轮候选自动失效
  expect(runtimeV2.address.worldId).toBe(permanentWorldId)
  const stateAfterUpgrade = await runtimeV2.state()
  expect(stateAfterUpgrade.tailRound?.id).toBeNull()
  expect(stateAfterUpgrade.tailRound?.canRegenerate).toBe(false)
  await expect(runtimeV2.regenerate(oldTailId, 'req-stale-tail')).rejects.toThrow()

  // 校验 Core 修订历史与事件链完整性
  const storeAfterUpgrade = new WorldStore(join(f.data, 'world.sqlite'))
  try {
    storeAfterUpgrade.verifyBranchIntegrity(runtimeV2.address)
    const revHistory = storeAfterUpgrade.manifestRevisions(runtimeV2.address)
    expect(revHistory).toHaveLength(2)
    expect(revHistory[0]!.packHash).toBe(rev1Compiled.packHash)
    expect(revHistory[1]!.packHash).toBe(rev2Compiled.packHash)
    expect(revHistory[1]!.upgradeKind).toBe('additive')
    const identity = readStoredBranchIdentity(join(f.data, 'world.sqlite'))
    expect(identity.address.worldId).toBe(permanentWorldId)
    expect(identity.activePackHash).toBe(rev2Compiled.packHash)
    expect(identity.revisionCount).toBe(2)
  } finally {
    storeAfterUpgrade.close()
  }

  // === 4. 在升级后的 Rev 2 里执行开柜 -> NPC 通过 readStep 看到透明盒中完好密信但无法隔盒取信 ===
  const actions = new FrontendActions(runtimeV2)
  const viewBeforeOpen = projectPlayerView(await runtimeV2.state())
  const openAction = viewBeforeOpen.actions.find(a => a.label === '用钥匙打开橡木柜')
  expect(openAction).toBeDefined()
  await actions.perform(
    frontendActionRequest({
      operation: 'perform',
      requestId: 'm3-open-cabinet',
      actionId: 'm3-open-cabinet-act',
      payload: { optionId: openAction!.id },
    }),
  )

  // 同行 NPC 发起不耗回合的只读 readStep 查看透明木盒与密信组件
  allowNpcInspect = true
  await runtimeV2.submit('阿诚，帮我看看打开的柜子里那个透明木盒，里面是什么？')
  expect(npcInspectTriggered).toBe(true)
  expect(continuationToolContents).toHaveLength(2)
  const parsedToolReceipts = continuationToolContents.map(text => JSON.parse(text) as WorldJsonObject)
  expect(parsedToolReceipts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        status: 'accepted',
        value: expect.objectContaining({
          open: false,
          transparent: true,
          reachable: false,
          items: [expect.objectContaining({ entityId: 'entity:secret-letter' })],
        }),
      }),
      expect.objectContaining({
        status: 'accepted',
        value: {
          items: [expect.objectContaining({ key: 'seal', value: 'intact', current: true })],
        },
      }),
    ]),
  )
  const stateAfterNpc = await runtimeV2.state()
  expect(stateAfterNpc.transcript.some(line => line.text.includes('透明木盒看到里面有一封完好的密信'))).toBe(true)

  // 玩家尝试隔着关闭的透明盒盖直接取信 -> 被 Core/Gameplay 物理容器遮挡护栏拒绝，密信仍在盒内
  const viewAfterOpen = projectPlayerView(stateAfterNpc)
  const takeLetter = viewAfterOpen.actions.find(a => a.label === '隔着盒盖取出密信')
  expect(takeLetter).toBeDefined()
  await expect(
    actions.perform(
      frontendActionRequest({
        operation: 'perform',
        requestId: 'm3-take-letter-blocked',
        actionId: 'm3-take-letter-blocked-act',
        payload: { optionId: takeLetter!.id },
      }),
    ),
  ).rejects.toThrow()
  const checkBlockedStore = new WorldStore(join(f.data, 'world.sqlite'))
  try {
    const idx = worldFactIndex(checkBlockedStore.readEvents(runtimeV2.address))
    expect(idx.object('entity:secret-letter')?.parent).toEqual({ kind: 'entity', id: 'entity:glass-box' })
  } finally {
    checkBlockedStore.close()
  }

  const nodeV2 = await runtimeV2.saveNode('升级后开柜看盒')
  expect(nodeV2.packHash).toBe(rev2Compiled.packHash)
  expect(nodeV2.worldId).toBe(permanentWorldId)
  await runtimeV2.close()

  // === 5. 回到升级前故事节点 nodeV1 分叉，严格按 Rev 1 旧修订恢复（只见旧柜子，不见透明盒与密信） ===
  const forkDir = join(f.root, 'fork-from-v1')
  restoreStoryNode(f.data, nodeV1.id, forkDir, rev2Compiled.packHash, { allowRevisionRestore: true })
  expect(existsSync(join(forkDir, 'rebuild-memory.json'))).toBe(true)

  const rev1PackFromStore = revisions.resolvePackDirectory(nodeV1.packHash)
  expect(rev1PackFromStore).toBeDefined()
  allowNpcInspect = false
  const forkRuntime = await WorldHostRuntime.create({
    packPath: rev1PackFromStore!,
    dataDirectory: forkDir,
    models,
    revisionStoreDirectory: f.revisionsDir,
    serialScheduling: true,
    storyNodes: true,
  })
  cleanups.push(() => forkRuntime.close())

  expect(forkRuntime.address.worldId).toBe(permanentWorldId)
  const forkStore = new WorldStore(join(forkDir, 'world.sqlite'))
  try {
    const forkRevs = forkStore.manifestRevisions(forkRuntime.address)
    expect(forkRevs).toHaveLength(1)
    expect(forkRevs[0]!.packHash).toBe(rev1Compiled.packHash)
    const forkFacts = worldFactIndex(forkStore.readEvents(forkRuntime.address))
    expect(forkFacts.object('entity:cabinet')).toBeDefined()
    expect(forkFacts.object('entity:glass-box')).toBeUndefined()
    expect(forkFacts.object('entity:secret-letter')).toBeUndefined()
  } finally {
    forkStore.close()
  }
  const forkView = projectPlayerView(await forkRuntime.state())
  expect(forkView.actions.some(a => a.label === '用钥匙打开橡木柜')).toBe(false)
  await forkRuntime.submit('在旧分支里继续沿着原来的故事往前走。')
  await forkRuntime.close()

  // === 6. 跨修订单节点分享验证：Rev 1 与 Rev 2 节点在修订库支持下均可独立导出与导入 ===
  const exportV1Path = join(f.root, 'v1.perspectra-story')
  const exportV2Path = join(f.root, 'v2.perspectra-story')
  const resolver = { resolveRevisionPack: (hash: string) => revisions.resolvePackDirectory(hash) }
  await exportStoryNode(f.data, nodeV1.id, exportV1Path, f.pack, undefined, resolver)
  await exportStoryNode(f.data, nodeV2.id, exportV2Path, f.pack, undefined, resolver)

  const importedInstances = join(f.root, 'imported-instances')
  mkdirSync(importedInstances)
  // 无修订库时，用 Rev 2 包直接导入 Rev 1 分享文件必须拒绝
  await expect(importStoryNode(exportV1Path, importedInstances, f.pack, rev2Compiled.packHash)).rejects.toThrow()
  // 有修订库时，Rev 1 与 Rev 2 节点均可无损导入
  const importedV1 = await importStoryNode(
    exportV1Path,
    importedInstances,
    f.pack,
    rev2Compiled.packHash,
    undefined,
    resolver,
  )
  const importedV2 = await importStoryNode(
    exportV2Path,
    importedInstances,
    f.pack,
    rev2Compiled.packHash,
    undefined,
    resolver,
  )
  expect(importedV1.node.packHash).toBe(rev1Compiled.packHash)
  expect(importedV2.node.packHash).toBe(rev2Compiled.packHash)
}, 120_000)
