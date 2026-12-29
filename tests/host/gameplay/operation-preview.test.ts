import { cpSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import { matchAction } from '../../../apps/host/src/simulation/simulation.ts'
import { runTests, saveTest } from '../../../apps/host/src/editor/tests.ts'
import { playablePath } from '../../../apps/launcher/src/creator/activity-flow-model.ts'
import { scenarioFromTrial } from '../../../apps/launcher/src/creator/scenario-model.ts'
import { readProject, saveGraph } from '../../../apps/host/src/editor/project.ts'
import { playActivity } from '../../../apps/host/src/editor/export.ts'

function sameTarget() {
  const source = fixture(),
    file = join(source, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  const entry = 'scripts/gameplay.cjs'
  manifest.assetFiles.push(entry)
  manifest.scripts = { gameplay: { entry } }
  writeFileSync(file, JSON.stringify(manifest))
  writeFileSync(
    join(source, entry),
    `module.exports = {
    id:'example-note',version:'1',dataVersion:1,requiredServices:[],
    configSchema:{type:'object',properties:{},additionalProperties:false},
    operations:[{
      id:'note:read',argumentSchema:{type:'object',properties:{face:{type:'string'},remark:{type:'string'}},required:['face'],additionalProperties:false},
      resultSchema:{type:'string'},
      offer:({actorId})=>[{label:'读正面',targetId:actorId,parameters:{face:'privateFront'}},{label:'读背面',targetId:actorId,parameters:{face:'privateBack'}}],
      resolve:({parameters})=>parameters.face==='privateBack'&&parameters.remark==='查阅' ? {status:'accepted',outcome:'checked',effects:[]} : {status:'rejected',rejection:{code:'OTHER',message:'请核对记录。'}}
    }]
 }`,
  )
  const graph = readProject(source).graphs.find(g => g.key === 'trial')!
  saveGraph(source, graph, {
    ...graph,
    choices: graph.choices.map(c =>
      c.id === 'acquire' ? { ...c, next: 'end', operation: { id: 'note:read', version: 1, mode: 'bind' } } : c,
    ),
  })
  return source
}

it('matches a single recipient using supplied fixed values only when they disambiguate an offer', () => {
  const options = ['a', 'b'].map(recipientId => ({
    definitionRef: { id: 'base:give', version: 1 },
    targetRef: { kind: 'entity', id: 'gift' },
    bindingId: 'give',
    arguments: { recipientId },
  }))
  const choose = (args: Record<string, string>) =>
    matchAction({ interact: 'base:give', target: 'gift', arguments: args }, [
      { actionType: 'interact', interactions: options },
    ])
  expect(() => choose({})).toThrow('多个目标')
  expect(choose({ recipientId: 'b' }).parameters.arguments).toEqual({ recipientId: 'b' })
  expect(() => choose({ recipientId: 'gone' })).toThrow()
})
it('round trips multiple offers on the same target without exposing fixed arguments or using the first', async () => {
  const source = sameTarget()
  const ready = await playActivity(source, 'trial')
  const targets = ready.checks[0]?.targets ?? []
  expect(targets).toHaveLength(2)
  expect(JSON.stringify(targets)).not.toContain('private')
  const selected = targets.find(t => t.name.includes('读背面'))!
  expect(selected?.variant).toBeTruthy()
  expect(selected.variant).not.toBe(targets.find(t => t.name.includes('读正面'))?.variant)
  const pick = { id: 'acquire', target: selected.id, variant: selected.variant, arguments: { remark: '查阅' } }
  const run = (step: unknown) => playActivity(source, 'trial', {}, undefined, undefined, { operations: [step] })
  await expect(run({ ...pick, variant: 'missing' })).rejects.toThrow('找不到交互')
  const trial = await run(pick)
  expect(trial.phase).toBe('ended')
  expect(playablePath(trial.steps)).toEqual([pick])
  const scenario = scenarioFromTrial(trial, {}, [])
  expect(scenario.steps[1]).toMatchObject({
    interact: 'note:read',
    target: selected.id,
    variant: selected.variant,
    arguments: { remark: '查阅' },
  })
  expect(JSON.stringify(scenario)).not.toContain('private')
  saveTest(source, { id: 'variant', base: null, scenario })
  expect((await runTests(source, ['variant'])).cases[0]?.status).toBe('passed')
}, 30000)

function fixture(multiple = false) {
  const root = mkdtempSync(join(tmpdir(), 'operation-preview-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  cpSync(resolve('examples/public-world'), source, { recursive: true })
  if (multiple) {
    const path = join(source, 'entities.json')
    const file = JSON.parse(readFileSync(path, 'utf8'))
    file.entities.push({ ...file.entities[0], entityId: 'entity:pen', name: '记录笔' })
    writeFileSync(path, JSON.stringify(file))
    // Register the extra target with the fixture's item rules, not only with the map.
    const script = join(source, 'scripts/status.js')
    writeFileSync(
      script,
      readFileSync(script, 'utf8').replace('take:["entity:opener"]', 'take:["entity:opener","entity:pen"]'),
    )
  }
  const condition = { kind: 'always' }
  const choice = {
    id: 'acquire',
    label: '登记拾取',
    condition,
    result: '已登记',
    speech: '',
    next: 'stay',
    operation: { id: 'status:take', version: 1, mode: 'bind' },
  }
  saveGraph(source, null, {
    key: 'trial',
    title: '证物',
    opening: '请选择物品。',
    choices: [
      choice,
      {
        id: 'finish',
        label: '结案',
        condition: { kind: 'held', ref: 'entity:opener' },
        result: '结束',
        speech: '',
        next: 'end',
      },
    ],
  })
  return source
}
it('uses the current bound candidate in the same trial as the legacy local control', async () => {
  const source = fixture()
  const replay = await playActivity(source, 'trial', {}, ['acquire', 'finish'])
  expect(replay.steps.map(s => s.operation)).toEqual(['acquire', 'finish'])
  expect(replay.steps[0]).toMatchObject({
    revision: 2,
    checks: [
      { id: 'acquire', available: false },
      { id: 'finish', available: true },
    ],
  })
  expect(replay.phase).toBe('ended')
  const initial = await playActivity(source, 'trial', {}, 'acquire')
  expect(initial.checks[0]).toMatchObject({ available: true, targets: [{ id: 'entity:opener', name: '开信刀' }] })
  expect(initial.currentChecks[0]?.available).toBe(false)
}, 30000)
it('requires an explicit target for ambiguous bound candidates instead of picking the first', async () => {
  const source = fixture(true)
  await expect(playActivity(source, 'trial', {}, 'acquire')).rejects.toThrow('多个目标')
  const replay = await playActivity(source, 'trial', {}, undefined, undefined, {
    operations: [{ id: 'acquire', target: 'entity:opener' }, 'finish'],
  })
  expect(replay.phase).toBe('ended')
  await expect(
    playActivity(source, 'trial', {}, undefined, undefined, {
      operations: [{ id: 'acquire', target: 'entity:unknown' }],
    }),
  ).rejects.toThrow('找不到交互')
  await expect(
    playActivity(source, 'trial', {}, undefined, undefined, {
      operations: [{ id: 'finish', target: 'entity:opener' }],
    }),
  ).rejects.toThrow('活动本地选项')
}, 30000)
