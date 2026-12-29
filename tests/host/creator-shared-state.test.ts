import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import * as metadata from '../../apps/host/src/official-pack-metadata.ts'
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { GameplayScript } from '@perspectra/providers/activities'
import { writeFixture } from '../fixtures/world-source.ts'
import {
  interactionsDraft,
  saveInteractionsDraft,
  ejectInteractions,
} from '../../apps/host/src/editor/interaction-script.ts'
import { gameplayFile } from '../../apps/host/src/editor/interaction-compiler.ts'
import { readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { ruleSources, withEditorStateDefinitions } from '../../apps/host/src/editor/rule-source.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { stateReferences } from '../../apps/host/src/editor/state-references.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { LensSimulation, matchAction } from '../../apps/host/src/simulation/simulation.ts'
import { assertStep, op, playerControls } from '../../apps/host/src/editor/trial-controls.ts'
import { suffix } from '../../apps/host/src/managed/rule-declarations.ts'
import { statusData } from '../../apps/host/src/gameplay/status-state.ts'

const key = 'campus-open'
const variable = { key, label: '校庆开始', type: 'boolean', initial: false }
const evt = {
  id: 'open-campus',
  type: 'bell.rings@1',
  observation: '礼堂响起校庆开幕的钟声。',
  trigger: 'hard',
  location: 'location:start',
  round: 1,
  set: { key, value: true },
}
const when = { kind: 'world', ref: key, value: true }
const interaction = {
  id: 'campus:visit',
  label: '逛摊位',
  targetKind: 'self',
  allowNpc: true,
  when,
  effects: [{ kind: 'emit-observation', audience: 'self', text: '记下摊位号。' }],
  responders: 'none',
}
const draft = {
  version: 1,
  interactions: [interaction],
  travelLocks: [
    { id: 'gate:fair', condition: when, toLocationId: 'location:library', rejectMessage: '校庆尚未开始。' },
  ],
}
const graph = {
  key: 'booth',
  title: '摆摊',
  opening: '支起纸棚。',
  variables: [{ key: 'stamps', label: '兑换章', scope: 'private', type: 'number', initial: 0 }],
  choices: [
    {
      id: 'stamp',
      label: '盖章',
      condition: when,
      effect: { kind: 'local', ref: 'stamps', value: 1 },
      result: '盖好一枚章。',
      speech: '',
      next: 'stay',
    },
  ],
}
const writing = {
  ...draft,
  interactions: [
    {
      ...interaction,
      when: { ...when, value: false },
      effects: [{ kind: 'set-world-var', ref: key, value: true }, ...interaction.effects],
    },
  ],
}
function setup(managed = true) {
  const dir = mkdtempSync(join(tmpdir(), 'campus-contract-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  const root = join(dir, 'source')
  writeFixture(root, 'porch-note')
  if (managed) saveRule(root, { kind: 'variable', base: null, row: variable })
  const save = (value: unknown, source = root) =>
    saveInteractionsDraft(source, { base: interactionsDraft(source).base, draft: value })
  const publish = async (stage: string, source = root) => (await exportProject(source, join(dir, stage))).directory
  return { dir, root, save, publish }
}
const message = { key, label: '留言', type: 'string', initial: '' }
const large = '桐'.repeat(201)
const textAction = (value: string) => ({
  version: 1,
  travelLocks: [],
  interactions: [{ ...interaction, when: { kind: 'always' }, effects: [{ kind: 'set-world-var', ref: key, value }] }],
})
const textBooth = (kind: 'world' | 'local', value: string) => ({
  ...graph,
  variables: [{ ...message, scope: 'private' }],
  choices: [{ ...graph.choices[0], condition: { kind: 'always' }, effect: { kind, ref: key, value } }],
})

it('checks a managed world initializer against the actual status schema before saving and exporting', async () => {
  const { root, publish } = setup(false)
  const invalid = { ...message, initial: large }
  expect(() => saveRule(root, { kind: 'variable', base: null, row: invalid })).toThrow(/campus-open/)
  expect(ruleSources(root).managed).toEqual([])
  writeFileSync(join(root, 'creator-rules.json'), JSON.stringify({ variables: [invalid], events: [], pacing: [] }))
  await expect(publish('invalid')).rejects.toThrow(/campus-open/)
}, 60000)

it.each([false, true])(
  'rejects an impossible interaction assignment at save time (v1-owned=%s)',
  async owned => {
    const { root, save } = setup(false)
    if (!owned) saveRule(root, { kind: 'variable', base: null, row: message })
    const proposal = (value: string) => ({ ...textAction(value), ...(owned ? { variables: [message] } : {}) })
    const accepted = await save(proposal('🍁'.repeat(200)))
    await expect(save(proposal(large))).rejects.toThrow(/campus:visit.*campus-open/)
    expect(interactionsDraft(root)).toEqual(accepted)
  },
  60000,
)

it('preflights world effects against the provider without applying its limit to private variables', async () => {
  const { root, publish } = setup(false)
  saveRule(root, { kind: 'variable', base: null, row: message })
  expect(() => saveGraph(root, null, textBooth('world', large))).toThrow(/booth.*stamp.*campus-open/)
  expect(readProject(root).graphs.find(g => g.key === 'booth')).toBeUndefined()
  saveGraph(root, null, textBooth('local', large))
  await publish('local')
}, 60000)

it('keeps a handwritten schema authoritative for both predicates and activity choices', async () => {
  const { root, save } = setup(false)
  const sample = (n: number) =>
    `globalThis.statusScript={definition:{statuses:[{key:'campus-open',label:'公告',type:'string',owner:'public',alwaysKnown:true,schema:{type:'string',maxLength:${n}}}],operations:[]},initialize(ids){return {public:{'campus-open':''},characters:Object.fromEntries(ids.map(id=>[id,{}]))}}}`
  const condition = { kind: 'world', ref: key, value: large }
  const choice = { ...graph.choices[0]!, condition }
  const options = { ...graph, choices: [choice] }
  const readOnly = { ...draft, travelLocks: [], interactions: [{ ...interaction, when: condition }] }
  writeFileSync(join(root, status), sample(201))
  await save(readOnly)
  const saved = saveGraph(root, null, options)
  writeFileSync(join(root, status), sample(200))
  await expect(save(readOnly)).rejects.toThrow(/campus-open/)
  expect(() => saveGraph(root, saved, options)).toThrow(/booth.*stamp.*campus-open/)
}, 60000)

const read = (p: string, path: string) => readFileSync(join(p, path), 'utf8')
const status = 'scripts/status.js'
const refs = (p: string) => {
  const script = new GameplayScript(read(p, gameplayFile), gameplayFile)
  try {
    return { refs: script.definition.stateReferences, owned: script.definition.states?.map(s => s.key) }
  } finally {
    script.close()
  }
}
const def = (p: string) => metadata.baseStatusFields(read(p, status)).find(v => v.key === key)
async function play(pack: string) {
  const sim = await LensSimulation.open(pack)
  onTestFinished(async () => {
    await sim.close()
  })
  const controls = playerControls(sim, sim.playerId)
  const find = async () => (await controls.view()).actions.find(a => op(a) === interaction.id)
  const changes = () =>
    sim
      .events()
      .filter(e => e.eventType === 'status.updated')
      .flatMap(e =>
        statusData(e)
          .changes.filter(c => c.key === key)
          .map(c => c.value),
      )
  return { sim, controls, find, changes }
}

it('resolves events, graph predicates, movement restrictions and ordinary choices against one owner across two exports', async () => {
  const { root, save, publish } = setup()
  saveRule(root, { kind: 'event', base: null, row: evt })
  saveGraph(root, null, graph)
  await save(draft)
  const first = await publish('one')
  const second = await publish('two', first)
  for (const p of [first, second]) {
    expect(readProject(p).rules.variables.filter(v => v.key === key)).toHaveLength(1)
    expect(refs(p)).toEqual({ refs: [{ scope: 'world', key, type: 'boolean', version: 1, access: 'read' }], owned: [] })
    expect(def(p)).not.toHaveProperty('proposers')
    expect((await stateReferences(p, { kind: 'world', id: key })).references.map(r => r.id)).toEqual(
      expect.arrayContaining(['booth', 'open-campus', 'gate:fair', interaction.id]),
    )
  }
  for (const file of [status, gameplayFile]) expect(read(first, file)).toBe(read(second, file))
  const { sim, find, changes } = await play(second)
  expect(await find()).toBeUndefined()
  assertStep(await sim.step({ kind: 'say', text: '开幕钟要响了。' }))
  expect(await find()).toBeDefined()
  expect(changes()).toEqual([false, true])
  assertStep(
    await sim.step({
      kind: 'activity',
      request: { activityKey: 'booth', activityId: null, revision: 0, operation: 'start', parameters: {} },
    }),
  )
  const booth = (await sim.state()).activities!.find(x => x.activityKey === 'booth')!
  expect(JSON.stringify(booth.options)).toContain('activity:stamp')
  assertStep(
    await sim.step({
      kind: 'activity',
      request: {
        activityKey: 'booth',
        activityId: String(booth.id),
        revision: Number(booth.revision),
        operation: 'stamp',
        parameters: {},
      },
    }),
  )
  expect(changes()).toEqual([false, true])
}, 60000)

it.each([false, true])(
  'ejection keeps the managed owner and only the requested proposal right (write=%s)',
  async write => {
    const { root, save, publish } = setup()
    const saved = await save(write ? writing : draft)
    const a = await publish('one')
    const b = await publish('two', a)
    for (const name of [status, gameplayFile]) expect(read(a, name)).toEqual(read(b, name))
    expect((await ejectInteractions(root, { base: saved.base })).mode).toBe('handwritten')
    expect(ruleSources(root).managed.filter(v => v.key === key)).toEqual([variable])
    const c = await publish('ejected')
    for (const p of [a, b, c]) {
      expect(refs(p)).toEqual({
        refs: [{ scope: 'world', key, type: 'boolean', version: 1, access: write ? 'read-write' : 'read' }],
        owned: [],
      })
      expect(def(p)?.proposers).toEqual(write ? ['pack-interactions'] : undefined)
    }
    const { find, controls, changes } = await play(c)
    if (write) {
      await controls.perform(await find(), '应该可以登记')
      expect(changes()).toEqual([false, true])
      expect(await find()).toBeUndefined()
    } else {
      expect(changes()).toEqual([false])
      expect(await find()).toBeUndefined()
    }
  },
  60000,
)

it('does not overwrite a status.js that is present but not selected when ejecting a shared consumer', async () => {
  const { root, save } = setup()
  const filename = 'worldpack.source.json'
  await save(writing)
  const original = read(root, status)
  const pack = JSON.parse(read(root, filename))
  pack.assetFiles = pack.assetFiles.filter((p: string) => p !== status)
  writeFileSync(join(root, filename), JSON.stringify(pack))
  const saved = interactionsDraft(root)
  const before = read(root, filename)
  await expect(ejectInteractions(root, { base: saved.base })).rejects.toThrow(/status\.js|启用/)
  expect(read(root, status)).toEqual(original)
  expect(read(root, filename)).toEqual(before)
  expect(interactionsDraft(root)).toEqual(saved)
}, 60000)

it('ejects only referenced declarations when the project has no base status script', async () => {
  const { root, save, publish } = setup()
  const filename = 'worldpack.source.json'
  const pack = JSON.parse(read(root, filename))
  pack.assetFiles = pack.assetFiles.filter((p: string) => p !== status)
  writeFileSync(join(root, filename), JSON.stringify(pack))
  rmSync(join(root, status))
  saveRule(root, { kind: 'variable', base: null, row: { ...variable, key: 'draft-only', label: '待审' } })
  const saved = await save(writing)
  await ejectInteractions(root, { base: saved.base })
  expect(metadata.baseStatusFields(read(root, status)).map(s => s.key)).toEqual([key])
  expect(def(root)?.proposers).toEqual(['pack-interactions'])
  expect(JSON.parse(read(root, filename)).assetFiles).toContain(status)
  expect(ruleSources(root).managed.map(v => v.key)).toEqual([key, 'draft-only'])
  const { find, controls, changes } = await play(await publish('fresh'))
  await controls.perform(await find(), '转手写后应可登记')
  expect(changes()).toEqual([false, true])
}, 60000)

it('ejection withdraws a removed writer without applying an unrelated pending change to that state', async () => {
  const { save, publish } = setup()
  await save(writing)
  const previous = await publish('old')
  expect(def(previous)?.proposers).toEqual(['pack-interactions'])
  const variableFromSource = ruleSources(previous).managed.find(v => v.key === key)!
  saveRule(previous, { kind: 'variable', base: variableFromSource, row: { ...variableFromSource, label: '改名草稿' } })
  const saved = await save(
    {
      version: 1,
      interactions: [{ ...interaction, when: { kind: 'location', ref: 'location:start' } }],
      travelLocks: [],
    },
    previous,
  )
  await ejectInteractions(previous, { base: saved.base })
  expect(def(previous)?.label).toBe(variable.label)
  expect(def(previous)).not.toHaveProperty('proposers')
  expect(ruleSources(previous).managed.find(v => v.key === key)?.label).toBe('改名草稿')
  expect(def(await publish('without', previous))).not.toHaveProperty('proposers')
}, 60000)

it('withdraws a generated write permission when a published interaction becomes read-only', async () => {
  const { save, publish } = setup()
  await save(writing)
  const a = await publish('write')
  expect(def(a)?.proposers).toEqual(['pack-interactions'])
  await save(draft, a)
  const b = await publish('read', a)
  expect(def(b)).not.toHaveProperty('proposers')
  expect(refs(b).refs?.[0]?.access).toBe('read')
}, 60000)

it('retains v1 interaction-owned state and rejects a second definition instead of taking it over', async () => {
  const { root, save, publish } = setup(false)
  const own = { ...writing, variables: [variable] }
  await save(own)
  const a = await publish('old')
  const b = await publish('again', a)
  expect(refs(b)).toEqual({ refs: undefined, owned: [key] })
  expect(read(a, gameplayFile)).toEqual(read(b, gameplayFile))
  expect(def(b)).toBeUndefined()
  const { find, controls, changes } = await play(b)
  await controls.perform(await find(), '应该能操作原始变量')
  expect(changes()).toEqual([false, true])
  const conflict = setup()
  await expect(conflict.save(own)).rejects.toThrow(/重复|冲突/)
  expect(readProject(root).rules.variables.some(v => v.key === key)).toBe(false)
}, 60000)
it('rejects a second rule owner at save time, including on a published v1 source', async () => {
  const { root, save, publish } = setup(false)
  await save({ ...writing, variables: [variable] })
  const old = await publish('legacy')
  for (const source of [root, old]) {
    const before = interactionsDraft(source)
    expect(() => saveRule(source, { kind: 'variable', base: null, row: variable })).toThrow(
      /定义重复.*world\.campus-open/,
    )
    expect(interactionsDraft(source)).toEqual(before)
    expect(ruleSources(source).managed).toEqual([])
    expect(existsSync(join(source, 'creator-rules.json'))).toBe(false)
  }
}, 60000)

it('reads a handwritten location-sensitive status via observer evidence only; the generated action never gains write access', async () => {
  const { root, save, publish } = setup(false)
  const src = `globalThis.statusScript={definition:{statuses:[{key:'campus-open',label:'公告',type:'boolean',owner:'public',alwaysKnown:true,bar:true,playerTruth:true,locations:['location:library']}],operations:[]},initialize(ids){return {public:{'campus-open':true},characters:Object.fromEntries(ids.map(id=>[id,{}]))}}}`
  writeFileSync(join(root, status), src)
  await expect(save(writing)).rejects.toThrow(/变更权限/)
  await save({ ...draft, travelLocks: [] })
  const out = await publish('hand')
  expect(read(out, status)).toBe(src)
  const { find, sim } = await play(out)
  expect(await find()).toBeUndefined()
  expect(await sim.statusTruth()).toMatchObject({ public: { [key]: true } })
  const move = matchAction({ move: 'location:library' }, (await sim.state()).availableActions ?? [])
  assertStep(await sim.step({ kind: 'action', action: move }))
  expect(await find()).toBeDefined()
}, 60000)

const authoredField = (label: string) =>
  `globalThis.statusScript={definition:{statuses:[{key:'campus-open',label:'${label}',owner:'public',type:'string',alwaysKnown:true,schema:{type:'string',enum:['a','b']}}],operations:[]}}`

it('loads one base declaration per editor command, isolated across concurrent reference queries', async () => {
  const { root } = setup(false)
  writeFileSync(join(root, status), authoredField('开幕'))
  const parse = vi.spyOn(metadata, 'baseStatusFields')
  onTestFinished(() => {
    parse.mockRestore()
  })
  const query = () => editorCommand(root, { operation: 'state-references', kind: 'world', id: key })
  const reports = await Promise.all([query(), query()])
  for (const report of reports) expect(report).toMatchObject({ stateId: 'world.campus-open', defined: true })
  expect(parse).toHaveBeenCalledTimes(2)
  await query()
  expect(parse).toHaveBeenCalledTimes(3)
})

it('refreshes changed scripts and always rereads draft and generated rows without sharing nested values', async () => {
  const { root } = setup(false)
  const other = setup(false).root
  const file = join(root, status)
  const source = authoredField('开幕')
  writeFileSync(file, source)
  writeFileSync(join(other, status), source)
  const parse = vi.spyOn(metadata, 'baseStatusFields')
  onTestFinished(() => {
    parse.mockRestore()
  })
  const finished = Promise.withResolvers<void>()
  let delayed: Promise<void> | undefined
  await withEditorStateDefinitions(async () => {
    const first = ruleSources(root)
    await Promise.resolve()
    Reflect.set(first.variables[0]!.options!, 0, 'changed')
    writeFileSync(file, source + suffix(status, [{ ...variable, key: 'extra', type: 'boolean' }]))
    const updated = ruleSources(root)
    expect(updated.variables[0]?.options).toEqual(['a', 'b'])
    expect(updated.managed.map(v => v.key)).toEqual(['extra'])
    Reflect.set(updated.variables[0]!.options!, 0, 'changed')
    expect(ruleSources(root).variables[0]?.options).toEqual(['a', 'b'])
    expect(() => ruleSources(root, { variables: [{ ...variable, type: 'boolean' }], events: [], pacing: [] })).toThrow(
      /原脚本声明/,
    )
    expect(parse).toHaveBeenCalledTimes(1)
    expect(ruleSources(other).managed).toEqual([])
    expect(parse).toHaveBeenCalledTimes(2)
    writeFileSync(file, authoredField('闭幕'))
    expect(ruleSources(root).variables[0]?.label).toBe('闭幕')
    writeFileSync(file, 'throw new Error("bad source")')
    for (let i = 0; i < 2; i++) expect(() => ruleSources(root)).toThrow(/bad source/)
    expect(parse).toHaveBeenCalledTimes(5)
    delayed = finished.promise.then(() => {
      ruleSources(other)
      ruleSources(other)
    })
  })
  // A delayed callback inherits async context but cannot keep a completed command's declarations.
  finished.resolve()
  await delayed
  expect(parse).toHaveBeenCalledTimes(7)
})
