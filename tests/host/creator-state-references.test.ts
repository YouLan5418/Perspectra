import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import type { StateReferenceReport } from '../../apps/host/src/editor/state-references.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { knowledgeWhen } from '../../packages/world-pack/src/editor-fields.ts'
import { knowledgeSchema } from '../../packages/world-pack/src/editor-knowledge.ts'
import { interactionsDraft, saveInteractionsDraft } from '../../apps/host/src/editor/interaction-script.ts'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { saveKnowledge } from '../../apps/host/src/editor/knowledge.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { saveGraph, manifestFile } from '../../apps/host/src/editor/project.ts'
import { rulesFile } from '../../apps/host/src/editor/rule-source.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { interactionsFile } from '../../apps/host/src/editor/interaction-compiler.ts'

let root: string
const flag = { key: 'festival-open', label: '校庆开始', type: 'boolean', initial: false }
const condition = { kind: 'world', ref: flag.key, value: true }
const query = { kind: 'world', id: flag.key }
const json = (file: string, data: unknown) => writeFileSync(join(root, file), JSON.stringify(data))
const references = (body: Record<string, unknown> = {}) =>
  editorCommand(root, { operation: 'state-references', ...query, ...body })
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'creator-state-refs-'))
  cpSync(packFixture('porch-note'), root, { recursive: true })
  saveRule(root, { kind: 'variable', base: null, row: flag })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
function interactions() {
  json(interactionsFile, {
    version: 1,
    interactions: [
      {
        id: 'fair:open',
        label: '出摊',
        targetKind: 'self',
        allowNpc: false,
        responders: 'none',
        when: { kind: 'all', conditions: [{ kind: 'alone' }, condition] },
        effects: [{ kind: 'set-world-var', ref: flag.key, value: false }],
      },
    ],
    travelLocks: [{ id: 'gate', toLocationId: 'location:start', condition, rejectMessage: '尚未开始' }],
  })
}
function autonomy() {
  const source = JSON.parse(readFileSync(join(root, manifestFile), 'utf8'))
  const config = 'fair-role.json'
  source.plugins['official-autonomy'] = { config }
  source.assetFiles.push(config)
  json(manifestFile, source)
  json(config, {
    characters: [
      {
        characterId: 'character:companion',
        locationIds: ['location:start'],
        opportunities: 1,
        interactions: [],
        triggers: [{ statusKey: flag.key, from: false, to: true }],
      },
    ],
  })
}
it('checks the exported trigger against the materialized owner even if the author edited the config outside the UI', async () => {
  autonomy()
  const config = JSON.parse(readFileSync(join(root, 'fair-role.json'), 'utf8'))
  config.characters[0].triggers[0].to = 'wrong'
  json('fair-role.json', config)
  const destination = mkdtempSync(join(tmpdir(), 'fair-invalid-export-'))
  try {
    await expect(exportProject(root, join(destination, 'release'))).rejects.toThrow(/自主触发值.*festival-open.*to/)
  } finally {
    rmSync(destination, { recursive: true, force: true })
  }
})

