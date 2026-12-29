import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import type { pluginBook } from '../../apps/host/src/editor/mode-source.ts'
import { EditConflict } from '../../apps/host/src/editor/edit-conflict.ts'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import { saveRecord, worldRecords } from '../../apps/host/src/editor/world-records.ts'
import { openPageTrial } from '../../apps/host/src/editor/activity-page-preview.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { writeFixture } from '../fixtures/world-source.ts'

let temp: string, root: string
const player = 'character:player',
  first = 'character:qing',
  second = 'character:mo',
  other = 'character:viewer'
const manifest = 'worldpack.source.json'
const read = (name: string) => JSON.parse(readFileSync(join(root, name), 'utf8'))
const write = (name: string, data: unknown) => writeFileSync(join(root, name), JSON.stringify(data))
type Book = ReturnType<typeof pluginBook>
const command = (operation: string, data = {}) => editorCommand(root, { operation, ...data })
const save = (book: Book, config: unknown) => command('cards-save', { file: book.file, base: book.config, config })
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'creator-cards-'))
  root = join(temp, 'source')
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))

it('requires two distinct non-player seats and never enables cards on a failed first edit', async () => {
  await createWorld(root, { title: '花灯', player: '甲', companion: '乙', location: '长桥' })
  const before = read(manifest)
  expect(await command('cards')).toMatchObject({ enabled: false, configExists: false })
  await expect(command('cards-enable', { npcIds: ['character:companion', player] })).rejects.toThrow(/角色|NPC/)
  expect(read(manifest)).toEqual(before)
  expect(existsSync(join(root, 'cards.json'))).toBe(false)
})

it('binds only explicitly chosen opponents, excludes occupied seats, and protects stale or invalid writes', async () => {
  writeFixture(root, 'card-table')
  const original = read(manifest)
  delete original.plugins['official-cards']
  original.assetFiles = original.assetFiles.filter((f: string) => f !== 'cards.json')
  write(manifest, original)
  renameSync(join(root, 'cards.json'), join(temp, 'old.json'))
  const npcIds = [other, second]
  const book = (await command('cards-enable', { npcIds })) as Book
  expect(book.config).toEqual({ npcIds })
  expect(await command('mode-candidates', { mode: 'cards', path: ['npcIds', '0'] })).toMatchObject({
    options: [{ id: first }, { id: other }],
  })
  expect(await command('mode-references', { kind: 'character', id: other })).toMatchObject([
    { section: 'cards', id: other },
  ])
  expect(await command('mode-references', { kind: 'character', id: first })).toEqual([])
  for (const config of [
    { npcIds: [first, second, first] },
    { npcIds: [player, first] },
    { npcIds: [first, 'character:none'] },
    { npcIds, seed: 0 },
    { npcIds, reward: { rule: 'auction', amount: 1, minimumBid: 10 } },
  ]) {
    await expect(save(book, config)).rejects.toThrow()
    expect(read(book.file)).toEqual(book.config)
  }
  await save(book, { npcIds, seed: 7 })
  await expect(save(book, { npcIds, seed: 9 })).rejects.toBeInstanceOf(EditConflict)
  expect(read(book.file)).toEqual({ npcIds, seed: 7 })
})

it('blocks switching the player to an opponent in a selected custom card file, before publishing any actor changes', async () => {
  writeFixture(root, 'card-table')
  const m = read(manifest)
  const file = 'alternate-cards.json'
  m.plugins['official-cards'] = { config: file }
  m.assetFiles = m.assetFiles.map((f: string) => (f === 'cards.json' ? file : f))
  renameSync(join(root, 'cards.json'), join(root, file))
  write(manifest, m)
  const records = worldRecords(root).records
  const slot = records.find(r => r.kind === 'slot')!
  const change = { kind: 'slot', id: slot.id, base: slot.values, values: { characterId: first } }
  expect(() => saveRecord(root, change)).toThrow('牌桌')
  await expect(command('record-save', change)).rejects.toThrow('牌桌')
  expect(worldRecords(root).records).toEqual(records)
})

it('recovers a selected but missing card file only after explicit seat selection', async () => {
  writeFixture(root, 'card-table')
  const m = read(manifest)
  const file = 'missing-cards.json'
  m.plugins['official-cards'] = { config: file }
  m.assetFiles = m.assetFiles.map((f: string) => (f === 'cards.json' ? file : f))
  write(manifest, m)
  expect(await command('cards')).toMatchObject({ enabled: true, configExists: false, file })
  await expect(command('cards-enable', { npcIds: [player, first] })).rejects.toThrow()
  expect(existsSync(join(root, file))).toBe(false)
  const result = await command('cards-enable', { npcIds: [first, second] })
  expect(result).toMatchObject({ configExists: true, config: { npcIds: [first, second] } })
  expect(read(manifest)).toEqual(m)
  expect(read(file)).toEqual({ npcIds: [first, second] })
  expect(await command('cards-enable', { npcIds: [second, other] })).toEqual(result)
})

