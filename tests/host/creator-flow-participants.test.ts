import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, afterEach, beforeEach } from 'vitest'
import { currentEntityState } from '@perspectra/core/kernel'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { knowledgeWhen } from '../../packages/world-pack/src/editor-fields.ts'
import { saveKnowledge } from '../../apps/host/src/editor/knowledge.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { saveGraph, readProject } from '../../apps/host/src/editor/project.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { saveRecord, worldRecords } from '../../apps/host/src/editor/world-records.ts'
import {
  generatedActivity,
  activityScript,
  parseGraph,
  type EditorGraphV2,
} from '../../apps/host/src/editor/activity-graph.ts'
import { activityReferences } from '../../apps/host/src/editor/activity-references.ts'
import { assertStep, exportProject } from '../../apps/host/src/editor/export.ts'
import { LensSimulation, matchAction } from '../../apps/host/src/simulation/simulation.ts'
import { newFlow } from '../../apps/launcher/src/creator/activity-flow-model.ts'
const player = 'character:player',
  companion = 'character:companion',
  bystander = 'character:friend',
  distant = 'character:far'
const front = 'location:front-room',
  back = 'location:back-room',
  lamp = 'signal',
  item = 'entity:thermos'
let temp: string, root: string
const result = '两个人共同看见蓝焰',
  secret = '只在你掌心的三道刻痕'
