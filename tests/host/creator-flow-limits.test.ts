import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { activityScript, generatedActivity, type EditorGraphV2 } from '../../apps/host/src/editor/activity-graph.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { draftFolder, readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { writeFixture } from '../fixtures/world-source.ts'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'perspectra-flow-limits-'))
  writeFixture(root, 'prototype-g1')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const player = 'character:player'
const companion = 'character:companion'
const line = '灯'.repeat(1000)
function story() {
  const port = { id: 'tell', label: '记下', condition: { kind: 'always' } as const, speech: '' }
  const first = {
    kind: 'effect' as const,
    id: 'first',
    title: '点灯',
    description: '',
    privateNotes: [{ characterId: player, text: line }],
  }
  const second = {
    kind: 'effect' as 'effect' | 'auto',
    id: 'second',
    title: '收灯',
    description: '',
    privateNotes: [{ characterId: companion, text: line }],
  }
  const end = { kind: 'end' as const, id: 'end', title: '散场', description: '' }
  const graph: EditorGraphV2 = {
    key: 'lantern',
    title: '灯会',
    graphVersion: 2,
    entryStageId: 'entry',
    npcIds: [companion],
    nodes: [{ kind: 'stage', id: 'entry', title: '进场', description: line, ports: [port] }, first, second, end],
    edges: [
      { id: 'one', fromNode: 'entry', fromPort: 'tell', toNode: 'first' },
      { id: 'two', fromNode: 'first', fromPort: 'next', toNode: 'second' },
      { id: 'three', fromNode: 'second', fromPort: 'next', toNode: 'end' },
    ],
  }
  return { graph, port, first, second, end }
}

it.each(['结果', '个人记录', '玩家发言'])(
  'includes the joined newline in the 2000-character limit for %s',
  async field => {
    const { graph, port, first, second, end } = story()
    function setLast(value: string) {
      if (field === '结果') {
        first.description = line
        end.description = value
      } else if (field === '玩家发言') {
        port.speech = line
        Object.assign(second, { speech: value })
      } else {
        second.privateNotes = [{ characterId: player, text: value }]
      }
    }
    setLast(line.slice(1))
    const saved = saveGraph(root, null, graph)
    setLast(line)
    expect(() => saveGraph(root, saved, graph)).toThrow(new RegExp(field + '.*2000'))
    expect(readProject(root).graphs.find(g => g.key === graph.key)).toEqual(saved)
    // The reader must keep accepting historical signatures, but a forged or old
    // draft cannot publish a result that is guaranteed to fail upon execution.
    expect(generatedActivity(activityScript(graph))?.key).toBe(graph.key)
    const file = join(root, draftFolder, graph.key + '.json')
    const original = JSON.stringify(graph)
    writeFileSync(file, original)
    const out = root + '-published-' + field
    try {
      await expect(exportProject(root, out)).rejects.toThrow(new RegExp(field + '.*2000'))
      expect(readFileSync(file, 'utf8')).toBe(original)
      expect(existsSync(out)).toBe(false)
    } finally {
      rmSync(out, { force: true, recursive: true })
    }
  },
)

it('separates auto steps and recipients, but counts an ending within the auto step', () => {
  const { graph, first, second, end } = story()
  first.description = line
  second.kind = 'auto'
  second.description = line
  second.privateNotes = first.privateNotes
  const saved = saveGraph(root, null, graph)
  end.description = line
  expect(() => saveGraph(root, saved, graph)).toThrow(/second.*结果.*2000/)
})

it('measures alternate rulings separately and follows a shared tail on rejection', () => {
  const { graph, first, second, end } = story()
  graph.variables = [{ key: 'coin', label: '钱', scope: 'shared', type: 'number', initial: 0 }]
  graph.nodes.push({
    kind: 'ruling',
    id: 'pay',
    title: '付钱',
    ruling: { kind: 'cost', amount: 1, rejectReason: '钱不够', target: { kind: 'local', ref: 'coin' } },
  })
  graph.edges[0]!.toNode = 'pay'
  graph.edges[1]!.toNode = 'end'
  graph.edges.push(
    { id: 'yes', fromNode: 'pay', fromPort: 'pass', toNode: 'first' },
    { id: 'no', fromNode: 'pay', fromPort: 'reject', toNode: 'second' },
  )
  first.description = line.slice(1)
  second.description = line
  end.description = line.slice(1)
  const saved = saveGraph(root, null, graph)
  end.description = line
  expect(() => saveGraph(root, saved, graph)).toThrow(/结果.*2000/)
})

const changes = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ entityId: 'entity:brass-key', kind: '灯色' + i }))

