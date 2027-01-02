import { packFixture } from '../support/pack-fixture.ts'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, onTestFinished } from 'vitest'
import { brandId, type WorldEventDraft } from '@perspectra/sdk/contracts'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { upsertSentinel, retireSentinel, executeWorldRound } from '@perspectra/core'
import { estimateRequestTokens } from '@perspectra/providers/chat'
import { upsertHabit } from '../../packages/core/src/application/mind-policy.ts'
import { settleAttention } from '../../packages/core/src/application/attention.ts'
import { observationSource } from '../../packages/core/src/application/deferred-work.ts'
import { DEFAULT_RUNTIME_TUNING } from '../../apps/host/src/runtime/runtime-tuning.ts'
import { useDecisionInputs } from '../support/decision-inputs.ts'
import { fakeModels, startFakeProvider, type FakeProviderCall } from '../support/fake-provider.ts'
import { createRoleplayCore } from '../support/roleplay-runtime.ts'
import { withCoreMemory } from '../support/core-memory-options.ts'

const actorId = brandId('character:companion', 'CharacterId')
const habitId = 'habit:PRIVATE_A'
const sentinelId = 'sentinel:PRIVATE_B'
const observation = (id: string, eventNotice: string): WorldEventDraft => ({
  eventType: 'observation.upsert',
  eventVersion: 1,
  data: { id, value: { observerId: actorId, content: { eventNotice } } },
})
const inputFor = useDecisionInputs()
const context = (call: FakeProviderCall) =>
  inputFor(call).context as {
    character: { characterId: string }
    mindPolicies: { activeSentinels: unknown[]; activeHabits: unknown[] }
    criticalHistory: string[]
    history: unknown[]
    cognition: unknown
  }
const owner = (call: FakeProviderCall) => context(call).character.characterId === actorId
const bodies = new WeakMap<FakeProviderCall, string>()

it('appends independent native NPC wakes by default, using only committed, still-authorized replies', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'wake-'))
  onTestFinished(() => rmSync(dataDirectory, { recursive: true, force: true }))
  let spoke = false
  const provider = await startFakeProvider('openai', call => {
    if (!owner(call) || spoke) return { text: 'abstain' }
    spoke = true
    return {
      thinking: 'PRIVATE_THINKING_NEVER_REPLAY',
      calls: [{ name: 'express', args: { segments: [{ type: 'speech', text: '一起喝茶吧。' }], endTurn: true } }],
    }
  })
  onTestFinished(provider.close)
  const models = fakeModels(provider.endpoint, 'openai', 'fixture', undefined, 'official')
  const friend = 'character:friend'
  const host = await createRoleplayCore({
    dataDirectory,
    packPath: packFixture('prototype-g1'),
    models: {
      ...models,
      characters: { [friend]: { ...models.default, decision: { ...models.default.decision, cacheMode: 'passive' } } },
    },
  })
  onTestFinished(() => host.close())
  const path = join(dataDirectory, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  onTestFinished(() => {
    leases.close()
    store.close()
  })
  const write = (event: WorldEventDraft) =>
    executeWorldRound(
      { store, leases, address: host.address, owner: 'wake:' + store.head(host.address).headSeq },
      () => ({ authority: { source: 'test' }, events: [event] }),
    )
  const wake = async (id: string = actorId) => {
    const before = provider.calls.length
    await host.requestExternalCharacter(id, new AbortController().signal, () => {})
    const calls = provider.calls.slice(before).filter(c => context(c).character.characterId === id)
    expect(calls).toHaveLength(1)
    return calls[0]!.body.messages as {
      role: string
      content: string
      tool_calls?: { id: string }[]
      tool_call_id?: string
    }[]
  }
  await write(observation('first', 'PRIVATE_FIRST'))
  const first = await wake()
  expect(JSON.stringify(first)).toContain('PRIVATE_FIRST')
  expect(first.find(m => m.role === 'user')!.content).toMatch(/^【角色档案】.*【经历原文】.*PRIVATE_FIRST/s)
  const tools = provider.calls[0]!.body.tools as { function: { name: string; parameters: { required: string[] } } }[]
  expect(tools.find(tool => tool.function.name === 'move')?.function.parameters.required).toEqual(['locationId'])
  await write(observation('second', 'PRIVATE_SECOND'))
  const second = await wake()
  expect(second.map(m => m.role)).toEqual([...first.map(m => m.role), 'assistant', 'tool', 'user'])
  expect(second.slice(0, first.length)).toEqual(first)
  expect(second.at(-3)?.tool_calls?.[0]?.id).toBeTruthy()
  expect(second.at(-2)?.tool_call_id).toEqual(second.at(-3)?.tool_calls?.[0]?.id)
  expect(second.at(-2)?.content).toBe('{"status":"accepted"}')
  expect(second.at(-1)?.content).toContain('PRIVATE_SECOND')
  expect(second.at(-1)?.content).not.toContain('PRIVATE_FIRST')
  expect(JSON.stringify(second)).not.toContain('PRIVATE_THINKING_NEVER_REPLAY')
  const third = await wake()
  expect(third.slice(0, -2)).toEqual(second)
  expect(third.at(-2)).toEqual({ role: 'assistant', content: 'abstain' })
  await write({ eventType: 'observation.remove', eventVersion: 1, data: { id: 'first' } })
  const fresh = await wake()
  expect(fresh.map(m => m.role)).toEqual(first.map(m => m.role))
  expect(JSON.stringify(fresh)).not.toContain('PRIVATE_FIRST')
  expect(JSON.stringify(fresh)).toContain('PRIVATE_SECOND')
  await wake(friend)
  const passive = await wake(friend)
  expect(JSON.stringify(passive)).not.toMatch(/PRIVATE_|"tool_calls"/)
  expect(passive.find(m => m.role === 'user')!.content).toMatch(/^【角色档案】/)
})

