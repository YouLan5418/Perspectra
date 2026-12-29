import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { activityPageCandidates } from '../../apps/host/src/editor/activity-page-candidates.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { testsBook } from '../../apps/host/src/editor/tests.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { interactionsFile } from '../../apps/host/src/editor/interaction-compiler.ts'
import { interactionsDraft, interactionScript } from '../../apps/host/src/editor/interaction-script.ts'
import { draftFolder, manifestFile, readProject } from '../../apps/host/src/editor/project.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { fieldStudyFixture } from '../support/field-study.ts'

let root: string, pack: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'creator-capability-drafts-'))
  pack = join(root, 'source')
  cpSync(packFixture('porch-note'), pack, { recursive: true })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('does not register a disabled generated activity as a draft when its source is still editable', async () => {
  const key = 'read-note'
  const before = await projectCapabilities(pack)
  expect(before.entries.find(e => e.kind === 'activity' && e.key === key)?.source.kind).toBe('script')
  const path = join(pack, manifestFile)
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  delete manifest.plugins['pack-scripts']
  writeFileSync(path, JSON.stringify(manifest))
  expect(readProject(pack).graphs.map(g => g.key)).toContain(key)
  await expect(activityPageCandidates(pack, { key })).rejects.toThrow('找不到当前活动')
  const { entries } = await projectCapabilities(pack)
  expect(entries.filter(e => (e.kind === 'activity' && e.key === key) || e.activity === key)).toEqual([])
})

it('replaces managed script declarations with the explicit draft on reopening an export', async () => {
  const operation = (id: string, label: string) => ({
    id,
    label,
    targetKind: id === 'porch:keep' ? 'scene-character' : 'self',
    allowNpc: false,
    responders: 'none',
    when: { kind: 'always' },
    effects: [],
  })
  const draft = {
    version: 1,
    variables: [{ key: 'old-state', label: '旧状态', type: 'number', initial: 1 }],
    interactions: [operation('porch:old', '旧操作'), operation('porch:keep', '原名称')],
    travelLocks: [],
  }
  writeFileSync(join(pack, interactionsFile), JSON.stringify(draft))
  const { directory } = await exportProject(pack, join(root, 'export'))
  expect(interactionsDraft(directory).mode).toBe('managed')
  const params = async () => (await testsBook(directory)).candidates.interactionParameters
  const original = (await params()).find(o => o.id === 'porch:keep')!
  expect(original.schema).toMatchObject({ required: ['recipientId'] })
  const before = await projectCapabilities(directory)
  expect(before.entries.filter(e => ['old-state', 'porch:old', 'porch:keep'].includes(e.key))).toHaveLength(3)
  writeFileSync(
    join(directory, interactionsFile),
    JSON.stringify({
      ...draft,
      variables: [],
      interactions: [operation('porch:keep', '新名称'), operation('porch:new', '新操作')],
    }),
  )
  const { entries } = await projectCapabilities(directory)
  const modified = await params()
  expect(modified.find(o => o.id === 'porch:keep')).toEqual({ ...original, label: '新名称' })
  expect(modified.find(o => o.id === 'porch:old')).toBeUndefined()
  expect(entries.filter(e => e.key === 'old-state' || e.key === 'porch:old')).toEqual([])
  for (const [key, title] of [
    ['porch:keep', '新名称'],
    ['porch:new', '新操作'],
  ]) {
    expect(entries.filter(e => e.key === key)).toMatchObject([{ kind: 'operation', title, source: { kind: 'draft' } }])
  }
})

const inspect = {
  id: 'porch:inspect',
  label: '查阅笔记',
  targetKind: 'self',
  allowNpc: true,
  responders: 'none',
  when: { kind: 'always' },
  effects: [],
  availability: { scope: 'world', access: 'assigned' },
  tool: { presentation: 'native', name: 'inspect_note' },
}
function writeInteraction(operation: typeof inspect) {
  writeFileSync(
    join(pack, interactionsFile),
    JSON.stringify({ version: 1, interactions: [operation], travelLocks: [] }),
  )
}

it('derives the same operation signature and options from drafts, scripts and reopened exports', async () => {
  writeInteraction(inspect)
  const lookup = async (directory: string) =>
    (await projectCapabilities(directory)).entries.find(e => e.kind === 'operation' && e.key === inspect.id)!
  const authored = await lookup(pack)
  const { directory } = await exportProject(pack, join(root, 'published'))
  const exported = await lookup(directory)
  const listed = interactionScript(directory).operations.find(o => o.id === inspect.id)
  expect(authored.signature).toBe(exported.signature)
  expect(authored.signature).toMatch(/^[a-f0-9]{64}$/u)
  for (const row of [authored, exported, listed]) {
    expect(row).toMatchObject({ availability: inspect.availability, tool: inspect.tool, signature: authored.signature })
  }
  expect(Object.isFrozen(authored.tool)).toBe(true)
  expect(Object.isFrozen(authored.availability)).toBe(true)
  writeInteraction({ ...inspect, tool: { ...inspect.tool, name: 'inspect_again' } })
  expect((await lookup(pack)).signature).not.toBe(authored.signature)
  writeInteraction({ ...inspect, availability: { scope: 'world', access: 'everyone' } })
  expect((await lookup(pack)).signature).not.toBe(authored.signature)
}, 30000)

it('retains an activity binding reference without advertising a second local operation', async () => {
  const f = fieldStudyFixture()
  try {
    const { entries } = await projectCapabilities(f.pack)
    const study = entries.find(e => e.kind === 'activity' && e.key === 'field-study')
    expect(study?.operationBindings).toMatchObject([
      { id: 'record', operation: { id: 'investigation:search', version: 1 }, mode: 'bind', phases: ['searching'] },
    ])
    expect(Object.isFrozen(study?.operationBindings?.[0]?.operation)).toBe(true)
    expect(entries.filter(e => e.activity === 'field-study').map(e => e.key)).not.toContain('activity:record')
    expect(entries.filter(e => e.key === 'investigation:search')).toHaveLength(1)
  } finally {
    rmSync(f.root, { recursive: true, force: true })
  }
})

