import { packFixture } from '../support/pack-fixture.ts'
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, beforeEach, afterEach, vi } from 'vitest'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import * as files from '../../apps/host/src/editor/source-files.ts'
import { worldRecords, placeCharacter, setLocationOpeningActive } from '../../apps/host/src/editor/world-records.ts'
import { EditConflict } from '../../apps/host/src/editor/project.ts'

let temp: string, root: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'perspectra-creator-'))
  root = join(temp, 'source')
  cpSync(packFixture('porch-note'), root, { recursive: true })
})
afterEach(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }))

const player = 'character:player',
  npc = 'character:companion',
  library = 'location:library'
const place = (characterId: string, locationId: string) =>
  placeCharacter(root, { characterId, locationId, base: worldRecords(root).sceneBase })
const toggle = (active: boolean) =>
  setLocationOpeningActive(root, { locationId: library, active, base: worldRecords(root).sceneBase })
it('creates a missing opening scene and preserves closed history', async () => {
  const path = join(root, 'scenes.json')
  const doc = JSON.parse(readFileSync(path, 'utf8'))
  doc.scenes[1].lifecycle = 'closed'
  writeFileSync(path, JSON.stringify(doc))
  const moved = place(npc, library)
  await editorCommand(root, {
    operation: 'location-opening-active',
    locationId: library,
    active: true,
    base: moved.sceneBase,
  })
  const rows = JSON.parse(readFileSync(path, 'utf8')).scenes
  expect(rows[1]).toEqual(doc.scenes[1])
  expect(rows[2]).toMatchObject({ locationId: library, lifecycle: 'active', participantIds: [npc] })
})
it('moves both actors, demotes the empty scene, and reopens a playable location', async () => {
  const before = worldRecords(root)
  expect(before.sceneMode).toBe('managed')
  expect(() => toggle(true)).toThrow('至少一名角色')
  await editorCommand(root, {
    operation: 'place-character',
    characterId: npc,
    locationId: library,
    base: before.sceneBase,
  })
  expect(() => placeCharacter(root, { base: before.sceneBase, characterId: player, locationId: library })).toThrow(
    EditConflict,
  )
  toggle(true)
  const moved = place(player, library)
  expect(moved.records.find(r => r.id === 'scene:start')?.values).toMatchObject({
    lifecycle: 'created',
    participantIds: [],
  })
  expect(moved.records.find(r => r.id === 'scene:library')?.values).toMatchObject({
    lifecycle: 'active',
    participantIds: [npc, player],
  })
  expect(toggle(false).records.find(r => r.id === player)?.values.initialLocationId).toBe(library)
  expect(place(npc, '').records.find(r => r.id === npc)?.values.initialLocationId).toBe('')
  place(npc, library)
  const result = toggle(true)
  expect(result).toMatchObject({ sceneMode: 'managed', sceneBindingIssues: [], openingLocationIssues: [] })
  const sim = await LensSimulation.open((await exportProject(root, join(temp, 'out'))).directory)
  try {
    expect(JSON.stringify((await sim.state()).availableActions)).toContain('location:start')
  } finally {
    await sim.close()
  }
})
it('restores original bytes on a failed third write and protects custom scenes', () => {
  place(npc, library)
  toggle(true)
  const path = join(root, 'scenes.json')
  const read = () => ['characters.json', 'scenes.json'].map(f => readFileSync(join(root, f), 'utf8'))
  const before = read()
  const write = files.writeAtomic
  let count = 0
  const spy = vi.spyOn(files, 'writeAtomic').mockImplementation((...args) => {
    if (++count === 3) throw new Error('write failure')
    write(...args)
  })
  try {
    expect(() => place(player, library)).toThrow('write failure')
  } finally {
    spy.mockRestore()
  }
  expect(read()).toEqual(before)
  const doc = JSON.parse(readFileSync(path, 'utf8'))
  doc.scenes.push({ ...doc.scenes[0], sceneId: 'scene:custom', lifecycle: 'created', participantIds: [] })
  writeFileSync(path, JSON.stringify(doc))
  const manual = read()
  expect(worldRecords(root).sceneMode).toBe('manual')
  expect(() => place(player, library)).toThrow('自定义')
  expect(() => toggle(false)).toThrow('自定义')
  expect(read()).toEqual(manual)
})