async function budgetFixture(triggerTokens = 8500) {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'wake-budget-'))
  onTestFinished(() => rmSync(dataDirectory, { recursive: true, force: true }))
  const provider = await startFakeProvider('openai', (call, body) => {
    bodies.set(call, body)
    return { text: 'abstain' }
  })
  onTestFinished(provider.close)
  let builds = 0
  const host = await createRoleplayCore(
    withCoreMemory({
      dataDirectory,
      packPath: packFixture('prototype-g1'),
      models: fakeModels(provider.endpoint, 'openai', 'fixture', undefined, 'official'),
      memoryCore: true,
      memoryContextBudget: { triggerTokens, compactTokens: 6000 },
      memoryCoreRun: async () => ({ delivery: [] }),
      memoryCoreBuildRun: async () => {
        builds++
        throw new Error('no new experiences to archive')
      },
    }),
  )
  onTestFinished(() => host.close())
  const wake = async () => {
    await host.requestExternalCharacter(actorId, new AbortController().signal, () => {})
    const last = provider.calls.at(-1)!
    expect(owner(last)).toBe(true)
    const actual = bodies.get(last)!
    const segments = host.creatorInspection({ characterId: actorId }).character!.mind.decision!.segments!
    expect(segments.requestTokens).toBe(estimateRequestTokens(actual))
    expect(segments.requestTokens + 512).toBeLessThan(triggerTokens)
    expect(actual).not.toMatch(/providerWindow|currentWindow/)
    return { messages: last.body.messages as unknown[], segments, actual, last }
  }
  return { wake, dataDirectory, host, triggerTokens, builds: () => builds }
}

it('rebases replay-only pressure on the actual Core budget and resumes on the next NPC wake', async () => {
  const { wake, builds, triggerTokens } = await budgetFixture()
  const first = await wake()
  let previous = await wake()
  expect(previous.segments.wireAppended).toBe(true)
  // A smaller opening prompt fits more exchanges. Bound the loop by the measured
  // cost of a repeated silence, allowing for the token estimator's rounding.
  const growth = previous.segments.requestTokens - first.segments.requestTokens
  expect(growth).toBeGreaterThan(1)
  const limit = Math.ceil((triggerTokens - previous.segments.requestTokens) / (growth - 1))
  for (let i = 0; i < limit && previous.segments.wireAppended; i++) previous = await wake()
  expect(previous.segments.wireAppended).toBeUndefined()
  expect(previous.segments.rotation).toBe('append')
  expect(previous.messages).toHaveLength(first.messages.length)
  const next = await wake()
  expect(next.segments.wireAppended).toBe(true)
  expect(next.messages.slice(0, -2)).toEqual(previous.messages)
  expect(builds()).toBe(0)
})

