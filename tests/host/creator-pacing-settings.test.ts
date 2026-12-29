import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { PacingScript } from '../../apps/host/src/official-pack-metadata.ts'
import { loadPacingSource } from '../../apps/host/src/runtime/pacing-source.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import type { pacingBook } from '../../apps/host/src/editor/pacing-settings.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { scanPackFlow } from '../../apps/host/src/editor/pack-flow.ts'
import { EditConflict, readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { exportProject, playRules } from '../../apps/host/src/editor/export.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { newFlow } from '../../apps/launcher/src/creator/activity-flow-model.ts'
import { writeFixture } from '../fixtures/world-source.ts'

let temp: string, root: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'creator-pacing-'))
  root = join(temp, 'pack')
  writeFixture(root, 'porch-note')
  saveRule(root, {
    kind: 'variable',
    base: null,
    row: { key: 'lamp', label: '檐下灯', type: 'boolean', initial: true },
  })
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))
const read = async () => (await editorCommand(root, { operation: 'pacing' })) as ReturnType<typeof pacingBook>
const save = (base: unknown, config: unknown) => editorCommand(root, { operation: 'pacing-save', base, config })
const event = {
  id: 'wind',
  type: 'gust.blow@1',
  trigger: 'paced',
  location: 'location:start',
  round: 1,
  observation: '风吹熄了檐下灯',
  set: { key: 'lamp', value: false },
}
function addPaced() {
  saveRule(root, { kind: 'event', base: null, row: event })
  saveRule(root, { kind: 'pacing', base: null, row: { id: event.id, intensity: 'high' } })
}
const path = () => join(root, 'scripts/pacing.js')
it('reports the effective event intensity before export, including saved suffixes and global settings', async () => {
  addPaced()
  const flow = () => scanPackFlow(root).pacing.definition
  const first = flow()
  expect(first).toMatchObject({ cycleRounds: 8, events: { wind: { intensity: 'high' } } })
  root = (await exportProject(root, join(temp, 'intensity'))).directory
  expect(flow()).toEqual(first)
  const { config } = await read()
  await save(config, { ...config, cycleRounds: 5 })
  expect(flow()).toMatchObject({ cycleRounds: 5, events: { wind: { intensity: 'high' } } })
  saveRule(root, { kind: 'pacing', base: { id: 'wind', intensity: 'high' }, row: { id: 'wind', intensity: 'low' } })
  const changed = flow()
  expect(changed).toMatchObject({ cycleRounds: 5, events: { wind: { intensity: 'low' } } })
  root = (await exportProject(root, join(temp, 'intensity-changed'))).directory
  expect(flow()).toEqual(changed)
})
const hand = { kind: 'pacing', key: 'pacing' }
const authorBeat = `// 门口的风铃
globalThis.pacingScript={
  definition:{cycleRounds:6,chance:1,cooldownRounds:{low:0,medium:0,high:0},recoveryRounds:0,beats:{chime:{intensity:'low'}}},
  beats:{chime:{when:truth=>[['灯还亮着',truth.public.lamp]],apply:()=>({changes:[{holderId:null,key:'lamp',value:true}]})}}
}
`
it('edits a handwritten beat through the script entry, retaining the complete generated suffix and reflection references', async () => {
  const mf = join(root, 'worldpack.source.json'),
    m = JSON.parse(readFileSync(mf, 'utf8'))
  m.assetFiles.push('scripts/pacing.js')
  m.plugins['official-pacing'] = {}
  writeFileSync(mf, JSON.stringify(m))
  writeFileSync(path(), authorBeat)
  saveRule(root, { kind: 'event', base: null, row: { ...event, round: 9 } })
  saveRule(root, { kind: 'pacing', base: null, row: { id: event.id, intensity: 'medium' } })
  const effective = scanPackFlow(root).pacing.definition
  expect(effective).toMatchObject({ beats: { chime: { intensity: 'low' } }, events: { wind: { intensity: 'medium' } } })
  root = (await exportProject(root, join(temp, 'authored'))).directory
  expect(scanPackFlow(root).pacing.definition).toEqual(effective)
  const suffix = readFileSync(path(), 'utf8').slice(authorBeat.length)
  expect(suffix).toContain('Perspectra creator declarations')
  expect(await runEditorCli(['scripts', root])).toMatchObject({ pacing: true })
  expect(await editorCommand(root, { ...hand, operation: 'script-read' })).toMatchObject({
    source: authorBeat,
    beats: ['chime'],
  })
  const draft = authorBeat.replace('value:true', 'value:false')
  const req = join(temp, 'beat.json')
  writeFileSync(req, JSON.stringify({ ...hand, base: authorBeat, source: draft }))
  await runEditorCli(['script-save', root, req])
  expect(readFileSync(path(), 'utf8')).toBe(draft + suffix)
  expect((await playRules(root, 1)).publicStatus).toMatchObject({ lamp: false })
  await editorCommand(root, {
    operation: 'reflection-save',
    base: null,
    config: { triggers: [{ kind: 'beat', key: 'chime', actors: ['character:companion'] }] },
  })
  const edit = (source: string, base = draft) =>
    editorCommand(root, { ...hand, operation: 'script-save', base, source })
  await expect(edit(draft.replaceAll('chime', 'drum'))).rejects.toThrow('chime')
  await expect(edit(draft.replace('chance:1', 'chance:8'))).rejects.toThrow('chance')
  await expect(edit(draft + suffix)).rejects.toThrow(/生成/)
  await expect(edit(authorBeat + '\n', authorBeat)).rejects.toBeInstanceOf(EditConflict)
  expect(readFileSync(path(), 'utf8')).toBe(draft + suffix)
}, 60000)

