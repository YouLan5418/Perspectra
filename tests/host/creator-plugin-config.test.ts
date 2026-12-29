import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { actorTreeBook } from '../../apps/host/src/editor/actor-tree.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { type PluginConfigBook } from '../../apps/host/src/editor/plugin-config.ts'
import { startEditorServer } from '../../apps/host/src/editor/server.ts'
import { acquireSourceLock } from '../../apps/host/src/editor/source-files.ts'
import { readPackConfiguration, savePackConfiguration } from '../../apps/host/src/pack-config.ts'
import { copyCards } from '../support/cards-fixture.ts'
import { investigationFixture } from '../support/investigation-fixture.ts'
import { copyRpgFixture } from '../support/rpg-fixture.ts'

let root: string, pack: string
function use(fixture: { root: string; pack: string }) {
  ;({ root, pack } = fixture)
}
afterEach(() => rmSync(root, { recursive: true, force: true }))

const manifest = 'worldpack.source.json'
const read = (file: string) => readFileSync(join(pack, file), 'utf8')
const write = (file: string, value: unknown) => writeFileSync(join(pack, file), JSON.stringify(value))
const load = () => editorCommand(pack, { operation: 'plugin-configs' }) as Promise<PluginConfigBook>
const save = (id: string, packHash: string, value: unknown) =>
  editorCommand(pack, { operation: 'plugin-config-save', id, packHash, value }) as Promise<PluginConfigBook>

it('lists cards and project references on the CLI and enforces the real validator before replacing a file', async () => {
  use(copyCards())
  const book = (await runEditorCli(['plugin-configs', pack])) as PluginConfigBook
  expect(book).toMatchObject({
    validation: '',
    selectedPlugins: ['official-cards'],
    dedicated: [],
    player: 'character:player',
    locations: [{ id: 'location:living-room', name: '客厅' }],
    items: [{ id: 'entity:teacup' }],
    entries: [{ id: 'official-cards', path: 'cards.json', schema: { properties: { npcIds: { type: 'array' } } } }],
  })
  expect(book.characters).toContainEqual({ id: 'character:qing', name: '青' })
  const entry = book.entries[0]!
  expect(entry.hints).toContainEqual(expect.objectContaining({ path: ['npcIds', '*'], reference: 'npc' }))
  const original = read(entry.path)
  await expect(save(entry.id, book.packHash, { npcIds: [book.player, 'character:mo'] })).rejects.toThrow('非玩家角色')
  expect(read(entry.path)).toBe(original)

  const request = join(root, 'request.json')
  const value = { ...JSON.parse(entry.text), seed: 9 }
  writeFileSync(request, JSON.stringify({ id: entry.id, packHash: book.packHash, value, path: request }))
  const next = (await runEditorCli(['plugin-config-save', pack, request])) as PluginConfigBook
  expect(next.packHash).not.toBe(book.packHash)
  expect(JSON.parse(next.entries[0]!.text)).toEqual(value)
  expect(JSON.parse(read(entry.path))).toEqual(value)
  expect(JSON.parse(readFileSync(request, 'utf8')).path).toBe(request)
  await expect(save(entry.id, book.packHash, value)).rejects.toThrow('其他编辑')
  await expect(save('../cards.json', next.packHash, value)).rejects.toThrow('不属于')
  await expect(save('official-rpg', next.packHash, value)).rejects.toThrow('不属于')
})