it('edits the selected config, exports twice, then settles a sealed bid and its real credit reward', async () => {
  writeFixture(root, 'card-table')
  const m = read(manifest)
  const file = 'festival.json'
  m.plugins['official-cards'] = { config: file, version: '1' }
  m.assetFiles = m.assetFiles.map((f: string) => (f === 'cards.json' ? file : f))
  renameSync(join(root, 'cards.json'), join(root, file))
  write(manifest, m)
  const book = (await runEditorCli(['cards', root])) as Book
  const config = {
    ...book.config,
    seed: 3,
    npcMode: 'deterministic',
    reward: { rule: 'auction', amount: 6, minimumBid: 7 },
  }
  await save(book, config)
  expect(read(manifest)).toEqual(m)
  expect(existsSync(join(root, 'cards.json'))).toBe(false)
  for (const dir of ['one', 'two']) {
    const target = join(temp, dir)
    await editorCommand(root, { operation: 'export' }, target)
    root = target
    expect(((await command('cards')) as Book).config).toEqual(config)
    expect((await compileWorldPackSource(root, [])).plugins?.['official-cards']).toEqual(m.plugins['official-cards'])
  }
  const { sim, view } = await openPageTrial(root, { key: 'cards-auction' })
  try {
    expect(view.activityStage?.renderer).toBe('official-cards.table')
    expect(await sim.statusTruth()).toMatchObject({ characters: { [player]: { 'cards-credit': 0 } } })
    const before = sim.events().length
    const option = view.actions.find(a => a.label === '提交牌桌选择')!
    const request = view.activityStage!.payload.request as { id: string }
    const after = await new FrontendActions(sim.previewRuntime).perform({
      operation: 'perform',
      actionId: randomUUID(),
      requestId: randomUUID(),
      payload: { optionId: option.id, arguments: { request: request.id, seat: 'seat-1', choice: 'bid:9' } },
    })
    expect(after.activityStage).toBeNull()
    expect(await sim.statusTruth()).toMatchObject({ characters: { [player]: { 'cards-credit': 6 } } })
    expect(
      sim
        .events()
        .slice(before)
        .filter(e => e.eventType === 'status.updated')
        .map(e => e.data),
    ).toMatchObject([{ source: { kind: 'activity' }, changes: [{ holderId: player, key: 'cards-credit', value: 6 }] }])
  } finally {
    await sim.close()
  }
})

it('shares the plugin write guard with cards-save and rechecks the workspace before publishing a new table', async () => {
  writeFixture(root, 'card-table')
  const fail = () => {
    throw Error('目标工程已关闭')
  }
  const previous = read('cards.json')
  await expect(
    editorCommand(
      root,
      { operation: 'cards-save', file: 'cards.json', base: previous, config: { ...previous, seed: 89 } },
      undefined,
      undefined,
      fail,
    ),
  ).rejects.toThrow('目标工程已关闭')
  expect(read('cards.json')).toEqual(previous)
  const fresh = read(manifest)
  delete fresh.plugins['official-cards']
  fresh.assetFiles = fresh.assetFiles.filter((f: string) => f !== 'cards.json')
  write(manifest, fresh)
  renameSync(join(root, 'cards.json'), join(temp, 'prior.json'))
  await expect(
    editorCommand(root, { operation: 'cards-enable', npcIds: [first, second] }, undefined, undefined, fail),
  ).rejects.toThrow('目标工程已关闭')
  expect(read(manifest)).toEqual(fresh)
  expect(existsSync(join(root, 'cards.json'))).toBe(false)
})

it('never overwrites a newly discovered card file after the author has opened seat selection', async () => {
  writeFixture(root, 'card-table')
  const fresh = read(manifest)
  delete fresh.plugins['official-cards']
  fresh.assetFiles = fresh.assetFiles.filter((f: string) => f !== 'cards.json')
  write(manifest, fresh)
  const original = read('cards.json')
  await expect(
    command('cards-enable', { file: 'cards.json', base: null, npcIds: [first, second] }),
  ).rejects.toBeInstanceOf(EditConflict)
  expect(read(manifest)).toEqual(fresh)
  expect(read('cards.json')).toEqual(original)
})