it('shares managed references across the editor and CLI and leaves the old navigation fields available', async () => {
  const type = 'fair.opens@1'
  saveRule(root, {
    kind: 'event',
    base: null,
    row: {
      id: 'bell',
      type,
      observation: '校庆开幕',
      round: 1,
      location: 'location:start',
      set: { key: flag.key, value: true },
    },
  })
  saveRule(root, {
    kind: 'grants',
    base: [],
    row: [{ plugin: 'pack-scripts', type, mode: 'durable', effect: { key: flag.key, value: false } }],
  })
  interactions()
  autonomy()
  const old = await editorCommand(root, { operation: 'rule-references', ...query })
  expect(old).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ section: 'event', id: 'bell', field: 'set' }),
      expect.objectContaining({ section: 'interaction', id: 'fair:open', field: 'when/1' }),
      expect.objectContaining({ section: 'travelLock', id: 'gate', field: 'condition' }),
    ]),
  )
  const body = { ...query, action: 'delete' }
  json('request.json', body)
  const report = await references(body)
  expect(await runEditorCli(['state-references', root, join(root, 'request.json')])).toEqual(report)
  expect(report).toMatchObject({
    stateId: 'world.festival-open',
    defined: true,
    impact: { action: 'delete', blocked: true },
    references: expect.arrayContaining([
      expect.objectContaining({
        section: 'interaction',
        access: 'read',
        source: interactionsFile,
        path: 'interactions/0/when/conditions/1/ref',
      }),
      expect.objectContaining({ section: 'interaction', access: 'propose', path: 'interactions/0/effects/0/ref' }),
      expect.objectContaining({ section: 'travelLock', access: 'read', path: 'travelLocks/0/condition/ref' }),
      expect.objectContaining({ section: 'event', access: 'propose', source: rulesFile, path: 'events/0/set/key' }),
      expect.objectContaining({ section: 'grant', access: 'propose', path: 'grants/0/effect/key' }),
      expect.objectContaining({
        section: 'autonomy',
        access: 'trigger',
        source: 'fair-role.json',
        path: 'characters/0/triggers/0/statusKey',
      }),
    ]),
  })
})
it.each([
  ['interaction', interactions, /fair:open/],
  ['autonomy', autonomy, /character:companion/],
] as const)('rejects incompatible %s changes before saving', async (_name, arrange, message) => {
  arrange()
  const before = readFileSync(join(root, rulesFile), 'utf8')
  const change = (row: unknown) => saveRule(root, { kind: 'variable', base: flag, row })
  expect(() => change({ ...flag, type: 'number', initial: 0 })).toThrow(message)
  expect(() => change({ ...flag, key: 'renamed' })).toThrow(/稳定|改名/)
  expect(await references({ action: 'rename', newId: 'renamed' })).toMatchObject({
    impact: { action: 'rename', blocked: true },
  })
  expect(readFileSync(join(root, rulesFile), 'utf8')).toBe(before)
})
it('scopes local names by graph and identifies V1 choices, V2 auto-start, ports and indexed effects', async () => {
  const variables = [{ ...flag, scope: 'private' }]
  const local = { ...condition, kind: 'local' }
  saveGraph(root, null, {
    key: 'tea',
    title: '茶摊',
    opening: '',
    variables,
    choices: [{ id: 'pour', label: '斟茶', condition, effect: local, result: '完成', speech: '', next: 'stay' }],
  })
  saveGraph(root, null, {
    graphVersion: 2,
    key: 'art',
    title: '画摊',
    entryStageId: 'visit',
    autoStart: { condition },
    variables,
    nodes: [
      {
        kind: 'stage',
        id: 'visit',
        title: '到访',
        description: '',
        ports: [{ id: 'see', label: '赏画', condition: local }],
      },
      { kind: 'effect', id: 'mark', title: '登记', description: '', effects: [local, condition] },
      { kind: 'end', id: 'leave', title: '离开' },
    ],
    edges: [
      { id: 'one', fromNode: 'visit', fromPort: 'see', toNode: 'mark' },
      { id: 'two', fromNode: 'mark', fromPort: 'next', toNode: 'leave' },
    ],
  })
  expect(await references()).toMatchObject({
    references: expect.arrayContaining([
      expect.objectContaining({ path: 'choices/0/condition/ref', access: 'read' }),
      expect.objectContaining({ path: 'autoStart/condition/ref', access: 'read' }),
      expect.objectContaining({ path: 'nodes/1/effects/1/ref', access: 'propose' }),
    ]),
  })
  expect(await references({ kind: 'local', activity: 'art' })).toMatchObject({
    stateId: 'activity.art.private.festival-open',
    references: [
      { id: 'art', path: 'nodes/0/ports/0/condition/ref' },
      { id: 'art', path: 'nodes/1/effects/0/ref' },
    ],
  })
})
it('marks opaque scripts for review without inferring references from text', async () => {
  writeFileSync(join(root, 'scripts/gameplay.cjs'), '// festival-open\nmodule.exports = {}')
  const report = await references({ action: 'rename', newId: 'new-flag' })
  expect(report).toMatchObject({
    references: [],
    unresolved: expect.arrayContaining([expect.objectContaining({ source: 'scripts/gameplay.cjs' })]),
  })
})

