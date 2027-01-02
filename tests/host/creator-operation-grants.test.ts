import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, onTestFinished } from 'vitest'
import type { OperationGrantBook as Book } from '../../apps/host/src/editor/operation-grants.ts'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { autonomyBook } from '../../apps/host/src/editor/autonomy.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { EditConflict, manifestFile, saveGraph } from '../../apps/host/src/editor/project.ts'
import { interactionsFile } from '../../apps/host/src/editor/interaction-compiler.ts'
import { scenarioFromTrial } from '../../apps/launcher/src/creator/scenario-model.ts'
import { runTests, saveTest } from '../../apps/host/src/editor/tests.ts'
import { exportProject, playActivity } from '../../apps/host/src/editor/export.ts'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { openRpgWorld } from '../support/rpg-fixture.ts'

const player = 'character:player',
  npc = 'character:companion',
  id = 'porch:inspect',
  stageOnly = 'porch:record'
const tool = { presentation: 'native', name: 'inspect_note' }
const inspect = {
  id,
  label: '查阅笔记',
  targetKind: 'self',
  allowNpc: true,
  responders: 'none',
  when: { kind: 'always' },
  effects: [],
  tool,
  availability: { scope: 'world', access: 'assigned' },
}
const draft = {
  version: 1,
  travelLocks: [],
  interactions: [
    inspect,
    { ...inspect, tool: undefined, id: stageOnly, availability: { scope: 'activity', access: 'participant' } },
  ],
}
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'operation-grant-book-')),
    source = join(root, 'source')
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  cpSync(resolve('examples/public-world'), source, { recursive: true })
  const file = join(source, manifestFile)
  const raw = () => readFileSync(file, 'utf8')
  const draftFile = join(source, interactionsFile)
  writeFileSync(draftFile, JSON.stringify(draft))
  const book = () => editorCommand(source, { operation: 'operation-grants' }) as Promise<Book>
  const save = (base: string, operationGrants: unknown, signal?: AbortSignal) =>
    editorCommand(
      source,
      { operation: 'operation-grants-save', base, operationGrants },
      undefined,
      signal,
    ) as Promise<Book>
  return { root, source, file, raw, draftFile, book, save }
}
it('lists stable operation refs from effective drafts and legacy providers without rewriting a world', async () => {
  const { source, book, save, raw } = setup()
  const before = raw()
  const initial = await book()
  expect(initial).toEqual(await runEditorCli(['operation-grants', source]))
  expect(initial).not.toHaveProperty('presentations')
  const guidance = (await runEditorCli(['operation-tool-guidance', source])) as {
    operations: { id: string; presentation: string; modelToolName?: string }[]
    presentations: Record<string, string>
    conflictGuidance: string
  }
  expect(guidance).toEqual(await editorCommand(source, { operation: 'operation-tool-guidance' }))
  expect(guidance.presentations.auto).toContain('活动或冻结窗口')
  expect(guidance.conflictGuidance).toContain('当前候选')
  expect(guidance.operations).toContainEqual(
    expect.objectContaining({ id, presentation: 'native', modelToolName: 'inspect_note' }),
  )
  expect(initial.characters.map(c => c.id)).toEqual(expect.arrayContaining([player, npc]))
  expect(initial.operationGrants).toEqual({})
  expect(initial.operations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id, version: 1, availability: inspect.availability, tool, modes: ['allow', 'bind'] }),
      expect.objectContaining({ id: stageOnly, version: 1, modes: ['grant'] }),
      expect.objectContaining({ id: 'activity:read-note:ask-alin', kind: 'activity', version: 1, modes: [] }),
      expect.objectContaining({ id: 'status:take', kind: 'status', version: 1, modes: ['allow', 'bind'] }),
    ]),
  )
  expect(initial.operations.some(o => o.id.startsWith('host:') || o.id === 'activity:ask-alin')).toBe(false)
  expect((await save(initial.base, {})).base).toBe(initial.base)
  expect(raw()).toBe(before)
})
it('carries defaults, groups and one role from the actual CLI save through export into the player menu', async () => {
  const { root, source, raw, book, save } = setup()
  const initial = await book()
  const config = {
    default: { deny: ['status:drop'] },
    groups: { field: { members: [npc], allow: [id] } },
    characters: { [player]: { allow: [id], deny: ['status:take'] } },
  }
  const request = join(root, 'request.json')
  writeFileSync(request, JSON.stringify({ base: initial.base, operationGrants: config }))
  const saved = (await runEditorCli(['operation-grants-save', source, request])) as Book
  expect(saved.operationGrants).toEqual(config)
  expect(saved.base).not.toBe(initial.base)
  expect(await book()).toEqual(saved)
  const prior = raw()
  await expect(save(initial.base, {})).rejects.toBeInstanceOf(EditConflict)
  expect(raw()).toBe(prior)
  const { directory } = await exportProject(source, join(root, 'export'))
  expect((await compileWorldPackSource(directory, [])).operationGrants).toEqual(config)
  const reopened = await openRpgWorld(directory, join(root, 'world'))
  try {
    const ids = projectPlayerView(await reopened.runtime.state()).actions.map(
      a => (a.action.parameters.definitionRef as { id?: string } | undefined)?.id,
    )
    expect(ids).toContain(id)
    expect(ids).not.toContain('status:take')
    expect(ids).not.toContain(stageOnly)
  } finally {
    await reopened.close()
  }
  expect((await save(saved.base, {})).operationGrants).toEqual({})
  expect(JSON.parse(raw())).not.toHaveProperty('operationGrants')
}, 30000)
it.each([
  { characters: { [player]: { allow: ['unknown:missing'] } } },
  { characters: { 'character:absent': { allow: [id] } } },
  { groups: { empty: { members: [], allow: ['unknown:missing'] } } },
  { default: { allow: [id, id] } },
  { default: { deny: ['inspect_note'] } },
  { characters: { [player]: { other: true } } },
  null,
  [[]],
])('rejects invalid grant data before any edit %j', async row => {
  const { raw, book, source, save } = setup()
  const before = raw()
  await expect(save((await book()).base, row)).rejects.toThrow()
  expect(raw()).toBe(before)
  expect(existsSync(join(source, '.perspectra-editor-save.lock'))).toBe(false)
})
it('cancels, detects catalog edits and permits repairing stale operation references', async () => {
  const { raw, source, book, draftFile, file, save } = setup()
  const initial = await book()
  const controller = new AbortController()
  controller.abort()
  await expect(save(initial.base, { default: { deny: [id] } }, controller.signal)).rejects.toThrow()
  expect(JSON.parse(raw())).not.toHaveProperty('operationGrants')
  writeFileSync(draftFile, JSON.stringify({ ...draft, interactions: [{ ...inspect, label: '改名' }] }))
  await expect(save(initial.base, { default: { deny: [id] } })).rejects.toBeInstanceOf(EditConflict)
  writeFileSync(file, JSON.stringify({ ...JSON.parse(raw()), operationGrants: { default: { deny: [stageOnly] } } }))
  const outdated = await book()
  expect(outdated.operationGrants.default?.deny).toContain(stageOnly)
  const fixed = await save(outdated.base, { default: { allow: [id] } })
  expect(fixed.operationGrants).toEqual({ default: { allow: [id] } })
  expect(await projectCapabilities(source)).toHaveProperty('entries')
})

