import { entry, example } from '../../support/debug-entry.ts'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { openRpgWorld } from '../../support/rpg-fixture.ts'
import { editorCommand } from '../../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../../apps/host/src/editor/export.ts'

const actor = 'character:cheng'
const search = 'investigation:search'
const act = { kind: 'operation', definitionId: search, version: 1 }
function prepare(unassigned = false) {
  const root = mkdtempSync(join(tmpdir(), 'actor-tree-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const pack = join(root, 'pack')
  execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', pack])
  if (unassigned) {
    const file = join(pack, 'worldpack.source.json')
    const source = JSON.parse(readFileSync(file, 'utf8'))
    delete source.operationGrants.characters[actor]
    writeFileSync(file, JSON.stringify(source))
  }
  return { pack, root }
}
const tree = {
  characters: [
    {
      characterId: actor,
      branches: [
        { atLocation: 'location:library', action: { kind: 'move', locationId: 'location:start' } },
        { context: 'activity', action: act },
        { context: 'ordinary', action: act },
      ],
      fallback: 'abstain',
    },
  ],
}
const book = (pack: string) =>
  editorCommand(pack, { operation: 'actor-tree' }) as Promise<{ enabled: boolean; file: string; config: unknown }>
async function install(pack: string) {
  const original = await book(pack)
  expect(original.enabled).toBe(false)
  await editorCommand(pack, { operation: 'actor-tree-enable' })
  const { file, config: base } = await book(pack)
  await editorCommand(pack, { operation: 'actor-tree-save', file, base, config: tree })
  expect((await book(pack)).config).toEqual(tree)
}
it.each(['ordinary', 'activity', 'unassigned'] as const)(
  'loads an explicit role selector through the editor, export and normal Host in %s',
  async mode => {
    const { pack, root } = prepare(mode === 'unassigned')
    await install(pack)
    const exported = (await exportProject(pack, join(root, 'release'))).directory
    expect((await book(exported)).config).toEqual(tree)
    const world = await openRpgWorld(exported, join(root, 'run'))
    try {
      const initial = world.events()
      expect(initial.filter(e => e.eventType === 'status.updated')).toHaveLength(1)
      if (mode === 'ordinary') await world.runtime.submit('澄，你看到什么了？')
      else {
        const entry = await world.runtime.activityAction({
          activityKey: 'field-study',
          activityId: null,
          revision: 0,
          operation: 'start',
          parameters: {},
          requestId: 'begin',
        })
        await world.runtime.activityAction({
          activityKey: 'field-study',
          activityId: String(entry.activity!.id),
          revision: Number(entry.activity!.revision),
          operation: 'pass-book',
          parameters: {},
          requestId: 'pass',
        })
      }
      const events = world.events().slice(initial.length)
      const updates = events.filter(e => e.eventType === 'status.updated')
      const attached = events.filter(
        e => e.eventType === 'activity.updated' && (e.data as WorldJsonObject).operation === 'record',
      )
      expect(world.inputs).toEqual([])
      if (mode === 'unassigned') {
        expect(updates).toEqual([])
        expect(attached).toEqual([])
        return
      }
      expect(updates).toHaveLength(1)
      expect((updates[0]!.data as WorldJsonObject).changes).toEqual([
        { holderId: actor, key: 'energy', value: 2 },
        { holderId: actor, key: 'clues', value: ['clue:letter'] },
      ])
      expect(attached.map(e => e.transactionId)).toEqual(mode === 'activity' ? [updates[0]!.transactionId] : [])
    } finally {
      await world.close()
    }
  },
  45000,
)
it('rejects a player, duplicate role, dangling target or missing operation without replacing the actor program', async () => {
  const { pack } = prepare()
  await install(pack)
  const { file, config: base } = await book(pack)
  const path = join(pack, file)
  const bytes = readFileSync(path)
  const role = tree.characters[0]!
  for (const characters of [
    [{ ...role, characterId: 'character:player' }],
    [role, role],
    [{ ...role, branches: [{ atLocation: 'location:missing', action: act }] }],
    [{ ...role, branches: [{ action: { ...act, definitionId: 'example:missing' } }] }],
  ]) {
    await expect(
      editorCommand(pack, { operation: 'actor-tree-save', file, base, config: { characters } }),
    ).rejects.toThrow(/characters|角色|地点|操作/)
    expect(readFileSync(path)).toEqual(bytes)
  }
}, 40000)

it.each(['model', 'move'] as const)(
  'keeps the original decision path or moves from an authorized destination: %s',
  async mode => {
    const { pack, root } = prepare()
    await editorCommand(pack, { operation: 'actor-tree-enable' })
    const { file, config: base } = await book(pack)
    const config = {
      characters: [
        {
          characterId: actor,
          branches: [
            {
              withCharacter: 'character:player',
              atLocation: mode === 'model' ? 'location:library' : 'location:start',
              action: { kind: 'move', locationId: 'location:library' },
            },
          ],
          fallback: 'model',
        },
      ],
    }
    await editorCommand(pack, { operation: 'actor-tree-save', file, base, config })
    const world = await openRpgWorld(pack, join(root, 'run'))
    try {
      const before = world.events().length
      await world.runtime.submit('澄，你看到什么了？')
      const moves = world
        .events()
        .slice(before)
        .filter(e => e.eventType === 'character.moved')
      expect(world.inputs.length).toBe(mode === 'model' ? 1 : 0)
      expect(moves.length).toBe(mode === 'model' ? 0 : 1)
      if (moves.length) expect(JSON.stringify(moves[0]!.data)).toContain('location:library')
    } finally {
      await world.close()
    }
  },
  40000,
)
it('records actual selector visits in a test-author trace, without showing them to another character or spending a model call', async () => {
  const { pack } = prepare()
  await install(pack)
  const { send, share, server } = await entry(pack)
  try {
    await share()
    const { scenario, ref } = await example(send)
    scenario.steps = [
      {
        id: 'ask',
        say: '澄，看看房里有没有留下什么。',
        expect: {
          evidence: [
            { kind: 'rule', actorId: actor, operation: search, version: 1, count: 1, status: 'accepted' },
            {
              kind: 'state',
              as: 'truth',
              at: 'after',
              ref: { scope: 'character', holderId: actor, key: 'energy' },
              equals: 2,
            },
          ],
        },
      },
    ]
    const { base } = await send('case.put', { ref, base: null, scenario })
    const run = async (unit: 'round' | 'frame') => {
      let current = await send('create', { ref, base, route: 'main', policy: 'strict' })
      for (let i = 0; i < 15 && (!current.drained || current.nextStepId); i++) {
        const r = await send('advance', { expected: current.handle, to: { unit } }, i % 2 ? 'agent' : 'web')
        if (unit === 'frame') expect(r.committed.length).toBeLessThanOrEqual(1)
        current = r.status
      }
      const { trace, report } = await send('result', { handle: current.handle, includeTrace: true })
      expect(report.status, JSON.stringify(report.routes)).toBe('passed')
      expect(trace?.decisions).toHaveLength(0)
      expect(trace?.entries.filter(e => e.kind === 'tree').map(e => [e.characterId, e.branch, e.outcome])).toEqual([
        [actor, 0, 'skip'],
        [actor, 1, 'skip'],
        [actor, 2, 'accepted'],
      ])
      const own = await send('observe', {
        handle: current.handle,
        perspective: 'character:player',
        after: 0,
        limit: 500,
      })
      expect(own.entries).toEqual([])
      await send('stop', { expected: current.handle })
      return trace!.normalizedDigest
    }
    const straight = await run('round')
    expect(straight).toBeTruthy()
    expect(await run('frame')).toBe(straight)
  } finally {
    await server.close()
  }
}, 60000)
