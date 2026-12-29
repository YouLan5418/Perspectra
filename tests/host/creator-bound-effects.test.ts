import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  parseGraph,
  activityScript,
  generatedActivity,
  type EditorGraphV2,
} from '../../apps/host/src/editor/activity-graph.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { draftFolder, saveGraph } from '../../apps/host/src/editor/project.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { playerControls } from '../../apps/host/src/editor/trial-controls.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'

const player = 'character:player'
const outcomes = {
  items: [{ entityId: 'entity:opener', to: { holderId: player } }],
  moves: [{ characterId: player, locationId: 'location:library' }],
  reveals: [{ observerId: player, key: 'open' }],
  privateNotes: [{ characterId: player, text: '只交给自己的字条' }],
}
const effect = { kind: 'local', ref: 'stamp', value: true } as const
const title = '登记'
const common = {
  key: 'counter',
  title,
  variables: [{ key: 'stamp', label: title, scope: 'private', type: 'boolean', initial: false }],
}
const port = {
  id: 'record',
  label: title,
  condition: { kind: 'always' },
  operation: { id: 'status:take', version: 1, mode: 'bind' },
} as const
const mark = { kind: 'effect', id: 'mark', title, description: '已登记', effects: [effect] }
const edge = (fromNode: string, toNode: string, fromPort = 'next') => ({
  id: fromNode + '-' + fromPort,
  fromNode,
  fromPort,
  toNode,
})
function graph(patch: object = {}, mode = 'bind') {
  return {
    ...common,
    graphVersion: 2,
    entryStageId: 'desk',
    nodes: [
      {
        kind: 'stage',
        id: 'desk',
        title,
        description: '',
        ports: [{ ...port, operation: { ...port.operation, mode } }],
      },
      { ...mark, ...patch },
    ],
    edges: [edge('desk', 'mark', 'record'), edge('mark', 'desk')],
  }
}
function rejects(draft: unknown, path: string) {
  expect(() => parseGraph(draft)).toThrow(path)
  expect(() => activityScript(draft as EditorGraphV2)).toThrow(path)
}

for (const [key, rows] of Object.entries(outcomes)) {
  const field = { [key]: rows }
  it('rejects misplaced ' + key + ' on V1 choices, V2 ports and assignments by exact field path', () => {
    const choice = { ...port, speech: '', result: '', next: 'stay' }
    rejects({ ...common, opening: '', choices: [{ ...choice, ...field }] }, 'choices[0].' + key)
    rejects(
      { ...common, opening: '', choices: [{ ...choice, effect: { ...effect, ...field } }] },
      'choices[0].effect.' + key,
    )
    const draft = graph()
    rejects(
      { ...draft, nodes: [{ ...draft.nodes[0], ports: [{ ...port, ...field }] }, mark] },
      'nodes[0].ports[0].' + key,
    )
    rejects(graph({ effects: [{ ...effect, ...field }] }), 'nodes[1].effects[0].' + key)
  })
  it('reports ' + key + ' on bound results before self loops, auto chains, branches and endings', () => {
    for (const mode of ['bind', 'allow', 'grant']) {
      const draft = graph(field, mode)
      rejects(draft, 'nodes[1].' + key)
      rejects(graph({ ...field, kind: 'auto' }, mode), 'nodes[1].' + key)
      const extra = [
        { ...mark, id: 'first', kind: 'auto' },
        { ...mark, id: 'second', kind: 'auto' },
        {
          kind: 'ruling',
          id: 'gate',
          title,
          ruling: { kind: 'cost', target: { kind: 'local', ref: 'count' }, amount: 1, rejectReason: '不足' },
        },
        { kind: 'end', id: 'done', title },
      ]
      for (const branch of ['pass', 'reject'])
        rejects(
          {
            ...draft,
            nodes: [...draft.nodes, ...extra],
            edges: [
              edge('desk', 'first', 'record'),
              edge('first', 'second'),
              edge('second', 'gate'),
              edge('gate', 'mark', branch),
              edge('gate', 'done', branch === 'pass' ? 'reject' : 'pass'),
              edge('mark', 'done'),
            ],
          },
          'nodes[1].' + key,
        )
    }
  })
  it('does not overwrite the old draft or publish a forged ' + key + ' continuation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'creator-bound-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const source = join(root, 'source'),
      target = join(root, 'target')
    cpSync(resolve('examples/public-world'), source, { recursive: true })
    await editorCommand(source, {
      operation: 'rule-save',
      kind: 'variable',
      base: null,
      row: { key: 'open', label: '开放', type: 'boolean', initial: true },
    })
    const base = saveGraph(source, null, graph())
    const file = join(source, draftFolder, base.key + '.json')
    const before = readFileSync(file, 'utf8')
    const draft = graph(field)
    const path = 'nodes[1].' + key
    await expect(editorCommand(source, { operation: 'save', graph: draft, base })).rejects.toThrow(path)
    expect(readFileSync(file, 'utf8')).toBe(before)
    const forged = JSON.stringify(draft)
    writeFileSync(file, forged)
    await expect(exportProject(source, target)).rejects.toThrow(path)
    expect(existsSync(target)).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe(forged)
  })
}

