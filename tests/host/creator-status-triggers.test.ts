import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { autonomyBook } from '../../apps/host/src/editor/autonomy.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { readProject } from '../../apps/host/src/editor/project.ts'
import { checkStatusTriggers } from '../../apps/host/src/editor/status-triggers.ts'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import { statusAuthorFields } from '../../apps/host/src/official-pack-metadata.ts'

let temp: string, root: string
const phase = { key: 'phase', label: '时段', type: 'string', initial: '晨', options: ['晨', '晚'] }
const narrowed = { ...phase, options: ['晨', '午'] }
const changedType = { key: 'phase', label: '夜晚', type: 'boolean', initial: false }
const saveVariable = (row: unknown, base: unknown = phase) =>
  editorCommand(root, { operation: 'rule-save', kind: 'variable', base, row })
beforeEach(async () => {
  temp = mkdtempSync(join(tmpdir(), 'creator-status-triggers-'))
  root = join(temp, 'pack')
  await createWorld(root, { title: '钟楼', player: '旅人', companion: '阿舟', location: '门廊' })
  await saveVariable(phase, null)
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))
type Autonomy = Awaited<ReturnType<typeof autonomyBook>>
const enable = () => editorCommand(root, { operation: 'autonomy-enable' }) as Promise<Autonomy>
const autonomyConfig = (fields: object) => ({
  characters: [
    {
      characterId: 'character:companion',
      triggers: [{ statusKey: phase.key, ...fields }],
      opportunities: 1,
      locationIds: ['location:start'],
      interactions: [],
    },
  ],
})
const saveRole = (book: Autonomy, fields: object) =>
  editorCommand(root, {
    operation: 'autonomy-save',
    file: book.file,
    base: book.config,
    config: autonomyConfig(fields),
  })
const reflectionConfig = (fields: object) => ({ triggers: [{ kind: 'status', key: phase.key, ...fields }] })
const saveReflection = (fields: object) =>
  editorCommand(root, { operation: 'reflection-save', base: null, config: reflectionConfig(fields) })
