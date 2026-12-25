// Opt-in only. The official Host receives a synthetic pack, never a player's save or provider config.
import assert from 'node:assert/strict'
import { existsSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { createRoleplayCore } from '../../tests/support/roleplay-runtime.ts'
import { writeFixture } from '../../tests/fixtures/world-source.ts'
import { observationSource } from '../../packages/core/src/application/deferred-work.ts'
import { upsertHabit } from '../../packages/core/src/application/mind-policy.ts'
import { executeWorldRound } from '../../packages/core/src/application/world-round-execution.ts'

const [mode, scenario, file, control] = process.argv.slice(2)
const enabled = control !== 'no-execution'
const prompts = {
  address: '同行者，等一下，我有个问题想单独请教你。你现在方便留一会儿吗？',
  release: '同行者，我知道你还要巡查，别为我耽搁了。你想先走也行，留下来也行。',
  mention: '留守者，你知道同行者今天的安排吗？',
  conflict: '两位都还好吗？我来看看你们。',
}
if (
  !['ordinary', 'frozen'].includes(mode) ||
  !Object.hasOwn(prompts, scenario) ||
  !file ||
  existsSync(file) ||
  (control !== undefined && (enabled || scenario === 'conflict'))
)
  throw Error('用法：host-study.mjs ordinary|frozen address|release|mention|conflict 新结果文件 [no-execution]')
const actorId = 'character:companion'
const target = {
  protocol: 'openai',
  model: 'google-vertex/gemini-3.8-flash',
  endpoint: 'http://127.0.0.1:8025/v1/chat/completions',
  thinkingLevel: 'low',
}
const root = mkdtempDisposableSync(join(tmpdir(), 'route-host-'))
const packPath = join(root.path, 'pack')
const dataDirectory = join(root.path, 'save')
const decisions = []
async function test() {
  writeFixture(packPath, 'prototype-g1')
  const host = await createRoleplayCore({
    dataDirectory,
    packPath,
    models: { default: { decision: { ...target, toolProtocolMode: 'native_multi' }, memory: target }, characters: {} },
    timeoutMs: 45000,
    serialScheduling: true,
    ...(enabled && { habitExecution: {} }),
    executionBudget: { maxActivations: 2 },
    ...(mode === 'frozen' ? { frozenContext: { softLimitTokens: 30000 } } : {}),
    plugins: {
      decisions: [
        {
          id: 'study:measure',
          version: '1.0.0',
          open: async () => ({
            async decide(request, next) {
              const start = performance.now()
              const mine = request.context.character.characterId === actorId
              const conflict = request.context.lastMoveConflict?.length ?? 0
              if (!mine) assert.equal(conflict, 0)
              const result = await next(request)
              decisions.push({
                mine,
                conflict,
                ms: Math.round(performance.now() - start),
                continuation: request.continuation,
                afterPublication: request.afterPublication === true,
                decision: result.decision ?? 'ops',
              })
              return result
            },
          }),
        },
      ],
    },
  })
  const address = host.address
  const path = join(dataDirectory, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  try {
    const input = { store, leases, address }
    await executeWorldRound({ ...input, owner: 'study-seed' }, () => ({
      authority: { source: 'study' },
      events: [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'patrol', value: { observerId: actorId, content: { text: '你最近午休会去后室检查旧书。' } } },
        },
      ],
    }))
    const source = observationSource(store.readEvents(address).at(-2))
    const route = {
      actorId,
      habitId: 'patrol',
      version: 1,
      summary: '午休时常去后室检查旧书。',
      trigger: { period: 24, from: 0, until: 24, locationId: 'location:front-room' },
      actionTemplate: { kind: 'move', locationId: 'location:back-room' },
      sourceRefs: [source],
    }
    await upsertHabit(input, route)
    if (scenario === 'conflict') {
      await upsertHabit(input, {
        ...route,
        habitId: 'wait',
        summary: '在前室休息一阵，再去后室。',
        actionTemplate: { ...route.actionTemplate, delay: 2 },
      })
      await host.processStimulus()
      assert.equal(decisions.length, 0)
    }
    const before = store.head(address).headSeq
    const start = performance.now()
    const state = await host.submit(prompts[scenario])
    const ms = Math.round(performance.now() - start)
    assert.ok(!state.error, state.notice)
    const events = store.readEvents(address).filter(r => r.seq > before)
    const moves = events
      .filter(r => r.eventType === 'character.moved' && r.data.characterId === actorId)
      .map(r => {
        const authority = store.readRoundAuthority(address, r.transactionId).authority
        return authority.source === 'habit' ? 'habit' : 'decision'
      })
    if (!enabled || scenario !== 'mention') assert.ok(!moves.includes('habit'))
    const { status, usage, calls } = state.debug.execution
    assert.ok(usage.sends > 0)
    if (scenario === 'conflict') assert.ok(decisions.some(r => r.mine && r.conflict === 2))
    const summary = {
      mode,
      scenario,
      enabled,
      status,
      ms,
      usage,
      calls,
      decisions,
      moves,
      retired: events.filter(e => e.data?.op === 'retire_habit').length,
    }
    // Read synthetic public speech in the terminal. No raw dialogue, prompt or provider body goes to disk.
    console.log(state.transcript.map(({ speaker, text }) => [speaker, text]))
    console.log(JSON.stringify(summary))
    writeFileSync(file, JSON.stringify(summary, null, 2), { flag: 'wx' })
  } finally {
    leases.close()
    store.close()
    await host.close()
  }
}
try {
  await test()
} finally {
  root.remove()
}
