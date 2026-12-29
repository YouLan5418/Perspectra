import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, expect, it } from 'vitest'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { interactionsDraft, saveInteractionsDraft } from '../../apps/host/src/editor/interaction-script.ts'
import { itemUses } from '../../apps/host/src/editor/item-uses.ts'
import { manifest, manifestFile, readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import { worldRecords } from '../../apps/host/src/editor/world-records.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { newFlow } from '../../apps/launcher/src/creator/activity-flow-model.ts'
import { writeFixture } from '../fixtures/world-source.ts'

let dir: string, root: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'creator-declaration-'))
  root = join(dir, 'world')
})
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
const npc = 'character:companion'
function greet() {
  const draft = {
    version: 1,
    travelLocks: [],
    interactions: [
      {
        id: 'porch:greet',
        label: '问好',
        allowNpc: false,
        responders: [npc],
        targetKind: 'self',
        when: { kind: 'always' },
        effects: [{ kind: 'emit-observation', audience: 'scene', text: '起风了' }],
      },
    ],
  }
  return saveInteractionsDraft(root, { base: interactionsDraft(root).base, draft })
}
async function disable(file: string) {
  const pack = (await exportProject(root, join(dir, 'published'))).directory
  const path = join(pack, manifestFile)
  const raw = JSON.parse(readFileSync(path, 'utf8'))
  if (file.endsWith('.cjs')) {
    expect(raw.scripts.gameplay.entry).toBe(file)
    delete raw.scripts
  } else {
    expect(raw.plugins['pack-scripts']).toBeDefined()
    delete raw.plugins['pack-scripts']
  }
  writeFileSync(path, JSON.stringify(raw, null, 2))
  const script = join(pack, file)
  writeFileSync(script, readFileSync(script, 'utf8').replaceAll('\n', '\r\n'))
  return pack
}
async function reexport(pack: string, script: string) {
  const out = (await exportProject(pack, join(dir, 'reexport'))).directory
  for (const file of [manifestFile, script])
    expect(readFileSync(join(out, file))).toEqual(readFileSync(join(pack, file)))
  return out
}
it('leaves a disabled generated activity readable without starting it or enrolling siblings', async () => {
  await createWorld(root, { title: '雪岭观星', player: '洛宁', companion: '迟青', location: '大雪坪' })
  const file = 'scripts/activities/stars.js'
  const graph = newFlow('stars')
  graph.autoStart = { condition: { kind: 'always' }, once: true }
  saveGraph(root, null, graph)
  const published = await disable(file)
  expect(readProject(published).graphs.map(g => g.key)).toContain('stars')
  const out = await reexport(published, file)
  const sim = await LensSimulation.open(out)
  try {
    expect((await sim.step({ kind: 'say', text: '夜空真清澈' })).autoStart).toEqual([])
  } finally {
    await sim.close()
  }
  saveGraph(published, null, newFlow('second'))
  await expect(exportProject(published, join(dir, 'mixed'))).rejects.toThrow(/pack-scripts/)
})
it('preserves a disabled gameplay script until an explicit daily interaction draft is saved', async () => {
  writeFixture(root, 'porch-note')
  await greet()
  const file = 'scripts/gameplay.cjs'
  const published = await disable(file)
  const current = interactionsDraft(published)
  expect(current.draft.interactions.map(i => i.id)).toContain('porch:greet')
  const out = await reexport(published, file)
  const sim = await LensSimulation.open(out)
  try {
    expect(JSON.stringify((await sim.state()).availableActions)).not.toContain('porch:greet')
  } finally {
    await sim.close()
  }
  await saveInteractionsDraft(published, { base: current.base, draft: current.draft })
  expect(manifest((await exportProject(published, join(dir, 'explicit'))).directory).scripts?.gameplay.entry).toBe(file)
})
it('indexes handovers and both entry conditions in item uses before and after export', async () => {
  writeFixture(root, 'porch-note')
  const item = 'entity:opener'
  const graph = newFlow('message')
  graph.canStart = { kind: 'held', ref: item }
  graph.autoStart = { condition: { kind: 'held', ref: item }, once: true }
  graph.nodes.push({
    kind: 'effect',
    id: 'give',
    title: '交给同伴',
    description: '递出裁纸刀',
    items: [{ entityId: item, to: { holderId: npc } }],
  })
  graph.edges[0]!.toNode = 'give'
  graph.edges.push({ id: 'next', fromNode: 'give', fromPort: 'next', toNode: 'finish' })
  delete graph.layout
  saveGraph(root, null, graph)
  for (const pack of [root, (await exportProject(root, join(dir, 'out'))).directory]) {
    const refs = itemUses(pack, item).uses.filter(u => u.section === 'activity' && u.id === 'message')
    expect(refs.map(r => [r.choice, r.field])).toEqual(
      expect.arrayContaining([
        ['start', 'canStart'],
        ['start', 'autoStart'],
        ['give', 'items/0/entityId'],
      ]),
    )
  }
})
it.each(['responder', 'wake'])(
  'refuses to promote the NPC used by a pending %s before writing the slot',
  async kind => {
    writeFixture(root, 'porch-note')
    if (kind === 'responder') await greet()
    else {
      saveRule(root, {
        kind: 'variable',
        base: null,
        row: { key: 'wind', label: '风起', type: 'boolean', initial: false },
      })
      saveRule(root, {
        kind: 'event',
        base: null,
        row: {
          id: 'wind',
          type: 'gust.blow@1',
          trigger: 'hard',
          location: 'location:start',
          round: 1,
          observation: '风吹熄了檐下灯',
          wakeCharacters: [npc],
          set: { key: 'wind', value: true },
        },
      })
    }
    const files = [...manifest(root).playerSlotFiles, ...manifest(root).characterFiles]
    const data = () => files.map(file => readFileSync(join(root, file)))
    const before = data()
    const slot = worldRecords(root).records.find(r => r.kind === 'slot')!
    await expect(
      editorCommand(root, {
        operation: 'record-save',
        kind: 'slot',
        id: slot.id,
        base: slot.values,
        values: { characterId: npc },
      }),
    ).rejects.toThrow(kind === 'responder' ? /porch:greet/ : /wind/)
    expect(data()).toEqual(before)
    await exportProject(root, join(dir, 'out'))
  },
)
