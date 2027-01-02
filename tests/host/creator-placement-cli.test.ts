import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { compileWorldPackSource } from '@perspectra/world-pack'
import type { previewExits } from '../../apps/host/src/editor/location-exits.ts'
import type { previewPlacement } from '../../apps/host/src/editor/item-placement-preview.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'studio-placements-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const pack = join(root, 'source')
  cpSync(resolve('examples/public-world'), pack, { recursive: true })
  const file = join(pack, 'entities.json')
  const doc = JSON.parse(readFileSync(file, 'utf8'))
  doc.templates = [{ templateId: 'case', kind: 'box', name: '玻璃盒', access: { open: false, transparent: true } }]
  writeFileSync(file, JSON.stringify(doc))
  function run(command: string, body: object) {
    const path = join(root, 'request.json')
    writeFileSync(path, JSON.stringify(body))
    return runEditorCli([command, pack, path])
  }
  async function preview(body: object) {
    const result = (await run('item-placement', body)) as ReturnType<typeof previewPlacement>
    if (!result.saveRequest) throw Error('缺少待保存请求')
    return result
  }
  return { run, preview, file, pack }
}

it('lets an agent preview, save and read back the same placement as Studio, including owner and bystander views', async () => {
  const { file, run, preview, pack } = fixture()
  const bytes = readFileSync(file)
  const holderId = 'character:player'
  const box = await preview({
    id: 'entity:box',
    base: null,
    values: { templateId: 'case', holderId },
    applyTemplate: true,
  })
  expect(box.saveRequest).toMatchObject({
    base: null,
    values: { holderId, access: 'closed-transparent', locationId: 'location:start', kind: 'box' },
  })
  expect(readFileSync(file)).toEqual(bytes)
  await run('record-save', box.saveRequest)
  const id = 'entity:opener'
  const move = await preview({ id, values: { containerId: 'entity:box' }, characterId: holderId })
  expect(move.placement).toMatchObject({
    holderId,
    path: '门廊 › 玩家 › 玻璃盒',
    obstruction: 'transparent',
    observer: { status: 'carried' },
  })
  expect(move.saveRequest.values).toMatchObject({ containerId: 'entity:box', holderId: '' })
  await run('record-save', move.saveRequest)
  const observer = { characterId: 'character:companion' }
  expect(await run('item-placement', observer)).toEqual(
    await editorCommand(pack, { operation: 'item-placement', ...observer }),
  )
  expect((await preview({ id, ...observer })).placement.observer?.status).toBe('isolated')
  const back = await preview({ id, values: { locationId: 'location:library' }, characterId: holderId })
  expect(back.placement.observer?.status).toBe('remote')
  await run('record-save', back.saveRequest)
  expect(await runEditorCli(['item-placement', pack])).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ id, path: '书房', holderId: null, containers: [] })]),
  })
})

it('distinguishes one-way exits, a sealed room and absent restrictions across save, references and undo', async () => {
  const { pack, run } = fixture()
  const id = 'location:start'
  const target = 'location:library'
  const path = join(pack, 'locations.json')
  const exits = async (destinations: string[] | null) => {
    const result = (await run('location-exits', { id, exits: destinations })) as ReturnType<typeof previewExits>
    if (!('saveRequest' in result)) throw Error('缺少地点预览')
    return result
  }
  const before = readFileSync(path)
  const initial = await compileWorldPackSource(pack)
  const draft = await exits([target])
  expect(draft.exits).toEqual(null)
  expect(draft.candidates).toEqual([{ id: target, name: '书房' }])
  for (const invalid of [[target, target], ['missing'], [id]]) {
    await expect(exits(invalid)).rejects.toThrow()
    await expect(run('record-save', { ...draft.saveRequest, values: { exits: invalid } })).rejects.toThrow()
  }
  expect(readFileSync(path)).toEqual(before)
  await run('record-save', draft.saveRequest)
  expect(await run('location-exits', { id: target })).toMatchObject({ exits: null, incoming: [id] })
  expect(await run('references', { kind: 'location', id: target })).toContainEqual(
    expect.objectContaining({ field: 'exits', id }),
  )
  const sealed = (await run('record-save', { ...(await exits([])).saveRequest, withUndo: true })) as { undo: object }
  expect((await compileWorldPackSource(pack)).content.locations.find(r => r.locationId === id)?.exits).toEqual([])
  await run('record-save', sealed.undo)
  expect((await exits(null)).exits).toEqual([target])
  await run('record-save', (await exits(null)).saveRequest)
  expect(JSON.parse(readFileSync(path, 'utf8')).locations[0]).not.toHaveProperty('exits')
  expect((await compileWorldPackSource(pack)).packHash).toBe(initial.packHash)
})

it('snapshots only saved template fields and never replaces existing templates', async () => {
  const { preview, run, file } = fixture()
  const id = 'entity:opener'
  const draft = await preview({ id, values: { holderId: 'character:player', access: 'open-opaque' } })
  await run('record-save', draft.saveRequest)
  const { saveRequest } = await preview({ id })
  const request = { id, templateId: 'copy', base: saveRequest.base }
  expect(await run('item-template-save', request)).toEqual({
    templateId: 'copy',
    name: '开信刀',
    kind: 'tool',
    access: { open: true, transparent: false },
    file: 'entities.json',
  })
  const bytes = readFileSync(file)
  await expect(run('item-template-save', request)).rejects.toThrow('已存在')
  expect(readFileSync(file)).toEqual(bytes)
  const copy = await preview({
    base: null,
    values: { templateId: 'copy', locationId: 'location:library' },
    applyTemplate: true,
  })
  expect(copy.saveRequest.values).toMatchObject({
    holderId: '',
    containerId: '',
    access: 'open-opaque',
    locationId: 'location:library',
  })
})

it('rejects invalid, ambiguous and stale placement inputs without writing a pack', async () => {
  const { preview, file, run } = fixture()
  const bytes = readFileSync(file)
  const id = 'entity:opener'
  for (const body of [
    { id: 'missing' },
    { id, characterId: 'missing' },
    { base: null, id },
    { id, values: { holderId: 'character:player', containerId: id } },
    { id, values: { containerId: id } },
    { id, values: { locationId: 'location:library', holderId: 'character:player' } },
    { id, values: { templateId: 'unknown' } },
    { id, values: { access: 'ajar' } },
    { id, values: { parent: 'character:player' } },
    { values: { name: '误创建' } },
    { id, values: { locationId: 'missing' } },
  ])
    await expect(run('item-placement', body)).rejects.toThrow()
  expect(readFileSync(file)).toEqual(bytes)
  const draft = await preview({ id, values: { holderId: 'character:player' } })
  await run('record-save', (await preview({ id, values: { holderId: 'character:companion' } })).saveRequest)
  const saved = readFileSync(file)
  const oldExit = process.exitCode
  try {
    expect(await run('record-save', draft.saveRequest)).toMatchObject({
      field: id + '/placement',
      current: { holderId: 'character:companion' },
    })
    expect(process.exitCode).toBe(1)
  } finally {
    process.exitCode = oldExit
  }
  expect(readFileSync(file)).toEqual(saved)
})
