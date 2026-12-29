import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { packFixture } from '../support/pack-fixture.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { EditConflict, readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { newFlow } from '../../apps/launcher/src/creator/activity-flow-model.ts'

let temp: string, root: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'creator-status-script-'))
  root = join(temp, 'pack')
  cpSync(packFixture('porch-note'), root, { recursive: true })
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))
const path = 'scripts/status.js'
const text = (source: string) => readFileSync(join(source, path), 'utf8')
const request = { kind: 'status', key: 'status' }
const read = (dir: string) => editorCommand(dir, { operation: 'script-read', ...request })
const save = (dir: string, base: string, source: string) =>
  editorCommand(dir, { operation: 'script-save', ...request, base, source })
const extra = `
statusScript.definition.statuses.push(
  {key:'focus',label:'专注',owner:'character',type:'number',alwaysKnown:true},
  {key:'desk',label:'书桌',owner:'public',type:'object',schema:{type:'object',properties:{open:{type:'boolean'}},required:['open']}}
)
const init = statusScript.initialize
statusScript.initialize = function(ids){
  const state = init.call(this,ids)
  state.public.desk={open:false}
  for(const id of ids) state.characters[id].focus=3
  return state
}
`
it('edits only the declared author prefix via CLI, keeping the generated field suffix and runtime initialization', async () => {
  const flag = { key: 'lamp', label: '亮灯', type: 'boolean', initial: true, bar: true }
  saveRule(root, { kind: 'variable', base: null, row: flag })
  const first = (await exportProject(root, join(temp, 'first'))).directory
  const base = text(root),
    suffix = text(first).slice(base.length)
  expect(suffix).toContain('Perspectra creator declarations')
  expect(await editorCommand(first, { operation: 'scripts' })).toMatchObject({ status: true })
  expect(await read(first)).toMatchObject({
    path,
    source: base,
    operations: expect.arrayContaining([expect.objectContaining({ id: 'take' })]),
  })
  const file = join(temp, 'edit.json')
  writeFileSync(file, JSON.stringify({ ...request, base, source: base + extra }))
  await runEditorCli(['script-save', first, file])
  expect(text(first)).toBe(base + extra + suffix)
  expect(await read(first)).toMatchObject({
    source: base + extra,
    statuses: expect.arrayContaining([
      expect.objectContaining({ key: 'focus' }),
      expect.objectContaining({ key: 'desk' }),
    ]),
  })
  expect(readProject(first).rules.variables).toMatchObject([{ ...flag, editable: true }])
  const second = (await exportProject(first, join(temp, 'second'))).directory
  const sim = await LensSimulation.open(second)
  try {
    expect(await sim.statusTruth()).toMatchObject({
      public: { lamp: true, desk: { open: false } },
      characters: { 'character:companion': { focus: 3 } },
    })
  } finally {
    await sim.close()
  }
}, 60000)

it('leaves source unchanged on conflicts, broken references, invalid initialization and generated marker edits', async () => {
  const base = text(root)
  const prefix =
    base +
    `
statusScript.definition.statuses.push({key:'ready',label:'准备好',owner:'public',type:'boolean',alwaysKnown:true})
const init = statusScript.initialize
statusScript.initialize = function(ids){const state = init.call(this,ids);state.public.ready=true;return state}
`
  writeFileSync(join(root, path), prefix)
  const flow = newFlow('wait')
  flow.autoStart = { condition: { kind: 'world', ref: 'ready', value: true } }
  saveGraph(root, null, flow)
  await expect(save(root, base, base + extra)).rejects.toThrow(EditConflict)
  await expect(save(root, prefix, base)).rejects.toThrow('ready')
  await expect(
    save(root, prefix, prefix + "\nstatusScript.initialize=()=>{throw Error('无法开局')}\n"),
  ).rejects.toThrow()
  await expect(save(root, prefix, prefix + '\n// Perspectra creator declarations\n')).rejects.toThrow('生成')
  expect(text(root)).toBe(prefix)
}, 60000)

it('rejects a changed character status type that would silently strand an existing reflection trigger', async () => {
  const prefix = text(root) + extra
  writeFileSync(join(root, path), prefix)
  await editorCommand(root, {
    operation: 'reflection-save',
    base: null,
    config: { triggers: [{ kind: 'status', key: 'focus', to: 2, actors: ['character:companion'] }] },
  })
  const changed = prefix
    .replace("owner:'character',type:'number'", "owner:'character',type:'string'")
    .replace('focus=3', "focus='高'")
  await expect(save(root, prefix, changed)).rejects.toThrow(/反思.*focus/)
  expect(text(root)).toBe(prefix)
}, 60000)

it('does not enable, create or redirect undeclared status scripts', async () => {
  const file = join(root, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  const base = text(root)
  delete manifest.plugins['pack-scripts']
  writeFileSync(file, JSON.stringify(manifest))
  await expect(read(root)).rejects.toThrow('状态脚本')
  await expect(save(root, base, base + extra)).rejects.toThrow('状态脚本')
  manifest.plugins['pack-scripts'] = {}
  manifest.assetFiles = manifest.assetFiles.filter((s: string) => s !== path)
  writeFileSync(file, JSON.stringify(manifest))
  await expect(save(root, base, base + extra)).rejects.toThrow('状态脚本')
  expect(text(root)).toBe(base)
})

it('hides a fully generated script and refuses to expose a partially edited generated suffix', async () => {
  const flag = { key: 'light', label: '灯光', type: 'boolean', initial: false }
  saveRule(root, { kind: 'variable', base: null, row: flag })
  const first = (await exportProject(root, join(temp, 'generated'))).directory
  const edited = text(first) + '// 手动编辑\n'
  writeFileSync(join(first, path), edited)
  expect(await editorCommand(first, { operation: 'scripts' })).toMatchObject({ status: false })
  await expect(save(first, edited, text(root))).rejects.toThrow('状态脚本')
  const file = join(root, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.assetFiles = manifest.assetFiles.filter((s: string) => s !== path)
  writeFileSync(file, JSON.stringify(manifest))
  rmSync(join(root, path))
  const second = (await exportProject(root, join(temp, 'blank'))).directory
  expect(readProject(second).rules.variables).toMatchObject([flag])
  expect(await editorCommand(second, { operation: 'scripts' })).toMatchObject({ status: false })
  await expect(read(second)).rejects.toThrow('状态脚本')
}, 60000)
