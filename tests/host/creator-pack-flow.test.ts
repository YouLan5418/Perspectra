import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { it, expect } from 'vitest'
import { scanPackFlow } from '../../apps/host/src/editor/pack-flow.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { startEditorServer } from '../../apps/host/src/editor/server.ts'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { validateInstalledPack } from '../../apps/host/src/pack-validation.ts'
import { writeFixture } from '../fixtures/world-source.ts'

function fixture(root: string) {
  function put(path: string, data: unknown) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data))
  }
  put('worldpack.source.json', { packId: 'pack:flow', characterFiles: ['cast.json'] })
  put('world.json', { title: '试演' })
  put('cast.json', { characters: [{ characterId: 'character:lin', displayName: '阿林', controllerClass: 'manual' }] })
  put('documents.json', {
    documents: [
      { documentId: 'document:first', contentRef: 'first.md' },
      { documentId: 'document:outside', contentRef: '../outside.md' },
    ],
  })
  put('first.md', '# 校园来信\n\n明天见。')
  put('knowledge.json', {
    maximumCharacters: 8,
    entries: [
      {
        documentId: 'document:first',
        constant: true,
        when: { properties: { public: { properties: { phase: { const: 1 } } } } },
      },
      { documentId: 'document:outside' },
    ],
  })
  put('autonomy.json', { characters: [{ characterId: 'character:lin', triggers: [{ statusKey: 'phase', to: 2 }] }] })
  put('cognition-reflection.json', { triggers: [{ kind: 'status', key: 'missing' }] })
  put(
    'scripts/gameplay.cjs',
    [
      "if ([typeof process, typeof require, typeof fetch].some(x=>x!=='undefined')) throw Error()",
      "const PHASE_BOUNDARY_SLOTS={1:{nextPhase:2,label:'次日'}}",
      "module.exports={definition:{states:[{key:'phase',owner:'public',label:'阶段'},{key:'slot',owner:'public',schema:{maximum:2}}],operations:[{id:'advance',resolve(pub){return {key:'phase',value: pub.phase+1}}}]},initializeState(){return {public:{phase:1,slot:1}}}}",
    ].join('\n'),
  )
  put(
    'scripts/activities/meet.js',
    "const CUES=[{id:'call',label:'招呼',speech:'你好',test:pub=>Number(pub.phase)===1}]; globalThis.activityScript={definition:{title:'会面'}}",
  )
  put(
    'scripts/pacing.js',
    "globalThis.pacingScript={beats:{rain:{when:pub=>pub.phase===2,apply:()=>({sceneNotice:'下雨了',characterId:'character:lin',kind:'notice',text:'该回家了'})}}}",
  )
  put('creator-activities/walk.json', { key: 'walk', title: '散步' })
  for (const file of ['model-preset.json', 'presets/first.json', 'role-presets.json']) put(file, { temperature: 0.7 })
}
it('独立最小包可从命令、命令行与游戏运行中的只读接口获得同一份报告', async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-flow-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'work')
  fixture(root)
  writeFileSync(join(dir, 'outside.md'), '不应读取')
  const snapshot = () =>
    readdirSync(root, { recursive: true, encoding: 'utf8', withFileTypes: true })
      .filter(f => f.isFile())
      .map(f => [f.name, readFileSync(join(f.parentPath, f.name), 'utf8')])
  const before = snapshot()
  const report = scanPackFlow(root)
  expect(report.playerId).toBe('character:lin')
  expect(report.phases.map(p => [p.n, p.from, p.to, p.wakes, p.total])).toEqual([
    [1, 1, 1, [], 12],
    [2, 2, 2, [0], 0],
  ])
  expect(report.states[0]?.initial).toBe(1)
  expect(report.knowledge[1]?.summary).toBeUndefined()
  expect(report.audit.references.join()).toContain('未找到状态 missing')
  expect(report.audit.notes.join()).toContain('超出预算')
  expect(report.phases[0]?.variables).toContain('phase')
  expect(report.activities[0]?.cues[0]).toMatchObject({ speech: '你好', phases: [1] })
  expect(report.pacing.beats[0]).toMatchObject({
    phases: [2],
    preview: { notices: [{ text: '下雨了' }], stimuli: [{ text: '该回家了' }] },
  })
  const row = report.graph.find(g => g.key === 'phase')!
  expect(row.writers.map(i => report.nodes[i]?.id)).toContain('advance')
  expect(row.readers.map(i => report.nodes[i]?.kind)).toEqual(expect.arrayContaining(['节拍', '唤醒', '知识']))
  expect(report.presets.hasPackPreset).toBe(true)
  expect(report.presets.extraPresets).toHaveLength(2)
  expect(report.drafts[0]?.data.title).toBe('散步')
  await expect(editorCommand(root, { operation: 'pack-flow' })).resolves.toEqual(report)
  await expect(runEditorCli(['pack-flow', root])).resolves.toEqual(report)
  const server = await startEditorServer(root, { editingAllowed: () => false })
  try {
    const url = new URL(server.url)
    const post = (operation: string) =>
      fetch(new URL('/api/editor', url), {
        method: 'POST',
        headers: { 'x-editor-token': url.hash.slice(7) },
        body: JSON.stringify({ operation }),
      })
    const response = await post('pack-flow')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(JSON.parse(JSON.stringify(report)))
    expect((await post('record-save')).status).toBe(400)
  } finally {
    await server.close()
  }
  expect(snapshot()).toEqual(before)
})
it('隔离读取遇到外部依赖和无限循环时保留其他内容并报告失败', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'flow-timeout-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  fixture(root)
  writeFileSync(join(root, 'scripts/status.js'), "require('node:fs')")
  writeFileSync(join(root, 'scripts/activity.js'), 'while(true){}')
  const result = scanPackFlow(root)
  expect(result.audit.notes.filter(n => n.includes('隔离读取失败'))).toHaveLength(2)
  expect(result.activities[0]?.title).toBe('会面')
})
it('多天分叉推理包按状态归类，导出保留流程而不改变编译哈希', async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-mystery-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'pack')
  writeFixture(root, 'porch-note')
  const put = (file: string, data: unknown) =>
    writeFileSync(join(root, file), typeof data === 'string' ? data : JSON.stringify(data))
  const read = (file: string) => readFileSync(join(root, file), 'utf8')
  const base = readProject(root).graphs[0]!
  saveGraph(root, null, { ...base, key: 'search', title: '现场勘察' })
  const manifest = JSON.parse(read('worldpack.source.json'))
  manifest.documentFiles = ['documents.json']
  manifest.markdownFiles = ['clue.md', 'case.md']
  manifest.assetFiles.push('knowledge.json', 'autonomy.json', 'cognition-reflection.json', 'scripts/pacing.js')
  put('worldpack.source.json', manifest)
  put(
    'scripts/status.js',
    read('scripts/status.js')
      .replace(
        'statuses: []',
        "statuses: [{key:'day',label:'天数',type:'number',owner:'public',alwaysKnown:true},{key:'route',label:'路线',type:'string',owner:'public',alwaysKnown:true}]",
      )
      .replace('public: {}', "public: {day:1,route:'east'}"),
  )
  const actor = 'character:companion'
  put('creator-rules.json', {
    variables: [{ key: 'found', label: '已发现', type: 'boolean', initial: false }],
    events: [],
    pacing: [],
  })
  put('autonomy.json', {
    characters: [
      {
        characterId: actor,
        triggers: [{ statusKey: 'day', to: 2 }],
        everyPlayerTurns: 2,
        opportunities: 1,
        interactions: [],
        locationIds: ['location:start'],
      },
    ],
  })
  put('cognition-reflection.json', {
    maxCallsPerCycle: 1,
    triggers: [{ kind: 'status', key: 'route', to: 'east', actors: [actor] }],
  })
  put(
    'scripts/pacing.js',
    "globalThis.pacingScript={definition:{cycleRounds:10,chance:0.5,cooldownRounds:{low:1,medium:2,high:3},recoveryRounds:2,activities:{},beats:{rain:{intensity:'low'}}},beats:{rain:{when:({truth})=>truth.public.day>=2 && truth.public.route!=='west',apply:()=>({sceneNotice:'雨声'})}}}",
  )
  const clue = '# 现场\n\n窗台有泥。',
    dossier = '# 卷宗\n\n钥匙丢失。'
  put('clue.md', clue)
  put('case.md', dossier)
  put('documents.json', {
    schemaVersion: 'worldpack-documents/v2',
    documents: ['clue', 'case'].map(id => ({
      documentId: 'document:' + id,
      contentRef: id + '.md',
      usage: 'world_context',
      audience: 'public',
    })),
  })
  const when = (properties: object) => ({ type: 'object', properties: { public: { type: 'object', properties } } })
  put('knowledge.json', {
    maximumCharacters: 1000,
    entries: [
      {
        documentId: 'document:clue',
        constant: true,
        keywords: [],
        priority: 10,
        when: when({ day: { type: 'integer', minimum: 2, maximum: 2 }, route: { enum: ['east'] } }),
      },
      { documentId: 'document:case', constant: true, keywords: [], priority: 10, when: when({ day: { const: 1 } }) },
    ],
  })
  const flow = {
    labels: { east: '东线', rain: '夜雨' },
    stages: [
      {
        id: 'first',
        title: '报案',
        when: { day: 1, route: 'west' },
        activities: ['search'],
        variables: ['found'],
        next: ['east', { to: 'west', label: '向西' }],
        schedules: [{ slot: '傍晚', places: { [actor]: 'location:start' } }],
        milestones: [{ title: '找到钥匙', activityKey: 'search', variables: ['route'], characterIds: [actor] }],
      },
      {
        id: 'east',
        title: '东巷',
        when: { day: [2, 3], route: 'east' },
        documents: ['document:case', 'document:clue'],
        next: ['truth'],
      },
      { id: 'west', title: '西街', when: { day: 2, route: 'west' }, activities: ['read-note'], next: ['终局'] },
    ],
    endings: [{ id: 'truth', title: '真相', group: '终局', from: ['east', 'west'] }],
  }
  // Loose files are not active mechanics. Select both for the branch expectations below.
  const inactive = scanPackFlow(root)
  expect(inactive.wakes).toEqual([])
  expect(inactive.pacing.beats).toEqual([])
  manifest.plugins['official-autonomy'] = {}
  manifest.plugins['official-pacing'] = {}
  put('worldpack.source.json', manifest)
  const hash = (await compileWorldPackSource(root, [])).packHash
  put('creator-flow.json', flow)
  const report = scanPackFlow(root)
  expect(report.flow).toEqual(flow)
  expect(report.audit.references).toEqual([])
  expect(report.phases.map(p => [p.stage?.id, p.knowledge, p.total, p.wakes, p.reflections])).toEqual([
    ['first', ['document:case'], dossier.length, [], []],
    ['east', ['document:clue', 'document:case'], clue.length + dossier.length, [0], [0]],
    ['west', [], 0, [0], []],
  ])
  expect(report.phases[0]?.variables).toEqual(['day', 'route', 'found'])
  expect(report.pacing.beats[0]?.phases).toEqual([2])
  expect(report.drafts.some(d => d.data.key === 'search')).toBe(true)
  expect((await compileWorldPackSource(root, [])).packHash).toBe(hash)
  await validateInstalledPack(root, [])
  const { directory } = await exportProject(root, join(dir, 'export'))
  expect(readFileSync(join(directory, 'creator-flow.json'), 'utf8')).toBe(read('creator-flow.json'))
  expect(readFileSync(join(directory, 'worldpack.source.json'), 'utf8')).not.toContain('creator-flow')
  expect(scanPackFlow(directory).activities.find(a => a.key === 'search')?.editable).toBe(true)
  expect(readProject(directory).graphs.some(g => g.key === 'search')).toBe(true)
})
it('仅提供译名和结局保留自动探测的阶段与节拍', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'flow-extra-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  fixture(root)
  const before = scanPackFlow(root)
  const flow = { labels: { rain: '夜雨' }, endings: [{ title: '放晴' }] }
  writeFileSync(join(root, 'creator-flow.json'), JSON.stringify(flow))
  expect(scanPackFlow(root)).toEqual({ ...before, flow })
})
it('畸形声明局部降级并逐项报告断链，幕启按任意状态过滤', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'flow-bad-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  fixture(root)
  const file = join(root, 'creator-flow.json')
  writeFileSync(file, '{')
  const broken = scanPackFlow(root)
  expect(broken.phases).toHaveLength(2)
  expect(broken.audit.notes.join()).toContain('无法读取或解析')
  writeFileSync(
    join(root, 'scripts/activities/meet.js'),
    "const CUES=[{id:'key',label:'钥匙',test:pub=>pub['route']==='east' && pub.day<3}];globalThis.activityScript={definition:{title:'会面'}}",
  )
  writeFileSync(
    file,
    JSON.stringify({
      labels: { bad: 42 },
      stages: [
        null,
        {
          id: 'a',
          title: '初见',
          when: { route: 'east', day: [1, 2], invalid: {} },
          variables: ['flag'],
          activities: ['miss'],
          documents: ['none'],
          next: ['missing', null],
          milestones: [{ title: '误会', activityKey: 'bad', characterIds: ['unknown'], locationId: 'nowhere' }, false],
          schedules: [{ slot: '早晨', places: { ghost: 'ruin' } }],
        },
        { id: 'a', title: '重复' },
        { id: 'b', title: '后日', when: { day: 3, route: 'east' }, schedules: 1 },
        { id: 'c', title: '西侧', when: { day: 1, route: 'west' } },
      ],
      endings: [{ title: '偏离', from: 'lost', variables: ['mist'], locationId: 'void', characterIds: ['absent'] }],
    }),
  )
  const report = scanPackFlow(root)
  expect(report.activities[0]?.cues[0]?.phases).toEqual([1])
  for (const note of ['labels.bad', '阶段 id 重复', 'when.invalid', 'next[1]', 'milestones[1]', 'schedules'])
    expect(report.audit.notes.join()).toContain(note)
  for (const ref of [
    '状态 route',
    '状态 flag',
    '活动 miss',
    '活动 bad',
    '文档 none',
    '角色 unknown',
    '地点 nowhere',
    '角色 ghost',
    '地点 ruin',
    '阶段或结局 missing',
    '阶段 lost',
    '状态 mist',
    '地点 void',
    '角色 absent',
  ])
    expect(report.audit.references.join()).toContain(ref)
})
for (const pack of ['status-market', 'rpg-turn-battle'])
  it('生成源包扫描 · ' + pack, async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), 'pack-flow-generated-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    writeFixture(root, pack)
    if (pack === 'rpg-turn-battle')
      writeFileSync(join(root, 'model-preset.json'), JSON.stringify({ prompt: '保留停顿。' }))
    const before = await compileWorldPackSource(root, [])
    const report = scanPackFlow(root)
    expect(report.states.length).toBeGreaterThan(0)
    expect(report.audit.notes.join()).not.toContain('隔离读取失败')
    if (pack === 'status-market') expect(report.knowledge.length).toBeGreaterThan(0)
    else {
      expect(report.presets.hasPackPreset).toBe(true)
      expect(report.presets.packPreset?.prompt).toBe('保留停顿。')
    }
    expect((await compileWorldPackSource(root, [])).packHash).toBe(before.packHash)
  })

