import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { scanPackFlow, type PackFlowReport } from '../../apps/host/src/editor/pack-flow.ts'
import { readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { ruleSources } from '../../apps/host/src/editor/rule-source.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { newFlow } from '../../apps/launcher/src/creator/activity-flow-model.ts'
import { writeFixture } from '../fixtures/world-source.ts'

let temp: string, root: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'creator-causality-'))
  root = join(temp, 'pack')
  writeFixture(root, 'porch-note')
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))

const horn = {
  id: 'horn',
  type: 'fog.horn@1',
  observation: '雾号响起',
  trigger: 'hard',
  location: 'location:start',
  round: 1,
  set: { key: 'fog', value: true },
}
const heard = { kind: 'world', ref: 'fog', value: true } as const
function prepare() {
  saveRule(root, {
    kind: 'variable',
    base: null,
    row: { key: 'fog', label: '已听到雾号', type: 'boolean', initial: false },
  })
  saveRule(root, { kind: 'event', base: null, row: horn })
  saveGraph(root, null, { ...newFlow('beacon'), title: '点灯', autoStart: { condition: heard, once: true } })
}
const report = (dir: string) => editorCommand(dir, { operation: 'pack-flow' }) as Promise<PackFlowReport>
function links(d: PackFlowReport, key: string) {
  const state = d.graph.find(row => row.owner === 'public' && row.key === key)
  return {
    writers: state?.writers.map(i => d.nodes[i]),
    readers: state?.readers.map(i => d.nodes[i]),
  }
}

it.each(['no stages', 'with stages', 'reopened export'])('links 雾号 → 已听到雾号 → 点灯 (%s)', async mode => {
  prepare()
  if (mode === 'with stages')
    writeFileSync(
      join(root, 'creator-flow.json'),
      JSON.stringify({ stages: [{ id: 'sea', title: '海上', activities: ['beacon'] }] }),
    )
  const emitted = mode === 'reopened export'
  const dir = emitted ? (await exportProject(root, join(temp, 'out'))).directory : root
  expect(existsSync(join(dir, 'creator-rules.json'))).toBe(!emitted)
  expect(readProject(dir).graphs.find(g => g.key === 'beacon')).toMatchObject({ title: '点灯' })
  expect(ruleSources(dir).events).toEqual([horn])
  const d = await report(dir)
  expect(links(d, 'fog')).toMatchObject({
    writers: [{ kind: '世界事件', id: 'horn', file: emitted ? 'world-events.json' : 'creator-rules.json' }],
    readers: [
      {
        kind: '活动',
        activityKey: 'beacon',
        file: emitted ? 'scripts/activities/beacon.js' : 'creator-activities/beacon.json',
      },
    ],
  })
  expect(d.worldEvents.rules).toEqual([horn])
  expect(d.audit.references).toEqual([])
  expect(d.audit.notes.join()).not.toContain('已听到雾号')
  if (mode === 'with stages') expect(d.phases[0]?.variables).toContain('fog')
  if (emitted) expect(d.activities.find(a => a.key === 'beacon')?.editable).toBe(true)
})

it('uses edits to the same event and activity once, superseding generated links when reopening an export', async () => {
  prepare()
  const { directory } = await exportProject(root, join(temp, 'out'))
  const row = { key: 'dusk', label: '入夜', type: 'boolean', initial: false }
  saveRule(directory, { kind: 'variable', base: null, row })
  saveRule(directory, { kind: 'event', base: horn, row: { ...horn, set: { key: row.key, value: true } } })
  const base = readProject(directory).graphs.find(g => g.key === 'beacon')
  saveGraph(directory, base, {
    ...newFlow('beacon'),
    title: '夜灯',
    autoStart: { condition: { ...heard, ref: row.key } },
  })
  const d = await report(directory)
  expect(links(d, 'fog')).toEqual({ writers: [], readers: [] })
  expect(links(d, row.key)).toMatchObject({
    writers: [{ id: 'horn', file: 'creator-rules.json' }],
    readers: [{ activityKey: 'beacon', file: 'creator-activities/beacon.json' }],
  })
  expect(d.worldEvents.rules).toEqual(ruleSources(directory).events)
  expect(d.audit.notes.join()).toContain('草稿优先')
})

it('separates local variables from world effects, grant writes, compound conditions and cost rulings', async () => {
  prepare()
  saveRule(root, { kind: 'variable', base: null, row: { key: 'oil', label: '灯油', type: 'number', initial: 3 } })
  saveRule(root, {
    kind: 'grants',
    base: [],
    row: [{ plugin: 'pack-scripts', type: horn.type, mode: 'durable', effect: horn.set }],
  })
  const local = { kind: 'local', ref: 'fog', value: true }
  saveGraph(root, null, {
    key: 'lamp',
    title: '照明',
    opening: '雾中传来号声。',
    variables: [{ key: 'fog', type: 'boolean', label: '本场雾气', scope: 'shared', initial: false }],
    choices: [
      {
        id: 'open',
        label: '点灯',
        condition: { kind: 'all', conditions: [heard, local] },
        effect: { ...heard, value: false },
        speech: '',
        result: '灯亮了',
        next: 'end',
      },
      { id: 'close', label: '熄灯', condition: local, effect: local, speech: '', result: '灯灭了', next: 'end' },
      {
        id: 'pay',
        label: '加灯油',
        condition: { kind: 'always' },
        ruling: { kind: 'cost', target: { kind: 'world', ref: 'oil' }, amount: 1, rejectReason: '灯油不足' },
        speech: '',
        result: '加了灯油',
        next: 'end',
      },
    ],
  })
  for (const dir of [root, (await exportProject(root, join(temp, 'out'))).directory]) {
    const d = scanPackFlow(dir)
    const fog = links(d, 'fog')
    expect(fog.readers?.map(n => n?.id).sort()).toEqual(['beacon.autoStart', 'lamp.open'])
    expect(fog.writers?.map(n => n?.id).sort()).toEqual(['horn', 'lamp.open', 'pack-scripts/fog.horn@1'])
    expect(links(d, 'oil')).toMatchObject({ readers: [{ id: 'lamp.pay' }], writers: [{ id: 'lamp.pay' }] })
  }
})