it('preserves damaged JSON until a complete candidate validates and shares one source lock with Launcher', async () => {
  use(copyCards())
  const value = JSON.parse(read('cards.json'))
  writeFileSync(join(pack, 'cards.json'), '{')
  const { entries, packHash, validation } = await load()
  expect(entries[0]!.text).toBe('{')
  expect(validation).not.toBe('')
  const input = { id: 'official-cards', packHash, value }
  const release = acquireSourceLock(pack)
  try {
    await expect(savePackConfiguration(pack, [], input, () => {})).rejects.toThrow('正在保存')
    await expect(save(input.id, packHash, value)).rejects.toThrow('正在保存')
  } finally {
    release()
  }
  await expect(save(input.id, packHash, {})).rejects.toThrow()
  expect(read('cards.json')).toBe('{')
  const pending = save(input.id, packHash, value)
  await expect(savePackConfiguration(pack, [], input, () => {})).rejects.toThrow('正在保存')
  expect((await pending).validation).toBe('')
  expect(existsSync(join(pack, '.perspectra-editor-save.lock'))).toBe(false)
  expect(JSON.parse(read('cards.json'))).toEqual(value)
})

it('updates only a hand-authored gameplay config and refuses managed interactions even after discovery', async () => {
  use(investigationFixture())
  const book = await load()
  const id = 'scripts/gameplay'
  expect(book.entries).toMatchObject([{ id, path: manifest + '#/scripts/gameplay/config' }])
  const source = JSON.parse(read(manifest))
  const script = read(source.scripts.gameplay.entry)
  await expect(save(id, book.packHash, { energy: 21 })).rejects.toThrow()
  expect(JSON.parse(read(manifest))).toEqual(source)
  const next = await save(id, book.packHash, { energy: 5 })
  source.scripts.gameplay.config.energy = 5
  expect(JSON.parse(read(manifest))).toEqual(source)
  expect(read(source.scripts.gameplay.entry)).toBe(script)
  write('creator-interactions.json', {})
  expect((await load()).entries).toEqual([])
  await expect(save(id, next.packHash, { energy: 6 })).rejects.toThrow('专页')
  expect(JSON.parse(read(manifest))).toEqual(source)
})

function addPlugin(file: string) {
  const plugin = { id: 'studio-rule', version: '1.0.0' }
  const source = JSON.parse(read(manifest))
  source.plugins[plugin.id] = { version: plugin.version, config: file }
  if (!source.assetFiles.includes(file)) source.assetFiles.push(file)
  write(manifest, source)
  const path = join(root, 'studio.mjs')
  const descriptor = {
    ...plugin,
    configFile: 'default.json',
    configSchema: {
      type: 'object',
      title: '工作室规则',
      properties: { people: { type: 'array', items: { type: 'string' } } },
    },
    editorFields: [{ path: ['people', '*'], reference: 'npc', title: '参与角色' }],
  }
  writeFileSync(join(root, 'studio.plugin.json'), JSON.stringify({ ...plugin, name: 'Studio', services: ['rules'] }))
  writeFileSync(
    path,
    "export const hostApi='2.0';export const packPlugin=" +
      JSON.stringify(descriptor) +
      ";export default function(){throw new Error('authoring must not start a game')}",
  )
  return [{ id: 'slot', path, enabled: true, nativeAllowed: true, config: { note: 'installation-only' } }]
}

it('routes dedicated modes to their own pages and rejects a second plugin selecting the same file', async () => {
  use(copyRpgFixture())
  const settings = addPlugin('rpg.json')
  const before = read('rpg.json')
  const book = (await runEditorCli(['plugin-configs', pack], settings)) as PluginConfigBook
  expect(book.entries).toEqual([])
  expect(book.unavailable['studio-rule']).toContain('RPG 玩法')
  expect(book.dedicated).toMatchObject([
    { id: 'official-rpg', section: 'gameplay' },
    { id: 'official-dice', section: 'tables' },
  ])
  expect((await readPackConfiguration(pack, settings)).entries).toHaveLength(2)
  for (const id of ['official-rpg', 'studio-rule']) {
    const request = join(root, 'request.json')
    writeFileSync(request, JSON.stringify({ id, packHash: book.packHash, value: JSON.parse(before) }))
    await expect(runEditorCli(['plugin-config-save', pack, request], settings)).rejects.toThrow('专页')
  }
  expect(read('rpg.json')).toBe(before)
})