it('traces calendars, structured conditions, reflection and saved assertions without touching the source', async () => {
  for (const row of [
    { key: 'day', label: '日期', type: 'number', initial: 1 },
    { key: 'slot', label: '时段', type: 'string', initial: '晨' },
  ])
    saveRule(root, { kind: 'variable', base: null, row })
  saveRule(root, {
    kind: 'event',
    base: null,
    row: {
      id: 'bell',
      type: 'fair.open@1',
      observation: '校庆开幕',
      location: 'location:start',
      set: { key: flag.key, value: true },
      when: { crossesPackTime: { dayKey: 'day', slotKey: 'slot', slots: ['晨', '晚'], at: { day: 1, slot: '晚' } } },
    },
  })
  const manifest = JSON.parse(readFileSync(join(root, manifestFile), 'utf8'))
  manifest.assetFiles.push('cognition-reflection.json')
  json(manifestFile, manifest)
  json('cognition-reflection.json', { triggers: [{ kind: 'status', key: flag.key, to: true }] })
  json('creator-tables.json', {
    tables: [
      {
        key: 'fair',
        title: '校庆',
        rows: [
          {
            key: 'art',
            title: '画摊',
            kind: 'encounter',
            location: 'location:start',
            weight: 1,
            conditions: [{ key: flag.key, op: 'eq', value: true }],
          },
        ],
      },
    ],
  })
  saveKnowledge(root, {
    base: null,
    row: {
      documentId: 'document:fair',
      text: '画摊设在礼堂。',
      usage: 'world_context',
      audience: 'public',
      characterIds: [],
      delivery: { constant: false, priority: 1, keywords: ['画摊'], when: knowledgeWhen(flag.key, true) },
    },
  })
  mkdirSync(join(root, 'creator-tests'))
  json('creator-tests/fair.json', {
    title: '校庆开幕',
    steps: [{ wait: true, expect: { status: { 'festival-open': true } } }],
  })
  expect(await references({ id: 'day' })).toMatchObject({
    references: [{ source: rulesFile, access: 'read', path: 'events/0/when/crossesPackTime/dayKey' }],
  })
  expect(await references({ id: 'slot' })).toMatchObject({
    references: [{ source: rulesFile, access: 'read', path: 'events/0/when/crossesPackTime/slotKey' }],
  })
  expect(await references()).toMatchObject({
    references: expect.arrayContaining([
      expect.objectContaining({
        section: 'knowledge',
        source: 'creator-knowledge.json',
        path: 'changes/0/row/delivery/when',
        access: 'read',
      }),
      expect.objectContaining({
        section: 'tables',
        source: 'creator-tables.json',
        path: 'tables/0/rows/0/conditions/0/key',
        access: 'read',
      }),
      expect.objectContaining({
        section: 'reflection',
        source: 'cognition-reflection.json',
        path: 'triggers/0/key',
        access: 'trigger',
      }),
      expect.objectContaining({
        section: 'test',
        source: 'creator-tests/fair.json',
        path: 'steps/0/expect/status/festival-open',
        access: 'read',
      }),
    ]),
  })
  expect(await references({ id: 'missing', action: 'rename', newId: 'slot' })).toMatchObject({
    defined: false,
    impact: { blocked: true, reasons: ['未声明状态：missing', '目标标识已存在：slot'] },
  })
})

