import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { worldFactIndex } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import type { ContextSourceRef, WorldJsonObject } from '@perspectra/sdk/contracts'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { FrozenContext } from '../../packages/providers/src/contexts/frozen.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { useModelInput } from '../support/decision-inputs.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'

const decisionInput = useModelInput()
const model = 'opencode-go/deepseek-v4.1-flash'

const player = 'character:player'
const guests = ['character:gpt', 'character:claude', 'character:deepseek', 'character:glm']
const cards = ['白鲸七', '紫藤三', '玄雀九', '琥珀五', '苍鹿二']
// 沿用五人夹具的角色、地点 ID，保留其场景、记忆、认知与玩家席位的引用关系。
const table = 'location:bedroom'

function salon(root: string) {
  const packPath = join(root, 'base'),
    mod = join(root, 'collection')
  writeFixture(packPath, 'ai-girls-awaken-v10')
  const write = (dir: string, file: string, value: unknown) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), typeof value === 'string' ? value : JSON.stringify(value))
  }
  const read = (file: string) => JSON.parse(readFileSync(join(packPath, file), 'utf8'))
  const names = ['沈舟', '方砚', '林霜', '罗岚', '顾柏']
  const roles = [
    '牌局发起人',
    '希望查明赝品来源的古董商',
    '想保护委托人身份的记者',
    '在意沙龙声誉的经理',
    '追查失窃印章的鉴定师',
  ]
  const world = read('world.json')
  write(packPath, 'world.json', {
    ...world,
    title: '迷雾沙龙牌局',
    description: '大雾封路，五人在牌桌雅间等待失窃印章的消息。',
  })
  const actors = read('characters.json')
  actors.characters.forEach((actor: { displayName: string; portrayal: { summary: string } }, i: number) => {
    actor.displayName = names[i]!
    actor.portrayal.summary = roles[i]!
  })
  write(packPath, 'characters.json', actors)
  const rooms = read('locations.json')
  const labels = ['牌桌雅间', '前厅', '雪茄露台', '密谈书房']
  rooms.locations.forEach((room: { name: string; locationId: string; exits: string[] }, i: number) => {
    room.name = labels[i]!
    room.exits = rooms.locations
      .map((r: { locationId: string }) => r.locationId)
      .filter((id: string) => id !== room.locationId)
  })
  write(packPath, 'locations.json', rooms)
  // Mod 扩展层独占 scripts/gameplay.cjs，基础包仅保留活动脚本，不保留玩法脚本副本。
  const manifest = read('worldpack.source.json')
  const games = ['scripts/activities/salon.js', 'scripts/activities/inquiry.js'] as const
  write(packPath, 'worldpack.source.json', {
    ...manifest,
    packId: 'pack:salon',
    assetFiles: [...games],
    plugins: { 'pack-scripts': {} },
  })
  const common = `
    const operation = (id, label) => ({
      id,
      label,
      requiresTurn: true,
      schema: { type: 'object', properties: {}, additionalProperties: false },
    })
    const policy = (operations) => ({
      speech: 'free',
      speechChoices: [],
      narration: false,
      move: false,
      interactions: [],
      operations,
    })
    const wait = () => ({ kind: 'wait' })
  `
  write(
    packPath,
    games[0],
    common +
      `
    globalThis.activityScript = {
      definition: {
        title: '迷雾牌局',
        npcIds: ${JSON.stringify(guests)},
        operations: [
          operation('bet', '下注一枚筹码'),
          operation('question', '中场对质'),
          operation('settle', '封牌结算'),
        ],
        handoff: { phase: 'bet', enter: 'question', target: 'inquiry', label: '密室对质' },
      },
      initialize({ playerId, npcIds }) {
        const cards = ${JSON.stringify(cards)}
        return {
          active: true,
          phase: 'deal',
          turn: playerId,
          round: 1,
          public: { pot: 0, rule: '每次下注轮到一位客人发言，可以质疑筹码真伪，禁止公开暗牌。' },
          private: Object.fromEntries([playerId, ...npcIds].map((id, i) => [id, { 暗牌: cards[i] }])),
          internal: {},
        }
      },
      policy(view, actorId) {
        if (actorId !== view.participants[0]) return policy([])
        return policy(view.game.phase === 'deal' ? ['bet'] : ['bet', 'question', 'settle'])
      },
      resolve(state, actorId, op) {
        const game = JSON.parse(JSON.stringify(state.game))
        if (op === 'bet') {
          game.phase = 'bet'
          game.turn = state.participants[1 + (game.public.pot % 4)]
          game.public.pot++
          game.round++
        } else if (op === 'question') game.public.inquiry = true
        else if (op === 'settle') {
          game.phase = 'showdown'
          game.active = false
          game.turn = null
          const ranks = '一二三四五六七八九'
          const rank = (id) => ranks.indexOf(game.private[id].暗牌.slice(-1))
          game.public.winner = state.participants.reduce((winner, id) =>
            rank(id) > rank(winner) ? id : winner,
          )
        } else throw new Error('未定义的牌局操作')
        return {
          game,
          description:
            op === 'bet'
              ? '池中增加一枚筹码。'
              : op === 'question'
                ? '暂停核对印章。'
                : '封牌比点，牌局结束。',
          audience: 'participants',
        }
      },
      schedule(view) {
        return view.game.active && view.game.turn !== view.participants[0]
          ? { kind: 'activate', characterId: view.game.turn }
          : wait()
      },
      onPublished(state, actorId) {
        return actorId === state.game.turn ? { ...state.game, turn: state.participants[0] } : null
      },
      onOutcome: wait,
    }
  `,
  )
  write(
    packPath,
    games[1],
    common +
      `
    globalThis.activityScript = {
      definition: {
        title: '密室对质',
        npcIds: ['character:gpt'],
        operations: [operation('verify', '查验印章')],
      },
      initialize({ playerId, npcIds }) {
        return {
          active: true,
          phase: 'question',
          turn: playerId,
          round: 1,
          public: {},
          private: { [playerId]: {}, [npcIds[0]]: {} },
          internal: {},
        }
      },
      policy() {
        return policy(['verify'])
      },
      resolve(state) {
        return {
          game: { ...state.game, active: false, phase: 'verified', turn: null, public: { seal: '真品' } },
          description: '印章核验为真品。',
          audience: 'participants',
        }
      },
      schedule: wait,
      onOutcome: wait,
    }
  `,
  )
  write(mod, 'worldpack.source.json', {
    schemaVersion: 'worldpack-layer/v1',
    packId: 'collection',
    packVersion: '1.0.0',
    entityFiles: ['entities.json'],
    assetFiles: ['scripts/gameplay.cjs'],
    scripts: { gameplay: { entry: 'scripts/gameplay.cjs', config: {} } },
    operationGrants: { characters: { 'character:player': { allow: ['salon:check'] } } },
  })
  const box = (id: string, open: boolean, parent?: string) => ({
    entityId: id,
    name: '收藏盒',
    kind: '盒',
    access: { open, transparent: false },
    ...(parent ? { parent: { kind: 'entity', id: parent } } : { locationId: table }),
  })
  write(mod, 'entities.json', {
    schemaVersion: 'worldpack-entities/v2',
    entities: [
      box('entity:box', true),
      box('entity:case', false, 'entity:box'),
      { entityId: 'entity:amber', name: '鎏金密函', kind: '密函', parent: { kind: 'entity', id: 'entity:case' } },
      ...Array.from({ length: 64 }, (_, i) => ({
        entityId: 'entity:chip-' + String(i).padStart(2, '0'),
        kind: '沙龙筹码',
        name: '珍珠母雕花筹码' + i,
        locationId: table,
      })),
    ],
  })
  write(
    mod,
    'scripts/gameplay.cjs',
    `
    module.exports = {
      id: 'salon-seal',
      version: '1',
      dataVersion: 1,
      requiredServices: ['status'],
      configSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      states: [],
      initializeState: ({ characterIds }) => ({
        public: {},
        characters: Object.fromEntries(characterIds.map((id) => [id, {}])),
      }),
      components: [
        {
          key: 'seal',
          label: '火漆',
          scope: 'entity',
          type: 'string',
          entityIds: ['entity:case'],
          alwaysKnown: false,
        },
      ],
      operations: [
        {
          id: 'salon:check',
          availability: { scope: 'world', access: 'assigned' },
          argumentSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
          resultSchema: {
            type: 'object',
            properties: { ok: { type: 'boolean' } },
            required: ['ok'],
            additionalProperties: false,
          },
          offer: ({ locationId }) =>
            locationId === '${table}'
              ? [{ id: 'inspect:seal', label: '核对火漆', targetId: 'entity:case', parameters: {} }]
              : [],
          resolve: ({ actorId }) => {
            const target = { kind: 'entity', id: 'entity:case' }
            return {
              status: 'accepted',
              outcome: { ok: true },
              effects: [
                {
                  kind: 'component',
                  changes: [{ target, key: 'seal', value: '完好' }],
                  reveals: [{ observerId: actorId, target, key: 'seal' }],
                },
              ],
            }
          },
          ui: { label: '核对火漆', group: '勘查', targetKind: 'entity' },
        },
      ],
    }
  `,
  )
  return { packPath, layerPaths: [mod] }
}