it('replaces superseded goals on every wake without archiving or displacing real experiences', async () => {
  const { wake, dataDirectory, host, builds } = await budgetFixture(13500)
  const path = join(dataDirectory, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  onTestFinished(() => {
    leases.close()
    store.close()
  })
  const write = (...events: WorldEventDraft[]) =>
    executeWorldRound(
      { store, leases, address: host.address, owner: 'goal:' + store.head(host.address).headSeq },
      () => ({ authority: { source: 'test' }, events }),
    )
  const goal = (i: number): WorldEventDraft => ({
    eventType: 'goal.upsert',
    eventVersion: 1,
    data: { id: 'goal:cafe', value: { characterId: actorId, goal: `PROGRESS_${i}_` + '准备校庆'.repeat(180) } },
  })
  const notes = Array.from({ length: 18 }, (_, i) => `KEPT_${i}_`)
  await write(...notes.map(note => observation(note, note)), goal(0))
  const first = await wake()
  let step = 1
  await write(goal(step))
  let current = await wake()
  for (;;) {
    expect(current.segments).toMatchObject({
      rotation: 'append',
      epoch: first.segments.epoch,
      baselineSeq: first.segments.baselineSeq,
    })
    expect(current.segments.wireAppended).toBeUndefined()
    expect(current.actual.match(/PROGRESS_\d+_/g)).toEqual(['PROGRESS_' + step + '_'])
    for (const note of notes) expect(current.actual).toContain(note)
    if (step === 20) break
    await write(goal(++step))
    current = await wake()
  }
  expect(current.messages).toHaveLength(first.messages.length)
  const next = await wake()
  expect(next.segments.wireAppended).toBe(true)
  expect(next.messages.slice(0, -2)).toEqual(current.messages)
  expect(builds()).toBe(0)
})

function prefix(call: FakeProviderCall) {
  const text = call.userText
  const end = text.indexOf('\n【本次资料】')
  expect(end).toBeGreaterThan(text.indexOf('【经历原文】'))
  const raw = bodies.get(call)!
  const escaped = JSON.stringify(text.slice(0, end)).slice(1, -1)
  const start = raw.indexOf(escaped)
  expect(start).toBeGreaterThan(0)
  return Buffer.from(raw.slice(0, start + escaped.length))
}
function samePrefix(a: FakeProviderCall, b: FakeProviderCall) {
  expect(a.body.tools).toEqual(b.body.tools)
  const bytes = prefix(a)
  expect(prefix(b).subarray(0, bytes.length).equals(bytes)).toBe(true)
}
async function fixture(softLimitTokens = 30000, recentObservations = 100, initialAttention?: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'epoch-'))
  const dataDirectory = initialAttention ? join(root, 'world') : root
  let packPath = packFixture('prototype-g1')
  if (initialAttention) {
    const copy = join(root, 'authored')
    cpSync(packPath, copy, { recursive: true })
    const file = join(copy, 'cognition.json')
    const data = JSON.parse(readFileSync(file, 'utf8'))
    data.characters.find((c: { characterId: string }) => c.characterId === actorId).initialAttention = initialAttention
    writeFileSync(file, JSON.stringify(data))
    packPath = copy
  }
  const mode = { retire: false, repair: false }
  const provider = await startFakeProvider('openai', (call, raw) => {
    bodies.set(call, raw)
    if (owner(call) && mode.retire) {
      if (mode.repair) {
        mode.repair = false
        return { tool: { decision: 'retire_habit' } }
      }
      mode.retire = false
      return { tool: { decision: 'retire_habit', habitId } }
    }
    return { tool: { decision: 'abstain' } }
  })
  const host = await createRoleplayCore({
    dataDirectory,
    packPath,
    models: fakeModels(provider.endpoint),
    tuning: { ...DEFAULT_RUNTIME_TUNING, recentObservations },
    preset: { prompt: '保持自然。'.repeat(40) },
    frozenContext: { softLimitTokens },
  })
  const address = host.address,
    path = join(dataDirectory, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  const input = { store, leases, address }
  onTestFinished(async () => {
    leases.close()
    store.close()
    await host.close()
    await provider.close()
    rmSync(root, { recursive: true, force: true })
  })
  const write = (...events: WorldEventDraft[]) =>
    executeWorldRound({ ...input, owner: 'test:' + store.head(address).headSeq }, () => ({
      authority: { source: 'test' },
      events,
    }))
  const seed = async () => {
    await write(observation('basis', 'PRIVATE_NOTICE'))
    const sourceRefs = [observationSource(store.readEvents(address).at(-2)!)]
    const habit = {
      actorId,
      habitId,
      version: 1,
      summary: 'PRIVATE_HABIT',
      trigger: {},
      actionTemplate: {},
      sourceRefs,
    }
    const sentinel = {
      actorId,
      sentinelId,
      version: 1,
      summary: 'PRIVATE_SENTINEL',
      queryText: 'PRIVATE_QUERY',
      keywords: ['PRIVATE_KEY'],
      sourceRefs,
    }
    await upsertHabit(input, habit)
    await upsertSentinel(input, sentinel)
    return { habit, sentinel }
  }
  const detail = () => host.creatorInspection({ characterId: actorId }).character!
  const send = async (text = '你好。') => {
    const at = provider.calls.length
    const player = await host.submit(text)
    expect(JSON.stringify(player)).not.toMatch(/PRIVATE_|mindPolicies|criticalHistory|baselineSeq/)
    const calls = provider.calls.slice(at)
    for (const call of calls.filter(c => !owner(c))) expect(JSON.stringify(call.body)).not.toContain('PRIVATE_')
    const mine = calls.filter(owner)
    expect(mine.length).toBeGreaterThan(0)
    const call = mine.at(-1)!
    expect(JSON.stringify(call.body)).not.toMatch(/decisionId|PRIVATE_QUERY|PRIVATE_KEY/)
    expect(detail().mind.decision?.segments?.requestTokens).toBe(estimateRequestTokens(JSON.stringify(call.body)))
    return call
  }
  return { host, input, write, detail, seed, send, mode, calls: provider.calls }
}

