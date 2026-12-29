import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { GameplayScript } from '@perspectra/providers/activities'
import { exportProject } from '../../../apps/host/src/editor/export.ts'
import {
  compileInteractionsScript,
  gameplayFile,
  isGeneratedGameplayScript,
  parseInteractionsDraft,
} from '../../../apps/host/src/editor/interaction-compiler.ts'
import { interactionsDraft, saveInteractionsDraft } from '../../../apps/host/src/editor/interaction-script.ts'
import { manifest, manifestFile } from '../../../apps/host/src/editor/project.ts'
import { assertStep, op, playerControls } from '../../../apps/host/src/editor/trial-controls.ts'
import { LensSimulation } from '../../../apps/host/src/simulation/simulation.ts'
import { packFixture } from '../../support/pack-fixture.ts'

const player = 'character:player',
  npc = 'character:companion'
const inspect = {
  id: 'porch:inspect',
  label: '查阅笔记',
  targetKind: 'self',
  allowNpc: false,
  when: { kind: 'world', ref: 'read', value: false },
  effects: [
    { kind: 'set-world-var', ref: 'read', value: true },
    { kind: 'emit-observation', audience: 'self', text: '记下窗台编号' },
  ],
  responders: 'none',
}
const legacy = {
  version: 1,
  variables: [{ key: 'read', label: '已读', type: 'boolean', initial: false }],
  interactions: [inspect],
  travelLocks: [],
}
const bindings = { playerId: player, characters: [player, npc] }
const assigned = { scope: 'world', access: 'assigned' }
const tool = { presentation: 'native', name: 'inspect_note', description: '查阅窗台上的笔记' }
const annotate = 'porch:annotate'
const round = 'porch:record'
const draft = {
  ...legacy,
  interactions: [
    { ...inspect, availability: assigned, tool },
    {
      ...inspect,
      id: annotate,
      label: '批注笔记',
      allowNpc: true,
      availability: assigned,
      tool: { presentation: 'auto', name: 'annotate' },
    },
    {
      ...inspect,
      id: round,
      label: '轮流记录',
      availability: { scope: 'activity', access: 'participant' },
      tool: { presentation: 'interaction' },
    },
  ],
}
function fixture() {
  const temp = mkdtempSync(join(tmpdir(), 'perspectra-draft-'))
  onTestFinished(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }))
  const root = join(temp, 'pack')
  cpSync(packFixture('porch-note'), root, { recursive: true })
  return { root, temp }
}

it('preserves v1 script bytes and recognizes a managed source from e93335d2c4c1f0cec7df838659f509d6c1cad397', () => {
  const original = parseInteractionsDraft(legacy)
  expect(original).toEqual(legacy)
  const source = compileInteractionsScript(original, bindings)
  // These hashes come from the unmodified e93335d2 compiler, including its trailing newlines.
  expect(source.endsWith('// sha256 6b5686a467113e98f131a4ee4a4afb5a2293893e1b2739dddc72408b5a9351ab\n')).toBe(true)
  expect(createHash('sha256').update(source).digest('hex')).toBe(
    '1a220cce49152222b21d9a44cc9a94b2b072343093539399debe3fac9c9160b2',
  )
  expect(isGeneratedGameplayScript(source)).toBe(true)
  const { root } = fixture()
  writeFileSync(join(root, gameplayFile), source)
  expect(interactionsDraft(root)).toMatchObject({ mode: 'managed', draft: legacy })
})

it.each([
  { availability: { scope: 'world', access: 'everyone' } },
  { availability: { scope: 'activity', access: 'assigned' } },
  { tool },
  { tool: { presentation: 'auto' } },
])('emits only the declared options for %j', options => {
  const input = {
    ...legacy,
    interactions: [
      { ...inspect, ...options },
      { ...inspect, id: annotate },
    ],
  }
  const source = compileInteractionsScript(parseInteractionsDraft(input), bindings)
  expect(source).not.toMatch(/@perspectra|\brequire\s*\(|\bimport\s/)
  const script = new GameplayScript(source, gameplayFile)
  try {
    const [declared, old] = script.definition.operations
    expect(declared).toMatchObject(options)
    for (const key of ['availability', 'tool']) {
      if (!Object.hasOwn(options, key)) expect(declared).not.toHaveProperty(key)
      expect(old).not.toHaveProperty(key)
    }
  } finally {
    script.close()
  }
})

it.each([
  { availability: { scope: 'world', access: 'participant' } },
  { availability: { scope: 'activity', access: 'everyone' } },
  { availability: { ...assigned, actorId: player } },
  { tool: { presentation: 'custom' } },
  { tool: { ...tool, name: 'bad name' } },
  { tool: { ...tool, description: ' ' } },
  { tool: { ...tool, handler: 'run' } },
])('rejects invalid declarations and unknown nested fields %j', options => {
  expect(() => parseInteractionsDraft({ ...legacy, interactions: [{ ...inspect, ...options }] })).toThrow()
})

it('saves, preflights and reopens declarations without widening actor, condition or audience rules', async () => {
  const { root, temp } = fixture()
  const path = join(root, manifestFile)
  const original = JSON.parse(readFileSync(path, 'utf8'))
  const operationGrants = {
    characters: { [player]: { allow: [inspect.id] }, [npc]: { allow: [inspect.id, annotate] } },
  }
  writeFileSync(path, JSON.stringify({ ...original, operationGrants }))
  const before = interactionsDraft(root)
  const saved = await saveInteractionsDraft(root, { base: before.base, draft })
  expect(saved.draft).toEqual(draft)
  const { directory } = await exportProject(root, join(temp, 'export'))
  const source = readFileSync(join(directory, gameplayFile), 'utf8')
  expect(isGeneratedGameplayScript(source)).toBe(true)
  expect(isGeneratedGameplayScript(source.replace('inspect_note', 'another_tool'))).toBe(false)
  expect(interactionsDraft(directory)).toMatchObject({ mode: 'managed', draft })
  expect(manifest(directory).scripts?.gameplay.responders).toMatchObject({ [inspect.id]: [] })
  const sim = await LensSimulation.open(directory)
  try {
    const controls = playerControls(sim, sim.playerId)
    const actions = (await controls.view()).actions
    const options = () => sim.npcOptions()[npc]?.map(row => row.definitionId)
    expect(options()).toContain(annotate)
    expect(options()).not.toContain(inspect.id)
    expect(actions.map(op)).not.toContain(annotate)
    expect(actions.map(op)).not.toContain(round)
    const step = await controls.step({ kind: 'action', action: actions.find(row => op(row) === inspect.id)!.action })
    assertStep(step)
    expect(step.activated).not.toContain(npc)
    expect((await sim.statusTruth()).public).toMatchObject({ read: true })
    expect((await controls.view()).actions.map(op)).not.toContain(inspect.id)
    expect(options()).not.toContain(annotate)
    const notes = sim
      .events()
      .filter(row => row.eventType === 'observation.upsert' && JSON.stringify(row.data).includes('记下窗台编号'))
    expect(notes).toHaveLength(1)
    expect(notes[0]?.data).toMatchObject({ value: { observerId: sim.playerId } })
  } finally {
    await sim.close()
  }
}, 60000)
