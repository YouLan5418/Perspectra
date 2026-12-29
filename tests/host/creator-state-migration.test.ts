import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { knowledgeFields, buildKnowledgeCondition } from '../../apps/host/src/editor/knowledge-fields.ts'
import { interactionSource, interactionsFile } from '../../apps/host/src/editor/interaction-compiler.ts'
import { interactionsDraft } from '../../apps/host/src/editor/interaction-script.ts'
import { ruleSources } from '../../apps/host/src/editor/rule-source.ts'
import { baseStatusFields } from '../../apps/host/src/official-pack-metadata.ts'
import { statusFile, suffix } from '../../apps/host/src/managed/rule-declarations.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { op, playerControls } from '../../apps/host/src/editor/trial-controls.ts'
import { writeFixture } from '../fixtures/world-source.ts'

const key = 'lamps'
const lamp = { key, type: 'boolean', label: '夜灯', initial: false } as const
const projection = { alwaysKnown: true, locations: ['location:start'], bar: false, playerTruth: true }
const hand = `globalThis.statusScript={definition:{statuses:[{key:'open',label:'开放',type:'boolean',owner:'public',alwaysKnown:true,bar:true,playerTruth:false}],operations:[]},initialize(ids){return {public:{open:true},characters:Object.fromEntries(ids.map(id=>[id,{}]))}}}\r\n`
const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8')
const data = (root: string) => JSON.parse(read(root, 'creator-rules.json'))
const write = (root: string, value: object) => writeFileSync(join(root, 'creator-rules.json'), JSON.stringify(value))
const variable = (root: string, row: object, base: object | null = null) =>
  editorCommand(root, { operation: 'rule-save', kind: 'variable', base, row })
const interaction = (root: string, count: number, ref = key) =>
  editorCommand(root, {
    operation: 'interactions-draft-save',
    base: interactionsDraft(root).base,
    draft: {
      version: 1,
      travelLocks: [],
      interactions: [0, 1].map(i => ({
        id: 'desk:lamp-' + i,
        label: '检查灯具',
        targetKind: 'self',
        allowNpc: false,
        responders: 'none',
        when: {
          kind: 'all',
          conditions: [
            { kind: 'world', ref: 'open', value: true },
            { kind: 'world', ref: key, value: false },
          ],
        },
        effects:
          i < count
            ? [{ kind: 'set-world-var', ref, value: true }]
            : [{ kind: 'emit-observation', audience: 'self', text: '灯具完好。' }],
      })),
    },
  })
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'creator-state-migration-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  const root = join(dir, 'source')
  writeFixture(root, 'porch-note')
  writeFileSync(join(root, statusFile), hand)
  const publish = async (source: string, name: string) => (await exportProject(source, join(dir, name))).directory
  return { root, publish }
}

it('keeps a handwritten reader and a scoped managed owner separate while two writers reduce to none', async () => {
  const { root, publish } = setup()
  writeFileSync(join(root, statusFile), hand + suffix(statusFile, [{ ...lamp, proposers: ['other-module'] }]))
  await variable(root, { ...lamp, ...projection }, lamp)
  await expect(interaction(root, 1, 'open')).rejects.toThrow(/变更权限.*open/)
  let source = root
  for (const n of [2, 1, 0]) {
    await interaction(source, n)
    source = await publish(source, 'writers-' + n)
    const script = read(source, statusFile)
    expect(script.startsWith(hand)).toBe(true)
    const { generated } = interactionSource(source)
    expect(generated?.draft.variables).toEqual([])
    expect(generated?.stateReferences).toMatchObject([
      { key, access: n ? 'read-write' : 'read' },
      { key: 'open', access: 'read' },
    ])
    const entries = (await projectCapabilities(source)).entries.filter(e => e.id === 'state/' + key)
    expect(entries).toHaveLength(1)
    expect(entries[0]?.stateDefinition).toMatchObject({
      id: 'world.' + key,
      owner: 'status',
      initial: { kind: 'literal', value: false },
      read: { audience: 'known', locations: projection.locations, bar: false, playerTruth: true },
      write: { proposers: n ? ['other-module', 'pack-interactions'] : ['other-module'] },
    })
    const [original, managed] = baseStatusFields(script)
    expect(original).not.toHaveProperty('proposers')
    expect(managed?.proposers).toEqual(n ? ['other-module', 'pack-interactions'] : ['other-module'])
    expect.soft(managed).toMatchObject(projection)
    expect.soft(ruleSources(source).variables).toMatchObject([
      { key: 'open', editable: false, readable: true, bar: true, playerTruth: false },
      { ...lamp, ...projection, editable: true, readable: true, writable: true },
    ])
    if (n === 1) {
      const sim = await LensSimulation.open(source)
      try {
        const controls = playerControls(sim, sim.playerId)
        const find = async () => (await controls.view()).actions.find(a => op(a) === 'desk:lamp-0')
        await controls.perform(await find(), '打开夜灯')
        expect(await sim.statusTruth()).toMatchObject({ public: { open: true, lamps: true } })
        expect(await find()).toBeUndefined()
      } finally {
        await sim.close()
      }
    }
  }
}, 60000)

