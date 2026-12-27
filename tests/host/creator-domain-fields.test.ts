import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { configCandidates, configObject } from '../../packages/world-pack/src/editor-config.ts'
import { autonomyBook, saveAutonomy } from '../../apps/host/src/editor/autonomy.ts'
import { pluginFieldHints } from '../../apps/host/src/editor/plugin-fields.ts'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import { officialPackPlugins } from '../../apps/host/src/official-pack-metadata.ts'
import {
  fieldRequired,
  fieldTitle,
  newField,
  pluginFormSupported,
  withRequiredDefaults,
} from '../../apps/launcher/src/creator/config-form.ts'

const records = {
  player: 'p',
  characters: [
    { id: 'p', name: '玩家' },
    { id: 'a', name: '阿林' },
    { id: 'b', name: '阿南' },
  ],
  locations: [{ id: 'l', name: '大厅' }],
  items: [{ id: 'i', name: '门票' }],
}

it('uses the actual cards schema and separate hints to limit choices to distinct non-player characters', () => {
  const schema = officialPackPlugins.find(p => p.id === 'official-cards')!.configSchema
  const book = { ...records, hints: pluginFieldHints('official-cards') }
  const config = { npcIds: ['a', 'b'], reward: { rule: 'auction', amount: 5, minimumBid: 2 } }
  expect(pluginFormSupported(schema, config)).toBe(true)
  expect(fieldTitle('plugin', book, ['reward', 'minimumBid'])).toBe('最低出价')
  expect(configCandidates('plugin', config, book, ['npcIds', '0'], false, true)).toEqual([records.characters[1]])
  expect(configCandidates('plugin', config, book, ['npcIds', '1'], false, false)).toEqual(records.characters.slice(1))
  expect(configCandidates('plugin', config, records, ['npcIds', '0'])).toBeUndefined()
})

it('follows explicitly declared paths in unknown plugins and ignores malformed hints', () => {
  const hints = pluginFieldHints('guest', [
    { path: ['any', '*', 'who'], reference: 'character' },
    { path: ['any', '*', 'where'], reference: 'location' },
    { path: ['any', '*', 'what'], reference: 'item' },
    { path: ['bad'], reference: 'bogus', choices: { zero: 0 } },
    { path: ['bad', 2], title: '错误' },
    null,
  ])
  expect(hints).toHaveLength(3)
  const choose = (field: string) => configCandidates('plugin', {}, { ...records, hints }, ['any', 'row', field])
  expect(choose('who')).toEqual(records.characters)
  expect(choose('where')).toEqual(records.locations)
  expect(choose('what')).toEqual(records.items)
  expect(choose('characterId')).toBeUndefined()
})

it('saves a new speaking role with a default interval and only requires it for non-status triggers', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'role-fields-'))
  const root = join(temp, 'pack')
  try {
    await createWorld(root, { title: '值班', player: '访客', companion: '阿林', location: '门廊' })
    const book = await saveAutonomy(root, { operation: 'autonomy-enable' })
    const schema = book.schema.properties!.characters!.items!
    const role = {
      ...configObject(newField(schema)),
      characterId: 'character:companion',
      locationIds: [book.locations[0]!.id],
    }
    expect(role).toMatchObject({ everyPlayerTurns: 1, triggers: [{ actionType: 'speak' }], opportunities: 1 })
    const config = { characters: [role] }
    await saveAutonomy(root, { file: book.file, base: book.config, config })
    expect((await autonomyBook(root)).config).toEqual(config)
    const frequency = 'everyPlayerTurns'
    const status = { triggers: [{ statusKey: '时段' }] }
    const mixed = { triggers: [...status.triggers, { actionType: 'move', everyPlayerTurns: 4 }] }
    expect(fieldRequired(schema, status, frequency)).toBe(false)
    expect(withRequiredDefaults(schema, status)).toEqual(status)
    expect(fieldRequired(schema, mixed, frequency)).toBe(true)
    expect(withRequiredDefaults(schema, mixed)).toEqual({ ...mixed, everyPlayerTurns: 1 })
    expect(withRequiredDefaults(schema, { ...mixed, everyPlayerTurns: 7 }).everyPlayerTurns).toBe(7)
    const speak = schema.properties!.triggers!.items!.oneOf![0]!
    expect(fieldRequired(speak, { actionType: 'speak' }, frequency)).toBe(false)
    expect(
      fieldTitle('autonomy', book, ['characters', '0', 'waitForDecision'], schema.properties!.waitForDecision),
    ).toBe('等待角色决定后再开放输入')
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
