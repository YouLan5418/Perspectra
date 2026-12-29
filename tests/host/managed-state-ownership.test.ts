import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, onTestFinished } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { gameplayFile, interactionsFile } from '../../apps/host/src/editor/interaction-compiler.ts'
import { previousInteractionSource } from '../../apps/host/src/runtime/managed-state-recovery.ts'
import { split, suffix, statusFile, type ManagedStatus } from '../../apps/host/src/managed/rule-declarations.ts'
import { rulesFile } from '../../apps/host/src/editor/rule-source.ts'
import {
  assertSavedPackContent,
  bindSavedPackContent,
  loadPackContent,
  previousActivationPack,
} from '../../apps/host/src/runtime/pack-content.ts'
import type { PluginSetRecord } from '../../apps/host/src/runtime/plugin-set.ts'
import { preflightSave } from '../../apps/host/src/save-preflight.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { writeFixture } from '../fixtures/world-source.ts'

// Exact plugin-set record from the 8ed23eca side of tests/experiments/state-save-reopen.mjs.
// The saved declaration order deliberately differs from alphabetical import order.
const id = 'pack-interactions',
  open = 'z-campus-open',
  slot = 'a-slot',
  counter = 'local-counter'
const original = {
  pluginVersion: '1',
  dataVersion: 1,
  statuses: [
    { key: counter, type: 'number', owner: 'public' },
    { key: open, type: 'boolean', owner: 'public' },
    { key: slot, type: 'string', owner: 'public' },
  ],
  activities: [],
  digest: 'sha256:3594be0e63ad8ba63e390c762427226f0a90d432509da1f21870cc886a4eb1bb',
}
const saved: PluginSetRecord = { seams: {}, gameplayData: { [id]: original } }
async function sample() {
  const root = mkdtempSync(join(tmpdir(), 'managed-state-history-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const project = join(root, 'porch-note')
  writeFixture(project, 'porch-note')
  const variables = [
    { key: slot, label: '时段', type: 'string', initial: 'dawn', options: ['dawn', 'evening'] },
    { key: open, label: '校庆开幕', type: 'boolean', initial: false },
  ]
  writeFileSync(join(project, rulesFile), JSON.stringify({ variables, events: [], pacing: [] }))
  const draft = {
    version: 1,
    travelLocks: [],
    variables: [{ key: counter, label: '登记次数', type: 'number', initial: 0 }],
    interactions: ['porch:open-campus', 'porch:close-campus'].map((id, i) => ({
      id,
      label: i ? '收起校庆迎宾牌' : '竖起校庆迎宾牌',
      targetKind: 'self',
      allowNpc: false,
      responders: 'none',
      when: { kind: 'world', ref: open, value: !!i },
      effects: [
        { kind: 'set-world-var', ref: counter, value: i + 1 },
        { kind: 'set-world-var', ref: open, value: !i },
        { kind: 'set-world-var', ref: slot, value: i ? 'dawn' : 'evening' },
      ],
    })),
  }
  writeFileSync(join(project, interactionsFile), JSON.stringify(draft))
  const pack = (await exportProject(project, join(root, 'pack'))).directory
  async function load() {
    const result = loadPackContent(pack, await compileWorldPackSource(pack, []))!
    onTestFinished(() => result.close())
    return result
  }
  return { pack, load }
}

it('reads the exact generated v1 contract while keeping the current providers and digests authoritative', async () => {
  const { load, pack } = await sample()
  const current = await load()
  expect(current.gameplayData[id]!.statuses.map(s => s.key)).toEqual([counter])
  expect(current.hashes[id]).not.toBe(original.digest)
  // Pack admission must not consult unselected workspace drafts.
  writeFileSync(join(pack, interactionsFile), '{incomplete')
  writeFileSync(join(pack, rulesFile), '{incomplete')
  const reader = await load()
  expect(() => assertSavedPackContent(saved, reader.compatibility)).not.toThrow()
  const bound = bindSavedPackContent(reader, saved)!
  expect(bound.gameplayData).toEqual(current.gameplayData)
  expect(bound.savedGameplayData).toEqual(saved.gameplayData)
  expect(reader.savedGameplayData).toBeUndefined()
  expect(bound.hashes).toEqual(current.hashes)
  expect(bound.gameplay[0]!.states?.map(s => s.key)).toEqual([counter])
  expect(bound.gameplay[0]!.stateReferences?.map(s => s.key)).toEqual([slot, open])
  expect(() => assertSavedPackContent({ gameplayData: bound.gameplayData }, reader.compatibility)).not.toThrow()
}, 60000)

it('refuses changed v1 records including altered ownership, missing values or the wrong historical digest', async () => {
  const { load } = await sample()
  const current = await load()
  for (const before of [
    { ...original, digest: current.hashes[id]! },
    { ...original, pluginVersion: '2' },
    { ...original, dataVersion: 2 },
    { ...original, statuses: original.statuses.slice(1) },
    { ...original, statuses: original.statuses.map(row => (row.key === open ? { ...row, owner: 'character' } : row)) },
    { ...original, statuses: original.statuses.map(row => (row.key === slot ? { ...row, type: 'number' } : row)) },
    { ...original, activities: [{ key: 'old' }] },
  ]) {
    expect(() => assertSavedPackContent({ gameplayData: { [id]: before } }, current.compatibility)).toThrow(
      /pack-interactions/,
    )
  }
}, 60000)

it.each([
  [gameplayFile, (source: string) => source + '// 手写\n'],
  ['scripts/status.js', (source: string) => source + '// 手写\n'],
  ['scripts/status.js', (source: string) => source.replace('"initial":"dawn"', '"initial":"evening"')],
] as const)(
  'requires both intact generated sources and identical old defaults (%s)',
  async (file, edit) => {
    const { load, pack } = await sample()
    const path = join(pack, file)
    const originalText = readFileSync(path, 'utf8')
    const changed = edit(originalText)
    expect(changed).not.toEqual(originalText)
    writeFileSync(path, changed)
    const modified = await load()
    expect(() => assertSavedPackContent(saved, modified.compatibility)).toThrow(/z-campus-open/)
  },
  60000,
)

it('never activates another world when a managed pack keeps its keys but changes a locked asset', async () => {
  const { pack } = await sample()
  const dataDirectory = join(pack, '..', 'save')
  const stub = await startFakeProvider('openai', () => ({ tool: { decision: 'abstain' } }))
  onTestFinished(stub.close)
  const open = () =>
    WorldHostRuntime.create({
      packPath: pack,
      dataDirectory,
      models: fakeModels(stub.endpoint),
      serialScheduling: true,
    })
  const first = await open()
  const address = first.address
  const head = (await first.state()).debug.headSeq
  await first.close()
  const file = join(pack, 'scripts/status.js')
  const old = readFileSync(file, 'utf8')
  writeFileSync(file, '// 改动基础规则\n' + old)
  await expect(preflightSave(pack, dataDirectory)).rejects.toThrow(/世界包与存档中的世界不一致/)
  const changed = await open().then(
    async runtime => {
      await runtime.close()
      return 'opened'
    },
    (error: Error) => error.message,
  )
  expect(changed).toMatch(/世界包与存档中的世界不一致/)
  writeFileSync(file, old)
  const restored = await open()
  try {
    expect(restored.address).toEqual(address)
    expect((await restored.state()).debug.headSeq).toBe(head)
  } finally {
    await restored.close()
  }
}, 60000)

it('recognizes the old empty template only with the exact generated status adapter and previous envelope', async () => {
  const root = mkdtempSync(join(tmpdir(), 'managed-empty-history-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const project = join(root, 'source')
  await createWorld(project, { title: '校庆', player: '小满', companion: '青禾', location: '礼堂' })
  const variables = [{ key: open, label: '开幕', type: 'boolean', initial: false }]
  const draft = {
    version: 1,
    travelLocks: [],
    interactions: [
      {
        id: 'campus:open',
        label: '剪彩',
        targetKind: 'self',
        allowNpc: false,
        responders: 'none',
        when: { kind: 'world', ref: open, value: false },
        effects: [{ kind: 'set-world-var', ref: open, value: true }],
      },
    ],
  }
  // The old compiler claimed the only rule variable, so no status script was published.
  writeFileSync(join(project, interactionsFile), JSON.stringify({ ...draft, variables }))
  const prev = (await exportProject(project, join(root, 'old'))).directory
  const before = await compileWorldPackSource(prev, [])
  expect(before.assets.map(a => a.path)).toEqual([gameplayFile])
  expect(before.plugins).toEqual({})
  const old = loadPackContent(prev, before)!
  onTestFinished(() => old.close())
  const record = { seams: {}, gameplayData: old.gameplayData }
  writeFileSync(join(project, interactionsFile), JSON.stringify(draft))
  writeFileSync(join(project, rulesFile), JSON.stringify({ variables, events: [], pacing: [] }))
  const current = (await exportProject(project, join(root, 'new'))).directory
  const pack = await compileWorldPackSource(current, [])
  expect(pack.plugins).toEqual({ 'pack-scripts': {} })
  expect(previousActivationPack(current, pack, record, before.packHash)).toEqual(before)
  const drift = { ...pack, content: { ...pack.content, world: { ...pack.content.world, title: '换了一场校庆' } } }
  expect(() => previousActivationPack(current, drift, record, before.packHash)).toThrow(/世界包与存档/)
  const script = join(current, 'scripts/status.js')
  writeFileSync(script, '// 手写初始化器\n' + readFileSync(script, 'utf8'))
  const edited = await compileWorldPackSource(current, [])
  expect(() => previousActivationPack(current, edited, record, before.packHash)).toThrow(/世界包与存档/)
}, 60000)

it('limits the v1 proof to historically representable ownership, visibility and permissions', async () => {
  const { pack } = await sample()
  const source = readFileSync(join(pack, gameplayFile), 'utf8')
  const rules = readFileSync(join(pack, statusFile), 'utf8')
  const audience = JSON.parse(readFileSync(join(pack, 'worldpack.source.json'), 'utf8')).scripts.gameplay.responders
  const { original, rows } = split<ManagedStatus>(statusFile, rules)
  expect(previousInteractionSource(source, rules, audience)).toBeDefined()
  for (const patch of [
    { bar: true },
    { playerTruth: true },
    { locations: ['location:start'] },
    { proposers: ['pack-interactions', 'other'] },
    { unrecognized: false },
  ]) {
    const changed =
      original +
      suffix(
        statusFile,
        rows.map(r => (r.key === open ? { ...r, ...patch } : r)),
      )
    expect(previousInteractionSource(source, changed, audience)).toBeUndefined()
  }
})
