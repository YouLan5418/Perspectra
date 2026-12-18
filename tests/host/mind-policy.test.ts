import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { brandId } from '@perspectra/sdk/contracts'
import { CharacterViewBuilder, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { observationSource } from '../../packages/core/src/application/deferred-work.ts'
import { mindContext, upsertHabit } from '../../packages/core/src/application/mind-policy.ts'
import { executeWorldRound } from '../../packages/core/src/application/world-round-execution.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'

const actorId = brandId('character:companion', 'CharacterId')
const friend = brandId('character:friend', 'CharacterId')
const summary = 'PRIVATE_HABIT_SUMMARY'
const reason = 'PRIVATE_RETIREMENT_REASON'
const privateText = /PRIVATE_|mindPolicies|retire_habit/
const habitId = 'habit:private'
const visible = { activeHabits: [{ habitId, version: 1, summary }] }
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'policy-host-'))
  const mode = { retire: true, repair: false }
  const provider = await startFakeProvider('openai', call => {
    if (JSON.parse(call.userText).context.mindPolicies && mode.retire) {
      if (mode.repair) {
        mode.repair = false
        return { tool: { decision: 'retire_habit' } }
      }
      return { tool: { decision: 'retire_habit', habitId, reason } }
    }
    return { tool: { decision: 'abstain' } }
  })
  const hosts: WorldHostRuntime[] = []
  onTestFinished(async () => {
    for (const host of hosts) await host.close()
    await provider.close()
    rmSync(root, { recursive: true, force: true })
  })
  async function open(dataDirectory = root) {
    const host = await WorldHostRuntime.create({
      dataDirectory,
      packPath: resolve('examples/world-packs/prototype-g1'),
      models: fakeModels(provider.endpoint),
    })
    hosts.push(host)
    return host
  }
  const host = await open()
  const address = host.address
  const path = join(root, 'world.sqlite'),
    store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  try {
    const input = { store, address, leases }
    await executeWorldRound({ ...input, owner: 'policy-evidence' }, () => ({
      authority: { source: 'test' },
      events: [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'private-source', value: { observerId: actorId, content: { text: 'PRIVATE_SOURCE' } } },
        },
      ],
    }))
    const source = observationSource(store.readEvents(address).at(-2)!)
    const habit = {
      actorId,
      habitId,
      version: 1,
      summary,
      trigger: { event: 'PRIVATE_TRIGGER' },
      actionTemplate: { name: 'PRIVATE_TEMPLATE' },
      sourceRefs: [source],
    }
    await upsertHabit(input, habit)
    function read(directory = root) {
      const db = new WorldStore({ readOnly: join(directory, 'world.sqlite') })
      try {
        const events = db.readEvents(address)
        return {
          context: mindContext({ store: db, address }, events, actorId),
          policies: events.filter(e => e.eventType === 'character.mind-policy').map(e => e.data),
          head: db.head(address),
        }
      } finally {
        db.close()
      }
    }
    return { root, host, address, open, read, habit, mode, calls: provider.calls }
  } finally {
    leases.close()
    store.close()
  }
}

