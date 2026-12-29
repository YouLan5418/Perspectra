import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, beforeEach, afterEach } from 'vitest'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { LensSimulation, matchAction } from '../../apps/host/src/simulation/simulation.ts'
import { op, assertStep, playerControls } from '../../apps/host/src/editor/trial-controls.ts'
import { ruleSources } from '../../apps/host/src/editor/rule-source.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { EditConflict, manifest, saveGraph } from '../../apps/host/src/editor/project.ts'
import { pacingBook, savePacing } from '../../apps/host/src/editor/pacing-settings.ts'
import { newFlow } from '../../apps/launcher/src/creator/activity-flow-model.ts'
import {
  interactionsDraft,
  saveInteractionsDraft,
  ejectInteractions,
  interactionScript,
} from '../../apps/host/src/editor/interaction-script.ts'
import {
  gameplayFile,
  interactionSource,
  isGeneratedGameplayScript,
  parseInteractionsDraft,
} from '../../apps/host/src/editor/interaction-compiler.ts'

let temp: string, root: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'perspectra-creator-'))
  root = join(temp, 'source')
  cpSync(packFixture('porch-note'), root, { recursive: true })
})
afterEach(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }))

const npc = 'character:companion',
  item = 'entity:opener',
  dest = 'location:library'