it('never opens a generated, damaged or disabled pacing script as editable author code', async () => {
  const open = () => editorCommand(root, { operation: 'script-read', ...hand })
  writeFileSync(path(), authorBeat)
  await expect(open()).rejects.toThrow('节奏脚本')
  rmSync(path())
  addPaced()
  const { config } = await read()
  await save(config, { ...config, chance: 0.4 })
  root = (await exportProject(root, join(temp, 'generated'))).directory
  await expect(open()).rejects.toThrow('节奏脚本')
  writeFileSync(path(), readFileSync(path(), 'utf8') + '// 作者已改写尾部\n')
  await expect(open()).rejects.toThrow('节奏脚本')
  expect((await read()).editable).toBe(false)
})
it('sets global pacing independently of event intensity, reopens two exports and changes actual round-one decisions', async () => {
  addPaced()
  const { config } = await read()
  expect(config).toMatchObject({ cycleRounds: 8, chance: 1 })
  const off = {
    ...config,
    chance: 0,
    recoveryRounds: 1,
    cycleRounds: 5,
    cooldownRounds: { low: 0, medium: 2, high: 4 },
    repeatAfterRounds: 3,
  }
  await save(config, off)
  const noEvent = await playRules(root, 1)
  expect(noEvent.occurrences).toEqual([])
  expect(noEvent.publicStatus).toMatchObject({ lamp: true })
  root = (await exportProject(root, join(temp, 'export-1'))).directory
  expect(await runEditorCli(['pacing', root])).toMatchObject({ config: off })
  const on = { ...off, chance: 1 }
  await save(off, on)
  root = (await exportProject(root, join(temp, 'export-2'))).directory
  expect(await read()).toMatchObject({ editable: true, config: on })
  expect(readProject(root).rules.pacing).toEqual([{ id: 'wind', intensity: 'high' }])
  const compiled = await compileWorldPackSource(root, [])
  expect(new PacingScript(loadPacingSource(root, compiled)).worldEvents).toEqual(['wind'])
  const gust = await playRules(root, 1)
  expect(gust.occurrences.map(o => o.id)).toEqual(['wind'])
  expect(gust.publicStatus).toMatchObject({ lamp: false })
}, 60000)

