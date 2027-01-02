import { expect, it, vi } from 'vitest'
import { playerViewPatch, type PlayerView } from '@perspectra/frontend'
import { createStatusPlayback } from '../../packages/frontend/src/status-playback.ts'
import { projectStatus } from '../../apps/host/src/runtime/gameplay-projection.ts'
import type { StatusRuntime } from '../../apps/host/src/runtime/status-runtime.ts'

const view: PlayerView = {
  game: { title: '来信' },
  player: { name: '玩家' },
  scene: null,
  status: 'ready',
  actions: [],
  history: [],
}
const box = { kind: 'entity', id: 'shared' } as const
const room = { kind: 'location', id: 'shared' } as const
const seal = { target: box, key: 'state', label: '封口', value: '完好', current: true }
const weather = { target: room, key: 'state', value: '晴', current: true }

it('容器几何、父节点和可达性只更新物品，组件撤回会清空客户端字段', () => {
  const items: PlayerView['items'] = [
    {
      id: box.id,
      kind: 'box',
      name: '透明盒',
      where: 'here',
      parent: room,
      access: { open: false, transparent: true },
      reachable: true,
    },
    { id: 'letter', kind: 'letter', name: '信件', where: 'here', parent: box, reachable: false },
  ]
  const before = { ...view, items, components: [seal, weather] }
  expect(playerViewPatch(before, structuredClone(before))).toBeNull()
  const after = structuredClone(before)
  after.items[0]!.access = { open: true, transparent: true }
  after.items[1]!.reachable = true
  expect(playerViewPatch(before, after)).toEqual({ items: after.items })
  const changed = [{ ...seal, value: '拆开' }, weather]
  expect(playerViewPatch(before, { ...before, components: changed })).toEqual({ components: changed })
  expect(playerViewPatch(before, { ...view, items })).toEqual({ components: null })
  expect(playerViewPatch(view, { ...view, items })).toEqual({ items })
})

it('未读期间仅保留同作用域、同目标的旧值，旧状态行仍按持有者识别', () => {
  const playback = createStatusPlayback()
  const world = { holderId: null, key: 'state', label: '状态', value: '世界', current: true }
  const actor = { ...world, holderId: box.id, value: '角色' }
  const item = { ...actor, scope: 'entity', value: '物品' } as const
  const place = { ...world, target: room, value: '地点' }
  const original = { ...view, statusBar: [world, actor, item, place], components: [seal, weather] }
  playback.update(original, true)
  const latest = {
    ...view,
    statusBar: [
      { ...item, value: '新物品' },
      { ...place, value: '新地点' },
    ],
    components: [{ ...weather, value: '雨' }],
  }
  expect(playback.update(latest, false)).toEqual({ statusBar: [item, place], panels: [], components: [weather] })
  expect(playback.update({ ...latest, statusBar: [world, actor], components: [seal] }, false)).toEqual({
    statusBar: [],
    panels: [],
  })
  expect(playback.update(latest, true)?.components).toEqual(latest.components)
  expect(
    playback.update({ ...latest, statusBar: [{ ...place, target: { ...room, id: 'other' } }] }, false)?.statusBar,
  ).toEqual([])
  expect(playback.update({ ...view, statusBar: [world, actor] }, true)).toEqual({
    statusBar: [world, actor],
    panels: [],
  })
  expect(playback.update({ ...view, statusBar: [{ ...actor, scope: 'character' }] }, false)?.statusBar).toEqual([actor])
})

it('Host 仅传递观察者获授权的组件字段，旧运行时不增加键', () => {
  const status = {
    statuses: [],
    known: () => [],
    playerTruth: () => [],
    withOperations: () => [],
  } as unknown as StatusRuntime
  const names = new Map<string, string>()
  expect(projectStatus(status, [], [], 'player', names)).not.toHaveProperty('components')
  const knownComponents = vi.fn((_events: readonly unknown[], observerId: string) =>
    observerId === 'player' ? [{ ...seal, privateTruth: '隐藏', target: { ...box, source: '内部' } }, weather] : [],
  )
  const runtime = Object.assign(status, { knownComponents })
  expect(projectStatus(runtime, [], [], 'player', names).components).toEqual([seal, weather])
  expect(knownComponents).toHaveBeenCalledWith([], 'player')
  expect(projectStatus(runtime, [], [], 'other', names)).not.toHaveProperty('components')
})
