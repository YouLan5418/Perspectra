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