it('replays a bound action by its exact business id in a saved creator test', async () => {
  const { source, book, save } = setup()
  await save((await book()).base, { characters: { [player]: { allow: [id] } } })
  saveGraph(source, null, {
    key: 'note',
    title: '调查',
    opening: '',
    choices: [
      {
        id: 'record',
        label: '记录',
        next: 'end',
        speech: '',
        result: '',
        condition: { kind: 'always' },
        operation: { id, version: 1, mode: 'bind' },
      },
    ],
  })
  const trial = await playActivity(source, 'note', {}, ['record'])
  expect(trial.phase).toBe('ended')
  const scenario = scenarioFromTrial(trial, {}, [])
  expect(scenario.steps[1]).toMatchObject({
    interact: id,
    expect: { resolution: { operation: id, status: 'accepted' } },
  })
  saveTest(source, { id: 'inspect', base: null, scenario })
  const replay = await runTests(source, ['inspect'])
  expect(replay.cases[0]).toMatchObject({
    status: 'passed',
    assertions: [{ ok: true }, { ok: true, actual: { operation: id, status: 'accepted' } }],
  })
}, 30000)

it.each([
  ['porch:missing', 1, 'bind'],
  [id, 2, 'bind'],
  [stageOnly, 1, 'bind'],
  [id, 1, 'grant'],
])('does not publish a graph with a dangling or invalid binding to %s@%s %s', async (target, version, mode) => {
  const { root, source } = setup()
  const destination = join(root, 'out')
  saveGraph(source, null, {
    key: 'note',
    title: '调查',
    opening: '',
    choices: [
      {
        id: 'record',
        label: '记录',
        next: 'stay',
        speech: '',
        result: '',
        condition: { kind: 'always' },
        operation: { id: target, version, mode },
      },
    ],
  })
  await expect(exportProject(source, destination)).rejects.toThrow(/GAMEPLAY_BINDING/)
  expect(existsSync(destination)).toBe(false)
})