it('sends private habits only to their owner, retires in one decision and isolates tail candidates and story nodes', async () => {
  const { host, root, address, open, read, calls, habit, mode } = await fixture()
  const node = await host.saveNode('出发前')
  const result = await host.submit('一起出门吗？')
  expect(JSON.stringify(result.transcript)).not.toMatch(privateText)
  const mine = calls.filter(call => JSON.parse(call.userText).context.character.characterId === actorId)
  expect(mine).toHaveLength(1)
  const request = JSON.parse(mine[0]!.userText)
  expect(request.context.mindPolicies).toEqual(visible)
  expect(request).not.toHaveProperty('decisionId')
  expect(JSON.stringify(mine[0]!.body.tools)).toContain('retire_habit')
  expect(JSON.stringify(mine[0]!.body)).not.toMatch(/PRIVATE_TRIGGER|PRIVATE_TEMPLATE/)
  const others = calls.filter(call => JSON.parse(call.userText).context.character.characterId === friend)
  expect(others.length).toBeGreaterThan(0)
  for (const call of others) expect(JSON.stringify(call.body)).not.toMatch(privateText)
  const original = read()
  expect(original.context).toEqual({})
  expect(original.policies).toMatchObject([{ op: 'upsert_habit' }, { op: 'retire_habit', reason, actorId, habitId }])
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  try {
    const view = new CharacterViewBuilder(store).readFieldsFromEvents(
      address,
      friend,
      original.head.headSeq,
      store.readEvents(address),
    )
    expect(JSON.stringify(view)).not.toMatch(privateText)
    await expect(upsertHabit({ store, address, leases }, { ...habit, habitId: 'late' })).rejects.toThrow(
      'outside the active settlement window',
    )
    expect(read()).toEqual(original)
  } finally {
    leases.close()
    store.close()
  }
  mode.retire = false
  const replay = await host.regenerate(result.tailRound!.id!, randomUUID())
  expect(replay.tailRound!.candidateIds).toHaveLength(2)
  expect(read(host.dataDirectory).context).toEqual({ mindPolicies: visible })
  await host.selectCandidate(replay.tailRound!.id!, replay.tailRound!.candidateIds![0]!, randomUUID())
  await host.close()
  const reopened = await open()
  expect(read(reopened.dataDirectory)).toEqual(original)
  const before = calls.length
  await reopened.submit('继续走。')
  expect(calls.length).toBeGreaterThan(before)
  for (const call of calls.slice(before))
    expect(JSON.stringify(call.body)).not.toMatch(/PRIVATE_HABIT|PRIVATE_RETIREMENT|retire_habit|mindPolicies/)
  const fork = join(root, 'restored')
  restoreStoryNode(root, node.id, fork, node.packHash)
  const restored = await open(fork)
  expect(read(restored.dataDirectory).context).toEqual({ mindPolicies: visible })
  expect(read().context).toEqual({})
})

it('excludes withdrawn habits and their source from every HTTP body and retains the committed log', async () => {
  const { host, root, address, read, calls } = await fixture()
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  try {
    await executeWorldRound({ store, address, leases, owner: 'remove' }, () => ({
      authority: { source: 'test' },
      events: [{ eventType: 'observation.remove', eventVersion: 1, data: { id: 'private-source' } }],
    }))
  } finally {
    leases.close()
    store.close()
  }
  await host.submit('你好。')
  expect(calls.some(call => JSON.parse(call.userText).context.character.characterId === actorId)).toBe(true)
  for (const call of calls) expect(JSON.stringify(call.body)).not.toMatch(privateText)
  expect(read().policies).toMatchObject([{ op: 'upsert_habit', summary }])
})

it('repairs a missing habitId once through the strict native branch on a gateway', async () => {
  const { host, mode, calls, read } = await fixture()
  mode.repair = true
  await host.submit('你好。')
  const requests = calls.filter(call => call.userText.includes(summary))
  expect(requests).toHaveLength(2)
  expect(JSON.stringify(requests[1]!.body)).toContain('habitId 请填写')
  expect(read().policies).toMatchObject([{ op: 'upsert_habit' }, { op: 'retire_habit', reason }])
})

it('keeps native tool receipts across guarded sends and isolates creator records and later activations', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'native-activation-'))
  let first = true
  const provider = await startFakeProvider('openai', call => {
    if (
      first &&
      call.userText.includes(actorId) &&
      JSON.parse(call.userText).context.character.characterId === actorId
    ) {
      first = false
      return {
        thinking: 'PRIVATE_THINKING',
        calls: ['先坐吧。', '想喝点什么？'].map(text => ({
          name: 'express',
          args: { segments: [{ type: 'speech', text }] },
        })),
      }
    }
    return { text: 'abstain' }
  })
  const models = fakeModels(provider.endpoint)
  const host = await WorldHostRuntime.create({
    dataDirectory,
    packPath: resolve('examples/world-packs/prototype-g1'),
    continueAfterPublish: true,
    models: {
      default: { ...models.default, decision: { ...models.default.decision, toolProtocolMode: 'native_multi' } },
      characters: {},
    },
  })
  onTestFinished(async () => {
    await host.close()
    await provider.close()
    rmSync(dataDirectory, { recursive: true, force: true })
  })
  host.requestInspection(true)
  const result = await host.submit('你好。')
  expect(JSON.stringify(result.transcript)).toContain('先坐吧。')
  expect(JSON.stringify(result.transcript)).toContain('想喝点什么？')
  const resumed = provider.calls.filter(c => JSON.stringify(c.body).includes('PRIVATE_THINKING'))
  expect(resumed).toHaveLength(1)
  expect(JSON.parse(resumed[0]!.userText).context.character.characterId).toBe(actorId)
  const results = (resumed[0]!.body.messages as { role: string; content: string }[]).filter(m => m.role === 'tool')
  expect(results.map(m => JSON.parse(m.content).status)).toEqual(['accepted', 'accepted'])
  for (const row of host.creatorRecords({ kind: 'request', limit: 100 }).items)
    expect(JSON.stringify(host.creatorRecords({ recordId: row.id }))).not.toContain('PRIVATE_THINKING')
  const before = provider.calls.length
  await host.submit('谢谢。')
  expect(JSON.stringify(provider.calls.slice(before))).not.toContain('PRIVATE_THINKING')
})