function setup() {
  const g: EditorGraphV2 = {
    ...newFlow('light'),
    title: '传递信号',
    npcIds: [companion],
    variables: [{ key: 'rune', label: '记号', scope: 'private', type: 'string', initial: '叶子' }],
    privateInitial: [{ characterId: companion, key: 'rune', value: '船锚' }],
    nodes: [
      {
        kind: 'stage',
        id: 'start',
        title: '相见',
        description: '灯还未亮',
        ports: [{ id: 'light', label: '点灯', condition: { kind: 'always' } }],
      },
      {
        kind: 'effect',
        id: 'tell',
        title: '点灯',
        description: result,
        audience: 'participants',
        effects: [{ kind: 'world', ref: lamp, value: true }],
        reveals: [{ observerId: companion, key: lamp }],
        privateNotes: [{ characterId: companion, text: secret }],
      },
      { kind: 'end', id: 'finish', title: '散场' },
    ],
    edges: [
      { id: 'first', fromNode: 'start', fromPort: 'light', toNode: 'tell' },
      { id: 'last', fromNode: 'tell', fromPort: 'next', toNode: 'finish' },
    ],
  }
  delete g.layout
  return g
}
function effect(g: EditorGraphV2) {
  const n = g.nodes.find(n => n.id === 'tell')
  if (n?.kind !== 'effect') throw Error('missing effect')
  return n
}
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'activity-readers-'))
  root = join(temp, 'pack')
  writeFixture(root, 'prototype-g1')
  const people = join(root, 'characters.json'),
    chars = JSON.parse(readFileSync(people, 'utf8'))
  chars.characters.push({
    ...chars.characters[1],
    characterId: distant,
    displayName: '守夜人',
    initialLocationId: back,
  })
  writeFileSync(people, JSON.stringify(chars))
  const path = join(root, 'scenes.json'),
    scenes = JSON.parse(readFileSync(path, 'utf8'))
  Object.assign(
    scenes.scenes.find((s: { locationId: string }) => s.locationId === back),
    { lifecycle: 'active', participantIds: [distant] },
  )
  writeFileSync(path, JSON.stringify(scenes))
  saveRule(root, {
    kind: 'variable',
    base: null,
    row: { key: lamp, label: '灯号', initial: false, type: 'boolean', alwaysKnown: false, bar: true },
  })
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))
async function run(g: EditorGraphV2, fn: (sim: LensSimulation) => Promise<void>) {
  const saved = saveGraph(root, null, g)
  const out = (await exportProject(root, join(temp, 'first'))).directory
  const output = (await exportProject(out, join(temp, 'second'))).directory
  const script = 'scripts/activities/' + g.key + '.js'
  expect(readFileSync(join(output, script))).toEqual(readFileSync(join(out, script)))
  expect(generatedActivity(readFileSync(join(output, script), 'utf8'))).toMatchObject(g)
  expect(readProject(output).graphs.find(row => row.key === g.key)).toEqual(saved)
  await compileWorldPackSource(output, [])
  const sim = await LensSimulation.open(output)
  try {
    await fn(sim)
  } finally {
    await sim.close()
  }
}
async function operate(sim: LensSimulation, operation: string) {
  const a = (await sim.state()).activities!.find(a => a.activityKey === 'light')!
  return sim.step({
    kind: 'activity',
    request: {
      operation,
      parameters: {},
      activityKey: 'light',
      activityId: operation === 'start' ? null : String(a.id),
      revision: operation === 'start' ? 0 : Number(a.revision),
    },
  })
}
it('delivers a shared result only to participants, private notes and explicit state knowledge only to the named observer', async () => {
  await run(setup(), async sim => {
    assertStep(await operate(sim, 'start'))
    const active = (await sim.state()).activities!.find(a => a.activityKey === 'light')!
    expect(active).toMatchObject({
      participants: [player, companion],
      game: { private: { variables: { rune: '叶子' } } },
    })
    expect(JSON.stringify(active)).not.toContain('船锚')
    const opening = sim
      .events()
      .find(
        e => e.eventType === 'activity.updated' && (e.data as { operation?: unknown } | null)?.operation === 'start',
      )
    expect(JSON.stringify(opening)).toContain('船锚')
    assertStep(await operate(sim, 'light'))
    const observations = sim.perceived()
    for (const actor of [player, companion, bystander, distant]) {
      const lines = observations[actor]!.join('\n')
      expect(lines.includes(result), actor).toBe(actor === player || actor === companion)
      expect(lines.includes(secret), actor).toBe(actor === companion)
    }
    expect((await sim.statusTruth()).public).toMatchObject({ signal: true })
    expect(
      sim
        .events()
        .filter(e => e.eventType === 'status.updated')
        .at(-1)?.data,
    ).toMatchObject({ reveals: [{ key: lamp, holderId: null, observerId: companion, value: true }] })
    const state = await sim.state()
    expect(state.statusBar?.some(s => s.key === lamp) ?? false).toBe(false)
    expect(JSON.stringify(state.statusTruth ?? [])).not.toContain('signal')
  })
}, 60000)
it('uses the observer’s known status for knowledge even when the true value and reader list are identical', async () => {
  const text = '蓝色浮标下藏着第二根灯芯。'
  saveKnowledge(root, {
    base: null,
    row: {
      documentId: 'document:signal-note',
      usage: 'world_context',
      audience: 'character_private',
      characterIds: [companion, bystander],
      text,
      delivery: { constant: true, keywords: [], priority: 10, when: knowledgeWhen(lamp, true) },
    },
  })
  await run(setup(), async sim => {
    assertStep(await operate(sim, 'start'))
    assertStep(await operate(sim, 'light'))
    const trace = await sim.step({ kind: 'say', text: '今晚海面的景色如何？' })
    assertStep(trace)
    for (const id of [companion, bystander]) {
      const requests = trace.modelInputs?.filter(r => r.characterId === id) ?? []
      expect(requests.length, id).toBeGreaterThan(0)
      for (const { input } of requests) {
        const ctx = input.context as { knownStatus: unknown[]; knowledge: { entries: unknown[] } }
        const known = expect.objectContaining({ holderId: null, key: lamp, value: true })
        if (id === companion) {
          expect(ctx.knownStatus).toContainEqual(known)
          expect(ctx.knowledge.entries).toContainEqual(
            expect.objectContaining({ documentId: 'document:signal-note', content: text }),
          )
        } else {
          expect(ctx.knownStatus).not.toContainEqual(known)
          expect(JSON.stringify(input)).not.toContain(text)
          expect(JSON.stringify(input)).not.toContain(secret)
        }
      }
    }
  })
}, 60000)

