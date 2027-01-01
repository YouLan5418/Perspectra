import * as turns from '../../packages/providers/src/chat/character-turn-call.ts'
import { Context } from '@deepseek-ai/cordis'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createPluginCallContext, createWorldInstanceScope } from '@perspectra/core/runtime'
import { coreMemoryProvider, CORE_MEMORY_ID } from '@perspectra/memory-core'
import { RequestInspector, estimateRequestTokens } from '@perspectra/providers/chat'
import { officialLlmProvider } from '@perspectra/providers/llm'
import { brandId } from '@perspectra/sdk/contracts'
import type { MemoryInstance, WorldServices } from '@perspectra/sdk'
import { guardedLlm, guardedMemory, runDecision } from '../../apps/host/src/runtime/character-decision.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'

const actor = brandId('character:alice', 'CharacterId')
const privateReasoning = 'PRIVATE_REASONING'.repeat(2200)
async function fixture(model = 'fixture', repair = false, triggerTokens = 6000) {
  const folder = mkdtempSync(join(tmpdir(), 'decision-wire-'))
  const scope = await createWorldInstanceScope(new Context())
  const wire: string[] = []
  const server = await startFakeProvider('openai', (_call, raw) => {
    wire.push(raw)
    if (repair && wire.length === 1) return { thinking: privateReasoning, calls: [{ name: 'express', args: {} }] }
    return { text: 'abstain' }
  })
  const models = fakeModels(server.endpoint, 'openai', model)
  const world = {
    instanceDirectory: folder,
    worldVersion: 'v1',
    address: { tenantId: 'tenant:test', worldId: 'world:fixture', branchId: 'branch:main' },
    cast: { characterIds: [actor], characterNames: new Map(), locationNames: new Map(), playerName: 'Player' },
    world: {},
  } as unknown as WorldServices
  const run = vi.fn(async () => {
    throw new Error('decision tests must not start background models')
  })
  const { signal } = new AbortController()
  const memory = await coreMemoryProvider({
    models,
    run,
    buildRun: run,
    settings: {
      memoryTriggerTokens: triggerTokens,
      memoryCompactTokens: 100,
      memoryRecentTokens: 0,
      memoryMaxItems: 6,
      memoryMaxJsonChars: 12000,
    },
  }).open(world, signal)
  const inspector = new RequestInspector()
  inspector.configure(true)
  const llm = await officialLlmProvider({
    inspector,
    models: {
      default: { ...models.default, decision: { ...models.default.decision, toolProtocolMode: 'native_multi' } },
      characters: {},
    },
    settings: { publicationCharacters: 2000, modelTimeoutSeconds: 30 },
    onCall: () => {},
    onRoleCall: () => {},
  }).open(world, signal)
  onTestFinished(async () => {
    await memory.close?.()
    await llm.close?.()
    await scope.close()
    await server.close()
    rmSync(folder, { recursive: true, force: true })
    expect(run).not.toHaveBeenCalled()
  })
  const report = vi.fn()
  const wrapped = guardedLlm(llm, 'official-llm', createPluginCallContext(scope), report)
  const core = guardedMemory(memory, CORE_MEMORY_ID, createPluginCallContext(scope), report)
  const spent = vi.fn()
  const decide = (selected: MemoryInstance = core, extra = '') =>
    runDecision(
      {
        llm: wrapped,
        memory: selected,
        presetsPrepare: true,
        simulate: () => undefined,
        spendCall: spent,
        trace: () => {},
      },
      {
        context: {
          character: { characterId: actor },
          observations: [
            { id: 'obs:one', sourceSeq: 1, value: { observerId: actor, content: { text: '旧记录' } } },
            { id: 'obs:two', sourceSeq: 2, value: { observerId: actor, content: { text: '近况' + extra } } },
          ],
        },
        continuation: false,
      },
      signal,
      () => true,
    )
  const read = (name: string) => {
    const file = join(folder, 'memory-core', name + '-trace.jsonl')
    return existsSync(file)
      ? readFileSync(file, 'utf8')
          .trim()
          .split('\n')
          .map(line => JSON.parse(line))
      : []
  }
  return { decide, read, wire, report, spent, inspector }
}

it('schedules Core compaction at the actual repair window and never forwards hidden reasoning to memory', async () => {
  const { decide, wire, read, inspector } = await fixture('fixture', true)
  await decide()
  expect(wire).toHaveLength(2)
  expect(wire[1]).toContain(privateReasoning)
  const tokens = wire.map(body => estimateRequestTokens(body) + 512)
  const inspected = inspector.snapshot().requests
  expect(inspected.map(row => row.estimatedBodyTokens + 512)).toEqual(tokens)
  expect(JSON.stringify(inspected)).not.toMatch(/PRIVATE_REASONING|format_error|providerWindow/)
  expect(tokens[0]).toBeLessThan(6000)
  expect(tokens[1]).toBeGreaterThan(6000)
  expect(read('compaction')).toMatchObject([
    { actor, cutoff: 1, estimatedPromptTokens: tokens[1], triggerTokens: 6000 },
  ])
  expect(JSON.stringify([read('model'), read('compaction')])).not.toMatch(
    /PRIVATE_REASONING|format_error|providerWindow/,
  )
})

it('signals a recoverable small-window overrun before network dispatch, preserving the most recent group', async () => {
  const { decide, wire, read } = await fixture('gpt-4', false, 170000)
  const result = await decide(undefined, '旧'.repeat(9500)).then(
    () => 'sent',
    () => 'rejected',
  )
  expect(wire).toHaveLength(0)
  expect(result).toBe('rejected')
  const trace = read('compaction')
  expect(trace).toMatchObject([{ actor, cutoff: 1 }])
  expect(trace[0].triggerTokens).toBeLessThanOrEqual(8192)
  expect(trace[0].estimatedPromptTokens).toBeGreaterThan(8192)
  expect(read('model')).toEqual([])
})

it('keeps plain text observation for a replacement memory and never forwards signed tool state', async () => {
  const { decide, wire } = await fixture('fixture', true)
  const observeContext = vi.fn()
  await decide({ project: async request => request, observeContext })
  expect(wire).toHaveLength(2)
  expect(observeContext).toHaveBeenCalledOnce()
  expect(observeContext.mock.calls[0]![1]).toContain('旧记录')
  expect(JSON.stringify(observeContext.mock.calls)).not.toMatch(/PRIVATE_REASONING|format_error|providerWindow/)
})

it('non-JSON: Core still receives the authorized request and measured provider window', async () => {
  const prepare = turns.prepareToolCall
  using spy = vi.spyOn(turns, 'prepareToolCall').mockImplementation((...args) => {
    const call = prepare(...args)
    return {
      ...call,
      messages: call.messages.map(m => (m.role === 'user' ? { ...m, content: '当前授权文本 旧记录 近况' } : m)),
    }
  })
  const { decide, wire, read } = await fixture('fixture', false, 1000)
  await decide()
  expect(spy).toHaveBeenCalled()
  expect(wire[0]).toContain('当前授权文本')
  expect(wire[0]).not.toMatch(/rendered|providerWindow|obs:one/)
  expect(read('compaction')).toMatchObject([
    { actor, cutoff: 1, estimatedPromptTokens: estimateRequestTokens(wire[0]!) + 512 },
  ])
})