it('flags an advanced knowledge condition for review at its effective path, without inventing a blocking reference', async () => {
  const sandbox = join(root, 'blank')
  await createWorld(sandbox, { title: '校庆', player: '访客', companion: '志愿者', location: '礼堂' })
  saveRule(sandbox, { kind: 'variable', base: null, row: flag })
  const other = { ...flag, key: 'quiet', label: '静场' }
  saveRule(sandbox, { kind: 'variable', base: null, row: other })
  const add = (id: string, when?: object) => {
    const row = {
      documentId: 'document:' + id,
      text: '礼堂。',
      usage: 'world_context',
      audience: 'public',
      characterIds: [],
      delivery: { constant: true, priority: 1, keywords: [], ...(when ? { when } : {}) },
    }
    saveKnowledge(sandbox, { base: null, row })
    return row
  }
  const report = (id = flag.key, source = sandbox) =>
    editorCommand(source, { operation: 'state-references', kind: 'world', id, action: 'delete' })
  add('plain')
  add('room', { type: 'object', required: ['locationId'], properties: { locationId: { enum: ['location:start'] } } })
  add('empty', { type: 'object' })
  expect(await report()).toMatchObject({
    references: [],
    unresolved: [],
    impact: { blocked: false, requiresReview: false },
  })
  const advanced = knowledgeWhen(flag.key, true)
  const row = add('fair', {
    ...advanced,
    properties: { public: { ...advanced.properties.public, properties: { [flag.key]: { enum: [true] } } } },
  })
  const detail = { documentId: row.documentId, source: 'creator-knowledge.json', path: 'changes/3/row/delivery/when' }
  expect(await report()).toMatchObject({
    references: [],
    unresolved: [detail],
    impact: { blocked: false, requiresReview: true },
  })
  expect(await report(other.key)).toMatchObject({ unresolved: [], impact: { requiresReview: false } })
  const out = join(root, 'play')
  await runEditorCli(['export', sandbox, out])
  expect(await report(flag.key, out)).toMatchObject({
    unresolved: expect.arrayContaining([
      expect.objectContaining({ ...detail, source: 'knowledge.json', path: 'entries/3/when' }),
    ]),
  })
  const replacement = { ...row, delivery: { ...row.delivery, when: knowledgeWhen(flag.key, true) } }
  saveKnowledge(out, { base: row, row: replacement })
  const action = { operation: 'state-references', kind: 'world', id: flag.key, action: 'rename', newId: 'opening' }
  const changed = (await editorCommand(out, action)) as StateReferenceReport
  expect(changed).toMatchObject({
    references: [
      { id: row.documentId, source: 'creator-knowledge.json', path: 'changes/0/row/delivery/when', access: 'read' },
    ],
    impact: { blocked: true },
  })
  expect(changed.unresolved.some(r => r.source.endsWith('knowledge.json'))).toBe(false)
  // A blank project with an intact default initializer has no handwritten dependencies.
  expect(changed.unresolved).toEqual([])
}, 30000)

it('keeps an advanced private activity condition separate from world, shared and internal namesakes', async () => {
  for (const scope of ['private', 'shared', 'internal']) {
    saveGraph(root, null, { key: scope, title: scope, opening: '', choices: [], variables: [{ ...flag, scope }] })
  }
  const when = ['activity', 'game', 'private', 'variables', flag.key].reduceRight<object>(
    (child, key) => ({ type: 'object', required: [key], properties: { [key]: child } }),
    { enum: [true] },
  )
  saveKnowledge(root, {
    base: null,
    row: {
      documentId: 'document:private',
      text: '个人印记。',
      usage: 'world_context',
      audience: 'public',
      characterIds: [],
      delivery: { constant: true, keywords: [], priority: 1, when },
    },
  })
  const pending = async (activity?: string) => {
    const report = (await references(activity ? { kind: 'local', activity } : {})) as StateReferenceReport
    return report.unresolved.flatMap(row => row.documentId ?? [])
  }
  expect(await pending('private')).toEqual(['document:private'])
  for (const other of [undefined, 'internal', 'shared']) expect(await pending(other)).toEqual([])
})

