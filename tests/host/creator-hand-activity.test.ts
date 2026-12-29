import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { packFixture } from '../support/pack-fixture.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { saveRulingScript } from '../../apps/host/src/editor/adjudication-files.ts'
import { newFlow } from '../../apps/launcher/src/creator/activity-flow-model.ts'
import { EditConflict, saveGraph } from '../../apps/host/src/editor/project.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { assertStep } from '../../apps/host/src/editor/trial-controls.ts'

const key = 'read-note'
let root: string, path: string, original: string, base: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'creator-hand-activity-'))
  cpSync(packFixture('porch-note'), root, { recursive: true })
  path = join(root, 'scripts/activities/read-note.js')
  original = readFileSync(path, 'utf8')
  base = original.replace('// Perspectra authored activity', '// 自定义读信规则')
  writeFileSync(path, base)
})
afterEach(() => rmSync(root, { force: true, recursive: true }))
const change = (source: string) => ({ operation: 'script-save', kind: 'activity', key, source, base })
it('refuses to orphan a bound activity-page operation through either editor entry point', async () => {
  const edit = change(base.replaceAll('ask-alin', 'ask-someone'))
  expect(await editorCommand(root, { operation: 'script-read', kind: 'activity', key })).toMatchObject({
    enabled: true,
    source: base,
  })
  await expect(editorCommand(root, edit)).rejects.toThrow('activity:ask-alin')
  await expect(saveRulingScript(root, edit)).rejects.toThrow('activity:ask-alin')
  expect(readFileSync(path, 'utf8')).toBe(base)
}, 60000)

it('preserves author ownership, rejects stale changes and can start the saved script in a temporary game', async () => {
  const updated = base.replace('读便笺', '读来信')
  await expect(editorCommand(root, change(original))).rejects.toThrow('托管')
  await editorCommand(root, change(updated))
  await expect(editorCommand(root, change(base + '\n'))).rejects.toThrow(EditConflict)
  expect(readFileSync(path, 'utf8')).toBe(updated)
  const sim = await LensSimulation.open(root)
  try {
    assertStep(
      await sim.step({
        kind: 'activity',
        request: { activityKey: key, activityId: null, operation: 'start', revision: 0, parameters: {} },
      }),
    )
    expect((await sim.state()).activities?.find(a => a.activityKey === key)?.title).toBe('读来信')
  } finally {
    await sim.close()
  }
}, 60000)

it('leaves disabled scripts dormant and preserves syntax-only editing', async () => {
  const file = join(root, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  delete manifest.plugins['pack-scripts']
  writeFileSync(file, JSON.stringify(manifest))
  const draft = 'throw Error("未启用")'
  await editorCommand(root, change(draft))
  expect(readFileSync(path, 'utf8')).toBe(draft)
  expect(JSON.parse(readFileSync(file, 'utf8')).plugins).not.toHaveProperty('pack-scripts')
})

it('checks the actual player in a pack without a page and checks autoplay before replacing an operation', async () => {
  rmSync(join(root, 'frontend/activity-pages.json'))
  await expect(editorCommand(root, change(base.replace('npcIds: []', "npcIds: ['character:player']")))).rejects.toThrow(
    'NPC',
  )
  writeFileSync(
    join(root, 'frontend/stage.json'),
    JSON.stringify({ characters: {}, autoplay: { activity: key, operation: 'ask-alin' } }),
  )
  await expect(editorCommand(root, change(base.replaceAll('ask-alin', 'ask-someone')))).rejects.toThrow('开场活动')
  expect(readFileSync(path, 'utf8')).toBe(base)
}, 60000)

it('allows unrelated pending activity pages and rejects cancellation without touching source', async () => {
  const file = join(root, 'frontend/activity-pages.json')
  const pages = JSON.parse(readFileSync(file, 'utf8'))
  saveGraph(root, null, newFlow('tea'))
  pages.tea = { html: pages[key].html }
  writeFileSync(file, JSON.stringify(pages))
  const edit = change(base + '\n// 新版\n')
  const aborted = AbortSignal.abort(new Error('已取消编辑'))
  await expect(editorCommand(root, edit, undefined, aborted)).rejects.toThrow('已取消编辑')
  expect(readFileSync(path, 'utf8')).toBe(base)
  await editorCommand(root, edit)
  expect(readFileSync(path, 'utf8')).toBe(edit.source)
}, 60000)

it('keeps a generated graph outside the script writer and detects competing edits under the source lock', async () => {
  writeFileSync(path, original)
  await expect(editorCommand(root, { ...change(base), base: original })).rejects.toThrow('手写活动脚本')
  expect(readFileSync(path, 'utf8')).toBe(original)
  writeFileSync(path, base)
  const pending = editorCommand(root, change(base + '\n// 甲\n'))
  await expect(editorCommand(root, change(base + '\n// 乙\n'))).rejects.toThrow('正在保存')
  await pending
  expect(readFileSync(path, 'utf8')).toBe(base + '\n// 甲\n')
}, 60000)