// 直接复用本局已授权的角色经历和物品。在较小窗口里，先裁剪物品，不能先丢掉经历。
function checkBudget(context: WorldJsonObject) {
  const history = context.history as WorldJsonObject[]
  expect(history.length).toBeGreaterThan(0)
  const seqs = history.map((_, index) => index + 1)
  const actor = String((context.character as WorldJsonObject).characterId)
  // 补入同场、可见但未进前 32 件的筹码作为历史快照，单独施压 FrozenContext 的两档预算。
  const lastObserved = Array.from({ length: 30 }, (_, i) => ({
    entityId: 'entity:chip-' + (i + 30),
    note: '上次在牌桌雅间看到的筹码。',
  }))
  const crowded = { ...context, items: { ...(context.items as WorldJsonObject), lastObserved } }
  function render(softLimitTokens: number) {
    const frozen = new FrozenContext({
      softLimitTokens,
      read: () => ({
        scope: actor,
        sources: seqs.map(sourceSeq => ({ sourceSeq }) as ContextSourceRef),
        activeHabits: [],
        activeSentinels: [],
        changes: [],
        valid: () => true,
        invalidated: false,
      }),
    })
    const plan = frozen.prepare(
      [{ role: 'user', content: '' }],
      { input: { context: crowded }, sections: [] },
      0,
      actor,
      seqs.length,
      seqs,
      [],
    )
    return plan.preflight({ messages: plan.initial.messages, tools: [] })
  }
  const full = render(20000)
  const medium = render(full.segments.requestTokens - 1)
  expect(medium.rendered.input.context.items).toMatchObject({
    current: (context.items as WorldJsonObject).current,
    lastObserved: [],
  })
  expect(medium.rendered.input.context.history).toEqual(history)
  const limit = medium.segments.requestTokens - 1
  const reduced = render(limit)
  expect(reduced.segments.requestTokens).toBeLessThanOrEqual(limit)
  expect(reduced.rendered.input.context.history).toEqual(history)
  const items = reduced.rendered.input.context.items as WorldJsonObject
  expect(items.current).toHaveLength(4)
  expect(items.current).toMatchObject([
    { entityId: 'entity:box' },
    { entityId: 'entity:case' },
    { entityId: 'entity:chip-00' },
    { entityId: 'entity:chip-01' },
  ])
  expect(reduced.messages[0]?.content).toContain('物品清单已截断')
  expect((context.items as WorldJsonObject).current).toHaveLength(32)
}