it('扫描合成的阶段、项目里程碑、世界事件和带有中文阶段名的活动', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'pack-flow-project-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  fixture(root)
  writeFileSync(
    join(root, 'scripts/gameplay.cjs'),
    `
    const PHASE_BOUNDARY_SLOTS = {1: {nextPhase:2, label:'开幕'}}
    module.exports = {
      definition: {states: [{key:'phase',owner:'public'}, {key:'slot',owner:'public',schema:{maximum:2}}]},
      initializeState() {
        return {public: {
          phase:1, slot:1,
          projects:{concert:{title:'音乐会', milestones:{prepare:{label:'排练'}}, linkedEventId:'evt:open'}},
          'world-events':{'evt:open':{title:'开幕式',phase:2,linkedProjectId:'concert'}}
        }}
      }
    }`,
  )
  writeFileSync(
    join(root, 'scripts/activities/meet.js'),
    `
    const BEATS = [{id:'first'}]
    globalThis.activityScript = {
      definition:{title:'排练'},
      initialize(){return {phase:'ready',phaseLabel:'准备'}}
    }`,
  )
  const report = scanPackFlow(root)
  expect(report.audit.notes.join()).not.toContain('隔离读取失败')
  expect(report.states.length).toBeGreaterThan(0)
  expect(report.phases).toHaveLength(2)
  expect(report.projects[0]?.milestones.prepare?.label).toBe('排练')
  expect(report.events[0]?.linkedProjectId).toBe('concert')
  expect(report.activities[0]?.beats).toHaveLength(1)
  expect(report.activities[0]?.phaseLabels.ready).toBe('准备')
})