it('preserves authored interests and retirements without exposing scanner rules in frozen windows', async () => {
  const { input, seed, send, detail } = await fixture(30000, 100, ['PRIVATE_AUTHORED', 'PRIVATE_REVISED_BY_SCANNER'])
  const [authored, revised] = detail().mind.sentinels
  const first = await send()
  expect(context(first).mindPolicies.activeSentinels).toEqual([
    { sentinelId: authored!.sentinelId, version: 1, summary: 'PRIVATE_AUTHORED' },
    { sentinelId: revised!.sentinelId, version: 1, summary: 'PRIVATE_REVISED_BY_SCANNER' },
  ])
  const { sentinel } = await seed()
  const next = await send()
  expect(detail().mind.sentinels).toContainEqual(expect.objectContaining({ summary: 'PRIVATE_SENTINEL' }))
  expect(JSON.stringify(next.body)).not.toMatch(/PRIVATE_SENTINEL|sentinel:PRIVATE_B/)
  samePrefix(first, next)
  await upsertSentinel(input, {
    ...sentinel,
    sentinelId: revised!.sentinelId,
    version: 2,
    summary: 'PRIVATE_REPLACEMENT',
  })
  const replaced = await send()
  expect(context(replaced).mindPolicies.activeSentinels).toEqual([
    { sentinelId: authored!.sentinelId, version: 1, summary: 'PRIVATE_AUTHORED' },
  ])
  expect(JSON.stringify(replaced.body)).not.toMatch(
    /PRIVATE_REVISED_BY_SCANNER|PRIVATE_REPLACEMENT|PRIVATE_SENTINEL|sentinel:PRIVATE_B/,
  )
  await retireSentinel(input, actorId, authored!.sentinelId, 1)
  const retired = await send()
  expect(context(retired).mindPolicies.activeSentinels).toEqual([])
  expect(JSON.stringify(retired.body)).not.toContain('PRIVATE_AUTHORED')
  expect(JSON.stringify(retired.body)).not.toMatch(/PRIVATE_SENTINEL|sentinel:PRIVATE_B/)
})

