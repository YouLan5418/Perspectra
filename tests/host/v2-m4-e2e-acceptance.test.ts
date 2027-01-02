import { Context } from '@deepseek-ai/cordis'
import { deterministicEntityId } from '@perspectra/core'
import { currentSceneDecisionStates, worldFactIndex } from '@perspectra/core/kernel'
import { WorldStore, type ComponentChange } from '@perspectra/core/store'
import { playerViewPatch } from '@perspectra/frontend'
import { defineGameplay, type ContentGenerator, type GameplayEffect } from '@perspectra/sdk'
import { type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  EXTERNAL_CHECKPOINTS_FILE,
  externalCheckpointDigest,
  RESTORE_CHECKPOINTS_FILE,
} from '../../apps/host/src/external-checkpoints.ts'
import { HostCapabilities, type CapabilityWorld } from '../../apps/host/src/host-capabilities.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import type { HostAction } from '../../apps/host/src/runtime/http-server.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { startDecisionStub } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

const PLAYER = 'character:player'
const ALLY = 'character:companion'
const FRONT = 'location:front-room'
const BACK = 'location:back-room'
const CAPABILITY = 'demo-device'
const VERSION = '0.1.0'

/** 构造同时具备到期领域结算插件与双通道外部游戏能力的真实 World Pack。 */
function prepareM4Pack() {
  const root = mkdtempSync(join(tmpdir(), 'v2-m4-e2e-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  const pack = join(root, 'pack')
  cpSync(packFixture('plugin-capabilities-demo'), pack, { recursive: true })

  const read = (file: string) => JSON.parse(readFileSync(join(pack, file + '.json'), 'utf8'))
  const save = (file: string, data: object) => writeFileSync(join(pack, file + '.json'), JSON.stringify(data, null, 2))

  // 启用自定义农园到期结算插件配置
  const source = read('worldpack.source')
  source.plugins = { ...source.plugins, farm: { version: '1', config: 'farm.json' } }
  source.assetFiles = [...(source.assetFiles as string[]), 'farm.json']
  save('worldpack.source', source)
  save('farm', { enabled: true })

  // 配置受控私有观察与语义回执白名单
  const plugins = read('plugins')
  Object.assign(plugins.modules[0].capabilities[0], {
    observations: [{ type: 'external.private@1', location: FRONT, audience: 'private', wakeCharacters: [ALLY] }],
    asyncReceipts: [
      {
        method: 'queue',
        onReceipt: true,
        deadlineMs: 1000,
        dataSchema: { type: 'object' },
        createTemplates: ['gift'],
        removeTemplates: ['gift'],
        containers: ['gift'],
        componentKeys: ['seal'],
        allowMoveActors: true,
      },
    ],
  })
  save('plugins', plugins)

  // 让插件模块透传回执 data，并暴露 locomotion (queue) 与 speech (confirm) 两条独立通道
  const scriptPath = join(pack, 'plugins/greetings.js')
  writeFileSync(
    scriptPath,
    readFileSync(scriptPath, 'utf8').replace(
      'globalThis.packPlugin = {',
      'globalThis.packPlugin = { onReceipt(_truth, _actor, _op, receipt) { return receipt.data },',
    ),
  )

  // 配置模板、篮子容器与有限出口
  const entities = read('entities')
  entities.templates = [
    { templateId: 'fruit', kind: '成熟果实' },
    { templateId: 'gift', kind: '外部礼盒', access: { open: true, transparent: false } },
  ]
  entities.entities.push({
    entityId: 'entity:basket',
    locationId: FRONT,
    kind: '采摘篮',
    access: { open: false, transparent: false },
  })
  save('entities', entities)

  const locations = read('locations')
  locations.locations[0].exits = [BACK]
  save('locations', locations)

  // 在相邻房间放一名到场见证者
  const characters = read('characters')
  const scenes = read('scenes')
  characters.characters.push({
    ...characters.characters[1],
    characterId: 'character:arrival',
    displayName: '到场见证者',
    initialLocationId: BACK,
  })
  const backScene = scenes.scenes.find((s: { locationId: string }) => s.locationId === BACK)
  backScene.lifecycle = 'active'
  backScene.participantIds.push('character:arrival')
  save('characters', characters)
  save('scenes', scenes)

  return { root, pack }
}

/** 原生到期领域结算插件：随逻辑时钟推进，作物从 seed -> ripe，并自动开篮、结果并把果实系统级装入篮子。 */
function farmGenerator(): ContentGenerator {
  const field = { kind: 'location', id: FRONT } as const
  const basket = 'entity:basket'
  const definition = defineGameplay<WorldJsonObject, WorldJsonObject, WorldJsonValue>()({
    id: 'farm',
    version: '1',
    dataVersion: 1,
    requiredServices: ['status'],
    operations: [],
    configSchema: {
      type: 'object',
      properties: { enabled: { type: 'boolean' } },
      required: ['enabled'],
      additionalProperties: false,
    },
    components: [
      {
        key: 'crop-stage',
        label: '作物阶段',
        type: 'string',
        scope: 'location',
        alwaysKnown: true,
        schema: { type: 'string', enum: ['seed', 'growing', 'ripe'] },
      },
    ],
    physicalEffects: {
      characters: [],
      entities: [],
      containers: [basket],
      createTemplates: ['fruit'],
    },
    onTimeElapsed: ({ world, fromTime, toTime }) => {
      const stage = (world.components as ComponentChange[]).find(c => c.key === 'crop-stage')?.value
      const effects: GameplayEffect[] = []
      if (!stage && toTime >= 2) {
        effects.push({ kind: 'component', changes: [{ target: field, key: 'crop-stage', value: 'seed' }] })
      } else if (stage === 'seed' && toTime >= 6) {
        // 利用确定性 actionId 预测本批新建果实 ID，并在同批开篮后系统级 reparent 装篮
        const entities = world.entities as { entityId: string; access?: { open: boolean } }[]
        const basketOpen = entities.find(e => e.entityId === basket)?.access?.open === true
        if (!basketOpen) effects.push({ kind: 'object', op: 'set-access', entityId: basket, open: true })
        effects.push({ kind: 'component', changes: [{ target: field, key: 'crop-stage', value: 'ripe' }] })
        effects.push({
          kind: 'object',
          op: 'create',
          templateId: 'fruit',
          parent: field,
          externalRef: { capability: 'native-farm', externalId: `harvest:${fromTime}->${toTime}` },
        })
      }
      return effects
    },
  })
  return {
    id: 'farm',
    version: '1',
    configFile: 'farm.json',
    dataVersion: 1,
    generate: () => ({ gameplay: [definition] }),
  }
}

function createMockExternalGame(options: { readonly supportsCheckpoint: boolean }) {
  const ctx = new Context()
  cleanup.push(async () => {
    await ctx.fiber.dispose()
  })
  const capabilities = new HostCapabilities(ctx)
  let boundWorld!: CapabilityWorld
  let worldEpoch = 'epoch-0'
  const snapshots = new Map<string, string>()
  const restoredCalls: { checkpointId: string; token: string }[] = []
  const queuedActionIds: string[] = []
  const confirmedMessages: string[] = []

  capabilities.register({
    id: CAPABILITY,
    version: VERSION,
    ...(options.supportsCheckpoint ? { supportsCheckpoint: true } : {}),
    methods: {
      queue: {
        effect: 'external',
        conflictResources: ['locomotion'],
        arguments: { type: 'object' },
        result: { type: 'object' },
      },
      confirm: {
        effect: 'external',
        conflictResources: ['speech'],
        arguments: { type: 'object' },
        result: { type: 'object' },
      },
    },
    open: async world => {
      boundWorld = world
      return {
        invoke: async (method, args, actorId, _signal, actionId) => {
          if (method === 'queue') {
            queuedActionIds.push(actionId!)
            worldEpoch = 'epoch-moved-' + queuedActionIds.length
            return { completion: 'queued', data: {} }
          }
          confirmedMessages.push(String((args as WorldJsonObject).message ?? 'ok'))
          worldEpoch = 'epoch-spoken-' + confirmedMessages.length
          return { completion: 'completed', data: { confirmed: true, actorId } }
        },
        ...(options.supportsCheckpoint
          ? {
              checkpoint: {
                capture: async checkpointId => {
                  const token = `tok:${checkpointId}:${worldEpoch}`
                  snapshots.set(token, worldEpoch)
                  return {
                    token,
                    digest: externalCheckpointDigest({ capability: CAPABILITY, version: VERSION, checkpointId, token }),
                  }
                },
                restore: async (checkpointId, token) => {
                  const saved = snapshots.get(token)
                  if (!saved) throw new Error('unknown external checkpoint token')
                  worldEpoch = saved
                  restoredCalls.push({ checkpointId, token })
                },
              },
            }
          : {}),
        close: async () => {},
      }
    },
  })

  return {
    capabilities,
    get world() {
      return boundWorld
    },
    get epoch() {
      return worldEpoch
    },
    set epoch(value: string) {
      worldEpoch = value
    },
    queuedActionIds,
    confirmedMessages,
    restoredCalls,
  }
}

it('M4 端到端闭环：到期结算 + 时钟投影 + 冲突资源不连坐 + 私有唤醒 + 语义回执去重 + 协同检查点回滚', async () => {
  const { root, pack } = prepareM4Pack()
  const saveDir = join(root, 'save')
  const restoredDir = join(root, 'restored')
  mkdirSync(saveDir, { recursive: true })
  mkdirSync(restoredDir, { recursive: true })

  const stub = await startDecisionStub()
  cleanup.push(() => stub.close())

  const external = createMockExternalGame({ supportsCheckpoint: true })
  const composition = assembleRoleplay({
    content: [farmGenerator()],
    packPlugins: [{ id: 'farm', version: '1', configFile: 'farm.json' }],
  })

  const openRuntime = async (dataDirectory: string, capabilities: HostCapabilities) => {
    const runtime = await WorldHostRuntime.create({
      packPath: pack,
      dataDirectory,
      models: stub.models,
      composition,
      capabilities,
      storyNodes: false,
      tailBackup: false,
    })
    return runtime
  }

  const runtime = await openRuntime(saveDir, external.capabilities)
  let closed = false
  const closeMain = async () => {
    if (!closed) {
      closed = true
      await runtime.close()
    }
  }
  cleanup.push(closeMain)

  // 1. 原生到期领域结算与世界时钟投影
  expect(await runtime.logicalTime()).toBe(0)
  const view0 = projectPlayerView(await runtime.state())
  expect(view0.logicalTime).toBeUndefined()

  const stateAt2 = await runtime.advanceLogicalTime(2)
  expect(await runtime.logicalTime()).toBe(2)
  expect(stateAt2.logicalTime).toBe(2)
  const view2 = projectPlayerView(stateAt2)
  expect(view2.logicalTime).toBe(2)
  expect(playerViewPatch(view0, view2)).toMatchObject({ logicalTime: 2 })

  const stateAt6 = await runtime.advanceLogicalTime(6)
  expect(stateAt6.logicalTime).toBe(6)
  const view6 = projectPlayerView(stateAt6)
  expect(playerViewPatch(view2, view6)).toMatchObject({ logicalTime: 6 })
  // 验证农田成熟果实与开篮事件已真实落盘
  const readEvents = (dir: string) => {
    const store = new WorldStore(join(dir, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address)
    } finally {
      store.close()
    }
  }
  const factsAfterClock = worldFactIndex(readEvents(saveDir))
  expect(factsAfterClock.object('entity:basket')?.access?.open).toBe(true)
  expect(factsAfterClock.objectByExternalRef('native-farm', 'harvest:2->6')).toMatchObject({
    templateId: 'fruit',
    parent: { kind: 'location', id: FRONT },
  })

  // 2. 绑定主体私有观察严格隔离与同事务原子唤醒
  const obsReceipt = await external.world.submitObservation!({
    id: 'priv-obs-1',
    type: 'external.private@1',
    text: '耳麦密语：宝箱口令是青松。',
    privateRecipientId: ALLY,
    stimulateCharacterIds: [ALLY],
  })
  expect(obsReceipt).toMatchObject({ admission: 'accepted' })
  const privateObservations = readEvents(saveDir).filter(
    event =>
      event.eventType === 'observation.upsert' &&
      ((event.data as WorldJsonObject).value as WorldJsonObject)?.content &&
      (((event.data as WorldJsonObject).value as WorldJsonObject).content as WorldJsonObject)
        .externalObservationType === 'external.private@1',
  )
  expect(privateObservations).toHaveLength(1)
  expect(((privateObservations[0]!.data as WorldJsonObject).value as WorldJsonObject).observerId).toBe(ALLY)

  // 3. 冲突资源级并发与不连坐隔离：发起 locomotion(queue) 并使其超时隔离，验证 speech(confirm) 仍放行可执行
  const findAction = async (suffix: string): Promise<HostAction | undefined> => {
    const state = await runtime.state()
    for (const affordance of state.availableActions ?? []) {
      for (const option of affordance.interactions ?? []) {
        const id = (option.definitionRef as WorldJsonObject | undefined)?.id
        if (
          typeof id === 'string' &&
          id === 'status:' + suffix &&
          option.targetRef !== undefined &&
          option.definitionRef !== undefined &&
          typeof option.bindingId === 'string'
        ) {
          return {
            actionType: 'interact',
            parameters: {
              targetRef: option.targetRef,
              definitionRef: option.definitionRef,
              bindingId: option.bindingId,
              arguments: {},
            },
          }
        }
      }
    }
    return undefined
  }

  const queueAction = await findAction('greetings-queue')
  expect(queueAction).toBeDefined()
  await runtime.perform(queueAction!)
  expect(external.queuedActionIds).toHaveLength(1)
  const firstActionId = external.queuedActionIds[0]!

  // 推进超过 1000ms deadline 让 locomotion 通道进入超时隔离
  await new Promise(resolve => setTimeout(resolve, 1100))

  // 此时 locomotion 操作被拦截，但 speech(confirm) 操作仍可见且可真实提交
  expect(await findAction('greetings-queue')).toBeUndefined()
  const confirmAction = await findAction('greetings-confirm')
  expect(confirmAction).toBeDefined()
  await runtime.perform(confirmAction!)
  expect(external.confirmedMessages).toHaveLength(1)

  // 在未结清外部行动存在期间，禁止保存协同检查点
  expect(runtime.supportsHistoryRestore()).toBe(false)

  // 4. 语义回执映射（带 externalId 创建礼物 + 组件 + 移动场景迁移）与双重幂等去重
  const giftExternalId = 'ext-gift-77'
  const receiptData = {
    objects: [
      { op: 'create', externalId: giftExternalId, templateId: 'gift', parent: { kind: 'character', id: PLAYER } },
    ],
    components: [{ target: { kind: 'entity', externalId: giftExternalId }, key: 'seal', value: '完好' }],
    moves: [{ toLocationId: BACK }],
  }
  const receipt1 = await external.world.submitActionReceipt!({
    actionId: firstActionId,
    outcome: 'applied',
    text: '信使送达礼盒并护送你进入后室。',
    data: receiptData,
  })
  expect(receipt1).toMatchObject({ admission: 'accepted', settlement: 'settled' })

  // 重复回执（相同 receipt / actionId）：幂等 duplicate，不建第二件实体
  const dupReceipt = await external.world.submitActionReceipt!({
    actionId: firstActionId,
    outcome: 'applied',
    text: '信使送达礼盒并护送你进入后室。',
    data: receiptData,
  })
  expect(dupReceipt).toMatchObject({ admission: 'duplicate' })

  // 新 actionId 携带相同 externalId：外部对象 ID 去重，仍不建第二件实体
  const queueAction2 = await findAction('greetings-queue')
  expect(queueAction2).toBeDefined()
  await runtime.perform(queueAction2!)
  const secondActionId = external.queuedActionIds[1]!
  const receipt2 = await external.world.submitActionReceipt!({
    actionId: secondActionId,
    outcome: 'applied',
    text: '重发礼物通知。',
    data: {
      objects: [
        { op: 'create', externalId: giftExternalId, templateId: 'gift', parent: { kind: 'character', id: PLAYER } },
      ],
    },
  })
  expect(receipt2).toMatchObject({ admission: 'accepted', settlement: 'settled' })

  const eventsAfterReceipts = readEvents(saveDir)
  const createdGifts = eventsAfterReceipts.filter(
    e => e.eventType === 'entity.created' && (e.data as WorldJsonObject).templateId === 'gift',
  )
  expect(createdGifts).toHaveLength(1)
  const expectedGiftId = deterministicEntityId({
    actionId: `${firstActionId}:ext:${CAPABILITY}:${giftExternalId}`,
    ordinal: 0,
    sourceModuleId: 'greetings',
  })
  expect(worldFactIndex(eventsAfterReceipts).objectByExternalRef(CAPABILITY, giftExternalId)?.entityId).toBe(
    expectedGiftId,
  )
  // 验证回执移动自动补齐了场景迁移
  const scenesAfterMove = currentSceneDecisionStates(eventsAfterReceipts)
  const backSceneState = [...scenesAfterMove.values()].find(s => s.locationId === BACK)
  expect(backSceneState?.participantIds).toContain(PLAYER)
  expect(backSceneState?.participantIds).toContain('character:arrival')

  // 5. 停写排空式协同检查点保存、后续状态演进与重启自动回滚外部设备
  expect(runtime.supportsHistoryRestore()).toBe(true)
  const epochAtSave = external.epoch
  const savedNode = await runtime.saveNode('外部配对里程碑')
  expect(savedNode.files).toContain(EXTERNAL_CHECKPOINTS_FILE)
  expect(existsSync(join(saveDir, 'story-nodes', savedNode.id, EXTERNAL_CHECKPOINTS_FILE))).toBe(true)

  // 继续执行一次外部写，改变外部游戏状态
  const confirmAgain = await findAction('greetings-confirm')
  await runtime.perform(confirmAgain!)
  expect(external.epoch).not.toBe(epochAtSave)

  await closeMain()

  // 恢复故事节点到新目录，确认生成待回滚标记 restore-checkpoints.json
  restoreStoryNode(saveDir, savedNode.id, restoredDir, savedNode.packHash)
  expect(existsSync(join(restoredDir, RESTORE_CHECKPOINTS_FILE))).toBe(true)

  // 负例：若外部设备不支持检查点，打开待回滚目录必须 fail-closed 拒绝，并保留标记文件
  const nonCheckpoint = createMockExternalGame({ supportsCheckpoint: false })
  await expect(openRuntime(restoredDir, nonCheckpoint.capabilities)).rejects.toThrow(/检查点/)
  expect(existsSync(join(restoredDir, RESTORE_CHECKPOINTS_FILE))).toBe(true)

  // 正例：使用支持检查点的同一外部设备打开恢复目录，自动触发 checkpoint.restore 回滚并清理标记文件
  const reopened = await openRuntime(restoredDir, external.capabilities)
  cleanup.push(() => reopened.close())
  expect(external.restoredCalls).toHaveLength(1)
  expect(external.epoch).toBe(epochAtSave)
  expect(existsSync(join(restoredDir, RESTORE_CHECKPOINTS_FILE))).toBe(false)
  expect(await reopened.logicalTime()).toBe(6)
})

it('未实现协同检查点的外部写设备仍严格禁止保存历史', async () => {
  const { root, pack } = prepareM4Pack()
  const saveDir = join(root, 'save-no-cp')
  mkdirSync(saveDir, { recursive: true })
  const stub = await startDecisionStub()
  cleanup.push(() => stub.close())

  const external = createMockExternalGame({ supportsCheckpoint: false })
  const runtime = await WorldHostRuntime.create({
    packPath: pack,
    dataDirectory: saveDir,
    models: stub.models,
    composition: assembleRoleplay({
      content: [farmGenerator()],
      packPlugins: [{ id: 'farm', version: '1', configFile: 'farm.json' }],
    }),
    capabilities: external.capabilities,
    storyNodes: false,
    tailBackup: false,
  })
  cleanup.push(() => runtime.close())

  expect(runtime.supportsHistoryRestore()).toBe(false)
  await expect(runtime.saveNode('应被拦截')).rejects.toThrow(/不支持外部状态配对保存/)
})