const draft = parseInteractionsDraft({
  version: 1,
  interactions: [
    {
      id: 'porch:unlock',
      label: '打开柜子',
      targetKind: 'self',
      allowNpc: false,
      when: { kind: 'world', ref: 'unlocked', value: false },
      effects: [
        { kind: 'set-world-var', ref: 'unlocked', value: true },
        { kind: 'emit-observation', audience: 'self', text: '柜底刻有数字' },
        { kind: 'emit-observation', audience: 'scene', text: '柜门开了' },
      ],
      responders: 'none',
    },
    {
      id: 'porch:take',
      label: '取钥匙',
      targetKind: 'self',
      allowNpc: false,
      when: { kind: 'world', ref: 'unlocked', value: true },
      effects: [{ kind: 'transfer-item', entityId: item, to: 'self' }],
      responders: [npc],
    },
    {
      id: 'porch:give',
      label: '交出钥匙',
      targetKind: 'scene-character',
      allowNpc: true,
      npcHint: '愿意时可交出钥匙',
      when: { kind: 'held', ref: item },
      effects: [{ kind: 'transfer-item', entityId: item, to: 'target' }],
      responders: 'scene',
    },
  ],
  travelLocks: [
    {
      id: 'gate:key',
      fromLocationId: 'location:start',
      toLocationId: dest,
      condition: { kind: 'held', ref: item },
      rejectMessage: '先找到钥匙',
      showBlocked: true,
    },
    {
      id: 'gate:world',
      toLocationId: dest,
      condition: { kind: 'world', ref: 'unlocked', value: true },
      rejectMessage: '请先打开柜子',
    },
  ],
})
const unlocked = { key: 'unlocked', label: '已打开', type: 'boolean', initial: false } as const
function setup() {
  saveRule(root, { kind: 'variable', base: null, row: unlocked })
  return interactionsDraft(root)
}
it('checks real movement, scopes witnesses and responders and commits custody through the engine', async () => {
  const { base } = setup()
  await editorCommand(root, { operation: 'interactions-draft-save', base, draft })
  await expect(saveInteractionsDraft(root, { base, draft })).rejects.toThrow(EditConflict)
  const { directory } = await exportProject(root, join(temp, 'out'))
  expect(manifest(directory).scripts?.gameplay.responders).toEqual({ 'porch:unlock': [], 'porch:take': [npc] })
  expect(interactionsDraft(directory).mode).toBe('managed')
  const sim = await LensSimulation.open(directory)
  try {
    const controls = playerControls(sim, sim.playerId)
    const find = async (id: string) => (await controls.view()).actions.find(a => op(a) === id)
    const move = async () =>
      sim.step({ kind: 'action', action: matchAction({ move: dest }, (await sim.state()).availableActions ?? []) })
    const act = async (id: string) => controls.step({ kind: 'action', action: (await find(id))!.action })
    const blocked = await move()
    expect(() => assertStep(blocked)).toThrow('先找到钥匙')
    expect(await find('porch:take')).toBeUndefined()
    expect(sim.npcOptions()[npc]?.some(a => a.definitionId === 'porch:unlock')).toBe(false)
    const unlocked = await act('porch:unlock')
    expect(unlocked.activated).not.toContain(npc)
    expect((await sim.statusTruth()).public).toMatchObject({ unlocked: true })
    expect(await find('porch:unlock')).toBeUndefined()
    const viewers = (text: string) =>
      sim
        .events()
        .filter(e => e.eventType === 'observation.upsert' && JSON.stringify(e.data).includes(text))
        .map(e => (e.data as { value: { observerId: string } }).value.observerId)
    expect(viewers('柜底刻有数字')).toEqual([sim.playerId])
    expect(new Set(viewers('柜门开了'))).toEqual(new Set([sim.playerId, npc]))
    const taken = await act('porch:take')
    expect(taken.activated).toContain(npc)
    expect(await find('porch:give')).toMatchObject({ target: { id: npc } })
    assertStep(await move())
    expect(sim.events().some(e => e.eventType === 'character.moved' && JSON.stringify(e.data).includes(dest))).toBe(
      true,
    )
    expect(await find('porch:give')).toBeUndefined()
  } finally {
    await sim.close()
  }
}, 60000)
it('protects hand edits, checks references, and ejects an editable registered module', async () => {
  const { base } = setup()
  await expect(
    saveInteractionsDraft(root, {
      base,
      draft: { ...draft, travelLocks: [{ ...draft.travelLocks[0], toLocationId: 'missing' }] },
    }),
  ).rejects.toThrow('不存在')
  const saved = await saveInteractionsDraft(root, { base, draft })
  const out = (await exportProject(root, join(temp, 'generated'))).directory
  const path = join(out, gameplayFile)
  const source = readFileSync(path, 'utf8')
  expect(isGeneratedGameplayScript(source)).toBe(true)
  expect(isGeneratedGameplayScript(source.replace('打开柜子', '推开柜子'))).toBe(false)
  writeFileSync(path, source + '// hand edit')
  expect(interactionsDraft(out).mode).toBe('handwritten')
  await expect(saveInteractionsDraft(out, { base: interactionsDraft(out).base, draft })).rejects.toThrow('手写')
  expect(readFileSync(path, 'utf8')).toBe(source + '// hand edit')
  expect((await ejectInteractions(root, { base: saved.base })).mode).toBe('handwritten')
  expect(interactionScript(root).operations.map(o => o.id)).toEqual(draft.interactions.map(a => a.id))
  const directory = (await exportProject(root, join(temp, 'manual'))).directory
  const sim = await LensSimulation.open(directory)
  try {
    const controls = playerControls(sim, sim.playerId)
    await controls.itemAction(item, 'status:take', '无法拿取')
    const move = matchAction({ move: dest }, (await sim.state()).availableActions ?? [])
    const denied = await sim.step({ kind: 'action', action: move })
    expect(() => assertStep(denied)).toThrow('请先打开柜子')
    const give = (await controls.view()).actions.find(a => op(a) === 'porch:give')
    await controls.perform(give, '缺少交付操作')
    expect(
      sim
        .events()
        .filter(e => e.eventType === 'entity.transferred')
        .at(-1)?.data,
    ).toMatchObject({ toHolderId: npc, entityId: item })
  } finally {
    await sim.close()
  }
}, 60000)

function expectShared(pack: string) {
  const plan = interactionSource(pack).generated
  expect(plan?.draft.variables).toEqual([])
  expect(plan?.stateReferences).toEqual([
    { scope: 'world', key: 'unlocked', type: 'boolean', version: 1, access: 'read-write' },
  ])
  expect(ruleSources(pack).status.rows).toMatchObject([{ ...unlocked, proposers: ['pack-interactions'] }])
}

