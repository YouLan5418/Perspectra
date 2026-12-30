import { describe, expect, it } from 'vitest'
import type { WorldRecord } from '@perspectra/world-pack/editor-fields'
import {
  assertionTarget,
  authoringShortcuts,
  describeAssertion,
  copyBasicFields,
  linkedRecords,
  namedOptions,
  validationLabel,
  recordHistory,
  openingCast,
  setupActor,
  inOutlineOrder,
} from './workbench-model.ts'

it('orders only available readers and keeps unlisted candidates in provider order without touching the input', () => {
  const rows = [{ id: 'extra1' }, { id: 'b' }, { id: 'extra2' }, { id: 'a' }]
  expect(inOutlineOrder(rows, ['a', 'missing', 'b']).map(r => r.id)).toEqual(['a', 'b', 'extra1', 'extra2'])
  expect(inOutlineOrder(rows).map(r => r.id)).toEqual(['extra1', 'b', 'extra2', 'a'])
})

it('opens character setup links on the same NPC as the setup selector, while respecting explicit links', () => {
  const actors = [{ id: 'player' }, { id: 'guest' }, { id: 'guide' }]
  expect(setupActor(actors, 'player')).toBe('guest')
  expect(setupActor(actors, 'player', 'player')).toBe('player')
  expect(setupActor(actors, 'player', 'guide')).toBe('guide')
  expect(setupActor(actors.slice(0, 1), 'player')).toBe('player')
  expect(setupActor([], '')).toBe('')
})

it('keeps simple reference labels and identifies namesakes before narrowing a search', () => {
  const options = namedOptions([
    { id: 'a', name: '候车厅' },
    { id: 'b', name: '站台' },
    { id: 'c', name: '站台' },
  ])
  expect(options.map(o => o.label)).toEqual(['候车厅', '站台 · b', '站台 · c'])
  expect(options.filter(o => o.id === 'c')[0]?.label).toBe('站台 · c')
})

const place: WorldRecord = {
  kind: 'location',
  id: 'location:station',
  name: '站台',
  file: 'places.json',
  values: { name: '站台' },
}
const actor: WorldRecord = {
  kind: 'character',
  id: 'character:player',
  name: '小满',
  file: 'characters.json',
  values: {
    displayName: '小满',
    controllerClass: 'manual',
    initialLocationId: place.id,
    'portrayal.summary': '来接人',
    private: '不属于基本资料',
  },
}

describe('Studio object inspector', () => {
  it('copies only the editable basic values and leaves ownership and plugin data behind', () => {
    const copy = copyBasicFields(actor)
    expect(copy).toMatchObject({ displayName: '小满 副本', initialLocationId: place.id, 'portrayal.summary': '来接人' })
    expect(copy).not.toHaveProperty('controllerClass')
    expect(copy).not.toHaveProperty('private')
    expect(actor.values.displayName).toBe('小满')
    expect(() => copyBasicFields(place)).toThrow()
  })
  it('resolves single and multiple references from the draft without matching a different kind', () => {
    const records = [actor, place]
    expect(linkedRecords(records, 'character', actor.values)).toEqual([{ label: '初始地点', record: place }])
    expect(
      linkedRecords(records, 'scene', { participantIds: [actor.id, 'unknown', place.id], locationId: place.id }),
    ).toEqual([
      { label: '所在地点', record: place },
      { label: '参与角色', record: actor },
    ])
    expect(linkedRecords(records, 'character', { initialLocationId: '' })).toEqual([])
  })
})
it('only counts shared active scenes, keeping offstage placement distinct even at the same location', () => {
  const visitor = { ...actor, id: 'character:visitor', name: '访客' }
  const scene: WorldRecord = {
    kind: 'scene',
    id: 'scene:start',
    file: 'scenes.json',
    name: '开场',
    values: { locationId: place.id, participantIds: [actor.id, visitor.id], lifecycle: 'active' },
  }
  const cast = (row: WorldRecord) => openingCast([place, actor, visitor, row])
  expect(cast(scene).companions(actor.id)).toEqual([visitor])
  const inactive = cast({ ...scene, values: { ...scene.values, lifecycle: 'created' } })
  expect(inactive.companions(actor.id)).toEqual([])
  expect(inactive.waiting).toEqual([actor, visitor])
  const separate = cast({ ...scene, values: { ...scene.values, participantIds: [actor.id] } })
  expect(separate.companions(actor.id)).toEqual([])
  expect(separate.waiting).toEqual([visitor])
})
describe('Studio validation status', () => {
  const empty = { conflicts: 0, stale: false, single: false, running: false, report: undefined }
  const summary = { passed: 0, failed: 0, insufficient: 0, 'not-run': 0, cancelled: 0 }
  const complete = { ...empty, report: { built: true, summary } }
  it('never infers test success from the absence of opening conflicts or cases', () => {
    expect(validationLabel(empty)).toBe('尚未校验')
    expect(validationLabel(complete)).toBe('静态校验通过')
    expect(validationLabel({ ...complete, conflicts: 2 })).toBe('开局冲突 2')
    expect(validationLabel({ ...complete, report: { built: false, summary } })).toBe('构建失败')
    expect(validationLabel({ ...complete, stale: true })).toBe('校验已过期')
    expect(validationLabel({ ...complete, running: true })).toBe('校验中')
  })
  it('separates partial runs, failures and missing evidence', () => {
    const result = (patch: Partial<typeof summary>) => ({
      ...empty,
      report: { built: true, summary: { ...summary, ...patch } },
    })
    expect(validationLabel({ ...result({ passed: 1 }), single: true })).toBe('当前用例通过 1')
    expect(validationLabel(result({ passed: 2, failed: 1 }))).toBe('用例失败 1')
    for (const key of ['insufficient', 'not-run', 'cancelled'] as const)
      expect(validationLabel(result({ passed: 2, [key]: 1 }))).toBe('用例未验证完')
  })
  it('shows the text actually seen and distinguishes unavailable evidence from an absent phrase', () => {
    const expected = { characterId: 'a', phrase: '到了吗？' }
    const people = [{ id: 'a', name: '值班员' }]
    expect(describeAssertion({ kind: 'doesNotKnow', expected, actual: true, message: '' }, people)).toBe(
      '值班员的感知记录不应含有「到了吗？」 · 实际已出现',
    )
    expect(describeAssertion({ kind: 'contextContains', expected, missing: 'no-request', message: '' }, people)).toBe(
      '值班员的模型输入应含有「到了吗？」 · 证据不足，这一步没有该角色的模型请求',
    )
    expect(describeAssertion({ kind: 'knows', expected, actual: false, message: '' }, [])).toContain('实际未出现')
  })

  it('locates failures by character ID and exact phrase without parsing displayed messages', () => {
    const expected = { characterId: actor.id, phrase: '接到了吗？' }
    expect(assertionTarget({ kind: 'doesNotKnow', expected })).toEqual({ ...expected, kind: 'doesNotKnow' })
    expect(assertionTarget({ kind: 'resolution', expected: { status: 'accepted' } })).toBeUndefined()
  })
})