it('accepts only host-authorized descriptors and rechecks editing rights before writing over HTTP', async () => {
  use(copyCards())
  write('studio.json', { people: [] })
  const installed = addPlugin('studio.json')
  let settings = installed.map(p => ({ ...p, nativeAllowed: false }))
  let allowed = true
  let revokeDuringSave = false
  const server = await startEditorServer(pack, {
    installedPlugins: () =>
      revokeDuringSave && existsSync(join(pack, '.perspectra-editor-save.lock')) ? [] : settings,
    editingAllowed: () => allowed,
  })
  const url = new URL(server.url)
  const command = async (body: Record<string, unknown>) => {
    const response = await fetch(new URL('/api/editor', url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-editor-token': url.hash.slice(7) },
      body: JSON.stringify({ ...body, installedPlugins: installed, settings: installed }),
    })
    return { status: response.status, body: await response.json() }
  }
  try {
    const lookup = { operation: 'capabilities', id: 'plugin/studio-rule' }
    expect((await command(lookup)).status).toBe(400)
    const request = { operation: 'plugin-configs' }
    expect((await command(request)).status).toBe(400)
    settings = installed
    const directory = await command(lookup)
    expect(directory).toMatchObject({
      status: 200,
      body: { entries: [{ id: lookup.id, title: '工作室规则', route: 'plugins' }] },
    })
    expect(JSON.stringify(directory)).not.toContain(root)
    expect(JSON.stringify(directory)).not.toContain('installation-only')
    const response = await command(request)
    expect(response.status).toBe(200)
    const book = response.body as PluginConfigBook
    expect(JSON.stringify(book)).not.toContain(root)
    expect(JSON.stringify(book)).not.toContain('installation-only')
    expect(book.entries.find(e => e.id === 'studio-rule')).toMatchObject({
      path: 'studio.json',
      title: '工作室规则',
      hints: [{ path: ['people', '*'], reference: 'npc', title: '参与角色' }],
    })
    const change = {
      operation: 'plugin-config-save',
      id: 'studio-rule',
      packHash: book.packHash,
      value: { people: ['character:qing'] },
    }
    expect((await command({ ...change, value: { people: 2 } })).status).toBe(400)
    allowed = false
    expect((await command(change)).status).toBe(400)
    allowed = true
    revokeDuringSave = true
    expect(await command(change)).toMatchObject({ status: 400, body: { error: expect.stringContaining('设置有变') } })
    revokeDuringSave = false
    settings = []
    expect((await command(lookup)).status).toBe(400)
    expect((await command(change)).status).toBe(400)
    expect(JSON.parse(read('studio.json'))).toEqual({ people: [] })
    settings = installed
    expect((await command(change)).status).toBe(200)
    expect(JSON.parse(read('studio.json'))).toEqual(change.value)
    expect((await command(change)).status).toBe(409)
  } finally {
    await server.close()
  }
})