it('ignores loose assets, altered generated headers and mismatched drafts', async () => {
  prepare()
  const { directory } = await exportProject(root, join(temp, 'out'))
  const script = 'scripts/activities/beacon.js'
  const path = join(directory, script)
  const original = readFileSync(path, 'utf8')
  writeFileSync(path, original + '\n// 手写版本\n')
  const hand = scanPackFlow(directory)
  expect(hand.activities.find(a => a.key === 'beacon')?.editable).toBeUndefined()
  expect(links(hand, 'fog').readers).toEqual([])
  writeFileSync(path, original)
  const file = join(directory, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.assetFiles = manifest.assetFiles.filter((f: string) => f !== script && f !== 'world-events.json')
  writeFileSync(file, JSON.stringify(manifest))
  const loose = await report(directory)
  expect(links(loose, 'fog')).toEqual({ readers: [], writers: [] })
  expect(loose.activities.some(a => a.key === 'beacon')).toBe(false)
  writeFileSync(
    join(root, 'creator-activities/beacon.json'),
    JSON.stringify({ ...newFlow('other'), autoStart: { condition: heard } }),
  )
  const broken = scanPackFlow(root)
  expect(links(broken, 'fog').readers).toEqual([])
  expect(broken.audit.notes.join()).toContain('活动键与文件名不一致')
})

it('keeps homonymous event and public-state IDs distinct', () => {
  saveRule(root, { kind: 'variable', base: null, row: { key: 'fog', label: '雾气', type: 'boolean', initial: false } })
  saveRule(root, { kind: 'event', base: null, row: { ...horn, id: 'fog' } })
  saveGraph(root, null, { ...newFlow('beacon'), autoStart: { condition: heard } })
  const d = scanPackFlow(root)
  const event = d.graph.find(g => g.owner === '事件规则' && g.key === 'fog')
  expect(event?.readers).toEqual([])
  expect(event?.writers).toHaveLength(1)
  expect(links(d, 'fog')).toMatchObject({ writers: [{ kind: '世界事件' }], readers: [{ activityKey: 'beacon' }] })
})

it('reports explicit revelations as reads without attributing state reads to a scene check', async () => {
  saveRule(root, { kind: 'variable', base: null, row: { key: 'fog', label: '雾气', type: 'boolean', initial: false } })
  const g = newFlow('lantern')
  delete g.layout
  g.nodes.splice(1, 0, {
    kind: 'effect',
    id: 'tell',
    title: '告知雾情',
    description: '指向白雾',
    reveals: [{ observerId: 'character:player', key: 'fog' }],
  })
  g.edges[0]!.toNode = 'tell'
  g.edges.push({ id: 'last', fromNode: 'tell', fromPort: 'next', toNode: 'finish' })
  saveGraph(root, null, { ...g, canStart: { kind: 'location', ref: 'location:start' } })
  for (const dir of [root, (await exportProject(root, join(temp, 'out'))).directory]) {
    const { readers, writers } = links(scanPackFlow(dir), 'fog')
    expect(readers?.map(r => r?.point).sort()).toEqual(['tell'])
    expect(writers).toEqual([])
  }
})

it('uses the latest managed tempo for progress reads before and after export, including removal', async () => {
  saveRule(root, { kind: 'variable', base: null, row: { key: 'fog', label: '雾气', type: 'boolean', initial: false } })
  const { config: base } = (await editorCommand(root, { operation: 'pacing' })) as { config: object }
  const config = {
    ...base,
    cycleRounds: 5,
    stagnation: {
      afterRounds: 3,
      maxChance: 1,
      maxTensionBoost: 0.25,
      progress: { statuses: ['fog'], activities: [] },
    },
  }
  await editorCommand(root, { operation: 'pacing-save', base, config })
  const progress = (d: PackFlowReport) => links(d, 'fog').readers?.filter(n => n?.kind === '节奏')
  const draft = await report(root)
  expect(progress(draft)).toMatchObject([{ id: 'stagnation.progress', file: 'creator-rules.json' }])
  expect(draft.pacing.definition).toMatchObject(config)
  const { directory } = await exportProject(root, join(temp, 'managed'))
  const published = await report(directory)
  expect(progress(published)).toMatchObject([{ id: 'stagnation.progress', file: 'scripts/pacing.js' }])
  expect(published.pacing.definition).toMatchObject(config)
  await editorCommand(directory, { operation: 'pacing-save', base: config, config: base })
  const edited = await report(directory)
  expect(progress(edited)).toEqual([])
  expect(edited.pacing.definition).not.toHaveProperty('stagnation')
})