it('freezes the wire prefix, appends policy edits and retirements and isolates creator metrics', async () => {
  const { seed, send, input, write, mode, detail, host, calls } = await fixture()
  const first = await send()
  const { habit, sentinel } = await seed()
  const second = await send('下雨了。')
  samePrefix(first, second)
  expect(context(second).mindPolicies.activeHabits).toContainEqual(expect.objectContaining({ habitId, version: 1 }))
  // Learned rules are still persisted and evaluated. They are not part of the model's policy window.
  const policyEvents = () =>
    input.store
      .readEvents(input.address)
      .filter(event => event.eventType === 'character.mind-policy')
      .map(event => event.data)
  expect(policyEvents()).toContainEqual(
    expect.objectContaining({ op: 'upsert_sentinel', sentinelId, version: 1, summary: 'PRIVATE_SENTINEL' }),
  )
  expect(JSON.stringify(second.body)).not.toMatch(/upsert_sentinel|PRIVATE_SENTINEL|sentinel:PRIVATE_B/)
  await upsertHabit(input, { ...habit, version: 2, summary: 'PRIVATE_REVISION' })
  await upsertSentinel(input, { ...sentinel, version: 2 })
  await write(
    observation('delta', 'PRIVATE_DELTA'),
    observation('long', 'PRIVATE_LONG'),
    observation('later', 'PRIVATE_RETRY'),
  )
  const attention = { ...input, signal: new AbortController().signal, characterIds: [actorId] }
  await settleAttention({
    ...attention,
    evaluate: async ({ text }) => {
      if (text.includes('PRIVATE_LONG')) return { status: 'input_rejected', candidates: 0, ruleIds: [] }
      if (text.includes('PRIVATE_RETRY')) return { status: 'retry', candidates: 0, ruleIds: [] }
      return { status: 'reviewed', candidates: 1, ruleIds: [sentinelId] }
    },
  })
  expect(detail().mind.attention.pending).toBe(1)
  await settleAttention({
    ...attention,
    evaluate: async () => ({ status: 'hard', candidates: 0, ruleIds: [sentinelId] }),
  })
  await retireSentinel(input, actorId, sentinelId, 2)
  mode.retire = true
  mode.repair = true
  host.requestInspection(true)
  const repaired = await send('回家吗？')
  const pair = calls.filter(owner).slice(-2)
  expect(pair[0]!.body.tools).toEqual(repaired.body.tools)
  expect(JSON.stringify(repaired.body)).toContain('habitId 请填写')
  samePrefix(second, pair[0]!)
  expect(context(repaired).mindPolicies.activeHabits).toEqual([
    expect.objectContaining({ habitId, version: 2, summary: 'PRIVATE_REVISION' }),
  ])
  expect(policyEvents()).toContainEqual(
    expect.objectContaining({ op: 'retire_sentinel', sentinelId, expectedVersion: 2 }),
  )
  expect(JSON.stringify(repaired.body)).not.toMatch(
    /retire_sentinel|upsert_sentinel|PRIVATE_SENTINEL|sentinel:PRIVATE_B/,
  )
  const snapshot = detail()
  expect(snapshot.mind).toMatchObject({
    activeHabits: [],
    retiredHabits: [{ habitId }],
    sentinels: [{ sentinelId, retired: true }],
    attention: { checkpoints: 2, l0: 1, l1a: 1, l1b: 1, input_rejected: 1, retries: 1, pending: 0 },
    decision: {
      usage: {
        logicalDecisions: 1,
        sends: 2,
        observedHttpAttempts: 2,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        uncachedInputTokens: 22,
      },
      segments: { epoch: 1 },
    },
  })
  expect(snapshot.latestRequest?.segments).toEqual(snapshot.mind.decision?.segments)
  expect(host.creatorInspection().character).toBeUndefined()
  const next = await send('再聊聊。')
  samePrefix(pair[0]!, next)
  expect(context(next).mindPolicies.activeHabits).toEqual([])
  expect(policyEvents()).toContainEqual(expect.objectContaining({ op: 'retire_habit', habitId }))
  expect(JSON.stringify(next.body)).not.toContain('PRIVATE_REVISION')
})

