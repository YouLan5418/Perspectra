import { useModelInput } from '../support/decision-inputs.ts'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { parseReflectionConfig } from '@perspectra/providers/mind'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { WorldStore } from '@perspectra/core/store'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { loadReflectionConfig } from '../../apps/host/src/runtime/reflection-source.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import type { reflectionBook } from '../../apps/host/src/editor/reflection.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import { saveRecord, worldRecords } from '../../apps/host/src/editor/world-records.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { EditConflict, saveGraph } from '../../apps/host/src/editor/project.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { startFakeProvider, fakeModels } from '../support/fake-provider.ts'

const inputFromWire = useModelInput()
type Book = Awaited<ReturnType<typeof reflectionBook>>
const file = 'cognition-reflection.json',
  mf = 'worldpack.source.json',
  npc = 'character:companion'
let temp: string, root: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'creator-reflection-'))
  root = join(temp, 'pack')
})
afterEach(() => rmSync(temp, { force: true, recursive: true }))
const read = (name: string) => JSON.parse(readFileSync(join(root, name), 'utf8'))
const put = (name: string, value: unknown) => writeFileSync(join(root, name), JSON.stringify(value))
const book = () => editorCommand(root, { operation: 'reflection' }) as Promise<Book>
const save = (config: unknown, base: unknown = null) =>
  editorCommand(root, { operation: 'reflection-save', base, config }) as Promise<Book>
