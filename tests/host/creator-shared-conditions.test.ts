import { expect, it } from 'vitest'
import { ActivityScript, GameplayScript } from '@perspectra/providers/activities'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { compileInteractionsScript, parseInteractionsDraft } from '../../apps/host/src/editor/interaction-compiler.ts'
import { requireVariableValue } from '../../packages/world-pack/src/editor-fields.ts'
import {
  activityScript,
  generatedActivity,
  parseGraph,
  readCondition,
} from '../../apps/host/src/editor/activity-graph.ts'

const shared = { kind: 'world', ref: 'festival-open', value: true }
const local = { kind: 'local', ref: 'served', value: true }
const party = { kind: 'party', ref: 'character:helper' }
const group = (leaf: unknown) => ({ kind: 'all', conditions: [shared, leaf] })

it('applies the same context and scalar checks to single and grouped conditions', () => {
  for (const context of ['activity', 'autoStart', 'interaction', 'travelLock'] as const) {
    expect(readCondition(shared, context)).toEqual(shared)
    expect(readCondition(group({ kind: 'held', ref: 'entity:ticket' }), context)).toMatchObject({ kind: 'all' })
    for (const value of [NaN, -0, 1.2, 'x'.repeat(2001)])
      expect(() => readCondition(group({ ...shared, value }), context)).toThrow('值')
    if (context === 'activity') expect(readCondition(group(local), context)).toEqual(group(local))
    else expect(() => readCondition(group(local), context)).toThrow('活动局部变量')
    if (context === 'activity' || context === 'autoStart') expect(readCondition(party, context)).toEqual(party)
    else expect(() => readCondition(group(party), context)).toThrow('日常交互无法读取')
  }
})

it('checks the actual variable definition and preserves the caller’s site in errors', () => {
  const def = { type: 'string' as const, options: ['准备', '开放'] }
  const path = 'festival / stage / effects/1 / phase'
  expect(() => requireVariableValue(def, '开放', path)).not.toThrow()
  for (const value of [1, '未定义', false]) expect(() => requireVariableValue(def, value, path)).toThrow(path)
  expect(() => requireVariableValue(undefined, '开放', path)).toThrow(path)
})

const base = {
  key: 'festival',
  title: '校庆摊位',
  variables: [{ key: 'served', label: '已接待', type: 'boolean', initial: false, scope: 'private' }],
}
const port = {
  id: 'serve',
  label: '招待客人',
  condition: shared,
  operation: { id: 'festival:serve', version: 1, mode: 'bind' },
}
function choices(effect: unknown, condition: unknown = shared) {
  return { ...base, opening: '', choices: [{ ...port, condition, speech: '', result: '完成', next: 'end', effect }] }
}
function flow(effect: unknown, condition: unknown = shared) {
  return {
    ...base,
    graphVersion: 2,
    entryStageId: 'counter',
    nodes: [
      { kind: 'stage', id: 'counter', title: '柜台', description: '', ports: [{ ...port, condition }] },
      { kind: 'effect', id: 'mark', title: '完成', description: '', effects: [effect] },
      { kind: 'end', id: 'done', title: '结束' },
    ],
    edges: [
      { id: 'served', fromNode: 'counter', fromPort: port.id, toNode: 'mark' },
      { id: 'finish', fromNode: 'mark', fromPort: 'next', toNode: 'done' },
    ],
  }
}
for (const build of [choices, flow]) {
  it('accepts only declared and typed local settlement assignments in ' + build.name, () => {
    const parsed = parseGraph(build(local))
    expect(generatedActivity(activityScript(parsed))).toEqual(parsed)
    expect(() => parseGraph(build({ ...local, ref: 'absent' }))).toThrow('absent')
    expect(() => parseGraph(build({ ...local, value: 'true' }))).toThrow('served')
    expect(() => parseGraph(build(shared))).toThrow('操作绑定')
  })
  it('identifies unsupported mixed effects before generating ' + build.name, () => {
    for (const key of ['items', 'move', 'notify', 'personalRecords']) {
      expect(() => parseGraph(build({ ...local, [key]: [] }))).toThrow(key)
      expect(() => parseGraph(build({ kind: key, ref: 'served', value: true }))).toThrow(key)
    }
  })
}

// Keep the signed v1/v2 script text intact. Exercise the generated hooks through both official providers.
it('agrees on the same compound condition in activity policies, auto start, ordinary actions and travel locks', () => {
  const actorId = brandId('character:player', 'CharacterId')
  const ticket = 'entity:ticket'
  const condition = group({ kind: 'held', ref: ticket })
  const graphs = [choices(local, condition), { ...flow(local, condition), autoStart: { condition } }]
  const activities = graphs.map(
    graph =>
      new ActivityScript({
        key: graph.key,
        entry: 'scripts/activities/festival.js',
        source: activityScript(parseGraph(graph)),
      }),
  )
  expect(activities.map(activity => activity.hasAutoStart)).toEqual([false, true])
  const draft = parseInteractionsDraft({
    version: 1,
    variables: [{ key: shared.ref, label: '校庆开幕', type: 'boolean', initial: false }],
    interactions: [
      {
        id: port.operation.id,
        label: port.label,
        targetKind: 'self',
        allowNpc: false,
        responders: 'none',
        when: condition,
        effects: [],
      },
    ],
    travelLocks: [{ id: 'gate', toLocationId: 'hall', condition, rejectMessage: '尚未入场' }],
  })
  const gameplay = new GameplayScript(compileInteractionsScript(draft))
  try {
    const rules = gameplay.definition.restrictions!
    expect(rules).toHaveLength(2)
    for (const open of [undefined, false, true])
      for (const held of [false, true]) {
        const state: WorldJsonObject = open === undefined ? {} : { [shared.ref]: open }
        const pass = open === true && held
        const scene = { characterIds: [actorId], heldEntityIds: held ? [ticket] : [] }
        const world = {
          characterIds: [actorId],
          items: { current: held ? [{ entityId: ticket, holderId: actorId }] : [] },
        }
        for (const activity of activities) {
          expect(activity.policy({ game: { phase: 'counter' }, knownPublic: state, scene }, actorId)).toMatchObject({
            operations: pass ? [port.id] : [],
          })
          if (activity.hasAutoStart)
            expect(activity.autoStart({ public: state, characters: {} }, world, null)).toMatchObject({
              when: [
                ['自动开始条件', pass],
                ['尚未开始过', true],
              ],
            })
        }
        for (const rule of rules) {
          const rejection = rule.check({
            actorId,
            operationId: rule.operations[0]!,
            parameters: { locationId: 'hall' },
            state,
            world,
          })
          expect(rejection === undefined).toBe(pass)
        }
      }
  } finally {
    gameplay.close()
  }
})
