import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ACTION_GROUP_CUES,
  ACTIVITY_MANAGEMENT_OPERATIONS,
  BASIC_VOCABULARIES,
  RUNTIME_REGISTRIES,
  activityOperationId,
} from '@perspectra/sdk/contracts'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { expect, it } from 'vitest'
import { contractDefinitions } from '../../apps/host/src/authoring-contracts.ts'
import { cueTriggers } from '../../apps/host/src/editor/rpg-cues.ts'
import { tableOperations, tablePhases } from '../../apps/host/src/runtime/encounter-tables.ts'
import { writeFixture } from '../fixtures/world-source.ts'

it('covers every engine contract, vocabulary group and action cue without producing live operations', () => {
  const definitions = contractDefinitions()
  const contracts = definitions.filter(d => d.kind === 'contract')
  const members = RUNTIME_REGISTRIES.flatMap(r => r.members)
  expect(contracts.map(d => d.key)).toEqual([
    ...members.map(m => m.id),
    ...Array.from(ACTIVITY_MANAGEMENT_OPERATIONS, activityOperationId),
  ])
  for (const member of members) expect(contracts.find(d => d.key === member.id)?.version).toBe(member.version)
  expect(definitions.filter(d => d.kind === 'vocabulary').map(({ key, fields }) => [key, fields])).toEqual(
    BASIC_VOCABULARIES.map(v => [v.vocabularyId, Object.keys(v.termGroups)]),
  )
  expect(definitions.filter(d => !d.plugin && d.kind === 'cue').map(d => d.key)).toEqual(Object.keys(ACTION_GROUP_CUES))
  expect(definitions.every(d => /\p{Script=Han}/u.test(d.title))).toBe(true)
  expect(new Set(definitions.map(d => d.kind + '/' + d.key)).size).toBe(definitions.length)
  expect(JSON.parse(JSON.stringify(definitions))).toEqual(definitions)
  expect(JSON.stringify(definitions)).not.toMatch(/contractHash|registryHash|vocabularyHash/)
})

it('keeps table templates distinct from dice alone and honours explicit pack selection and configuration locks', async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'contract-pack-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  writeFixture(root, 'hill-ruins')
  const pack = await compileWorldPackSource(root)
  const rpg = Object.keys(cueTriggers).map(key => 'rpg-' + key)
  const tables = [
    ...Object.keys(tableOperations).map(key => 'table-operation-' + key),
    ...tablePhases.map(key => 'table-phase-' + key),
  ]
  const catalog = contractDefinitions()
  expect(catalog.filter(d => d.plugin === 'official-dice').map(d => d.key)).toEqual(tables)
  expect(catalog.filter(d => d.plugin === 'official-rpg').map(d => d.key)).toEqual(rpg)
  expect(catalog.some(d => d.plugin === 'official-cards')).toBe(false)
  expect(
    contractDefinitions(pack)
      .filter(d => d.plugin)
      .map(d => d.key),
  ).toEqual(rpg)
  expect(contractDefinitions({ ...pack, plugins: { 'official-rpg': {} } }).some(d => d.plugin)).toBe(false)
  expect(
    contractDefinitions({ ...pack, plugins: {}, manifestation: { ...pack.manifestation, mode: 'disabled' } }).some(
      d => d.plugin || d.kind === 'cue',
    ),
  ).toBe(false)

  const file = join(root, 'worldpack.source.json')
  const source = JSON.parse(readFileSync(file, 'utf8'))
  const config = 'private-table.json'
  source.plugins['official-dice'] = { config }
  source.assetFiles.push(config)
  writeFileSync(
    join(root, config),
    JSON.stringify({
      tables: [
        {
          key: 'private-table',
          title: '未公开的遭遇',
          rows: [{ key: 'cat', kind: 'encounter', title: '未公开的候选' }],
        },
      ],
    }),
  )
  writeFileSync(file, JSON.stringify(source))
  const selected = await compileWorldPackSource(root)
  const entries = contractDefinitions(selected)
  expect(entries.filter(d => d.plugin === 'official-dice').map(d => d.key)).toEqual(tables)
  expect(JSON.stringify(entries)).not.toMatch(/private-table|未公开|遗迹|character:/)
  expect(contractDefinitions({ ...selected, assets: pack.assets }).some(d => d.plugin === 'official-dice')).toBe(false)
})