const refs = (kind: string, id: string) => editorCommand(root, { operation: 'reflection-references', kind, id })
const setup = () => createWorld(root, { title: '钟楼', player: '旅人', companion: '阿舟', location: '门廊' })
it('keeps the player slot and controller assignments intact when an explicit reflection actor would become manual', async () => {
  await setup()
  await save({ triggers: [{ kind: 'conversation', actors: [npc] }] })
  const records = worldRecords(root).records
  const slot = records.find(r => r.kind === 'slot')!
  const change = { kind: 'slot', id: slot.id, base: slot.values, values: { characterId: npc } }
  expect(() => saveRecord(root, change)).toThrow('反思')
  await expect(editorCommand(root, { operation: 'record-save', ...change })).rejects.toThrow('反思')
  expect(worldRecords(root).records).toEqual(records)
})
it('collects real beats, pending rules and activities, validates all trigger forms, then loads the export', async () => {
  await setup()
  mkdirSync(join(root, 'scripts'), { recursive: true })
  const m = read(mf)
  m.plugins = { ...m.plugins, 'official-pacing': {} }
  m.assetFiles.push('scripts/pacing.js')
  put(mf, m)
  const script = `globalThis.pacingScript={definition:{cycleRounds:8,chance:1,cooldownRounds:{low:0,medium:0,high:0},recoveryRounds:0,beats:{knock:{intensity:'low'}}},beats:{knock:{when:()=>[['总是',true]],apply:()=>({notice:'敲门声'})}}}`
  writeFileSync(join(root, 'scripts/pacing.js'), script)
  saveRule(root, { kind: 'variable', base: null, row: { key: 'light', label: '灯', type: 'boolean', initial: true } })
  saveRule(root, {
    kind: 'event',
    base: null,
    row: {
      id: 'dark',
      type: 'power.outage@1',
      observation: '灯灭了',
      location: 'location:start',
      round: 2,
      set: { key: 'light', value: false },
    },
  })
  saveGraph(root, null, {
    key: 'tea',
    title: '茶会',
    opening: '水开了',
    choices: [
      { id: 'pour', label: '倒茶', condition: { kind: 'always' }, result: '茶已倒好', speech: '', next: 'end' },
    ],
  })
  const initial = await book()
  expect(initial.base).toBeNull()
  expect(initial.actors.map(c => c.id)).toEqual([npc])
  const triggers = [
    { kind: 'status', key: 'light', to: false, actors: 'present' },
    { kind: 'world-event', key: 'dark', actors: 'witnesses' },
    { kind: 'activity-end', key: 'tea', actors: [npc] },
    { kind: 'beat', key: 'knock' },
    { kind: 'conversation', minimumObservations: 2, channels: ['speech', 'message'] },
  ]
  for (const [kind, id] of [
    ['status', 'light'],
    ['world-event', 'dark'],
    ['activity-end', 'tea'],
    ['beat', 'knock'],
  ] as const) {
    expect(initial.options[kind].some(o => o.id === id)).toBe(true)
    await expect(save({ triggers: [{ kind, key: 'missing' }] })).rejects.toThrow('missing')
  }
  for (const patch of [
    { actors: ['character:player'] },
    { actors: [npc, npc] },
    { minimumObservations: 1 },
    { channels: ['other'] },
    { channels: ['speech', 'speech'] },
    { to: true },
  ])
    await expect(save({ triggers: [{ kind: 'conversation', ...patch }] })).rejects.toThrow()
  await expect(save({ triggers: [{ kind: 'status', key: 'light', to: 'false' }] })).rejects.toThrow('状态类型')
  await expect(save({ triggers, maxCallsPerCycle: 13 })).rejects.toThrow()
  expect(read(mf)).toEqual(m)
  const config = { triggers, maxCallsPerCycle: 2 }
  const saved = await save(config)
  expect(read(file)).toEqual(config)
  expect(saved.base).toEqual(config)
  await expect(save(config)).rejects.toBeInstanceOf(EditConflict)
  expect(await refs('character', npc)).toMatchObject([{ section: 'reflection', id: '2' }])
  expect(await refs('activity', 'tea')).toMatchObject([{ id: '2' }])
  expect(await refs('world', 'light')).toMatchObject([{ id: '0' }])
  expect(await refs('event', 'dark')).toMatchObject([{ id: '1' }])
  expect(await refs('beat', 'knock')).toMatchObject([{ id: '3' }])
  expect(readFileSync(join(root, 'scripts/pacing.js'), 'utf8')).toBe(script)
  const out = await exportProject(root, join(temp, 'out')),
    pack = await compileWorldPackSource(out.directory, [])
  expect(loadReflectionConfig(out.directory, pack, parseReflectionConfig)).toEqual(
    parseReflectionConfig(config, pack.content),
  )
}, 60000)
it('preserves legacy beat maps, missing hand-authored references and nested status targets without adopting unlisted files', async () => {
  await setup()
  const legacy = { dusk: [npc], dawn: [npc] }
  put(file, legacy)
  expect((await book()).base).toBeNull()
  await expect(save({ triggers: [] })).rejects.toThrow('未登记')
  expect(read(file)).toEqual(legacy)
  const m = read(mf)
  m.assetFiles.push(file)
  put(mf, m)
  const b = (await runEditorCli(['reflection', root])) as Book
  expect(b.base).toEqual(legacy)
  expect(b.config.triggers.map(t => t.key)).toEqual(['dusk', 'dawn'])
  await save(b.config, b.base)
  expect(read(file)).toEqual(legacy)
  const next = { triggers: b.config.triggers, maxCallsPerCycle: 3 }
  await save(next, legacy)
  expect(read(file)).toEqual(next)
  const custom = { triggers: [{ kind: 'status', key: 'plugin-state', to: { key: 'dusk', nested: [false, 0, null] } }] }
  put(file, custom)
  const existing = await book()
  await save({ ...existing.config, maxCallsPerCycle: 5 }, existing.base)
  expect(read(file)).toEqual({ ...custom, maxCallsPerCycle: 5 })
  // A reference lookup does not need to compile an unrelated, unfinished world document.
  put(m.worldFile, { ...read(m.worldFile), title: '' })
  await expect(compileWorldPackSource(root, [])).rejects.toThrow()
  expect(await refs('world', 'plugin-state')).toMatchObject([{ id: '0' }])
})
it('runs an edited conversation trigger in a real Host with a local stub and records only the recipient reflection', async () => {
  cpSync(packFixture('cross-scene-sms'), root, { recursive: true })
  const config = {
    maxCallsPerCycle: 1,
    triggers: [{ kind: 'conversation', actors: 'witnesses', channels: ['message'], minimumObservations: 2 }],
  }
  const req = join(temp, 'request.json')
  writeFileSync(req, JSON.stringify({ base: null, config }))
  await runEditorCli(['reflection-save', root, req])
  const out = await exportProject(root, join(temp, 'out'))
  const inputs: WorldJsonObject[] = []
  const server = await startFakeProvider('openai', input => {
    const request = inputFromWire(input.body) as WorldJsonObject
    if (!Array.isArray(request.evidence)) return { tool: { decision: 'abstain' } }
    inputs.push(request)
    const anchor = request.evidence.find(r => JSON.stringify(r).includes('带上那封信')) as WorldJsonObject
    return { tool: { updates: [{ kind: 'open-loop', status: 'open', text: '明早带信。', evidenceSeq: anchor.seq }] } }
  })
  try {
    const runtime = await WorldHostRuntime.create({
      packPath: out.directory,
      dataDirectory: join(temp, 'runtime'),
      models: fakeModels(server.endpoint),
      serialScheduling: true,
    })
    try {
      const send = (text: string) => runtime.submit('/message ' + JSON.stringify({ recipientId: npc, text }))
      await send('明早码头见。')
      expect(inputs).toHaveLength(0)
      await send('请带上那封信。')
      expect(inputs).toHaveLength(1)
      const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
      try {
        expect(
          store
            .readEvents(runtime.address)
            .filter(e => e.eventType === 'character.reflect')
            .map(e => (e.data as WorldJsonObject).actorId),
        ).toEqual([npc])
      } finally {
        store.close()
      }
    } finally {
      await runtime.close()
    }
  } finally {
    await server.close()
  }
}, 60000)