it('uses autoStart for nominations, validates progress references and round-trips a live paced activity', async () => {
  const auto = saveGraph(root, null, { ...newFlow('window'), autoStart: { condition: { kind: 'always' }, once: true } })
  saveGraph(root, null, newFlow('manual'))
  const { config, activities } = await read()
  expect(activities).toContainEqual(expect.objectContaining({ id: 'window', autoStart: true }))
  expect(activities).toContainEqual(expect.objectContaining({ id: 'manual', autoStart: false }))
  const stagnation = {
    afterRounds: 2,
    maxChance: 1,
    maxTensionBoost: 0.5,
    progress: { statuses: ['lamp'], activities: ['manual'] },
  }
  const settings = { ...config, activities: { window: { intensity: 'medium', repeatAfterRounds: 2 } }, stagnation }
  await expect(save(config, { ...settings, activities: { manual: { intensity: 'low' } } })).rejects.toThrow(/自动/)
  await expect(
    save(config, { ...settings, stagnation: { ...stagnation, progress: { statuses: ['missing'], activities: [] } } }),
  ).rejects.toThrow(/missing/)
  await save(config, settings)
  for (const [kind, id] of [
    ['activity', 'window'],
    ['activity', 'manual'],
    ['world', 'lamp'],
  ])
    expect(await editorCommand(root, { operation: 'pacing-references', kind, id })).toHaveLength(1)
  const { directory } = await exportProject(root, join(temp, 'with-auto'))
  expect(await editorCommand(directory, { operation: 'pacing' })).toMatchObject({ config: settings })
  const sim = await LensSimulation.open(directory)
  try {
    expect((await sim.step({ kind: 'wait' })).error).toBeUndefined()
    expect((await sim.state()).activities?.some(a => a.activityKey === 'window' && a.id)).toBe(true)
  } finally {
    await sim.close()
  }
  expect(() => saveGraph(root, auto, newFlow('window'))).toThrow(/节奏/)
}, 60000)

it('rejects stale or invalid values and leaves existing author scripts and disabled files intact', async () => {
  const { config } = await read()
  const before = readFileSync(join(root, 'creator-rules.json'))
  for (const delta of [
    { cycleRounds: 1 },
    { recoveryRounds: 0.25 },
    { repeatAfterRounds: 100001 },
    { chance: 1.01 },
    { events: {} },
    { beats: {} },
  ])
    await expect(save(config, { ...config, ...delta })).rejects.toThrow()
  expect(readFileSync(join(root, 'creator-rules.json'))).toEqual(before)
  writeFileSync(path(), '// 保留\n')
  expect(await read()).toMatchObject({ editable: false })
  await expect(save(config, config)).rejects.toThrow()
  expect(readFileSync(path(), 'utf8')).toBe('// 保留\n')
  rmSync(path())
  addPaced()
  root = (await exportProject(root, join(temp, 'legacy'))).directory
  const legacy = readFileSync(path(), 'utf8')
  await save(config, { ...config, chance: 0.7 })
  await expect(save(config, { ...config, chance: 0.8 })).rejects.toBeInstanceOf(EditConflict)
  writeFileSync(path(), '// 作者保留\n' + legacy)
  await expect(exportProject(root, join(temp, 'overwritten'))).rejects.toThrow(/节奏/)
  rmSync(join(root, 'creator-rules.json'))
  expect(await read()).toMatchObject({ editable: false })
  await expect(save(config, config)).rejects.toThrow()
  saveRule(root, { kind: 'pacing', base: { id: 'wind', intensity: 'high' }, row: { id: 'wind', intensity: 'medium' } })
  root = (await exportProject(root, join(temp, 'preserved'))).directory
  expect(readFileSync(path(), 'utf8')).toMatch(/^\/\/ 作者保留\n/)
  expect(readProject(root).rules.pacing).toEqual([{ id: 'wind', intensity: 'medium' }])
}, 60000)