it('keeps location visibility with the status owner and withholds the action outside that location', async () => {
  const row = { ...unlocked, locations: [dest] }
  saveRule(root, { kind: 'variable', base: null, row })
  const base = interactionsDraft(root).base
  await expect(saveInteractionsDraft(root, { base, draft: { ...draft, variables: [row] } })).rejects.toThrow(/字段/)
  await saveInteractionsDraft(root, { base, draft })
  const out = (await exportProject(root, join(temp, 'limited'))).directory
  expectShared(out)
  expect(ruleSources(out).managed).toEqual([row])
  const sim = await LensSimulation.open(out)
  try {
    expect((await playerControls(sim, sim.playerId).view()).actions.some(a => op(a) === 'porch:unlock')).toBe(false)
    expect((await sim.statusTruth()).public).toMatchObject({ unlocked: false })
  } finally {
    await sim.close()
  }
}, 60000)

it('refuses incompatible edits but keeps event writes and visibility changes with the shared owner', async () => {
  await saveInteractionsDraft(root, { base: setup().base, draft })
  const before = readFileSync(join(root, 'creator-rules.json'))
  for (const edit of [{ alwaysKnown: false }, { type: 'number', initial: 1 }])
    expect(() => saveRule(root, { kind: 'variable', base: unlocked, row: { ...unlocked, ...edit } })).toThrow('交互')
  expect(readFileSync(join(root, 'creator-rules.json'))).toEqual(before)
  const row = { ...unlocked, bar: true, playerTruth: true, locations: [dest] }
  saveRule(root, { kind: 'variable', base: unlocked, row })
  saveRule(root, {
    kind: 'event',
    base: null,
    row: {
      id: 'reopen',
      type: 'door.open@1',
      round: 1,
      location: dest,
      observation: '柜门打开了',
      set: { key: 'unlocked', value: true },
    },
  })
  const out = (await exportProject(root, join(temp, 'shared'))).directory
  expectShared(out)
  expect(ruleSources(out).managed).toEqual([row])
  const sim = await LensSimulation.open(out)
  try {
    assertStep(await sim.step({ kind: 'wait' }))
    expect((await sim.statusTruth()).public).toMatchObject({ unlocked: true })
  } finally {
    await sim.close()
  }
}, 60000)

function saveReveal() {
  const graph = newFlow('message')
  graph.nodes.push({
    kind: 'effect',
    id: 'tell',
    title: '告知',
    description: '柜门已打开',
    reveals: [{ key: 'unlocked', observerId: npc }],
  })
  graph.edges[0]!.toNode = 'tell'
  graph.edges.push({ id: 'next', fromNode: 'tell', fromPort: 'next', toNode: 'finish' })
  saveGraph(root, null, graph)
}
function saveProgress() {
  const base = pacingBook(root).config!
  const stagnation = {
    afterRounds: 4,
    maxChance: 1,
    maxTensionBoost: 0.25,
    progress: { statuses: ['unlocked'], activities: [] },
  }
  savePacing(root, { base, config: { ...base, stagnation } })
}
for (const [use, saveConsumer] of [
  ['activity reveal', saveReveal],
  ['stagnation progress', saveProgress],
] as const) {
  it(
    'keeps ' + use + ' in the pack when an interaction tries to claim its variable',
    async () => {
      setup()
      saveConsumer()
      const base = interactionsDraft(root).base
      await expect(saveInteractionsDraft(root, { base, draft: { ...draft, variables: [unlocked] } })).rejects.toThrow(
        /重复.*unlocked/,
      )
      expect(interactionsDraft(root).base).toBe(base)
      await saveInteractionsDraft(root, { base, draft })
      const first = await exportProject(root, join(temp, 'pack'))
      const second = await exportProject(first.directory, join(temp, 'round'))
      expectShared(first.directory)
      expectShared(second.directory)
    },
    60000,
  )

  it(
    'rejects a second owner after the interaction, then permits a shared ' + use,
    async () => {
      await saveInteractionsDraft(root, { base: setup().base, draft })
      const before = readFileSync(join(root, 'creator-rules.json'))
      await expect(
        saveInteractionsDraft(root, { base: interactionsDraft(root).base, draft: { ...draft, variables: [unlocked] } }),
      ).rejects.toThrow(/重复.*unlocked/)
      expect(readFileSync(join(root, 'creator-rules.json'))).toEqual(before)
      saveConsumer()
      const first = await exportProject(root, join(temp, 'pack'))
      const second = await exportProject(first.directory, join(temp, 'round'))
      expectShared(second.directory)
      expect(readFileSync(join(second.directory, gameplayFile))).toEqual(
        readFileSync(join(first.directory, gameplayFile)),
      )
    },
    60000,
  )
}