async function reopen() {
  root = (await exportProject(root, join(temp, 'out'))).directory
}
it('offers a pending variable to autonomy before export and preserves the status-only trigger on export', async () => {
  const book = await enable()
  const path = ['characters', '0', 'triggers', '0', 'statusKey']
  const candidates = await editorCommand(root, { operation: 'mode-candidates', mode: 'autonomy', path })
  expect.soft(candidates).toMatchObject({ options: expect.arrayContaining([{ id: 'phase', name: '时段' }]) })
  const trigger = { from: '晨', to: '晚' }
  await saveRole(book, trigger)
  await reopen()
  expect(await editorCommand(root, { operation: 'autonomy' })).toMatchObject({ config: autonomyConfig(trigger) })
})
it.each([narrowed, changedType])(
  'protects an existing reflection status.to when editing a variable to $type',
  async row => {
    await saveReflection({ to: '晚' })
    const before = readProject(root).rules.variables
    await expect(saveVariable(row)).rejects.toThrow(/反思.*phase/)
    expect(readProject(root).rules.variables).toEqual(before)
  },
)
it.each(['from', 'to'])('protects an exported autonomy status.%s when narrowing variable options', async field => {
  await reopen()
  await saveRole(await enable(), { [field]: '晚' })
  const before = readProject(root).rules.variables
  await expect(saveVariable(narrowed)).rejects.toThrow(/自主.*phase/)
  expect(readProject(root).rules.variables).toEqual(before)
})
it.each([{ from: '午' }, { to: false }])('rejects an incompatible new autonomy operand %j', async fields => {
  await reopen()
  const book = await enable()
  await expect(saveRole(book, fields)).rejects.toThrow(/自主.*phase/)
  expect(await editorCommand(root, { operation: 'autonomy' })).toMatchObject({ config: book.config })
})
it('allows key-only triggers and a variable type change', async () => {
  await reopen()
  await saveReflection({})
  await saveRole(await enable(), {})
  await saveVariable(changedType)
})
it('keeps invalid historical trigger values readable but requires repair before resaving a dependent state', async () => {
  await reopen()
  await saveReflection({ to: '晚' })
  const book = await enable()
  await saveRole(book, { from: '晚' })
  const legacy = { to: '旧历' }
  writeFileSync(join(root, 'cognition-reflection.json'), JSON.stringify(reflectionConfig(legacy)))
  writeFileSync(join(root, book.file), JSON.stringify(autonomyConfig(legacy)))
  const current = (await editorCommand(root, { operation: 'autonomy' })) as Autonomy
  expect(current.config).toEqual(autonomyConfig(legacy))
  await expect(saveVariable(narrowed)).rejects.toThrow(/自主.*phase/)
  const config = JSON.parse(readFileSync(join(root, book.file), 'utf8'))
  config.characters[0].opportunities = 2
  await expect(
    editorCommand(root, { operation: 'autonomy-save', file: book.file, base: current.config, config }),
  ).rejects.toThrow(/自主.*phase/)
  expect(JSON.parse(readFileSync(join(root, book.file), 'utf8'))).toEqual(autonomyConfig(legacy))
  await saveRole(current, { from: '晨' })
  await expect(saveVariable(narrowed)).rejects.toThrow(/反思.*phase/)
  await editorCommand(root, {
    operation: 'reflection-save',
    base: reflectionConfig(legacy),
    config: reflectionConfig({ to: '晨' }),
  })
  await saveVariable(narrowed)
  expect(readProject(root).rules.variables).toMatchObject([narrowed])
})
function updateManifest(apply: (m: { assetFiles: string[]; plugins: Record<string, { config?: string }> }) => void) {
  const path = join(root, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  manifest.plugins ??= {}
  apply(manifest)
  writeFileSync(path, JSON.stringify(manifest))
}
it('ignores unregistered reflection and inactive autonomy files', async () => {
  writeFileSync(join(root, 'cognition-reflection.json'), JSON.stringify(reflectionConfig({ to: '晚' })))
  writeFileSync(join(root, 'autonomy.json'), JSON.stringify(autonomyConfig({ from: '晚' })))
  updateManifest(m => {
    m.assetFiles.push('autonomy.json')
  })
  await saveVariable(narrowed)
})
it('protects autonomy triggers in the plugin-selected file', async () => {
  await reopen()
  await enable()
  const file = 'role-triggers.json'
  writeFileSync(join(root, file), JSON.stringify(autonomyConfig({ to: '晚' })))
  updateManifest(m => {
    m.assetFiles.push(file)
    m.plugins['official-autonomy']!.config = file
  })
  expect(await editorCommand(root, { operation: 'autonomy' })).toMatchObject({
    file,
    config: autonomyConfig({ to: '晚' }),
  })
  await expect(saveVariable(changedType)).rejects.toThrow(/自主.*phase/)
})
it('retains hand-written composite status triggers alongside pending variables', async () => {
  mkdirSync(join(root, 'scripts'), { recursive: true })
  const file = 'scripts/status.js'
  writeFileSync(
    join(root, file),
    `globalThis.statusScript = {
    definition: { statuses: [{ key: 'log', label: '记录', type: 'object', owner: 'public', schema: { type: 'object' } }], operations: [] },
    initialize(ids) { return { public: { log: {} }, characters: Object.fromEntries(ids.map(id => [id, {}])) } }
  }`,
  )
  updateManifest(m => {
    m.assetFiles.push(file)
    m.plugins['pack-scripts'] = {}
  })
  const book = await enable()
  expect(book.statusKeys).toContainEqual({ id: 'log', name: '记录' })
  await saveRole(book, { statusKey: 'log', from: {}, to: { text: '晚' } })
  await saveVariable(changedType)
  await reopen()
  expect(await editorCommand(root, { operation: 'autonomy' })).toMatchObject({
    config: autonomyConfig({ statusKey: 'log', from: {}, to: { text: '晚' } }),
  })
})
it('checks key-only and rostered reflection references until the trigger is cleared', async () => {
  const config = reflectionConfig({ actors: ['character:companion'] })
  await editorCommand(root, { operation: 'reflection-save', base: null, config })
  const fields = readProject(root).rules.variables
  expect(() => checkStatusTriggers(root, fields, [])).toThrow(/反思.*phase/)
  await editorCommand(root, { operation: 'reflection-save', base: config, config: { triggers: [] } })
  expect(() => checkStatusTriggers(root, fields, [])).not.toThrow()
})
it('checks status removal against active autonomy roles even without a from or to', async () => {
  await reopen()
  const book = await enable()
  await saveRole(book, {})
  const fields = readProject(root).rules.variables
  expect(() => checkStatusTriggers(root, fields, [])).toThrow(/自主.*phase/)
  await editorCommand(root, {
    operation: 'autonomy-save',
    file: book.file,
    base: autonomyConfig({}),
    config: { characters: [] },
  })
  expect(() => checkStatusTriggers(root, fields, [])).not.toThrow()
})
it('requires explicit repair of dangling historical triggers without rewriting the broken source on failure', async () => {
  const book = await enable()
  const legacy = autonomyConfig({ statusKey: 'old', to: '晚' })
  writeFileSync(join(root, book.file), JSON.stringify(legacy))
  const config = structuredClone(legacy)
  config.characters[0]!.opportunities = 2
  await expect(
    editorCommand(root, { operation: 'autonomy-save', file: book.file, base: legacy, config }),
  ).rejects.toThrow('old')
  await expect(
    editorCommand(root, {
      operation: 'autonomy-save',
      file: book.file,
      base: legacy,
      config: autonomyConfig({ statusKey: 'old', to: '午' }),
    }),
  ).rejects.toThrow('old')
  expect(JSON.parse(readFileSync(join(root, book.file), 'utf8'))).toEqual(legacy)
  await editorCommand(root, {
    operation: 'autonomy-save',
    file: book.file,
    base: legacy,
    config: autonomyConfig({ to: '晚' }),
  })
  await reopen()
})
it('checks hand-written character status type and enumeration changes without treating a legacy beat as a status', async () => {
  const fields = (type: string, values?: string[]) => {
    const status = { key: 'watch', label: '值班', type, owner: 'character', schema: { type, enum: values } }
    return statusAuthorFields({
      script: `globalThis.statusScript = {
        definition: { statuses: [${JSON.stringify(status)}], operations: [] },
        initialize(ids) { return { public: {}, characters: Object.fromEntries(ids.map(id => [id, {watch:'晨'}])) } }
      }`,
      modules: [],
    }).statuses
  }
  const before = fields('string', ['晨', '晚'])
  const path = join(root, 'cognition-reflection.json')
  updateManifest(m => {
    m.assetFiles.push('cognition-reflection.json')
  })
  writeFileSync(path, JSON.stringify({ watch: ['character:companion'] }))
  expect(() => checkStatusTriggers(root, before, [])).not.toThrow()
  writeFileSync(path, JSON.stringify(reflectionConfig({ key: 'watch', to: '晚', actors: 'present' })))
  expect(() => checkStatusTriggers(root, before, fields('string', ['晨']))).toThrow(/反思.*watch/)
  expect(() => checkStatusTriggers(root, before, fields('boolean'))).toThrow(/反思.*watch/)
  expect(() => checkStatusTriggers(root, before, fields('string'))).not.toThrow()
})
it('uses the pending variable definition instead of outdated exported options', async () => {
  await reopen()
  const book = await enable()
  await saveVariable({ ...narrowed, label: '午间' })
  const current = (await editorCommand(root, { operation: 'autonomy' })) as Autonomy
  expect(current.statusKeys.filter(v => v.id === phase.key)).toEqual([{ id: phase.key, name: '午间' }])
  await expect(saveRole(book, { to: '晚' })).rejects.toThrow(/自主.*phase/)
  await saveRole(book, { to: '午' })
})
