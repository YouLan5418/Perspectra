import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ScriptedModel } from '@perspectra/providers/scripted-model'
import { canonicalizeWorldJson, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { assembleCoreMemory } from '../../apps/host/src/memory-composition.ts'
import { assembleRoleplay, officialContextOrder } from '../../apps/host/src/official-bundle.ts'
import { defaultEmbeddingParameters, DEFAULT_PLAY_SETTINGS } from '../../apps/host/src/play-settings.ts'
import { DEFAULT_RUNTIME_TUNING } from '../../apps/host/src/runtime/runtime-tuning.ts'
import { WorldHostRuntime, type WorldHostOptions } from '../../apps/host/src/runtime/world-runtime.ts'
import { tailRuntimeIdentity } from '../../apps/host/src/tail-runtime-identity.ts'
import { readTailSelection } from '../../apps/host/src/tail-storage.ts'
import { fakeModels } from '../support/fake-provider.ts'
import { packFixture } from '../support/pack-fixture.ts'

// Simulate a source edit without touching any source file or mutating the running Host.
const edit = vi.hoisted(() => ({ suffix: '' }))
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync(...args: Parameters<typeof fs.readFileSync>) {
      const original = fs.readFileSync(...args)
      return edit.suffix && String(args[0]).replaceAll('\\', '/').endsWith(edit.suffix)
        ? Buffer.concat([Buffer.from(original), Buffer.from('\nexport const changed = true\n')])
        : original
    },
  }
})

const roots: string[] = []
const hosts: WorldHostRuntime[] = []
afterEach(async () => {
  edit.suffix = ''
  for (const host of hosts.splice(0)) await host.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

it.each(['runtime/world-runtime.ts', 'gameplay/gameplay-runtime.ts', 'runtime/character-recall-queries.ts'])(
  'includes the executable Host module %s in source-mode identity',
  module => {
    const before = tailRuntimeIdentity()
    edit.suffix = 'apps/host/src/' + module
    expect(tailRuntimeIdentity()).not.toBe(before)
  },
)

const wakeup = (identity: WorldJsonObject) => ({
  id: 'night-shift',
  version: '1.0.0',
  identity,
  open: async () => ({ nominate: () => [] }),
})
const models = (key: string) => fakeModels('https://chat.invalid/v1/chat/completions', 'openai', 'fixture', key)
const embedding = (key: string, threshold = 0.82) => ({
  provider: { endpoint: 'https://embedding.invalid/v1/embeddings', model: 'fixture', apiKey: key },
  parameters: { ...defaultEmbeddingParameters('attention', false), attentionThreshold: threshold },
})

async function round(options: Partial<WorldHostOptions> = {}) {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'tail-environment-'))
  roots.push(dataDirectory)
  const model = new ScriptedModel()
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unexpected network request')))
  const open = async ({ plugins, ...rest }: Partial<WorldHostOptions>) => {
    const host = await WorldHostRuntime.create({
      dataDirectory,
      packPath: packFixture('prototype-g1'),
      models: models('original-model-key'),
      composition: assembleRoleplay({ llmTransport: model.provider, ...plugins }),
      ...rest,
    })
    hosts.push(host)
    return host
  }
  const host = await open(options)
  expect((await host.submit('你听到了吗？')).error).toBeFalsy()
  expect(model.inputs.length).toBeGreaterThan(0)
  const tail = readTailSelection(dataDirectory)!.tail!
  expect(tail.environment).not.toContain('original-model-key')
  await host.close()
  return { dataDirectory, open, model, tail }
}

const changes: [string, Partial<WorldHostOptions>][] = [
  ['additional wakeup', { plugins: { wakeups: [wakeup({ hour: 7 })] } }],
  ['frozen context', { frozenContext: { softLimitTokens: 8000 } }],
  ['read step limit', { maxReadSteps: 0 }],
  ['activation budget', { executionBudget: { maxConcurrentActivations: 1 } }],
  ['model deadline', { timeoutMs: 5000 }],
  ['expression choices', { stageExpressions: { 'character:companion': ['smile'] } }],
  [
    'read tool',
    {
      queries: new Map([
        [
          'check_clock',
          { description: '时钟', schema: { type: 'object' }, read: async () => ({ value: 0, sourceRefs: [] }) },
        ],
      ]),
    },
  ],
]
it.each(changes)('refuses regeneration before dispatch when the %s changes', async (_, change) => {
  const { open, model, tail, dataDirectory } = await round()
  const reopened = await open(change)
  const calls = model.inputs.length
  await expect(reopened.regenerate(tail.id, randomUUID())).rejects.toThrow('环境已改变')
  expect(model.inputs).toHaveLength(calls)
  expect(readTailSelection(dataDirectory)!.tail).toEqual(tail)
})