it('separates a private result from an explicit reveal to a non-participating witness even without a write', async () => {
  const g = setup(),
    n = effect(g)
  n.audience = 'self'
  delete n.effects
  n.reveals = [
    { observerId: bystander, key: lamp },
    { observerId: player, key: lamp },
  ]
  await run(g, async sim => {
    assertStep(await operate(sim, 'start'))
    assertStep(await operate(sim, 'light'))
    expect(sim.perceived()[player]!.join('\n')).toContain(result)
    expect(sim.perceived()[companion]!.join('\n')).not.toContain(result)
    expect(sim.perceived()[bystander]!.join('\n')).not.toContain(result)
    expect((await sim.state()).statusBar).toContainEqual(expect.objectContaining({ key: lamp, value: false }))
    expect(
      sim
        .events()
        .filter(e => e.eventType === 'status.updated')
        .at(-1)?.data,
    ).toMatchObject({
      changes: [],
      reveals: [
        { observerId: bystander, key: lamp, value: false },
        { observerId: player, key: lamp, value: false },
      ],
    })
  })
}, 60000)
async function followItem(sim: LensSimulation) {
  const state = await sim.state()
  expect(state.items?.some(i => i.id === item) ?? false).toBe(false)
  expect(JSON.stringify(state.availableActions)).not.toContain(item)
  assertStep(await sim.step({ kind: 'action', action: matchAction({ move: back }, state.availableActions ?? []) }))
  const arrived = await sim.state()
  expect(arrived.world.currentScene?.locationId).toBe(back)
  return arrived.items?.find(i => i.id === item)
}
it('moves a participant and transfers real custody together with one status update', async () => {
  const g = setup(),
    n = effect(g)
  n.moves = [{ characterId: companion, locationId: back }]
  n.items = [{ entityId: item, to: { holderId: companion } }]
  await run(g, async sim => {
    expect((await sim.state()).items?.find(i => i.id === item)).toMatchObject({ where: 'here' })
    assertStep(await operate(sim, 'start'))
    assertStep(await operate(sim, 'light'))
    expect(sim.events()).toContainEqual(
      expect.objectContaining({
        eventType: 'character.moved',
        data: expect.objectContaining({ characterId: companion, toLocationId: back }),
      }),
    )
    expect(sim.events()).toContainEqual(
      expect.objectContaining({
        eventType: 'entity.transferred',
        data: expect.objectContaining({ entityId: item, toHolderId: companion }),
      }),
    )
    expect(currentEntityState(sim.events(), item)).toMatchObject({ holderId: companion, locationId: null })
    // The activity made an authoritative transfer, not a witnessed handover. Rejoining alone grants no inventory view.
    expect(await followItem(sim)).toBeUndefined()
    expect((await sim.state()).world.currentScene?.recipients).toContainEqual(
      expect.objectContaining({ id: companion }),
    )
    expect(currentEntityState(sim.events(), item)).toMatchObject({ holderId: companion, locationId: null })
    expect((await sim.statusTruth()).public).toMatchObject({ signal: true })
  })
}, 60000)
it('projects a transfer to the player as held and offers a choice gated by custody', async () => {
  const g = setup()
  effect(g).items = [{ entityId: item, to: { holderId: player } }]
  const follow = newFlow('carry')
  const stage = follow.nodes.find(n => n.kind === 'stage')!
  stage.ports[0]!.condition = { kind: 'held', ref: item }
  follow.canStart = { kind: 'held', ref: item }
  saveGraph(root, null, follow)
  await run(g, async sim => {
    const available = async () => (await sim.state()).activities?.find(a => a.activityKey === 'carry')
    const start = () =>
      sim.step({
        kind: 'activity',
        request: { operation: 'start', parameters: {}, activityKey: 'carry', activityId: null, revision: 0 },
      })
    expect(await available()).toMatchObject({ manualStart: false })
    expect((await start()).error).toContain('开始条件尚未满足')
    assertStep(await operate(sim, 'start'))
    assertStep(await operate(sim, 'light'))
    expect(currentEntityState(sim.events(), item)).toMatchObject({ holderId: player, locationId: null })
    expect((await sim.state()).items?.find(i => i.id === item)).toMatchObject({ where: 'held' })
    expect(await available()).not.toHaveProperty('manualStart')
    assertStep(await start())
    expect((await available())?.options).toContainEqual(
      expect.objectContaining({ definitionRef: { id: 'activity:continue', version: 1 } }),
    )
  })
}, 60000)
it('does not commit any part of an activity result when a reveal would reach a remote observer', async () => {
  const g = setup(),
    n = effect(g)
  n.reveals = [{ observerId: distant, key: lamp }]
  n.items = [{ entityId: item, to: { locationId: back } }]
  await run(g, async sim => {
    assertStep(await operate(sim, 'start'))
    const before = (await sim.state()).activities!.find(a => a.activityKey === 'light')!
    const trace = await operate(sim, 'light')
    expect(() => assertStep(trace)).toThrow(/告知|场景/)
    expect((await sim.statusTruth()).public).toMatchObject({ signal: false })
    expect(sim.events().some(e => e.eventType === 'entity.transferred')).toBe(false)
    expect(currentEntityState(sim.events(), item)).toMatchObject({ holderId: null, locationId: front })
    expect((await sim.state()).activities!.find(a => a.activityKey === 'light')).toMatchObject({
      revision: before.revision,
      game: before.game,
    })
    expect(JSON.stringify(sim.perceived())).not.toContain(secret)
  })
}, 60000)
it('rejects dangling and ineligible targets before replacing a graph and indexes every authored reference', () => {
  const g = setup(),
    n = effect(g)
  n.moves = [{ characterId: companion, locationId: back }]
  n.items = [{ entityId: item, to: { holderId: companion } }]
  const saved = saveGraph(root, null, g)
  for (const patch of [
    { npcIds: [player] },
    { npcIds: [companion, companion] },
    { npcIds: ['character:absent'] },
    { privateInitial: [{ characterId: bystander, key: 'rune', value: true }] },
    { privateInitial: [{ characterId: companion, key: 'rune', value: 42 }] },
  ])
    expect(() => saveGraph(root, saved, { ...g, ...patch })).toThrow()
  for (const patch of [
    { reveals: [{ key: 'missing', observerId: player }] },
    { reveals: [{ key: lamp, observerId: 'character:missing' }] },
    { moves: [{ characterId: bystander, locationId: back }] },
    { moves: [{ characterId: companion, locationId: 'location:missing' }] },
    { privateNotes: [{ characterId: bystander, text: secret }] },
    { items: [{ entityId: 'entity:missing', to: { locationId: back } }] },
    { items: [{ entityId: item, to: { holderId: 'character:missing' } }] },
    { items: [{ entityId: item, to: { holderId: player, locationId: front } }] },
  ])
    expect(() =>
      saveGraph(root, saved, { ...g, nodes: g.nodes.map(x => (x.id === n.id ? { ...x, ...patch } : x)) }),
    ).toThrow()
  const project = readProject(root),
    refs = activityReferences(project)
  expect(project.graphs.find(r => r.key === g.key)).toEqual(saved)
  for (const [kind, id, field] of [
    ['present', companion, 'npcIds/0'],
    ['world', lamp, 'reveals/0/key'],
    ['held', item, 'items/0/entityId'],
    ['location', back, 'moves/0/locationId'],
    ['local', 'rune', 'privateInitial/0/key'],
  ])
    expect(refs).toContainEqual(expect.objectContaining({ kind, id, field, valid: true }))
})
it.each([
  { audience: undefined, visible: false },
  { audience: 'participants' as const, visible: true },
])(
  'sends a standalone ending to NPCs only with explicit permission ($audience)',
  async ({ audience, visible }) => {
    const g = setup()
    effect(g).description = ''
    g.nodes[2] = {
      kind: 'end',
      id: 'finish',
      title: '散场',
      description: '潮声下的脚印',
      ...(audience ? { audience } : {}),
    }
    await run(g, async sim => {
      assertStep(await operate(sim, 'start'))
      assertStep(await operate(sim, 'light'))
      const views = sim.perceived()
      for (const id of [player, companion, bystander, distant])
        expect(views[id]!.join('\n').includes('潮声下的脚印'), id).toBe(id === player || (id === companion && visible))
    })
  },
  60000,
)

