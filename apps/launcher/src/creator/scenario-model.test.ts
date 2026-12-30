import { expect, it } from 'vitest'
import {
  patchAssertion,
  patchStep,
  scenarioFromTrial,
  changedScenarioFiles,
  changedRevisions,
} from './scenario-model.ts'
it('只让对应文件内容的标准用例校验结果留在列表，旧版和未运行项分别处理', () => {
  const live = [{ id: 'case', base: 'updated' }]
  const original = { id: 'case', status: 'passed' as const, report: { identity: { scenarioFileDigest: 'checked' } } }
  expect(changedScenarioFiles(live, [original])).toBe(true)
  expect(changedScenarioFiles([], [original])).toBe(true)
  expect(changedScenarioFiles(live, [], 'all')).toBe(true)
  expect(changedScenarioFiles(live, [], 'selected')).toBe(false)
  const extra = [
    { id: 'case', base: 'checked' },
    { id: 'new', base: 'from-cli' },
  ]
  expect(changedScenarioFiles(extra, [original], 'all')).toBe(true)
  expect(changedScenarioFiles(extra, [original], 'selected')).toBe(false)
  expect(changedScenarioFiles([{ id: 'case', base: 'checked' }], [original])).toBe(false)
  expect(changedScenarioFiles(live, [{ id: 'old-format', status: 'passed' }])).toBe(false)
  expect(changedScenarioFiles(live, [{ id: 'case', status: 'passed' }])).toBe(true)
  expect(
    changedScenarioFiles(live, [
      { id: 'case', status: 'not-run' },
      { id: 'case', status: 'cancelled' },
    ]),
  ).toBe(false)
})
it('tracks external edits, format changes and new files only inside the checked scope', () => {
  const legacy = { id: 'a', base: 'old' }
  const added = { id: 'b', base: 'checked' }
  const before = { cases: [legacy], versioned: [added], incompatible: [] }
  const revised = { ...before, cases: [{ ...legacy, base: 'new' }] }
  const extra = { ...before, incompatible: [{ id: 'c', base: 'unknown' }] }
  const a = { ...legacy, mode: 'legacy' as const }
  const b = { ...added, mode: 'versioned' as const }
  expect(changedRevisions(before, [b, a])).toBe(false)
  expect(changedRevisions(revised, [b, a])).toBe(true)
  expect(changedRevisions(revised, [a], true)).toBe(true)
  expect(changedRevisions(revised, [b], true)).toBe(false)
  expect(changedRevisions(extra, [a, b])).toBe(true)
  expect(changedRevisions(extra, [a], true)).toBe(false)
  expect(changedRevisions({ ...before, cases: [], incompatible: [legacy] }, [a], true)).toBe(true)
})
const trial = { graph: { key: 'read-note', title: '拆信' }, scenes: { 'character:player': 'scene:start' } }
it('copies the actual opening, pickups and operations only through a committed refusal', () => {
  const world = { light: false, count: 0 }
  const scenario = scenarioFromTrial(
    {
      ...trial,
      steps: [
        { operation: 'ask' },
        { operation: 'read', rejectReason: '不允许', rejectionCode: 'LOCKED' },
        { operation: 'never' },
      ],
    },
    world,
    ['entity:opener'],
  )
  world.count = 5
  expect(scenario.start).toEqual({ scenes: trial.scenes, status: { public: { light: false, count: 0 } } })
  expect(scenario.steps).toMatchObject([
    {
      interact: 'status:take',
      target: 'entity:opener',
      expect: { resolution: { operation: 'status:take', status: 'accepted' } },
    },
    { activity: 'read-note', operation: 'start', expect: { started: 'read-note' } },
    { operation: 'ask', expect: { resolution: { status: 'accepted' } } },
    { operation: 'read', expect: { resolution: { status: 'rejected', code: 'LOCKED' } } },
  ])
})
it('将绑定别名还原成稳定交互与目标，保留本地活动步骤', () => {
  const scenario = scenarioFromTrial(
    {
      ...trial,
      graph: {
        ...trial.graph,
        nodes: [
          {
            kind: 'stage',
            id: 'start',
            title: '开始',
            description: '',
            ports: [
              {
                id: 'pick',
                label: '拾取',
                condition: { kind: 'always' },
                operation: { id: 'status:take', version: 1, mode: 'bind' },
              },
            ],
          },
        ],
      },
      steps: [{ operation: 'pick', target: 'entity:opener' }, { operation: 'finish' }],
    },
    {},
    [],
  )
  expect(scenario.steps[1]).toEqual({
    id: 'operation-1',
    interact: 'status:take',
    target: 'entity:opener',
    expect: { resolution: { status: 'accepted', operation: 'status:take' } },
  })
  expect(scenario.steps[2]).toMatchObject({ activity: 'read-note', operation: 'finish' })
})
it('preserves a refusal before any committed resolution', () => {
  const result = scenarioFromTrial(
    { ...trial, steps: [{ operation: 'ask', error: '条件不足', rejectReason: '条件不足' }, { operation: 'never' }] },
    {},
    [],
  )
  expect(result.steps).toHaveLength(2)
  expect(result.steps[1]?.expect).toEqual({ error: '条件不足' })
})
it('patches only the edited field without normalizing advanced data', () => {
  const action = { actionType: 'interact' as const, parameters: { arguments: { value: 5 } } }
  const fault = { pluginId: 'p', operation: 'run', invalidResult: true }
  const source = {
    title: '原始',
    start: { skipAutoStart: ['read-note'] },
    steps: [{ action, expect: { fault, error: '故障' } }],
  }
  const changed = patchAssertion(patchStep(source, 0, { id: 'edited' }), 0, 'panelsExclude', ['秘密'])
  expect(changed.steps[0]).toEqual({ id: 'edited', action, expect: { fault, error: '故障', panelsExclude: ['秘密'] } })
  expect(patchAssertion(changed, 0, 'panelsExclude', undefined).steps[0]?.expect).toEqual({ fault, error: '故障' })
  expect(source.steps[0]).not.toHaveProperty('id')
  expect(changed.start).toEqual(source.start)
})
