import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { worldFactIndex } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import { frontendActionRequest, playerViewPatch } from '@perspectra/frontend'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { FrontendActions, projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { createCharacterWorldQueries } from '../../apps/host/src/runtime/character-world-queries.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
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

/** 构造包含有限出口、三层嵌套容器、动态模板和对象/地点组件的 M2 端到端世界包。 */
function m2DynamicWorldFixture() {
  const root = mkdtempSync(join(tmpdir(), 'v2-m2-e2e-'))
  const pack = join(root, 'pack')
  const data = join(root, 'data')
  cpSync(packFixture('rpg-pack'), pack, { recursive: true })
  mkdirSync(data)
  const edit = (pack: string) => {
    // 1. 有限出口拓扑：inn <-> road <-> ruins（禁止从 inn 直达 ruins）
    const locationsPath = join(pack, 'locations.json')
    const locationsDoc = JSON.parse(readFileSync(locationsPath, 'utf8')) as {
      schemaVersion: string
      locations: { locationId: string; name: string; exits?: string[] }[]
    }
    const rooms = [
      { locationId: 'location:inn', name: '旅店', exits: ['location:road'] },
      { locationId: 'location:road', name: '山路', exits: ['location:inn', 'location:ruins'] },
      { locationId: 'location:ruins', name: '遗迹', exits: ['location:road'] },
    ]
    locationsDoc.locations = rooms
    writeFileSync(locationsPath, JSON.stringify(locationsDoc, null, 2) + '\n')

    // 同步场景与角色地点，只保留以上三个房间
    const charsPath = join(pack, 'characters.json')
    const charsDoc = JSON.parse(readFileSync(charsPath, 'utf8')) as {
      schemaVersion: string
      characters: { characterId: string; initialLocationId: string }[]
    }
    for (const ch of charsDoc.characters) {
      ch.initialLocationId = ch.characterId === PLAYER || ch.characterId === NPC ? 'location:inn' : 'location:ruins'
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

    // 2. 实体：关闭不透明柜子 -> 关闭透明木盒 -> 私密信件 + 动态礼物模板
    const entitiesPath = join(pack, 'entities.json')
    writeFileSync(
      entitiesPath,
      JSON.stringify(
        {
          schemaVersion: 'worldpack-entities/v2',
          templates: [
            {
              templateId: 'gift-parcel',
              kind: '系着丝带的木盒',
              name: '神秘礼盒',
              access: { open: true, transparent: false },
            },
            {
              templateId: 'gift-token',
              kind: '刻字铜牌',
              name: '铜牌',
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
              kind: '玻璃盒',
              name: '透明玻璃盒',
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

    // 3. 挂载 M2 原生 Gameplay 模块（组件 + 容器开关 + 动态创建/换父/销毁）
    mkdirSync(join(pack, 'scripts'), { recursive: true })
    writeFileSync(
      join(pack, 'scripts/gameplay.cjs'),
      `
module.exports = {
  id: 'm2-dynamic-demo',
  version: '1',
  dataVersion: 1,
  requiredServices: ['status'],
  configSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  physicalEffects: {
    characters: ['character:player'],
    entities: ['entity:cabinet', 'entity:glass-box', 'entity:secret-letter'],
    containers: ['entity:cabinet', 'gift-parcel'],
    createTemplates: ['gift-parcel', 'gift-token'],
    removeTemplates: ['gift-parcel', 'gift-token'],
  },
  components: [
    {
      key: 'seal',
      label: '封口状态',
      scope: 'entity',
      type: 'string',
      entityIds: ['entity:secret-letter'],
      alwaysKnown: false,
    },
    {
      key: 'weather',
      label: '天气',
      scope: 'location',
      type: 'string',
      locationIds: ['location:inn'],
      alwaysKnown: true,
    },
  ],
  operations: [
    {
      id: 'm2:open-cabinet',
      argumentSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      resultSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
      offer: ({ locationId }) => locationId === 'location:inn'
        ? [{ id: 'open:cabinet', label: '打开橡木柜', targetId: 'entity:cabinet', parameters: {} }]
        : [],
      resolve: ({ actorId }) => ({
        status: 'accepted',
        outcome: { ok: true },
        effects: [
          { kind: 'object', op: 'set-access', entityId: 'entity:cabinet', open: true },
          {
            kind: 'component',
            changes: [
              { target: { kind: 'entity', id: 'entity:secret-letter' }, key: 'seal', value: 'intact' },
              { target: { kind: 'location', id: 'location:inn' }, key: 'weather', value: 'rain' },
            ],
            reveals: [
              { observerId: actorId, target: { kind: 'entity', id: 'entity:secret-letter' }, key: 'seal' },
              { observerId: 'character:cheng', target: { kind: 'entity', id: 'entity:secret-letter' }, key: 'seal' },
            ],
          },
        ],
      }),
      ui: { label: '打开橡木柜', group: '探索', targetKind: 'entity' },
    },
    {
      id: 'm2:close-cabinet',
      argumentSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      resultSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
      offer: ({ locationId }) => locationId === 'location:inn'
        ? [{ id: 'close:cabinet', label: '关上橡木柜', targetId: 'entity:cabinet', parameters: {} }]
        : [],
      resolve: () => ({
        status: 'accepted',
        outcome: { ok: true },
        effects: [
          { kind: 'object', op: 'set-access', entityId: 'entity:cabinet', open: false },
          // 关上后暗中改写封口状态，不揭示：验证失权即降级不泄露隐藏变化
          {
            kind: 'component',
            changes: [{ target: { kind: 'entity', id: 'entity:secret-letter' }, key: 'seal', value: 'broken' }],
          },
        ],
      }),
      ui: { label: '关上橡木柜', group: '探索', targetKind: 'entity' },
    },
    {
      id: 'm2:spawn-gift',
      argumentSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      resultSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
      offer: ({ locationId }) => locationId === 'location:inn'
        ? [{ id: 'spawn:gift', label: '收下礼盒', targetId: 'location:inn', parameters: {} }]
        : [],
      resolve: () => ({
        status: 'accepted',
        outcome: { ok: true },
        effects: [
          { kind: 'object', op: 'create', templateId: 'gift-parcel', parent: { kind: 'location', id: 'location:inn' } },
        ],
      }),
      ui: { label: '收下礼盒', group: '探索', targetKind: 'location' },
    },
    {
      id: 'm2:remove-entity',
      argumentSchema: {
        type: 'object',
        properties: { entityId: { type: 'string', minLength: 1 } },
        required: ['entityId'],
        additionalProperties: false,
      },
      resultSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
      offer: ({ locationId }) => locationId === 'location:inn'
        ? [{ id: 'remove:any', label: '清理物品', targetId: 'location:inn', parameters: {} }]
        : [],
      resolve: ({ parameters }) => ({
        status: 'accepted',
        outcome: { ok: true },
        effects: [{ kind: 'object', op: 'remove', entityId: parameters.entityId }],
      }),
      ui: { label: '清理物品', group: '探索', targetKind: 'location' },
    },
  ],
}
`,
    )

    // 4. 更新 worldpack.source.json：关闭 rpg 插件改挂自定义 gameplay.cjs，并移除旧 status.js（实体已替换）
    const sourcePath = join(pack, 'worldpack.source.json')
    const sourceDoc = JSON.parse(readFileSync(sourcePath, 'utf8'))
    sourceDoc.plugins = {}
    sourceDoc.assetFiles = (sourceDoc.assetFiles as string[]).filter(
      file => file !== 'rpg.json' && file !== 'scripts/status.js',
    )
    sourceDoc.assetFiles.push('scripts/gameplay.cjs')
    sourceDoc.scripts = { gameplay: { entry: 'scripts/gameplay.cjs', config: {} } }
    writeFileSync(sourcePath, JSON.stringify(sourceDoc, null, 2) + '\n')
  }
  edit(pack)
  return { root, pack, data }
}

it('runs full M2 closed loop: finite exits, nested containers, components, core-physical readStep, dynamic spawn/remove, and PlayerView', async () => {
  const f = m2DynamicWorldFixture()
  cleanups.push(() => rmSync(f.root, { recursive: true, force: true, maxRetries: 3 }))

  const inputs: WorldJsonObject[] = []
  const toolNamesSeen: string[][] = []
  const continuationToolContents: string[] = []
  let npcReadTriggered = false
  const provider = await startFakeProvider('openai', call => {
    const input = resolveInput(call.body) as WorldJsonObject
    if (Array.isArray(input.evidence)) return { tool: { updates: [] } }
    inputs.push(input)
    const tools = Array.isArray(call.body.tools)
      ? (call.body.tools as { function?: { name?: string } }[])
          .map(item => item.function?.name)
          .filter((name): name is string => typeof name === 'string')
      : []
    toolNamesSeen.push(tools)
    const ctx = (input.context as WorldJsonObject | undefined) ?? input
    const actorId = (ctx.character as WorldJsonObject | undefined)?.characterId
    // 同行 NPC 收到玩家提醒后，真实发起一次只读 readStep（不耗 perform），续步看到回执后发表对白
    if (actorId === NPC && !npcReadTriggered && tools.includes('inspect_container')) {
      npcReadTriggered = true
      return {
        calls: [
          { name: 'inspect_container', args: { entityId: 'entity:glass-box' } },
          { name: 'inspect_target', args: { targetKind: 'entity', targetId: 'entity:secret-letter' } },
        ],
      }
    }
    if (actorId === NPC && input.continuation === true) {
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
              segments: [{ type: 'speech', text: '玻璃盒里有一封完好的密信，但盒盖还关着。' }],
              endTurn: true,
            },
          },
        ],
      }
    }
    return { text: 'abstain' }
  })
  cleanups.push(() => provider.close())
  const runtime = await WorldHostRuntime.create({
    packPath: f.pack,
    dataDirectory: f.data,
    models: fakeModels(provider.endpoint, 'openai', 'fixture', 'fixture-key', 'official'),
    timeoutMs: 5000,
  })
  cleanups.push(() => runtime.close())
  const readEvents = () => {
    const s = new WorldStore(join(f.data, 'world.sqlite'))
    try {
      return s.readEvents(runtime.address)
    } finally {
      s.close()
    }
  }
  const world = {
    runtime,
    inputs,
    events: readEvents,
    move: (locationId: string) => runtime.submit('/act move ' + JSON.stringify({ locationId })),
  }
  const actions = new FrontendActions(world.runtime)
  let reqSeq = 0
  const performLabel = async (label: string, extraArgs?: WorldJsonObject) => {
    const view = projectPlayerView(await world.runtime.state())
    const option = view.actions.find(row => row.label === label)
    expect(option, `missing action ${label}`).toBeTruthy()
    return actions.perform(
      frontendActionRequest({
        requestId: 'm2-req-' + ++reqSeq,
        actionId: 'm2-act-' + reqSeq,
        operation: 'perform',
        payload: { optionId: option!.id, ...(extraArgs ? { arguments: extraArgs } : {}) },
      }),
    )
  }

  // 1. 初始状态：关闭不透明柜子内物体不可见，有限出口仅暴露山路（不含遗迹）
  const initialView = projectPlayerView(await world.runtime.state())
  expect(initialView.items?.map(item => item.id)).toEqual(['entity:cabinet'])
  expect(initialView.items?.[0]).toMatchObject({
    id: 'entity:cabinet',
    access: { open: false, transparent: false },
  })
  const initialMoves = initialView.actions.filter(row => row.kind === 'move').map(row => row.label)
  expect(initialMoves.some(label => label.includes('山路'))).toBe(true)
  expect(initialMoves.some(label => label.includes('遗迹'))).toBe(false)

  // 强制尝试跨出口移动到遗迹应被 Core 拒绝，不落盘 character.moved
  const illegalMove = await world.move('location:ruins')
  expect(illegalMove.error).toBe(false)
  expect(
    world
      .events()
      .some(e => e.eventType === 'character.moved' && (e.data as WorldJsonObject).toLocationId === 'location:ruins'),
  ).toBe(false)

  // 2. 打开橡木柜：玩家看到透明玻璃盒与盒内密信（但密信 reachable=false），并获知组件 seal=intact 与 weather=rain
  const afterOpen = await performLabel('打开橡木柜')
  const openPatch = playerViewPatch(initialView, afterOpen)
  expect(openPatch).not.toBeNull()
  expect(openPatch?.items).toBeDefined()
  expect(openPatch?.components).toBeDefined()
  const byId = new Map((afterOpen.items ?? []).map(item => [item.id, item]))
  expect(byId.get('entity:cabinet')?.access).toEqual({ open: true, transparent: false })
  expect(byId.get('entity:glass-box')).toMatchObject({
    parent: { kind: 'entity', id: 'entity:cabinet' },
    access: { open: false, transparent: true },
    reachable: true,
  })
  expect(byId.get('entity:secret-letter')).toMatchObject({
    parent: { kind: 'entity', id: 'entity:glass-box' },
    reachable: false,
  })
  expect(afterOpen.components).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        target: { kind: 'entity', id: 'entity:secret-letter' },
        key: 'seal',
        value: 'intact',
        current: true,
      }),
      expect.objectContaining({
        target: { kind: 'location', id: 'location:inn' },
        key: 'weather',
        value: 'rain',
        current: true,
      }),
    ]),
  )

  // 3. 验证 NPC 的只读物理 readStep（inspect_container / inspect_target）：透明关闭盒可见但不可直取，组件详情可读
  const store = new WorldStore(join(f.data, 'world.sqlite'))
  try {
    const headSeq = store.head(world.runtime.address).headSeq
    const queries = createCharacterWorldQueries(store, world.runtime.address)
    const boxRead = await queries.get('inspect_container')!.read({
      actorId: brandId(NPC, 'CharacterId'),
      branchId: world.runtime.address.branchId,
      asOfWorldSeq: headSeq,
      runtimeEpoch: store.runtimeEpoch(world.runtime.address)!,
      args: { entityId: 'entity:glass-box' },
      signal: AbortSignal.timeout(5000),
    })
    expect(boxRead.physicalProof).toEqual({
      kind: 'visible-container',
      targetKind: 'entity',
      targetId: 'entity:glass-box',
      asOfWorldSeq: headSeq,
    })
    expect(boxRead.value).toMatchObject({
      open: false,
      transparent: true,
      reachable: false,
      items: [expect.objectContaining({ entityId: 'entity:secret-letter', kind: '火漆信封' })],
    })

    const letterRead = await queries.get('inspect_target')!.read({
      actorId: brandId(NPC, 'CharacterId'),
      branchId: world.runtime.address.branchId,
      asOfWorldSeq: headSeq,
      runtimeEpoch: store.runtimeEpoch(world.runtime.address)!,
      args: { targetKind: 'entity', targetId: 'entity:secret-letter' },
      signal: AbortSignal.timeout(5000),
    })
    expect(letterRead.value).toEqual({ items: [{ key: 'seal', value: 'intact' }] })
  } finally {
    store.close()
  }

  // 让玩家向同行 NPC 说话触发其真实 native_multi 回合：
  // 1) 静态工具表按需包含 inspect_container / inspect_target；
  // 2) NPC 通过 Core 复验的只读 readStep 检视玻璃盒与密信组件，续步读取回执并成功发言
  const spoke = await world.runtime.submit(
    '/act speak {"text":"看看柜子里的玻璃盒和里面的信。","scope":"scene_public"}',
  )
  expect(spoke.error).toBe(false)
  expect(npcReadTriggered).toBe(true)
  expect(toolNamesSeen.some(names => names.includes('inspect_container') && names.includes('inspect_target'))).toBe(
    true,
  )
  const npcInputs = world.inputs.filter(input => {
    const ctx = (input.context as WorldJsonObject | undefined) ?? input
    return (ctx.character as WorldJsonObject | undefined)?.characterId === NPC
  })
  expect(npcInputs.length).toBeGreaterThanOrEqual(2)
  const continuedNpc = npcInputs.find(input => input.continuation === true)
  expect(continuedNpc).toBeDefined()
  const npcContext = (continuedNpc!.context as WorldJsonObject | undefined) ?? continuedNpc!
  expect(npcContext.knownComponents).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        target: { kind: 'entity', id: 'entity:secret-letter' },
        key: 'seal',
        value: 'intact',
        current: true,
      }),
    ]),
  )
  // native_multi 续步通过标准 role: 'tool' 消息原样交付物理只读回执，不重复塞入上下文正文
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
  expect(
    world
      .events()
      .some(
        e =>
          e.eventType === 'character.speak' &&
          (e.data as WorldJsonObject).characterId === NPC &&
          JSON.stringify(e.data).includes('密信'),
      ),
  ).toBe(true)

  // 4. 关上橡木柜并暗中改写 seal=broken：验证失权即降级，绝不泄露 broken
  const afterClose = await performLabel('关上橡木柜')
  expect(afterClose.items?.map(item => item.id)).toEqual(['entity:cabinet'])
  const degradedSeal = afterClose.components?.find(
    row => row.target.kind === 'entity' && row.target.id === 'entity:secret-letter' && row.key === 'seal',
  )
  expect(degradedSeal).toMatchObject({ value: 'intact', current: false })

  // 关柜后 NPC 再次用 inspect_container 查玻璃盒必须返回空且无 physicalProof
  const storeAfterClose = new WorldStore(join(f.data, 'world.sqlite'))
  try {
    const headSeq = storeAfterClose.head(world.runtime.address).headSeq
    const queries = createCharacterWorldQueries(storeAfterClose, world.runtime.address)
    const hiddenRead = await queries.get('inspect_container')!.read({
      actorId: brandId(NPC, 'CharacterId'),
      branchId: world.runtime.address.branchId,
      asOfWorldSeq: headSeq,
      runtimeEpoch: storeAfterClose.runtimeEpoch(world.runtime.address)!,
      args: { entityId: 'entity:glass-box' },
      signal: AbortSignal.timeout(5000),
    })
    expect(hiddenRead.value).toEqual({ items: [] })
    expect(hiddenRead.physicalProof).toBeUndefined()
  } finally {
    storeAfterClose.close()
  }

  // 5. 动态生成礼盒（无指纹 ID）与销毁（墓碑）
  const afterSpawn = await performLabel('收下礼盒')
  const factsAfterSpawn = worldFactIndex(world.events())
  const dynamicGift = factsAfterSpawn.objects().find(item => item.templateId === 'gift-parcel')
  expect(dynamicGift).toBeDefined()
  expect(dynamicGift!.entityId).not.toContain('gift-parcel')
  expect(afterSpawn.items?.some(item => item.id === dynamicGift!.entityId && item.name === '神秘礼盒')).toBe(true)

  // 销毁空礼盒后应成为墓碑并从 PlayerView 消失
  const afterRemove = await performLabel('清理物品', { entityId: dynamicGift!.entityId })
  expect(afterRemove.items?.some(item => item.id === dynamicGift!.entityId)).toBe(false)
  const factsAfterRemove = worldFactIndex(world.events())
  expect(factsAfterRemove.object(dynamicGift!.entityId)).toBeUndefined()
  expect(factsAfterRemove.isTombstone(dynamicGift!.entityId)).toBe(true)

  // 6. 沿合法有限出口移动：旅店 -> 山路 -> 遗迹
  const toRoad = await world.move('location:road')
  expect(toRoad.error).toBe(false)
  expect(worldFactIndex(world.events()).location(PLAYER)).toBe('location:road')
  const toRuins = await world.move('location:ruins')
  expect(toRuins.error).toBe(false)
  expect(worldFactIndex(world.events()).location(PLAYER)).toBe('location:ruins')
}, 90_000)
