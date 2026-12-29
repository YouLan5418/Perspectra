import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { interactionsDraft, saveInteractionsDraft } from '../../apps/host/src/editor/interaction-script.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { op } from '../../apps/host/src/editor/trial-controls.ts'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import { statusData } from '../../apps/host/src/gameplay/status-state.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { preflightSave } from '../../apps/host/src/save-preflight.ts'
import { readStoryNodes, restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'

const key = 'signal'
async function publish(root: string) {
  const source = join(root, 'draft')
  await createWorld(source, { title: '海岸信号站', player: '值班员', companion: '船长', location: '灯塔' })
  saveRule(source, { kind: 'variable', base: null, row: { key, label: '灯色', type: 'string', initial: 'off' } })
  const interactions = ['red', 'blue', 'green'].map(value => ({
    id: 'light:' + value,
    label: '亮灯 ' + value,
    targetKind: 'self',
    allowNpc: false,
    responders: 'none',
    when: { kind: 'always' },
    effects: [{ kind: 'set-world-var', ref: key, value }],
  }))
  await saveInteractionsDraft(source, {
    base: interactionsDraft(source).base,
    draft: { version: 1, travelLocks: [], interactions },
  })
  return (await exportProject(source, join(root, 'pack'))).directory
}

function history(host: WorldHostRuntime, ...colors: string[]) {
  const store = new WorldStore(join(host.dataDirectory, 'world.sqlite'))
  try {
    const rows = store.readEvents(host.address)
    expect(store.verifyBranchIntegrity(host.address).headSeq).toBe(rows.length)
    const writes = rows.filter(e => e.eventType === 'status.updated').flatMap(e => statusData(e).changes)
    expect(writes.filter(c => c.key === key).map(c => c.value)).toEqual(['off', ...colors])
    expect(host.creatorInspection().statusTruth?.public[key]).toBe(colors.at(-1) ?? 'off')
    return rows
  } finally {
    store.close()
  }
}

async function light(host: WorldHostRuntime, color: string, request: string) {
  const view = projectPlayerView(await host.state())
  const option = view.actions.find(a => op(a) === 'light:' + color)
  expect(option).toBeDefined()
  await host.perform(option!.action, undefined, request)
}

it('isolates two fresh saves of one export across equal request IDs, rollback, fork and restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'creator-isolation-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const packPath = await publish(root)
  const stub = await startFakeProvider('openai', () => ({ tool: { decision: 'abstain' } }))
  onTestFinished(stub.close)
  const open = async (name: string, kind: 'new' | 'resume') => {
    const dataDirectory = join(root, name)
    expect((await preflightSave(packPath, dataDirectory)).kind).toBe(kind)
    const host = await WorldHostRuntime.create({
      packPath,
      dataDirectory,
      storyNodes: true,
      models: fakeModels(stub.endpoint),
      serialScheduling: true,
    })
    onTestFinished(() => host.close())
    return host
  }
  // Neither database comes from a copy. The address alone cannot distinguish their histories.
  const a = await open('a', 'new')
  const b = await open('b', 'new')
  expect(a.address).toEqual(b.address)
  const origin = (host: WorldHostRuntime) => readStoryNodes(host.dataDirectory)[0]!
  const left = origin(a)
  const right = origin(b)
  expect(left.packHash).toBe(right.packHash)
  expect(left.id).not.toBe(right.id)
  const untouched = history(b)
  await light(a, 'red', 'first')
  expect(history(b)).toEqual(untouched)
  await light(b, 'blue', 'first')
  const red = history(a, 'red')
  const blue = history(b, 'blue')
  expect(red).toHaveLength(blue.length)
  const node = await a.saveNode('红灯')
  expect(node.parentNodeId).toBe(left.id)
  const fork = join(root, 'fork')
  expect(() => restoreStoryNode(b.dataDirectory, node.id, fork, node.packHash)).toThrow(/节点不存在/)
  await light(a, 'green', 'second')
  const green = history(a, 'red', 'green')
  const tail = (await a.state()).tailRound!
  const next = (await a.regenerate(tail.id!, 'again')).tailRound!
  expect(next.candidateIds).toHaveLength(2)
  const foreign = (await b.state()).tailRound!
  await expect(a.selectCandidate(next.id!, foreign.candidateIds![0]!, 'foreign')).rejects.toThrow(/末端/)
  await a.selectCandidate(next.id!, tail.candidateIds![0]!, 'back')
  expect(history(a, 'red', 'green')).toEqual(green)
  expect(history(b, 'blue')).toEqual(blue)
  await a.close()
  await b.close()

  restoreStoryNode(join(root, 'a'), node.id, fork, node.packHash)
  const branch = await open('fork', 'resume')
  expect(history(branch, 'red')).toEqual(red)
  await light(branch, 'blue', 'second')
  expect(history(branch, 'red', 'blue').slice(0, red.length)).toEqual(red)
  await branch.close()
  const restartedB = await open('b', 'resume')
  const restartedA = await open('a', 'resume')
  await light(restartedB, 'blue', 'first')
  await light(restartedA, 'green', 'second')
  expect(history(restartedB, 'blue')).toEqual(blue)
  expect(history(restartedA, 'red', 'green')).toEqual(green)
  expect(stub.calls).toHaveLength(0)
}, 60000)