it('reviews an unscoped local knowledge term without treating it as a confirmed activity reference', async () => {
  const sandbox = join(root, 'unscoped')
  await createWorld(sandbox, { title: '校庆', player: '访客', companion: '志愿者', location: '礼堂' })
  for (const [key, scope] of [
    ['booth', 'private'],
    ['cafe', 'private'],
    ['art', 'shared'],
    ['tea', 'internal'],
  ])
    saveGraph(sandbox, null, { key, title: key, opening: '', choices: [], variables: [{ ...flag, scope }] })
  const path = ['activity', 'game', 'private', 'variables', flag.key]
  for (const activity of [undefined, 'cafe']) {
    const when = knowledgeSchema({
      match: 'one',
      terms: [{ path, comparison: 'eq', value: true, ...(activity ? { activity } : {}) }],
    })
    saveKnowledge(sandbox, {
      base: null,
      row: {
        documentId: activity ? 'document:cafe' : 'document:ticket',
        text: '个人印记。',
        usage: 'world_context',
        audience: 'public',
        characterIds: [],
        delivery: { constant: true, keywords: [], priority: 1, when },
      },
    })
  }
  const report = (activity: string) =>
    editorCommand(sandbox, { operation: 'state-references', kind: 'local', id: flag.key, activity, action: 'delete' })
  const review = {
    source: 'creator-knowledge.json',
    path: 'changes/0/row/delivery/when',
    documentId: 'document:ticket',
    reason: expect.stringContaining('未指定活动'),
  }
  expect(await report('booth')).toMatchObject({
    references: [],
    unresolved: [review],
    impact: { blocked: false, requiresReview: true },
  })
  expect(await report('cafe')).toMatchObject({
    references: [{ id: 'document:cafe', access: 'read' }],
    unresolved: [review],
    impact: { blocked: true, requiresReview: true },
  })
  for (const activity of ['art', 'tea'])
    expect(await report(activity)).toMatchObject({ references: [], unresolved: [], impact: { requiresReview: false } })
})

it('replaces generated v1 interaction variables with their effective draft in declaration and rename checks', async () => {
  const source = join(root, 'original')
  const out = join(root, 'published')
  await createWorld(source, { title: '校庆', player: '访客', companion: '志愿者', location: '礼堂' })
  function save(dir: string, key: string) {
    return saveInteractionsDraft(dir, {
      base: interactionsDraft(dir).base,
      draft: {
        version: 1,
        variables: [{ ...flag, key }],
        travelLocks: [],
        interactions: [
          {
            id: 'demo:claim',
            label: '领奖',
            targetKind: 'self',
            allowNpc: false,
            responders: 'none',
            when: { ...condition, ref: key },
            effects: [{ kind: 'set-world-var', ref: key, value: false }],
          },
        ],
      },
    })
  }
  const report = (id: string, newId?: string) =>
    editorCommand(out, {
      operation: 'state-references',
      kind: 'world',
      id,
      ...(newId ? { action: 'rename', newId } : {}),
    })
  await save(source, 'old-stock')
  await exportProject(source, out)
  expect(await report('old-stock')).toMatchObject({ defined: true })
  await save(out, 'new-stock')
  const entries = (await projectCapabilities(out)).entries.map(entry => entry.id)
  expect(entries).not.toContain('state/old-stock')
  expect(entries).toContain('state/new-stock')
  expect(await report('old-stock')).toMatchObject({ defined: false, references: [] })
  expect(await report('new-stock', 'old-stock')).toMatchObject({
    defined: true,
    references: [{ access: 'read' }, { access: 'propose' }],
    impact: { reasons: ['仍有 2 处结构化引用，需先迁移'] },
  })
}, 30000)