it('reports a private blocked habit note only to its owner and clears it on withdrawal', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'habit-blocked-host-'))
  const provider = await startFakeProvider('openai', () => ({ tool: { decision: 'abstain' } }))
  const host = await WorldHostRuntime.create({
    dataDirectory,
    packPath: resolve('examples/world-packs/prototype-g1'),
    models: fakeModels(provider.endpoint),
    habitExecution: {},
    plugins: {
      rules: [
        {
          id: 'test:locked-back-room',
          version: '1.0.0',
          open: async () => ({
            resolve: (ctx, next) => {
              if (
                ctx.action.actionType === 'move' &&
                (ctx.action.parameters as { locationId?: string }).locationId === 'location:back-room'
              ) {
                return { status: 'rejected', reason: 'plugin:后室门反锁了，推不开。', events: [] }
              }
              return next(ctx)
            },
          }),
        },
      ],
    },
  })
  onTestFinished(async () => {
    await host.close()
    await provider.close()
    rmSync(dataDirectory, { recursive: true, force: true })
  })
  const dbPath = join(dataDirectory, 'world.sqlite')
  const store = new WorldStore(dbPath)
  const leases = new WriterLeaseService(dbPath)
  try {
    await executeWorldRound({ store, address: host.address, leases, owner: 'blocked-seed' }, () => ({
      authority: { source: 'test' },
      events: [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'obs:locked-duty', value: { observerId: actorId, content: { text: '每天巡查后室。' } } },
        },
      ],
    }))
    const src = observationSource(store.readEvents(host.address).at(-2)!)
    await upsertHabit(
      { store, address: host.address, leases },
      {
        actorId,
        habitId: 'habit:locked-patrol',
        version: 1,
        summary: '每天巡查后室',
        trigger: { period: 24, from: 0, until: 24 },
        actionTemplate: { kind: 'move', locationId: 'location:back-room' },
        sourceRefs: [src],
      },
    )
  } finally {
    leases.close()
    store.close()
  }

  // 第一轮触发 L0 习惯撞锁门；玩家聊天框不得泄漏私有受阻习惯
  const round1 = await host.submit('你在前室吗？')
  expect(JSON.stringify(round1.transcript)).not.toContain('后室门反锁了')

  // 第二轮行动者本人看到 lastBlocked，旁人（friend）完全看不到
  const before2 = provider.calls.length
  await host.submit('刚才去后室了吗？')
  const round2Calls = provider.calls.slice(before2)
  const ownerCall = round2Calls.find(c => JSON.parse(c.userText).context.character.characterId === actorId)
  const friendCalls = round2Calls.filter(c => JSON.parse(c.userText).context.character.characterId === friend)
  expect(ownerCall).toBeDefined()
  expect(JSON.parse(ownerCall!.userText).context.mindPolicies.activeHabits[0]).toMatchObject({
    habitId: 'habit:locked-patrol',
    lastBlocked: { cycle: 0, note: expect.stringContaining('后室门反锁了，推不开。') },
  })
  for (const call of friendCalls) expect(JSON.stringify(call.body)).not.toContain('后室门反锁了')

  // 撤回原始来源后，受阻提示一并消失
  const store2 = new WorldStore(dbPath)
  const leases2 = new WriterLeaseService(dbPath)
  try {
    await executeWorldRound({ store: store2, address: host.address, leases: leases2, owner: 'revoke-locked' }, () => ({
      authority: { source: 'test' },
      events: [{ eventType: 'observation.remove', eventVersion: 1, data: { id: 'obs:locked-duty' } }],
    }))
  } finally {
    leases2.close()
    store2.close()
  }
  const before3 = provider.calls.length
  await host.submit('现在呢？')
  for (const call of provider.calls.slice(before3)) expect(JSON.stringify(call.body)).not.toContain('后室门反锁了')
})

