import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { withAuthoringPlugins } from '../../apps/host/src/authoring-installation.ts'
import { autonomyBook } from '../../apps/host/src/editor/autonomy.ts'
import { capabilityContent } from '../../apps/host/src/editor/capability-content.ts'
import { encounterTables, saveTables } from '../../apps/host/src/editor/encounter-tables.ts'
import { eventOptions } from '../../apps/host/src/editor/event-options.ts'
import { interactionsFile } from '../../apps/host/src/editor/interaction-compiler.ts'
import { testsBook } from '../../apps/host/src/editor/tests.ts'
import { copyCards } from '../support/cards-fixture.ts'
import { investigationFixture } from '../support/investigation-fixture.ts'
import { packFixture } from '../support/pack-fixture.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('coalesces the two native RPG interfaces without losing operation scope, dependencies or parameters', async () => {
  const pack = packFixture('hill-ruins')
  const { registry, interactionParameters } = await capabilityContent(pack)
  const source = { kind: 'official', id: 'official-rpg' }
  expect(registry.list('state').filter(s => s.key === 'rpg-hp')).toMatchObject([
    { owner: 'character', source, dependencies: ['official-dice'] },
  ])
  const notices = (await eventOptions(pack)).operations
  const statuses = registry.list('operation').filter(o => o.operationKind === 'status')
  expect(statuses.map(o => o.key)).toEqual(notices.map(op => 'status:' + op.id))
  const status = statuses.find(o => o.source.id === 'official-rpg')!
  expect(status).toMatchObject({ source })
  expect(interactionParameters.find(op => op.id === status.key)?.schema).toMatchObject({ type: 'object' })
  const guard = registry.get('operation', 'activity:guard', 'rpg-map-ruin-1')
  expect(guard).toMatchObject({ source, operationKind: 'activity' })
  expect(registry.get('operation', 'activity:guard')).toBeUndefined()
  expect((await testsBook(pack)).candidates.interactions).not.toContain('activity:guard')
})

it('uses the approved generator as the source even if it produces a differently named gameplay definition', async () => {
  const { root, pack } = investigationFixture()
  roots.push(root)
  const script = await capabilityContent(pack)
  expect(script.registry.get('state', 'energy')?.source).toEqual({
    kind: 'script',
    id: 'scripts/gameplay',
    version: '1',
  })
  const path = join(pack, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  delete manifest.scripts
  const plugin = { id: 'investigator', version: '2.0.0' }
  manifest.plugins[plugin.id] = { version: plugin.version }
  manifest.assetFiles = manifest.assetFiles.filter((file: string) => file !== 'scripts/gameplay.cjs')
  manifest.assetFiles.push('investigator.json')
  writeFileSync(path, JSON.stringify(manifest))
  writeFileSync(join(pack, 'investigator.json'), JSON.stringify({ energy: 3 }))
  cpSync(join(pack, 'scripts/gameplay.cjs'), join(root, 'gameplay.cjs'))
  const entry = join(root, 'investigator.mjs')
  const calls = join(root, 'calls')
  writeFileSync(
    join(root, 'investigator.plugin.json'),
    JSON.stringify({ ...plugin, name: '调查', services: ['content'] }),
  )
  writeFileSync(
    entry,
    `
    import gameplay from './gameplay.cjs'
    import { appendFileSync } from 'node:fs'
    export const hostApi='2.0'
    export const packPlugin={...${JSON.stringify(plugin)},configFile:'investigator.json',dataVersion:2,
      configSchema:gameplay.configSchema,
      generate(){appendFileSync(${JSON.stringify(calls)}, '1'); return {gameplay:[gameplay]}}}
    export default function(){throw new Error('unexpected installation')}
  `,
  )
  const setting = { id: 'approved', path: entry, enabled: true, nativeAllowed: true }
  const { registry, status } = await withAuthoringPlugins([setting], () => capabilityContent(pack))
  const source = { kind: 'plugin', ...plugin }
  expect(registry.get('state', 'energy')).toMatchObject({ source, owner: 'character' })
  expect(registry.get('operation', 'investigation:search')).toMatchObject({ source, operationKind: 'interaction' })
  expect(status.operations).toEqual([])
  await expect(
    withAuthoringPlugins([{ ...setting, nativeAllowed: false }], () => capabilityContent(pack)),
  ).rejects.toThrow(/not allowed/)
  expect(readFileSync(calls, 'utf8')).toBe('1')
})

it('keeps draft interactions in test candidates, notice sources restricted and same-named table operations separate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'creator-capabilities-'))
  roots.push(root)
  const pack = join(root, 'pack')
  cpSync(packFixture('porch-note'), pack, { recursive: true })
  saveTables(pack, {
    base: encounterTables(pack).base,
    tables: ['one', 'two'].map(key => ({
      key,
      title: key,
      rows: [{ key: 'cat', title: '猫', kind: 'encounter', location: 'location:library', weight: 1 }],
    })),
  })
  const file = join(pack, interactionsFile)
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      travelLocks: [],
      variables: [{ key: 'unlocked', label: '已开启', type: 'boolean', initial: false }],
      interactions: [
        {
          id: 'porch:unlock',
          label: '开门',
          targetKind: 'self',
          allowNpc: false,
          responders: 'none',
          when: { kind: 'world', ref: 'unlocked', value: false },
          effects: [{ kind: 'set-world-var', ref: 'unlocked', value: true }],
        },
      ],
    }),
  )
  const { registry } = await capabilityContent(pack)
  const draws = registry.list('operation').filter(o => o.key === 'activity:draw')
  expect(draws.map(o => o.activity)).toEqual(['table-one', 'table-two'])
  expect(new Set(draws.map(o => o.id)).size).toBe(2)
  for (const entry of [...draws, registry.get('state', 'unlocked'), registry.get('operation', 'porch:unlock')])
    expect(entry?.source.kind).toBe('draft')
  const { candidates } = await testsBook(pack)
  expect(candidates.publicKeys).toContain('unlocked')
  expect(candidates.interactions).toContain('porch:unlock')
  expect(candidates.interactions).not.toContain('activity:draw')
  expect((await eventOptions(pack)).operations.map(op => op.id)).not.toContain('porch:unlock')
  const autonomy = await autonomyBook(pack)
  expect(autonomy.operations.map(op => op.id)).not.toContain('porch:unlock')
  expect(autonomy.statusKeys.map(s => s.id)).not.toContain('unlocked')
  writeFileSync(file, '{')
  await expect(eventOptions(pack)).resolves.toBeDefined()
  await expect(autonomyBook(pack)).resolves.toBeDefined()
})

it('excludes per-instance card choices from repeatable project declarations and all authoring menus', async () => {
  const { root, pack } = copyCards({ reward: { rule: 'auction', amount: 5, minimumBid: 1 } })
  roots.push(root)
  const first = await capabilityContent(pack)
  const second = await capabilityContent(pack)
  expect(first.registry.list()).toEqual(second.registry.list())
  expect(first.registry.get('activity', 'cards-auction')?.source.id).toBe('official-cards')
  expect(first.registry.get('state', 'cards-credit')?.source.id).toBe('official-cards')
  expect(first.registry.list('operation').some(op => op.key.startsWith('activity:choose-'))).toBe(false)
  expect(
    [...first.menus.values()].flatMap(menu => menu.operations).some(op => op.id.startsWith('activity:choose-')),
  ).toBe(false)
  const { candidates } = await testsBook(pack)
  expect(candidates.activities.find(a => a.key === 'cards-auction')?.operations).toEqual(['start'])
})