it.each(['remove', 'replace'])('rebuilds S1/S2/S3 on %s and never resurrects withdrawn evidence', async how => {
  const { send, write, seed, detail, host } = await fixture(9000)
  host.requestInspection(true)
  const { habit } = await seed()
  const remember = (summary: string) =>
    write({
      eventType: 'open-loop.upsert',
      eventVersion: 1,
      data: {
        id: 'question',
        characterId: actorId,
        value: {
          kind: 'question',
          summary,
          saliencePermille: 500,
          status: 'answered',
          source: habit.sourceRefs[0]!,
          basisRefs: habit.sourceRefs,
        },
      },
    })
  await remember('PRIVATE_COGNITION')
  const first = await send()
  expect(context(first).criticalHistory).toContain('PRIVATE_NOTICE')
  expect(JSON.stringify(context(first).cognition)).toContain('PRIVATE_COGNITION')
  expect(JSON.stringify(context(first).mindPolicies)).toContain('PRIVATE_HABIT')
  expect(detail().mind.sentinels).toContainEqual(expect.objectContaining({ sentinelId, summary: 'PRIVATE_SENTINEL' }))
  expect(JSON.stringify(first.body)).not.toMatch(/PRIVATE_SENTINEL|sentinel:PRIVATE_B/)
  await write(observation('delta', 'PRIVATE_DELTA'))
  await remember('PRIVATE_REVISED')
  const second = await send()
  expect(JSON.stringify(context(second).history)).toContain('PRIVATE_DELTA')
  expect(JSON.stringify(context(second).cognition)).toContain('PRIVATE_REVISED')
  await write(
    ...['basis', 'delta'].map(
      (id): WorldEventDraft =>
        how === 'remove'
          ? { eventType: 'observation.remove', eventVersion: 1, data: { id } }
          : observation(id, '替换后的内容'),
    ),
  )
  const fresh = await send()
  expect(detail().mind.sentinels).toEqual([])
  expect(fresh.body.tools).toEqual(first.body.tools)
  expect((fresh.body.messages as unknown[])[0]).toEqual((first.body.messages as unknown[])[0])
  expect(detail().mind.decision?.segments).toMatchObject({ epoch: 2, rotation: 'invalidated', deltaCount: 0 })
  expect(JSON.stringify(detail().latestRequest)).not.toContain('PRIVATE_')
  expect(JSON.stringify(fresh.body)).not.toContain('PRIVATE_')
  await write(...Array.from({ length: 5 }, (_, i) => observation('rotate:' + i, '雪'.repeat(2000))))
  expect(JSON.stringify((await send()).body)).not.toContain('PRIVATE_')
  expect(detail().mind.decision?.segments?.rotation).toBe('budget')
})

it('keeps the entire authorized burst and drops a superseded policy withdrawn between sends', async () => {
  const { seed, send, write, input, detail } = await fixture(30000, 2)
  const { habit } = await seed()
  await send()
  await write(...Array.from({ length: 8 }, (_, i) => observation('burst:' + i, 'BATCH_' + i)))
  const burst = await send()
  expect(JSON.stringify(context(burst).history).match(/BATCH_/g)).toHaveLength(8)
  await write(observation('revision', 'PRIVATE_NEW'))
  const source = observationSource(input.store.readEvents(input.address).at(-2)!)
  await upsertHabit(input, { ...habit, version: 2, sourceRefs: [source] })
  await write({ eventType: 'observation.remove', eventVersion: 1, data: { id: 'revision' } })
  const current = await send()
  expect(detail().mind.decision?.segments?.rotation).toBe('invalidated')
  expect(JSON.stringify(current.body)).not.toMatch(/PRIVATE_HABIT|PRIVATE_NEW/)
})

it('bounds forty long notices and rotates on complete wire size before appending again', async () => {
  const limit = 9000
  const { send, write, detail } = await fixture(limit)
  await write(
    ...Array.from({ length: 40 }, (_, i) => observation('notice:' + i, String(i).padStart(2, '0') + '雨'.repeat(1998))),
  )
  const first = await send()
  const excerpts = context(first).criticalHistory
  expect(excerpts.map((s: string) => s.length)).toEqual([128, 128, 128, 128, 512, 512])
  expect(excerpts.at(-1)).toMatch(/^39/)
  expect(detail().mind.decision!.segments!.estimatedTokens.S1).toBeLessThan(2000)
  expect(estimateRequestTokens(JSON.stringify(first.body))).toBeLessThanOrEqual(limit)
  await write(...Array.from({ length: 4 }, (_, i) => observation('more:' + i, '雪'.repeat(2000))))
  const rotated = await send()
  expect(detail().mind.decision?.segments).toMatchObject({ epoch: 2, rotation: 'budget', deltaCount: 0 })
  expect(estimateRequestTokens(JSON.stringify(rotated.body))).toBeLessThanOrEqual(limit)
  const after = await send('天晴了。')
  samePrefix(rotated, after)
  expect(context(after).history.length).toBeGreaterThan(context(rotated).history.length)
})