it('rejects a combined item overflow on save, direct compilation and draft export without replacing the draft', async () => {
  const { graph, first, second } = story()
  Object.assign(first, { items: changes(9) })
  Object.assign(second, { items: changes(7) })
  const saved = saveGraph(root, null, graph)
  const file = join(root, draftFolder, graph.key + '.json')
  const original = readFileSync(file, 'utf8')
  Object.assign(second, { items: changes(8) })
  const error = /entry\/tell.*items.*16/
  expect(() => saveGraph(root, saved, graph)).toThrow(error)
  expect(readFileSync(file, 'utf8')).toBe(original)
  expect(() => activityScript(graph)).toThrow(error)
  // Before the path check, the signed generator could emit both arrays. Reopen
  // that exact shape for repair while still refusing new compilations of it.
  const valid = activityScript(saved)
  const body = valid
    .slice(0, valid.lastIndexOf('// sha256 '))
    .replace(JSON.stringify(changes(7)), JSON.stringify(changes(8)))
  const legacy = body + '// sha256 ' + createHash('sha256').update(body).digest('hex') + '\n'
  expect(generatedActivity(legacy)).toEqual(graph)
  const raw = JSON.stringify(graph)
  writeFileSync(file, raw)
  const parent = mkdtempSync(join(tmpdir(), 'creator-flow-limit-export-'))
  try {
    await expect(exportProject(root, join(parent, 'out'))).rejects.toThrow(error)
    expect(readFileSync(file, 'utf8')).toBe(raw)
    expect(existsSync(join(parent, 'out'))).toBe(false)
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

it.each(['moves', 'reveals'] as const)('counts repeated %s across nodes but starts fresh on automatic steps', field => {
  const { graph, first, second } = story()
  const max = field === 'moves' ? 8 : 64
  const ids = [companion, ...Array.from({ length: 7 }, (_, i) => 'character:npc-' + i)]
  graph.npcIds = ids
  const entries = Array.from({ length: max }, (_, i) =>
    field === 'moves'
      ? { characterId: ids[i], locationId: 'location:library' }
      : { observerId: player, key: 'light-' + i },
  )
  Object.assign(first, { [field]: entries })
  Object.assign(second, { [field]: entries.slice(0, 1) })
  expect(() => activityScript(graph)).toThrow(new RegExp('entry/tell.*' + field + '.*' + max))
  second.kind = 'auto'
  expect(generatedActivity(activityScript(graph))).toEqual(graph)
})

it('counts distinct note recipients per ruling path, retaining shared tails and merging repeated recipients', () => {
  const { graph, first, second } = story()
  const ids = [companion, ...Array.from({ length: 7 }, (_, i) => 'character:npc-' + i)]
  graph.npcIds = ids
  graph.variables = [{ key: 'coin', label: '钱', scope: 'shared', type: 'number', initial: 0 }]
  const notes = (ids: string[]) => ids.map(characterId => ({ characterId, text: '已记录' }))
  first.privateNotes = notes(ids.slice(0, 7))
  second.privateNotes = notes(ids.slice(1))
  const tail = { ...first, id: 'tail', privateNotes: notes([player, ids[3]!]), items: changes(8) }
  graph.nodes.push(tail, {
    kind: 'ruling',
    id: 'pay',
    title: '付钱',
    ruling: { kind: 'cost', amount: 1, rejectReason: '钱不够', target: { kind: 'local', ref: 'coin' } },
  })
  Object.assign(first, { items: changes(8) })
  Object.assign(second, { items: changes(8) })
  graph.edges[0]!.toNode = 'pay'
  graph.edges[1]!.toNode = graph.edges[2]!.toNode = 'tail'
  graph.edges.push(
    { id: 'yes', fromNode: 'pay', fromPort: 'pass', toNode: 'first' },
    { id: 'no', fromNode: 'pay', fromPort: 'reject', toNode: 'second' },
    { id: 'done', fromNode: 'tail', fromPort: 'next', toNode: 'end' },
  )
  expect(generatedActivity(activityScript(graph))).toEqual(graph)
  second.privateNotes = notes(ids)
  expect(() => activityScript(graph)).toThrow(/entry\/tell.*privateNotes.*8/)
  second.kind = 'auto'
  expect(() => activityScript(graph)).toThrow(/second\/next.*privateNotes.*8/)
  second.privateNotes = notes(ids.slice(1))
  Object.assign(second, { items: changes(9) })
  expect(() => activityScript(graph)).toThrow(/second\/next.*items.*16/)
  Object.assign(second, { kind: 'effect', items: changes(8) })
  graph.nodes.push({
    kind: 'stage',
    id: 'pause',
    title: '再选',
    description: '',
    ports: [{ id: 'go', label: '继续', condition: { kind: 'always' } }],
  })
  graph.edges[2]!.toNode = 'pause'
  graph.edges.push({ id: 'resume', fromNode: 'pause', fromPort: 'go', toNode: 'tail' })
  second.privateNotes = notes(ids)
  expect(generatedActivity(activityScript(graph))).toEqual(graph)
})