it('accepts an equivalent explicit configuration of the default Host', async () => {
  const { open, tail } = await round()
  const compatible = await open({
    playSettings: DEFAULT_PLAY_SETTINGS,
    tuning: { ...DEFAULT_RUNTIME_TUNING, reactionDeadlineSeconds: DEFAULT_PLAY_SETTINGS.reactionDeadlineSeconds },
    timeoutMs: DEFAULT_PLAY_SETTINGS.modelTimeoutSeconds * 1000,
    maxReadSteps: 2,
    executionBudget: { maxConcurrentActivations: 2 },
    plugins: { decisionOrder: officialContextOrder },
  })
  expect((await compatible.regenerate(tail.id, randomUUID())).tailRound?.candidateIds).toHaveLength(2)
})

it('checks attention settings on candidate switch, while keys, object order and UI preferences can change', async () => {
  const { open, tail, dataDirectory } = await round({
    plugins: { wakeups: [wakeup({ hour: 7, active: true })] },
    attention: { e5Directory: false, target: embedding('original-embedding-key') },
  })
  expect(tail.environment).not.toContain('original-embedding-key')
  const rotated = {
    models: models('rotated-model-key'),
    plugins: { wakeups: [wakeup({ active: true, hour: 7 })] },
    attention: { e5Directory: false as const, target: embedding('rotated-embedding-key') },
    appearance: 'dark' as const,
    reading: { fontSize: 20, lineHeight: 1.8, autoFollow: false },
    audio: { muted: true, volume: 0, voiceEnabled: false },
  }
  const compatible = await open(rotated)
  const result = await compatible.regenerate(tail.id, randomUUID())
  expect(result.tailRound?.candidateIds).toHaveLength(2)
  await compatible.close()
  const previous = readTailSelection(dataDirectory)!
  const changed = await open({
    ...rotated,
    attention: { e5Directory: false, target: embedding('rotated-embedding-key', 0.75) },
  })
  await expect(changed.selectCandidate(previous.tail!.id, tail.id, randomUUID())).rejects.toThrow('环境已改变')
  expect(readTailSelection(dataDirectory)).toEqual(previous)
  expect(fetch).not.toHaveBeenCalled()
})

it('binds standalone Core memory to the effective cache route independently of keys', () => {
  const identity = (key: string, route: boolean, character: boolean) => {
    const connections = models(key)
    const base = connections.default
    const role = { ...base, memory: { ...base.memory, ...(route ? { cacheMode: 'opencode-go' as const } : {}) } }
    const run = async () => ({})
    return assembleCoreMemory({
      models: character
        ? { ...connections, characters: { 'character:friend': role } }
        : { ...connections, default: role },
      run,
      buildRun: run,
    }).identity
  }
  for (const character of [true, false]) {
    const original = identity('one', true, character)
    expect(identity('two', true, character)).toEqual(original)
    expect(identity('one', false, character)).not.toEqual(original)
  }
})

it('binds Core memory identity to its embedding model and fractional recall settings without credentials', () => {
  const identity = (key: string, model = 'test', semanticMin = 0.3) => {
    const run = async () => ({})
    const memory = assembleCoreMemory({
      models: models(key),
      run,
      buildRun: run,
      embedding: {
        provider: { ...embedding(key).provider, model },
        parameters: { ...defaultEmbeddingParameters('memory', false), semanticMin },
      },
    })
    return Buffer.from(canonicalizeWorldJson(memory.identity!)).toString('utf8')
  }
  const before = identity('original-memory-key')
  expect(before).not.toContain('original-memory-key')
  expect(identity('rotated-memory-key')).toBe(before)
  expect(identity('rotated-memory-key', 'new-model')).not.toBe(before)
  expect(identity('rotated-memory-key', 'test', 0.45)).not.toBe(before)
})