it.each([
  ['activity reveal', saveReveal],
  ['stagnation progress', saveProgress],
] as const)(
  'keeps v1 interaction-owned state outside pack-only %s consumers',
  async (_use, save) => {
    const saved = await saveInteractionsDraft(root, {
      base: interactionsDraft(root).base,
      draft: { ...draft, variables: [unlocked] },
    })
    expect(save).toThrow(/unlocked/)
    expect(interactionsDraft(root)).toEqual(saved)
    const out = (await exportProject(root, join(temp, 'owned'))).directory
    expect(interactionSource(out).generated?.draft.variables).toEqual([unlocked])
    expect(ruleSources(out).managed).toEqual([])
  },
  60000,
)

it('plays the public CLI recipe with one variable owner and a real travel rejection before the switch', async () => {
  const guide = readFileSync('skills/perspectra-creator/references/editor-handoff.md', 'utf8')
  const example = guide.split('## 日常交互与通行锁的最小请求')[1]?.split('\n## ')[0] ?? ''
  const blocks = [...example.matchAll(/~~~json\n([\s\S]*?)\n~~~/g)].map(match => JSON.parse(match[1]!))
  expect(blocks.length).toBeGreaterThanOrEqual(2)
  const [rule, request] = blocks
  const file = join(temp, 'request.json')
  const submit = async (operation: string, body: unknown) => {
    writeFileSync(file, JSON.stringify(body))
    return runEditorCli([operation, root, file])
  }
  await submit('rule-save', rule)
  const reader = (await runEditorCli(['interactions-draft', root])) as ReturnType<typeof interactionsDraft>
  expect(reader.mode).toBe('managed')
  expect(reader.draft).toEqual({ version: 1, interactions: [], travelLocks: [] })
  const input = { ...request, base: reader.base }
  await submit('interactions-draft-save', input)
  const saved = readFileSync(join(root, 'creator-interactions.json'))
  // The CLI returns structured conflicts so an author can inspect both versions.
  expect(await submit('interactions-draft-save', input)).toMatchObject({
    field: 'creator-interactions.json',
    error: '字段已更改：creator-interactions.json',
    base: reader.base,
    current: interactionsDraft(root).base,
    proposed: request.draft,
  })
  expect(readFileSync(join(root, 'creator-interactions.json'))).toEqual(saved)
  const key = rule.row.key
  const { directory } = await exportProject(root, join(temp, 'published'))
  for (const dir of [root, directory]) {
    expect(interactionsDraft(dir).draft.variables).toEqual(dir === root ? undefined : [])
    expect(ruleSources(dir).variables.filter(v => v.key === key)).toHaveLength(1)
    writeFileSync(file, JSON.stringify({ kind: 'world', id: key }))
    expect(await runEditorCli(['state-references', dir, file])).toMatchObject({
      defined: true,
      stateId: 'world.' + key,
      references: expect.arrayContaining([
        expect.objectContaining({ access: 'read', path: 'interactions/0/when/ref' }),
        expect.objectContaining({ access: 'propose', path: 'interactions/0/effects/0/ref' }),
        expect.objectContaining({ access: 'read', path: 'travelLocks/0/condition/ref' }),
      ]),
    })
  }
  const sim = await LensSimulation.open(directory)
  try {
    const controls = playerControls(sim, sim.playerId)
    const find = async () => (await controls.view()).actions.find(a => op(a) === request.draft.interactions[0].id)
    const move = async () =>
      sim.step({ kind: 'action', action: matchAction({ move: dest }, (await sim.state()).availableActions ?? []) })
    const denied = await move()
    expect(() => assertStep(denied)).toThrow(request.draft.travelLocks[0].rejectMessage)
    expect((await sim.statusTruth()).public).toMatchObject({ [key]: false })
    const changed = await controls.step({ kind: 'action', action: (await find())!.action })
    expect(changed.activated).not.toContain(npc)
    expect((await sim.statusTruth()).public).toMatchObject({ [key]: true })
    expect(await find()).toBeUndefined()
    assertStep(await move())
  } finally {
    await sim.close()
  }
}, 60000)