it('项目插件检查、保存和导出都链接本次草稿的独立行为树；未发布的源包仍不具备该操作', async () => {
  use(copyCards())
  const { base } = (await editorCommand(pack, { operation: 'interactions-draft' })) as { base: string }
  const daily = {
    version: 1,
    interactions: [
      {
        id: 'daily:verify',
        label: '核实证物',
        targetKind: 'self',
        allowNpc: true,
        when: { kind: 'always' },
        responders: 'none',
        effects: [{ kind: 'emit-observation', audience: 'self', text: '已核实' }],
      },
    ],
    travelLocks: [],
  }
  await editorCommand(pack, { operation: 'interactions-draft-save', base, draft: daily })
  await editorCommand(pack, { operation: 'actor-tree-enable' })
  const { file, config } = (await editorCommand(pack, { operation: 'actor-tree' })) as { file: string; config: unknown }
  const tree = {
    characters: [
      {
        characterId: 'character:qing',
        branches: [{ context: 'ordinary', action: { kind: 'operation', definitionId: 'daily:verify', version: 1 } }],
        fallback: 'model',
      },
    ],
  }
  await editorCommand(pack, { operation: 'actor-tree-save', file, base: config, config: tree })
  const files = ['creator-interactions.json', manifest, file]
  const before = files.map(read)
  const saved = await exportProject(pack, join(root, 'release'))
  expect((await readPackConfiguration(saved.directory, [])).validation).toBe('')
  expect((await readPackConfiguration(pack, [])).validation).toContain('daily:verify')
  const book = await load()
  expect(book.validation).toBe('')
  const original = read('cards.json')
  await expect(save('official-cards', book.packHash, { npcIds: [book.player, 'character:mo'] })).rejects.toThrow(
    '非玩家角色',
  )
  expect(read('cards.json')).toBe(original)
  const next = await save('official-cards', book.packHash, { ...JSON.parse(original), seed: 17 })
  expect(next.validation).toBe('')
  expect(files.map(read)).toEqual(before)
  expect(existsSync(join(pack, 'scripts/gameplay.cjs'))).toBe(false)
  await expect(save('official-cards', book.packHash, JSON.parse(original))).rejects.toThrow('其他编辑')
  daily.interactions[0]!.label = '核对第二枚印章'
  write('creator-interactions.json', daily)
  await expect(save('official-cards', next.packHash, JSON.parse(original))).rejects.toThrow('其他编辑')
  expect((await load()).validation).toBe('')
  write('creator-interactions.json', { ...daily, interactions: [] })
  const broken = await load()
  expect(broken.validation).toContain('daily:verify')
  await expect(save('official-cards', broken.packHash, JSON.parse(original))).rejects.toThrow('daily:verify')
  expect(JSON.parse(read('cards.json')).seed).toBe(17)
  expect(read(file)).toBe(before[2])
})

it('行为树只列出允许 NPC 的日常交互，撤销后保留旧树和玩家的操作定义', async () => {
  use(copyCards())
  const draft = () => editorCommand(pack, { operation: 'interactions-draft' }) as Promise<{ base: string }>
  const row = {
    id: 'daily:verify',
    label: '核对登记',
    targetKind: 'self',
    allowNpc: true,
    when: { kind: 'always' },
    responders: 'none',
    effects: [{ kind: 'emit-observation', audience: 'self', text: '核对完毕' }],
  }
  const claim = { ...row, id: 'daily:claim', label: '认领证件', allowNpc: false }
  const saveDraft = async () =>
    editorCommand(pack, {
      operation: 'interactions-draft-save',
      base: (await draft()).base,
      draft: { version: 1, interactions: [row, claim], travelLocks: [] },
    })
  await saveDraft()
  await editorCommand(pack, { operation: 'actor-tree-enable' })
  const { file, config, operations } = await actorTreeBook(pack)
  expect(operations.map(op => op.id)).toContain(row.id)
  expect(operations.map(op => op.id)).not.toContain(claim.id)
  const tree = {
    characters: [
      {
        characterId: 'character:qing',
        branches: [{ context: 'ordinary', action: { kind: 'operation', definitionId: row.id, version: 1 } }],
        fallback: 'model',
      },
    ],
  }
  await editorCommand(pack, { operation: 'actor-tree-save', file, base: config, config: tree })
  const before = read(file)
  const release = (await exportProject(pack, join(root, 'release'))).directory
  expect(existsSync(join(release, 'creator-interactions.json'))).toBe(false)
  const published = (await actorTreeBook(release)).operations.map(op => op.id)
  expect(published).toContain(row.id)
  expect(published).not.toContain(claim.id)
  row.allowNpc = false
  await saveDraft()
  const changed = await actorTreeBook(pack)
  expect(changed.operations.map(op => op.id)).not.toContain(row.id)
  expect(await editorCommand(pack, { operation: 'capabilities' })).toMatchObject({
    entries: expect.arrayContaining(
      [row, claim].map(({ id }) => expect.objectContaining({ kind: 'operation', key: id })),
    ),
  })
  expect(changed.config).toEqual(tree)
  expect(read(file)).toBe(before)
  expect((await load()).validation).toBe('')
})