it('迷雾沙龙牌局：组合 67 件藏品，在 Google 原生工具回合中隔离暗牌、恢复对质前牌局并切回原候选', async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'salon-google-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const options = salon(root)
  const compile = () => compileWorldPackSource(options.packPath, [], { layers: options.layerPaths })
  const pack = await compile()
  expect(pack.composedLayers).toMatchObject([{ packId: 'collection' }])
  expect(pack.content.entities).toHaveLength(67)
  expect(pack.content.locations).toHaveLength(4)
  expect(pack.content.characters).toHaveLength(5)
  expect((await compile()).packHash).toBe(pack.packHash)

  const decisions: { actor: string; context: WorldJsonObject; wire: string }[] = []
  const inventories = new Map<string, string>()
  let reply = ''
  const signature = 'c2Fsb24tc2lnbmF0dXJl'
  const server = await startFakeProvider('google', (call, wire) => {
    const input = decisionInput(call.body)
    if (Array.isArray(input.evidence)) return { tool: { updates: [] } }
    const context = input.context as WorldJsonObject
    const actor = String((context.character as WorldJsonObject).characterId)
    const contents = call.body.contents as { role: string; parts: { text?: string }[] }[]
    const opening = contents[0]!.parts[0]!.text!
    if (!inventories.has(actor)) inventories.set(actor, opening)
    decisions.push({ actor, context, wire })
    if (decisions.length === 1) {
      return {
        calls: [
          { name: 'inspect_container', args: { entityId: 'entity:box' }, signature },
          { name: 'inspect_target', args: { targetKind: 'entity', targetId: 'entity:case' } },
        ],
      }
    }
    if (!reply) return { text: 'abstain' }
    const text = reply
    reply = ''
    return { calls: [{ name: 'express', args: { segments: [{ type: 'speech', text }], endTurn: true } }] }
  })
  onTestFinished(() => server.close())
  const models = fakeModels(server.endpoint, 'google', model, 'fixture-key', 'official')
  const runtime = await WorldHostRuntime.create({
    ...options,
    dataDirectory: join(root, 'data'),
    models: {
      ...models,
      default: {
        ...models.default,
        decision: { ...models.default.decision, toolProtocolMode: 'native_multi', thinkingLevel: 'off' },
      },
    },
    serialScheduling: true,
    frozenContext: { softLimitTokens: 20000 },
  })
  onTestFinished(() => runtime.close())
  const seal = projectPlayerView(await runtime.state()).actions.find(a => a.label === '核对火漆')
  expect(seal).toBeDefined()
  for (const guest of guests) {
    const offers = runtime.characterAffordances(guest).flatMap(action => action.interactions ?? [])
    expect(offers.some(offer => (offer.definitionRef as WorldJsonObject).id === 'salon:check')).toBe(false)
  }
  let state = await runtime.perform(seal!.action)
  expect(state.error).toBe(false)
  // 首位客人的只读双调用应产生两份回执，且签名不进入下一位客人的请求。
  expect(decisions[1]?.actor).toBe(decisions[0]?.actor)
  const receipt = decisions[1]!.wire
  expect(receipt).toContain(signature)
  expect(receipt.match(/"functionResponse"/g)).toHaveLength(2)
  expect(receipt).toContain('accepted')
  expect(receipt).not.toMatch(/entity:amber|鎏金密函/)
  expect(state.components).toContainEqual(
    expect.objectContaining({
      target: { kind: 'entity', id: 'entity:case' },
      key: 'seal',
      value: '完好',
      current: true,
    }),
  )
  const play = async (operation: string, activityKey = 'salon') => {
    state = await runtime.activityAction({
      activityKey,
      activityId: operation === 'start' ? null : String(state.activity!.id),
      revision: operation === 'start' ? 0 : Number(state.activity!.revision),
      operation,
      parameters: {},
      requestId: randomUUID(),
    })
    expect(state.error).toBe(false)
    const view = JSON.stringify(projectPlayerView(state))
    for (const card of cards.slice(1)) expect(view).not.toContain(card)
  }
  await play('start')
  const id = state.activity!.id
  expect(state.activity).toMatchObject({ activityKey: 'salon', game: { phase: 'deal', private: { 暗牌: cards[0] } } })
  const lines = ['请核对筹码。', '我暂不跟注。', '先查登记簿。', '我来验边齿。']
  for (const [index, guest] of guests.entries()) {
    const before = decisions.length
    reply = lines[index]!
    await play('bet')
    expect(decisions).toHaveLength(before + 1)
    const { actor, context, wire } = decisions[before]!
    expect(actor).toBe(guest)
    const { contents } = JSON.parse(wire)
    expect(contents[0].parts[0].text).toBe(inventories.get(guest))
    expect(contents[0].parts[0].text).toContain('entity:chip-29')
    expect(contents[0].parts[0].text).not.toContain('当前活动')
    expect(contents[1]).toMatchObject({ role: 'user', parts: [{ text: expect.stringContaining('当前活动') }] })
    for (const data of [JSON.stringify(context), wire]) {
      expect(cards.filter(card => data.includes(card))).toEqual([cards[index + 1]])
      expect(data).not.toMatch(/entity:amber|鎏金密函/)
    }
    // 先排除不透明内盒中的密函，剩下 66 件，按 ID 取 2 个容器和前 30 枚筹码。
    const items = context.items as WorldJsonObject
    expect(items.truncatedCount).toBe(34)
    expect(items.current).toHaveLength(32)
    expect(wire).toContain('entity:chip-29')
    expect(wire).not.toContain('entity:chip-30')
    if (index === 0) checkBudget(context)
    expect(state.transcript.at(-1)).toMatchObject({ speakerId: guest, text: lines[index] })
    expect(state.activity).toMatchObject({ id, game: { phase: 'bet', turn: player, public: { pot: index + 1 } } })
    if (index === 1) {
      await play('host:handoff')
      expect(state.activities?.find(a => a.activityKey === 'salon')).toMatchObject({
        id,
        suspended: true,
        waitingForChild: true,
      })
      expect(state.activity).toMatchObject({
        activityKey: 'inquiry',
        game: { active: true, phase: 'question', private: {} },
      })
      await play('verify', 'inquiry')
      expect(state.activities?.find(a => a.activityKey === 'inquiry')).toMatchObject({
        game: { active: false, phase: 'verified', public: { seal: '真品' } },
      })
      expect(state.activity).toMatchObject({
        id,
        suspended: false,
        game: { phase: 'bet', active: true, turn: player, public: { pot: 2 }, private: { 暗牌: cards[0] } },
      })
    }
  }
  await play('settle')
  expect(state.activity).toMatchObject({
    id,
    game: { phase: 'showdown', active: false, public: { pot: 4, winner: guests[1] } },
  })
  const tailStart = decisions.length
  reply = '我守在牌桌旁。'
  const first = await runtime.submit('接下来谁留在这里？')
  expect(first.transcript.some(line => line.text === '我守在牌桌旁。')).toBe(true)
  expect(first.tailRound?.canRegenerate).toBe(true)
  reply = '我想去前厅看看。'
  const second = await runtime.regenerate(first.tailRound!.id!, randomUUID())
  expect(second.tailRound?.candidateIds).toHaveLength(2)
  expect(second.tailRound?.candidateIndex).toBe(2)
  expect(second.transcript.some(line => line.text === '我想去前厅看看。')).toBe(true)
  expect(second.transcript.some(line => line.text === '我守在牌桌旁。')).toBe(false)
  const restored = await runtime.selectCandidate(
    second.tailRound!.id!,
    first.tailRound!.candidateIds![0]!,
    randomUUID(),
  )
  expect(restored.tailRound?.candidateIndex).toBe(1)
  expect(restored.transcript).toEqual(first.transcript)
  for (const { wire } of decisions.slice(tailStart)) for (const card of cards) expect(wire).not.toContain(card)
  for (const [index, call] of server.calls.entries()) {
    if (index !== 1) expect(JSON.stringify(call.body)).not.toContain(signature)
    expect(call.path).toBe('/v1beta/models/' + model + ':streamGenerateContent?alt=sse')
    expect(call.body).toMatchObject({
      generationConfig: { thinkingConfig: { thinkingBudget: 0 } },
      contents: expect.arrayContaining([expect.objectContaining({ role: 'user', parts: expect.any(Array) })]),
      tools: [{ functionDeclarations: expect.arrayContaining([expect.objectContaining({ name: 'express' })]) }],
    })
  }
  const db = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
  try {
    db.verifyBranchIntegrity(runtime.address)
    const events = await WorldStore.withEventReadCache(async () => db.readEventPrefix(runtime.address))
    const facts = worldFactIndex(events)
    expect(events.filter(e => e.eventType === 'component.updated')).toHaveLength(1)
    expect(facts.liveObjectCount()).toBe(67)
    expect(facts.object('entity:amber')?.parent).toEqual({ kind: 'entity', id: 'entity:case' })
    expect(worldFactIndex(events)).toBe(facts)
    expect(worldFactIndex([...events]).objects()).toEqual(facts.objects())
    const updates = events.filter(e => e.eventType === 'activity.updated').map(e => e.data as WorldJsonObject)
    expect(updates.filter(e => e.operation === 'resume')).toHaveLength(1)
    expect(updates.at(-1)?.state).toMatchObject({
      id,
      game: { private: Object.fromEntries([player, ...guests].map((actor, i) => [actor, { 暗牌: cards[i] }])) },
    })
  } finally {
    db.close()
  }
}, 30000)