it.each([1, 2])(
  'keeps v%i graph bindings out of the activity-local operation list',
  async version => {
    writeInteraction(inspect)
    const key = 'study'
    const ports = [
      {
        id: 'record',
        label: '记录',
        condition: { kind: 'always' },
        operation: { id: inspect.id, version: 1, mode: 'bind' },
      },
      { id: 'finish', label: '合上手册', condition: { kind: 'always' } },
    ]
    const graph =
      version === 1
        ? {
            opening: '桌上有一本书',
            choices: ports.map(port => ({ ...port, result: '合上手册', speech: '', next: 'end' })),
          }
        : {
            graphVersion: 2,
            entryStageId: 'desk',
            nodes: [
              { kind: 'stage', id: 'desk', title: '桌前', description: '桌上有一本书', ports },
              { kind: 'end', id: 'done', title: '结束' },
            ],
            edges: ports.map(port => ({ id: 'to-' + port.id, fromNode: 'desk', fromPort: port.id, toNode: 'done' })),
          }
    mkdirSync(join(pack, draftFolder), { recursive: true })
    writeFileSync(join(pack, draftFolder, key + '.json'), JSON.stringify({ key, title: '查阅', ...graph }))
    const { entries } = await projectCapabilities(pack)
    const activity = entries.find(e => e.kind === 'activity' && e.key === key)
    expect(activity?.operationBindings).toMatchObject([
      { id: 'record', operation: { id: inspect.id, version: 1 }, mode: 'bind' },
    ])
    expect(entries.filter(e => e.activity === key).map(e => e.key)).toEqual(['activity:finish'])
    expect(entries.filter(e => e.key === inspect.id)).toHaveLength(1)
    const { directory } = await exportProject(pack, join(root, 'bound'))
    const reopened = await projectCapabilities(directory)
    const compiled = reopened.entries.find(e => e.kind === 'activity' && e.key === key)
    expect(compiled?.operationBindings).toEqual(activity?.operationBindings)
    expect(compiled?.signature).toBe(activity?.signature)
    expect(reopened.entries.filter(e => e.activity === key).map(e => e.key)).toEqual(['activity:finish'])
  },
  30000,
)

it('routes only managed activities and variables to the canvas and rule form through export', async () => {
  const overlay = join(import.meta.dirname, '../fixtures/creator-continuity/source/porch')
  cpSync(overlay, pack, { recursive: true })
  const { directory } = await exportProject(pack)
  for (const source of [pack, directory]) {
    const { entries, coverage } = await projectCapabilities(source)
    expect(coverage.issues).toEqual([])
    const row = (id: string) => entries.find(e => e.id === id)
    expect(row('activity/window')?.route).toBe('activity')
    expect(entries.filter(e => e.activity === 'window').map(e => e.route)).toContain('activity')
    expect(row('state/lantern')?.route).toBe('rules')
    expect(row('pacing/gust')?.route).toBe('rules')
    expect(row('authoring/activity')?.fields).toEqual(
      expect.arrayContaining(['npcIds', 'privateInitial', 'canStart', 'autoStart.sceneNotice']),
    )
    expect(row('node/effect')?.fields).toEqual(expect.arrayContaining(['reveals', 'items', 'moves', 'privateNotes']))
    expect(row('effect/transfer-item')?.contexts).toEqual(['interaction'])
    expect(row('setup/manifestation')?.route).toBe('setup')
    expect(row('authoring/reflection')?.route).toBe('reflection')
  }
  const file = join(directory, 'scripts/activities/window.js')
  writeFileSync(file, '// an author owns this script\n' + readFileSync(file, 'utf8'))
  expect((await projectCapabilities(directory)).entries.find(e => e.id === 'activity/window')?.route).toBe('scripts')
})

it('opens declared frontend and dependency settings without turning runtime services into authoring controls', async () => {
  const file = join(pack, manifestFile)
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.requiresPlugins = [{ id: 'lamp', version: '^1.2.3', optional: true }]
  writeFileSync(file, JSON.stringify(manifest))
  writeFileSync(join(pack, 'frontend/index.html'), '<html><body>门廊</body></html>')
  writeFileSync(
    join(pack, 'frontend/manifest.json'),
    JSON.stringify({ apiVersion: 1, capabilities: ['view', 'history'] }),
  )
  const { entries } = await projectCapabilities(pack)
  expect(entries.find(e => e.id === 'requirement/lamp')?.route).toBe('requirements')
  expect(entries.find(e => e.id === 'frontend/history')?.route).toBe('stage')
  expect(entries.filter(e => e.kind === 'tool' || e.kind === 'context').every(e => !e.route)).toBe(true)
})

it('rejects a new public variable that shadows a registered character state before writing the draft', async () => {
  const game = join(root, 'game')
  cpSync(packFixture('hill-ruins'), game, { recursive: true })
  const key = 'rpg-hp'
  const row = { key, label: '新开关', type: 'boolean', initial: false }
  await expect(editorCommand(game, { operation: 'rule-save', kind: 'variable', base: null, row })).rejects.toThrow(
    /rpg-hp/,
  )
  expect(existsSync(join(game, 'creator-rules.json'))).toBe(false)
  const book = await projectCapabilities(game)
  expect(book.entries.filter(e => e.id === 'state/rpg-hp')).toMatchObject([
    { owner: 'character', source: { id: 'official-rpg' } },
  ])
})