it('keeps record undo and redo separate per object and clears only the edited branch', () => {
  const inverse = { kind: actor.kind, id: actor.id, base: { displayName: '小青' }, values: { displayName: '小满' } }
  const reverse = { ...inverse, base: inverse.values, values: inverse.base }
  const history = recordHistory([], inverse)
  const undone = recordHistory(history, reverse, history[0])
  expect(undone).toEqual([{ direction: 'redo', edit: reverse }])
  const next = recordHistory(undone, { ...inverse, id: 'character:other' })
  expect(next).toHaveLength(2)
  expect(recordHistory(next, inverse).map(s => s.direction)).toEqual(['undo', 'undo'])
  expect(recordHistory(undone, inverse, undone[0])).toEqual(history)
  expect(recordHistory(history, undefined)).toEqual(history)
  expect(recordHistory(history, { ...inverse, values: {} })).toEqual(history)
  expect(recordHistory(Array(32).fill(history[0]), inverse)).toHaveLength(32)
})

it('用作者查找的概念定位现有入口，区分活动个人值、角色属性、行为树和习惯', () => {
  const lookup = (query: string) => authoringShortcuts(query).map(e => [e.kind, e.field])
  expect(lookup('  世界帧 ')).toEqual([['tests', 'frames']])
  expect(lookup('录制用例')).toContainEqual(['tests', 'frames'])
  expect(lookup('条件知识库')).toEqual([['knowledge', undefined]])
  expect(lookup('角色状态')[0]).toEqual(['interactions', 'personal'])
  expect(lookup('角色变量')[0]).toEqual(['interactions', 'personal'])
  expect(lookup('角色状态')).toContainEqual(['gameplay', undefined])
  expect(lookup('活动局部变量')).toEqual([['activity', undefined]])
  expect(lookup('角色习惯')).toEqual([['reflection', undefined]])
  expect(lookup('独立行为树')).toEqual([['actor-tree', undefined]])
  expect(lookup('角色自主行动')).toEqual([['autonomy', undefined]])
  expect(lookup('选择性唤醒')).toEqual([['rules', 'event']])
  expect(lookup('首次到访')).toEqual([['activity', 'autoStart']])
  for (const name of ['序幕', '序章', '开场', '片头', '开局旁白'])
    expect(lookup(name)).toContainEqual(['stage', 'autoplay'])
  expect(lookup('全局节奏')).toEqual([['rules', 'tempo']])
  expect(lookup('开场叙事')).toEqual([['stage', 'autoplay']])
  expect(lookup('物品外观')).toEqual([['item', 'kind']])
  expect(lookup('直接目标')).toEqual([['setup', 'goals']])
  expect(lookup('人物目标')).toEqual([['setup', 'goals']])
  expect(lookup(' ')).toEqual([])
  expect(lookup('我的新作品')).toEqual([])
})