it('exposes built-in self-recall concurrent queries on default WorldHostRuntime, respects isolation and revocation, and allows empty hits', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'host-recall-queries-'))
  let step = 0
  let receiptsSeen: { id: string; content: Record<string, unknown> }[] = []
  let toolsSeen: string[] = []
  const provider = await startFakeProvider('openai', call => {
    const ctx = JSON.parse(call.userText).context
    if (ctx.character.characterId === actorId) {
      step++
      if (step === 1) {
        toolsSeen = ((call.body.tools as { function?: { name?: string } }[]) ?? []).map(t => t.function?.name ?? '')
        return {
          calls: [
            { name: 'recall_observations', args: { keyword: '营业时间' } },
            { name: 'recall_messages', args: { keyword: '排练邀约' } },
            { name: 'recall_messages', args: { keyword: '不存在的暗号' } },
          ],
        }
      }
      if (step === 2) {
        const msgs = (call.body.messages as { role: string; tool_call_id?: string; content: string }[]).filter(
          m => m.role === 'tool',
        )
        receiptsSeen = msgs.map(m => ({ id: m.tool_call_id ?? '', content: JSON.parse(m.content) }))
        return { calls: [{ name: 'move', args: { locationId: 'location:back-room' } }] }
      }
    }
    return { text: 'abstain' }
  })
  const baseModels = fakeModels(provider.endpoint)
  const host = await WorldHostRuntime.create({
    dataDirectory,
    packPath: resolve('examples/world-packs/prototype-g1'),
    serialScheduling: true,
    models: {
      default: {
        ...baseModels.default,
        decision: { ...baseModels.default.decision, toolProtocolMode: 'native_multi' },
      },
      characters: {},
    },
  })
  onTestFinished(async () => {
    await host.close()
    await provider.close()
    rmSync(dataDirectory, { recursive: true, force: true })
  })

  const dbPath = join(dataDirectory, 'world.sqlite')
  const store = new WorldStore(dbPath)
  const leases = new WriterLeaseService(dbPath)
  try {
    await executeWorldRound({ store, address: host.address, leases, owner: 'recall-seed' }, () => ({
      authority: { source: 'test' },
      events: [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: {
            id: 'obs:hours-own',
            value: { observerId: actorId, content: { text: '后室营业时间是 09:00-22:00。' } },
          },
        },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: {
            id: 'obs:dm-own',
            value: {
              observerId: actorId,
              content: {
                actionType: 'speak',
                status: 'accepted',
                speech: {
                  characterId: 'character:player',
                  scope: 'private',
                  addresseeIds: [actorId],
                  text: '排练邀约：今晚去后室排练。',
                },
              },
            },
          },
        },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: {
            id: 'obs:dm-other',
            value: {
              observerId: friend,
              content: {
                actionType: 'speak',
                status: 'accepted',
                speech: {
                  characterId: 'character:player',
                  scope: 'private',
                  addresseeIds: [friend],
                  text: '排练邀约：这是只发给留守者的绝密私信 OTHER_SECRET_77。',
                },
              },
            },
          },
        },
      ],
    }))
  } finally {
    leases.close()
    store.close()
  }

  await host.submit('帮我回忆一下营业时间和你收到的排练邀约，再决定去不去后室。')
  expect(toolsSeen).toContain('recall_observations')
  expect(toolsSeen).toContain('recall_messages')
  expect(receiptsSeen).toHaveLength(3)
  expect(receiptsSeen[0]!.content).toMatchObject({
    status: 'accepted',
    value: {
      items: expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining('09:00-22:00') })]),
    },
  })
  expect(receiptsSeen[1]!.content).toMatchObject({
    status: 'accepted',
    value: {
      items: expect.arrayContaining([
        expect.objectContaining({ scope: 'private', text: expect.stringContaining('今晚去后室排练') }),
      ]),
    },
  })
  // 绝不能查到他人私信
  expect(JSON.stringify(receiptsSeen)).not.toContain('OTHER_SECRET_77')
  // 空命中正常返回 accepted + items: [] 而不是 query_failed
  expect(receiptsSeen[2]!.content).toEqual({
    status: 'accepted',
    callId: receiptsSeen[2]!.id,
    value: { items: [] },
  })
  // 查完后根据结果真实移动到了后室
  const dbRead = new WorldStore({ readOnly: dbPath })
  try {
    expect(
      dbRead
        .readEvents(host.address)
        .some(
          e =>
            e.eventType === 'character.moved' &&
            (e.data as { characterId?: string; toLocationId?: string }).characterId === actorId &&
            (e.data as { toLocationId?: string }).toLocationId === 'location:back-room',
        ),
    ).toBe(true)
  } finally {
    dbRead.close()
  }
})
