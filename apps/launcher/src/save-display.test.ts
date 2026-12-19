import { createPinia, setActivePinia } from 'pinia'
import { expect, it } from 'vitest'
import { createFreshInstance, createMockInstance } from './mock.ts'
import { storyMap } from './save-display.ts'
import { useLauncherStore } from './stores/launcher.ts'

it('draws each save once, aligning the newest branch nearest its source and leaving unsaved branches empty', () => {
  const game = createMockInstance()
  const before = JSON.stringify(game)
  const map = storyMap(game)
  expect(map.rows.map(r => [r.line.name, r.start?.column, r.points.map(p => p.node.turn)])).toEqual([
    ['主故事线', undefined, [0, 80, 173, 284]],
    ['告诉她真相', 2, []],
    ['隐瞒真相', 1, [96]],
  ])
  expect(map.positions.size).toBe(game.nodes.length)
  expect(map.columns).toBe(4)
  expect(JSON.stringify(game)).toBe(before)
  expect(storyMap(createFreshInstance('quiet-town', '1', '新开局')).positions.size).toBe(0)
})
it('anchors a nested branch at the actual shared point even with duplicate titles, dates and turns', () => {
  setActivePinia(createPinia())
  const store = useLauncherStore()
  const game = store.currentInstance!
  const shared = store.currentHistory[1]!
  store.forkAt(shared.id, '新的选择')
  const other = { ...shared, id: 'other', parentNodeId: shared.id }
  game.nodes.push(other)
  store.currentStoryline!.currentNodeId = other.id
  store.forkAt(other.id, '同名保存点')
  store.forkAt(shared.id, '从更早开始')
  game.storylines.reverse()
  const map = storyMap(game)
  expect(map.rows.find(r => r.line.name === '同名保存点')?.start?.node.id).toBe('other')
  expect(map.rows.find(r => r.line.name === '从更早开始')?.start?.node.id).toBe(shared.id)
  expect(map.positions.size).toBe(6)
  expect(map.positions.get('other')?.column).toBe(2)
})

it('loads the exact point from another line, retains both futures and locks further loads while playing', async () => {
  setActivePinia(createPinia())
  const store = useLauncherStore()
  const game = store.currentInstance!
  const line = game.storylines[2]!
  const before = JSON.stringify(game.storylines)
  expect(await store.loadPoint(line.id, game.nodes[3]!.id)).toBe(false)
  expect(await store.loadPoint(line.id, line.currentNodeId)).toBe(true)
  expect(store.running).toBe(true)
  expect(store.currentStoryline?.parentStorylineId).toBe(line.id)
  expect(store.currentNode?.id).toBe(line.currentNodeId)
  expect(JSON.stringify(game.storylines.slice(0, 3))).toBe(before)
  expect(await store.loadPoint(line.id, line.currentNodeId)).toBe(false)
  expect(game.storylines).toHaveLength(4)
})
it('does not treat the latest manual save as the possibly newer live progress', async () => {
  setActivePinia(createPinia())
  const store = useLauncherStore()
  const line = store.currentStoryline!
  expect(await store.loadPoint(line.id, line.currentNodeId)).toBe(true)
  expect(store.currentStoryline?.parentStorylineId).toBe(line.id)
  expect(store.currentStoryline?.parentNodeId).toBe(line.currentNodeId)
  expect(store.currentStoryline?.id).not.toBe(line.id)
})
