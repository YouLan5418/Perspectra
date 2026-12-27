import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { listAuthoringDefinitions } from '../../apps/host/src/authoring-catalog.ts'
import { AuthoringRegistry, definitionRegistry } from '../../apps/host/src/authoring-registry.ts'
import { projectCapabilities, queryCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { pluginConfigBook } from '../../apps/host/src/editor/plugin-config.ts'
import { testsBook } from '../../apps/host/src/editor/tests.ts'
import { copyCards } from '../support/cards-fixture.ts'
import { packFixture } from '../support/pack-fixture.ts'

it('scopes identities, freezes copies and inherits dependencies only from the correct provider', () => {
  const index = new AuthoringRegistry()
  const source = { kind: 'plugin' as const, id: 'alias', version: '1.1' }
  const dependencies = ['base', 'base']
  const provider = index.add({ kind: 'plugin', key: 'alias', title: '测试', source, dependencies })
  dependencies.push('other')
  source.version = 'next'
  expect(provider.source.version).toBe('1.1')
  expect([provider, provider.dependencies, provider.source].every(Object.isFrozen)).toBe(true)
  const op = { kind: 'operation' as const, key: 'read', title: '阅读', source: provider.source }
  const first = index.add({ ...op, activity: 'a/b' })
  expect(first.dependencies).toEqual(['base'])
  expect(first.id).toBe('operation/a%2Fb/read')
  const second = index.add({ ...op, activity: 'a%2Fb' })
  expect(second.id).not.toBe(first.id)
  const standalone = index.add({ ...op, key: 'a/b/read' })
  expect(standalone.id).not.toBe(first.id)
  expect(index.get('operation', 'read', 'a/b')).toBe(first)
  expect(() => index.add({ ...op, activity: 'a/b' })).toThrow('创作能力重复')
  const pack = index.add({ ...op, source: { ...source, kind: 'pack' } })
  expect(pack.dependencies).toEqual([])
  expect(new AuthoringRegistry().list()).toEqual([])
  expect(() => index.add({ ...op, key: '' })).toThrow('无效')
})

function cli(...args: string[]) {
  const result = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--import', 'tsx', 'apps/host/src/cli/worldpack.ts', ...args],
    { encoding: 'utf8' },
  )
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout)
}

it('distinguishes offline descriptions from selected features and supports exact CLI lookup', async () => {
  expect(cli('catalog', 'definitions')).toEqual({ command: 'catalog.definitions', ...listAuthoringDefinitions() })
  const definitions = definitionRegistry()
  expect(definitions.get('feature', 'official-world-events/scheduled-notice')?.dependencies).toContain('pack-scripts')
  expect(definitions.get('feature', 'official-dice/encounter-tables')).toBeDefined()
  const pack = packFixture('hill-ruins')
  const book = await projectCapabilities(pack)
  const rpg = book.entries.find(e => e.id === 'plugin/official-rpg')!
  expect(rpg).toMatchObject({ route: 'gameplay', dependencies: ['official-dice'] })
  expect(book.entries.some(e => e.key === 'official-dice/encounter-tables')).toBe(false)
  expect(cli('editor', 'capabilities', pack, rpg.id)).toEqual({ ...book, entries: [rpg] })
  await expect(queryCapabilities(pack, 'plugin/official-cards')).rejects.toThrow('没有这项能力')
  await expect(queryCapabilities(pack, [])).rejects.toThrow('需要完整')
})

it('reflects configuration changes without leaking values or leaving stale test candidates', async () => {
  const { pack, cleanup } = copyCards()
  try {
    const id = 'official-cards'
    const before = await projectCapabilities(pack)
    const state = 'state/cards-credit'
    expect(before.entries.some(e => e.id === state)).toBe(false)
    const entry = (await pluginConfigBook(pack)).entries.find(e => e.id === id)!
    const value = JSON.parse(entry.text)
    const save = (packHash: string, value: unknown) =>
      editorCommand(pack, { operation: 'plugin-config-save', id, packHash, value })
    await save(before.packHash, { ...value, reward: { rule: 'auction', amount: 5, minimumBid: 1 } })
    const next = await projectCapabilities(pack)
    expect(next.packHash).not.toBe(before.packHash)
    expect(next.entries.filter(e => e.id === state)).toMatchObject([
      { owner: 'character', source: { id, kind: 'official' } },
    ])
    expect(JSON.stringify(next)).not.toContain('minimumBid')
    expect((await testsBook(pack)).candidates.characterKeys).toContain('cards-credit')
    await save(next.packHash, value)
    expect((await projectCapabilities(pack)).entries).toEqual(before.entries)
    expect((await testsBook(pack)).candidates.characterKeys).not.toContain('cards-credit')
  } finally {
    cleanup()
  }
})