it('preserves old scene meaning, combines descriptions conservatively, and places a changed item at a location', async () => {
  const g = setup()
  const n = effect(g)
  n.audience = 'scene'
  n.items = [{ entityId: item, kind: '褪色的保温杯', to: { locationId: back } }]
  g.nodes[2] = { kind: 'end', id: 'finish', title: '散场', description: '暗处的刻痕', audience: 'self' }
  await run(g, async sim => {
    assertStep(await operate(sim, 'start'))
    assertStep(await operate(sim, 'light'))
    const views = sim.perceived()
    for (const id of [player, companion, bystander, distant]) {
      expect(views[id]!.join('\n').includes('暗处的刻痕'), id).toBe(id === player)
      expect(views[id]!.join('\n').includes(result), id).toBe(id === player)
    }
    expect(sim.events()).toContainEqual(
      expect.objectContaining({
        eventType: 'entity.upsert',
        data: expect.objectContaining({ entityId: item, kind: '褪色的保温杯' }),
      }),
    )
    expect(sim.events()).toContainEqual(
      expect.objectContaining({
        eventType: 'entity.transferred',
        data: expect.objectContaining({ entityId: item, toLocationId: back, toHolderId: null }),
      }),
    )
    expect(await followItem(sim)).toMatchObject({ where: 'here', kind: '褪色的保温杯' })
    expect(currentEntityState(sim.events(), item)).toMatchObject({
      holderId: null,
      locationId: back,
      kind: '褪色的保温杯',
    })
  })
}, 60000)