it('performs a granted world interaction named activity:inspect without starting an activity', async () => {
  const { root, source, draftFile } = setup()
  const operationId = 'activity:inspect'
  writeFileSync(draftFile, JSON.stringify({ ...draft, interactions: [{ ...inspect, id: operationId }] }))
  const { base, operations } = (await runEditorCli(['operation-grants', source])) as Book
  expect(operations.find(op => op.id === operationId)).toMatchObject({
    kind: 'interaction',
    availability: inspect.availability,
  })
  const request = join(root, 'request.json')
  const operationGrants = { characters: { [player]: { allow: [operationId] } } }
  writeFileSync(request, JSON.stringify({ base, operationGrants }))
  expect(await runEditorCli(['operation-grants-save', source, request])).toMatchObject({ operationGrants })
  const { directory } = await exportProject(source, join(root, 'export'))
  const world = await openRpgWorld(directory, join(root, 'world'))
  try {
    const option = projectPlayerView(await world.runtime.state()).actions.find(
      row => (row.action.parameters.definitionRef as { id?: string } | undefined)?.id === operationId,
    )
    expect(option).toBeDefined()
    expect.soft(option!.kind).toBe('interact')
    const before = world.events().length
    await world.runtime.perform(option!.action, undefined, 'inspect')
    const delta = world.events().slice(before)
    expect(delta.filter(event => event.eventType === 'activity.updated')).toHaveLength(0)
    expect(delta.filter(event => event.eventType === 'observation.upsert').map(event => event.data)).toContainEqual(
      expect.objectContaining({
        value: expect.objectContaining({
          observerId: player,
          content: expect.objectContaining({ actorId: player, operationId, status: 'accepted' }),
        }),
      }),
    )
  } finally {
    await world.close()
  }
}, 30000)

it('keeps the authored short name and the scoped control separate in the autonomy editor', async () => {
  const { root, source, draftFile } = setup()
  const id = 'activity:ask-alin'
  writeFileSync(draftFile, JSON.stringify({ ...draft, interactions: [{ ...inspect, id }] }))
  // A pre-publication alias collision must not shadow a selectable legacy control.
  expect((await autonomyBook(source)).operations.find(row => row.id === id)?.name).toContain('阿林')
  const { directory } = await exportProject(source, join(root, 'export'))
  const { operations } = await autonomyBook(directory)
  expect(operations.find(row => row.id === id)?.name).toBe(inspect.label)
  expect(operations.find(row => row.id === 'activity:read-note:ask-alin')?.name).toContain('阿林')
})

it('reserves a local alias only until its colliding operation is published and keeps other draft choices', async () => {
  const { root, source, draftFile } = setup()
  const short = 'activity:ask-alin'
  const ordinary = { ...inspect, id: short, tool: undefined }
  const both = { ...draft, interactions: [ordinary, inspect] }
  writeFileSync(draftFile, JSON.stringify(both))
  const pending = (await autonomyBook(source)).operations
  expect(pending.find(row => row.id === inspect.id)?.name).toBe(inspect.label)
  expect(pending.filter(row => row.id === short)).toEqual([{ id: short, name: expect.stringContaining('阿林') }])
  const { directory } = await exportProject(source, join(root, 'published'))
  const updated = { ...ordinary, label: '重新查阅' }
  writeFileSync(join(directory, interactionsFile), JSON.stringify({ ...both, interactions: [updated, inspect] }))
  const active = (await autonomyBook(directory)).operations
  expect(active.filter(row => row.id === short)).toEqual([{ id: short, name: updated.label }])
  expect(active.find(row => row.id === 'activity:read-note:ask-alin')?.name).toContain('阿林')
})

it('deletes an explicitly empty operationGrants field when the CLI saves an empty grant book', async () => {
  const { root, source, file, raw } = setup()
  writeFileSync(file, JSON.stringify({ ...JSON.parse(raw()), operationGrants: {} }))
  const { base } = (await runEditorCli(['operation-grants', source])) as Book
  const request = join(root, 'request.json')
  writeFileSync(request, JSON.stringify({ base, operationGrants: {} }))
  const saved = await runEditorCli(['operation-grants-save', source, request])
  expect(JSON.parse(raw())).not.toHaveProperty('operationGrants')
  expect(saved).toEqual(await runEditorCli(['operation-grants', source]))
})