it('keeps all four outcomes executable on the next independent choice after one bound settlement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'creator-independent-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  cpSync(resolve('examples/public-world'), source, { recursive: true })
  await editorCommand(source, {
    operation: 'rule-save',
    kind: 'variable',
    base: null,
    row: { key: 'open', label: '开放', type: 'boolean', initial: true, alwaysKnown: false },
  })
  const companion = 'character:companion'
  const note = '只向同行者交代这道密令'
  const draft = graph()
  const stage = {
    kind: 'stage',
    id: 'later',
    title,
    description: '',
    ports: [{ id: 'confirm', label: '确认', condition: { kind: 'always' } }],
  }
  const independent = {
    ...mark,
    id: 'independent',
    items: [{ entityId: 'entity:opener', to: { holderId: companion } }],
    moves: [{ characterId: companion, locationId: 'location:library' }],
    reveals: [{ observerId: companion, key: 'open' }],
    privateNotes: [{ characterId: companion, text: note }],
  }
  const parsed = saveGraph(source, null, {
    ...draft,
    npcIds: [companion],
    nodes: [...draft.nodes, stage, independent, { kind: 'end', id: 'done', title }],
    edges: [
      edge('desk', 'mark', 'record'),
      edge('mark', 'later'),
      edge('later', 'independent', 'confirm'),
      edge('independent', 'done'),
    ],
  })
  expect(generatedActivity(activityScript(parsed))).toEqual(parsed)
  const { directory } = await exportProject(source, join(root, 'export'))
  const sim = await LensSimulation.open(directory)
  try {
    const { step, itemAction } = playerControls(sim, player)
    const activityKey = 'counter'
    await step({
      kind: 'activity',
      request: { operation: 'start', parameters: {}, activityKey, activityId: null, revision: 0 },
    })
    const from = sim.events().length
    await itemAction('entity:opener', 'status:take', '未提供绑定的拿起操作')
    const first = sim.events().slice(from)
    const take = first.filter(e => e.eventType === 'entity.transferred')
    expect(take).toHaveLength(1)
    expect(take[0]!.data).toMatchObject({ entityId: 'entity:opener', toHolderId: player })
    const updates = first.filter(e => e.eventType === 'activity.updated')
    expect(updates).toHaveLength(1)
    expect(updates[0]!.transactionId).toBe(take[0]!.transactionId)
    expect(updates[0]!.data).toMatchObject({
      operation: 'record',
      state: { game: { phase: 'later', private: { [player]: { variables: { stamp: true } } } } },
    })
    expect(first.some(e => e.eventType === 'character.moved')).toBe(false)
    expect(JSON.stringify(first)).not.toContain(note)
    const current = (await sim.state()).activities!.find(a => a.activityKey === activityKey)!
    const next = sim.events().length
    await step({
      kind: 'activity',
      request: {
        operation: 'confirm',
        parameters: {},
        activityKey,
        activityId: String(current.id),
        revision: Number(current.revision),
      },
    })
    const second = sim.events().slice(next)
    const changes = second.filter(e =>
      ['entity.transferred', 'character.moved', 'status.updated', 'activity.updated'].includes(e.eventType),
    )
    expect(changes).toHaveLength(4)
    expect(new Set(changes.map(e => e.transactionId)).size).toBe(1)
    expect(changes[0]!.transactionId).not.toBe(take[0]!.transactionId)
    expect(changes.find(e => e.eventType === 'entity.transferred')?.data).toMatchObject({
      entityId: 'entity:opener',
      toHolderId: companion,
    })
    expect(changes.find(e => e.eventType === 'character.moved')?.data).toMatchObject({
      characterId: companion,
      toLocationId: 'location:library',
    })
    expect(changes.find(e => e.eventType === 'status.updated')?.data).toMatchObject({
      reveals: [{ key: 'open', holderId: null, observerId: companion, value: true }],
    })
    expect(changes.find(e => e.eventType === 'activity.updated')?.data).toMatchObject({
      operation: 'confirm',
      state: { game: { phase: 'ended' } },
    })
    const perceived = sim.perceived()
    expect(perceived[companion]!.filter(line => line.includes(note))).toHaveLength(1)
    expect(perceived[player]!.join('\n')).not.toContain(note)
  } finally {
    await sim.close()
  }
}, 60000)
it('does not silently discard participant audiences on a bound result or ending', () => {
  rejects(graph({ audience: 'participants' }), 'nodes[1].audience')
  const draft = graph()
  rejects(
    {
      ...draft,
      nodes: [...draft.nodes, { kind: 'end', id: 'done', title, description: '大家请看', audience: 'participants' }],
      edges: [edge('desk', 'mark', 'record'), edge('mark', 'done')],
    },
    'nodes[2].audience',
  )
})