it('refuses to start if a fixed NPC is away and gives that NPC no observation', async () => {
  const g = setup()
  g.npcIds!.push(distant)
  await run(g, async sim => {
    expect((await operate(sim, 'start')).error).toMatch(/同一场景|参与者/)
    expect(sim.events().some(e => e.eventType === 'activity.updated')).toBe(false)
    expect(JSON.stringify(sim.perceived()[distant])).not.toContain('灯还未亮')
  })
}, 60000)

it('guards player slot replacement while an activity depends on the outgoing player or incoming NPC', () => {
  const g = setup()
  g.privateInitial!.push({ characterId: player, key: 'rune', value: '原玩家私有' })
  saveGraph(root, null, g)
  const slot = worldRecords(root).records.find(r => r.kind === 'slot')!
  const choose = (characterId: string) =>
    saveRecord(root, { kind: 'slot', id: slot.id, base: slot.values, values: { characterId } })
  expect(() => choose(companion)).toThrow(/固定参与者/)
  expect(() => choose(bystander)).toThrow(/原玩家/)
  expect(readProject(root).playerId).toBe(player)
})

it('keeps legacy generated graphs byte-identifiable when no optional capability was requested', () => {
  const g = newFlow('light')
  const script = activityScript(g)
  expect(createHash('sha256').update(script).digest('hex')).toBe(
    'bb3c12f3b59dd436dd770b8324a0e2baf6c2e8996cc2388d2ed759cb3818299c',
  )
  delete g.layout
  expect(generatedActivity(script)).toEqual(parseGraph(g))
})