it('retains unknown draft fields during unrelated edits, but refuses lossy edits and publication', async () => {
  const { root, publish } = setup()
  const original = {
    ...lamp,
    ...projection,
    alwaysKnown: false,
    playerTruth: false,
    newVisibility: { owner: 'author' },
  }
  write(root, { variables: [original], events: [], pacing: [] })
  await variable(root, { ...lamp, key: 'new-flag' })
  expect(data(root).variables[0]).toEqual(original)
  const snapshot = read(root, 'creator-rules.json')
  await expect(variable(root, { ...original, label: '改名' }, original)).rejects.toThrow(/lamps.*newVisibility/)
  await expect(publish(root, 'invalid')).rejects.toThrow(/lamps.*newVisibility/)
  expect(read(root, 'creator-rules.json')).toBe(snapshot)
})

it('replays global pacing from the original draft through unrelated variable edits without widening visibility', async () => {
  const { root, publish } = setup()
  const base = { cycleRounds: 8, chance: 1, cooldownRounds: { low: 0, medium: 0, high: 0 }, recoveryRounds: 0 }
  const config = { ...base, cycleRounds: 5, recoveryRounds: 2, repeatAfterRounds: 3 }
  const row = { ...lamp, ...projection, locations: ['location:library'] }
  write(root, { variables: [row], events: [], pacing: [], tempo: { base, config } })
  await variable(root, { ...lamp, key: 'new-flag' })
  const first = await publish(root, 'first')
  const second = await publish(first, 'second')
  for (const pack of [first, second]) {
    expect.soft(ruleSources(pack).managed[0]).toEqual(row)
    expect(await editorCommand(pack, { operation: 'pacing' })).toMatchObject({ editable: true, config })
  }
  for (const file of [statusFile, 'scripts/pacing.js']) expect(read(first, file)).toEqual(read(second, file))
})

it('accepts a form round trip but never drops undeclared input or grants write access supplied by a client', async () => {
  const { root } = setup()
  const path = 'creator-rules.json'
  await variable(root, lamp)
  const [blank] = ruleSources(root).variables.filter(v => v.editable)
  expect(blank).toMatchObject({ key, editable: true, readable: true, writable: true })
  const before = read(root, path)
  for (const extra of [
    { visibilityRule: 'special' },
    { proposers: ['forged'] },
    { handoff: true },
    { activities: ['unknown'] },
  ]) {
    const invalid = Object.keys(extra)[0]!
    await expect(variable(root, { ...blank, ...extra }, blank!)).rejects.toThrow(invalid)
    await expect(variable(root, { ...lamp, key: 'new-flag', ...extra })).rejects.toThrow(invalid)
    expect(read(root, path)).toBe(before)
  }
  await variable(root, { ...blank, alwaysKnown: false }, blank!)
  expect(data(root).variables).toEqual([{ ...lamp, alwaysKnown: false }])
  expect(ruleSources(root).variables.find(v => v.key === key)).toMatchObject({ readable: false })
})

it('offers only the effective interaction-owned status for knowledge and falls back explicitly during repairs', async () => {
  const { root, publish } = setup()
  const save = (directory: string, key: string) =>
    editorCommand(directory, {
      operation: 'interactions-draft-save',
      base: interactionsDraft(directory).base,
      draft: {
        version: 1,
        variables: [{ ...lamp, key }],
        travelLocks: [],
        interactions: [
          {
            id: 'desk:turn-on',
            label: '开灯',
            targetKind: 'self',
            allowNpc: false,
            responders: 'none',
            when: { kind: 'world', ref: key, value: false },
            effects: [{ kind: 'set-world-var', ref: key, value: true }],
          },
        ],
      },
    })
  const keys = async (directory: string) => {
    const { fields, managedKeys, warning } = await knowledgeFields(directory)
    expect(managedKeys).not.toContain('old-lamp')
    expect(managedKeys).not.toContain('new-lamp')
    const publicKeys = fields.filter(f => f.path[0] === 'public').map(f => f.path[1])
    return { publicKeys, warning }
  }
  await save(root, 'old-lamp')
  const first = await keys(root)
  const published = await publish(root, 'first')
  await save(published, 'new-lamp')
  const revised = await keys(published)
  const reopened = await publish(published, 'reopened')
  const second = await keys(reopened)
  expect([first.publicKeys, revised.publicKeys, second.publicKeys]).toEqual([
    ['open', 'old-lamp'],
    ['open', 'new-lamp'],
    ['open', 'new-lamp'],
  ])
  const condition = (key: string) =>
    buildKnowledgeCondition(published, {
      match: 'one',
      terms: [{ path: ['public', key], current: true, comparison: 'eq', value: false }],
    })
  await expect(condition('old-lamp')).rejects.toThrow()
  await expect(condition('new-lamp')).resolves.toHaveProperty('when')
  writeFileSync(join(published, interactionsFile), '{broken')
  const repair = await keys(published)
  expect(repair.publicKeys).toEqual(['open', 'old-lamp'])
  expect(repair.warning).toContain('沿用已发布的声明')
  expect(read(published, interactionsFile)).toBe('{broken')
}, 60000)
