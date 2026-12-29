import { expect, it } from 'vitest'
import type { PackFlowReport, FlowStageDeclaration } from '../../../host/src/editor/pack-flow.ts'
import {
  flowContent,
  formatSchemaTerm,
  formatInitialSummary,
  formatNodeTitle,
  prose,
  layoutWorld,
  landmarkScale,
  interpolate,
  zoomAt,
  lodWeights,
} from './pack-flow-model.ts'
it('条件、初值与节点标题可用中文核对，不回退到内部路径或标识符', () => {
  expect(
    formatSchemaTerm({ path: ['public', 'phase'], tests: { minimum: 2, maximum: 4 } }, key =>
      key === 'phase' ? '阶段' : undefined,
    ),
  ).toBe('世界状态「阶段」 ≥ 2，≤ 4')
  expect(
    formatSchemaTerm({ path: ['locationId'], tests: { enum: ['location:gate', 'location:room'] } }, key =>
      key === 'location:gate' ? '门口' : '书房',
    ),
  ).toBe('当前地点 属于 门口 / 书房')
  expect(formatInitialSummary('phase', 2)).toBe('第 2 阶段')
  expect(formatInitialSummary('projects', { first: { milestones: { one: {}, two: {} } } })).toBe(
    '内置 1 个项目（共 2 项里程碑）',
  )
  expect(formatInitialSummary('done', false)).toBe('否')
  expect(formatInitialSummary('kind', 'internal-key')).toBe('自定义取值')
  expect(formatNodeTitle({ id: 'walk.resolve', kind: '活动', label: '散步', file: 'walk.js', reads: [] })).toBe(
    '散步 · 操作结算',
  )
  expect(prose('检查 knownStatus.bond 和 $' + '{spec.name}')).toBe('检查 关系阶段 和 该物品')
})
it('作者译名、分叉汇合、结局分组与活动编辑入口共享同一组阶段', () => {
  const stages: FlowStageDeclaration[] = [
    {
      id: 'open',
      title: '失踪',
      when: { route: 'north' },
      next: ['left', { to: 'right', label: '搜查', condition: '拿到门卡' }],
      milestones: [
        {
          title: '破门',
          activityKey: 'search',
          locationId: 'location:gate',
          characterIds: ['character:lin'],
          variables: ['route'],
        },
      ],
      schedules: [{ slot: '傍晚', places: { 'character:lin': 'location:gate' } }],
      activities: ['search'],
    },
    { id: 'left', title: '林场', next: ['join'], activities: ['talk'] },
    { id: 'right', title: '旅馆', next: ['join'] },
    { id: 'join', title: '指认', next: ['truth', '后日谈'] },
  ]
  const d = {
    flow: {
      stages,
      labels: { route: '调查方向', north: '向北', search: '查门锁', talk: '访谈', step: '询问证人' },
      endings: [
        { id: 'truth', title: '真相', group: '归宿', from: 'join' },
        { title: '迷途', group: '归宿', from: ['right'] },
        { title: '重逢', group: '后日谈' },
      ],
    },
    phases: stages.map((stage, i) => ({
      stage,
      n: i + 1,
      title: stage.title,
      slots: [],
      knowledge: [],
      variables: ['route'],
      wakes: [],
      reflections: [],
      total: 0,
    })),
    graph: [{ key: 'route', owner: 'public', writers: [], readers: [] }],
    states: [{ key: 'route', initial: 'north', label: '旧译名' }],
    characters: [{ characterId: 'character:lin', displayName: '阿林' }],
    locations: [{ locationId: 'location:gate', name: '大门' }],
    drafts: [{ data: { key: 'search', title: '草稿' } }],
    activities: [
      {
        key: 'talk',
        file: 'scripts/activities/talk.js',
        title: '对话',
        phaseLabels: {},
        phases: ['step'],
        definition: {},
        cues: [],
        beats: [],
        links: [],
        outreach: '',
        operations: [],
        locations: [],
      },
    ],
    world: {},
    entities: [],
    projects: [],
    events: [],
    knowledge: [],
    worldEvents: {},
    operations: [],
    pacing: { beats: [], definition: {} },
    wakes: [],
    reflections: [],
    communication: {},
    autonomy: {},
    memory: {},
    presets: { extraPresets: [] },
    presentation: {},
    scenes: [],
    activityHooks: [],
    audit: { references: [], notes: [] },
    rules: { choices: [], sections: {} },
  } as unknown as PackFlowReport
  const { districts, graph, roles } = flowContent(d)
  const managed = structuredClone(d)
  managed.states = [
    {
      key: 'pass',
      owner: 'character',
      label: '余票',
      initial: 1,
      file: 'creator-interactions.json',
      interactionTab: 'variables',
    },
  ]
  managed.nodes = [
    {
      kind: '操作',
      file: 'scripts/gameplay.cjs',
      id: 'pass:redeem',
      label: '检票',
      reads: ['pass'],
      interactionTab: 'interactions',
    },
    { kind: '限制', file: 'scripts/gameplay.cjs', id: 'block', reads: ['pass'], interactionTab: 'travelLocks' },
    { kind: '操作', file: 'scripts/gameplay.cjs', id: 'script:custom', reads: ['pass'] },
  ]
  managed.graph = [{ ...d.graph[0]!, key: 'pass', owner: 'character', writers: [0], readers: [1, 2] }]
  const link = flowContent(managed).graph[0]!
  expect(link).toMatchObject({ id: 'pass', target: 'interactions', field: 'variables' })
  expect(link.children?.map(c => [c.target, c.id, c.field])).toEqual([
    ['interactions', 'pass:redeem', 'interactions'],
    ['interactions', 'block', 'travelLocks'],
    ['rules', undefined, undefined],
  ])
  expect(graph[0]).toMatchObject({ title: '调查方向', lines: ['初值 · 向北', '0 处写入 → 0 处读取'] })
  expect(roles[0]?.children).toContainEqual(expect.objectContaining({ kind: '日程', lines: ['傍晚 · 大门'] }))
  expect(districts[1]?.core.lines.join()).toContain('搜查 · → 旅馆 · 拿到门卡')
  expect(districts[1]?.cards[0]?.children?.map(c => c.target)).toEqual(['map', 'character', 'activity', 'rules'])
  expect(districts.flatMap(r => r.cards.filter(c => c.layer === '活动'))).toMatchObject([
    { title: '查门锁', target: 'activity', id: 'search' },
    { title: '访谈', target: 'scripts', id: 'activity/talk', lines: ['询问证人'] },
  ])
  expect(districts[5]?.cards.map(c => c.title)).toEqual(['真相', '迷途'])
  const map = layoutWorld(districts)
  expect(map.edges.map(e => [e.from, e.to])).toEqual([
    ['opening', 'stage:open'],
    ['stage:open', 'stage:left'],
    ['stage:open', 'stage:right'],
    ['stage:left', 'stage:join'],
    ['stage:right', 'stage:join'],
    ['stage:right', 'ending:归宿'],
    ['stage:join', 'ending:归宿'],
    ['stage:join', 'ending:后日谈'],
  ])
  expect(map.regions[1]!.gate?.card.title).toBe('路线分叉判定？')
  expect(map.edges[2]!.label).toBe('拿到门卡')
  expect(map.regions[5]!.y).toBe(map.regions[6]!.y)
  expect(map.regions[5]!.links.map(l => l.label)).toEqual(['可达结局', '可达结局'])
  expect(map.edges.every(e => !e.transform.includes('NaN'))).toBe(true)
  const visible = districts
    .flatMap(r => [r.core, ...r.cards])
    .flatMap(c => [c.title, c.kind, ...c.lines])
    .join()
  expect(visible).not.toMatch(/route|north|left|right|search|指定状态|自定义取值/u)
})
it('两条对角分支交叉时箭头各自靠近目标，不在交点重叠', () => {
  const core = { kind: '阶段', title: '线索', lines: [] }
  const { edges, regions } = layoutWorld(
    [['1'], ['2', '3'], ['4'], ['4'], ['5'], []].map((next, i) => ({ key: String(i), next, core, cards: [] })),
  )
  expect(regions[2]!.x).toBeLessThan(regions[3]!.x)
  expect(regions[2]!.y).toBe(regions[3]!.y)
  expect(regions[1]!.y).toBeLessThan(regions[2]!.y)
  expect(regions[4]!.y).toBeGreaterThan(regions[2]!.y)
  expect(regions[4]!.x).toBe((regions[2]!.x + regions[3]!.x) / 2)
  expect(regions[4]!.x).toBe(regions[1]!.x)
  const arrows = edges.map(e => e.transform.split(' rotate')[0])
  expect(new Set(arrows).size).toBe(arrows.length)
})
it('无显式出口时结局组从末阶段并排展开，不串成顺序结局', () => {
  const core = { kind: '阶段', title: '旅途', lines: [] }
  const { regions, edges } = layoutWorld(
    ['opening', 'day', 'ending:归宿', 'ending:尾声'].map(key => ({ key, core, cards: [] })),
  )
  expect(regions[2]!.y).toBe(regions[3]!.y)
  expect(edges.slice(1).map(e => [e.from, e.to])).toEqual([
    ['day', 'ending:归宿'],
    ['day', 'ending:尾声'],
  ])
})
it('共享项目保留两个来源，不把独立入口挤在同一列', () => {
  const core = { kind: '阶段', title: '出发', lines: [] }
  const { regions } = layoutWorld([
    {
      core,
      cards: [
        { ...core, nodeId: 'a', lane: 'trigger', kind: '事件窗' },
        { ...core, nodeId: 'b', lane: 'activity' },
        { ...core, nodeId: 'c', lane: 'goal' },
      ],
      links: ['a', 'b'].map(from => ({ from, to: 'c', label: '推进', tier: 'wings', kind: 'story' })),
    },
  ])
  const r = regions[0]!
  const sources = r.items.filter(p => ['a', 'b'].includes(p.card.nodeId ?? ''))
  expect(sources[0]!.x).not.toBe(sources[1]!.x)
  expect(r.links.filter(l => l.toKey === '0:c')).toHaveLength(2)
  expect(r.links.filter(l => l.fromKey === '0:core')).toHaveLength(2)
})
it('阶段内按真实语义建立玩法链与支撑链，同列对齐且连线严格跟随图层层级', () => {
  const report = {
    phases: [
      {
        n: 1,
        from: 1,
        to: 8,
        boundary: { nextPhase: 2, label: '百年校庆' },
        title: '春日初入',
        slots: [],
        knowledge: ['document:club'],
        variables: ['phase', 'club-score'],
        wakes: [0],
        reflections: [],
        total: 120,
      },
    ],
    projects: [
      {
        id: 'proj:club',
        title: '乐社招新',
        phase: 1,
        leadId: 'character:lin',
        locationId: 'location:plaza',
        milestones: {},
      },
      {
        id: 'proj:council',
        title: '理事会摸底',
        phase: 1,
        leadId: 'character:yu',
        locationId: 'location:hall',
        milestones: {},
      },
    ],
    events: [{ id: 'event:club', title: '乐社开门', phase: 1 }],
    activities: [
      {
        key: 'council-work',
        file: 'scripts/activities/council-work.js',
        title: '校园协同',
        phaseLabels: {},
        phases: [],
        definition: {},
        cues: [],
        beats: [],
        links: [{ key: 'c', label: '清点', projectId: 'proj:council', milestoneKey: 'm' }],
        outreach: '',
        operations: [],
        locations: ['location:hall'],
      },
      {
        key: 'rehearsal',
        file: 'scripts/activities/rehearsal.js',
        title: '合排专题',
        phaseLabels: {},
        phases: [],
        definition: {},
        cues: [],
        beats: [],
        links: [{ key: 'r', label: '公开排练', projectId: 'proj:club', milestoneKey: 'm' }],
        outreach: '',
        operations: [],
        locations: ['location:plaza'],
      },
      {
        key: 'cues',
        file: 'scripts/activities/cues.js',
        title: '幕启',
        phaseLabels: {},
        phases: [],
        definition: {},
        cues: [
          {
            id: 'cue:council',
            label: '教学楼咖啡幕启',
            leadNpcId: 'character:yu',
            phases: [1],
            projects: [],
            activities: [],
            events: [],
            actors: ['character:yu'],
            locations: ['location:hall'],
            reads: ['phase'],
          },
          {
            id: 'cue:club',
            label: '广场试音幕启',
            leadNpcId: 'character:lin',
            phases: [1],
            projects: ['proj:club'],
            activities: ['rehearsal'],
            events: ['event:club'],
            actors: ['character:lin'],
            locations: ['location:plaza'],
            reads: ['phase'],
          },
        ],
        beats: [],
        links: [],
        outreach: '',
        operations: [],
        locations: [],
      },
    ],
    knowledge: [
      {
        documentId: 'document:club',
        title: '乐社简介',
        constant: true,
        size: 120,
        terms: [{ path: ['public', 'phase'], tests: { const: 1 } }],
      },
    ],
    states: [
      { key: 'phase', owner: 'public', label: '阶段', initial: 1 },
      { key: 'club-score', owner: 'public', label: '乐社备赛', initial: 0 },
    ],
    graph: [
      { key: 'phase', owner: 'public', writers: [], readers: [] },
      { key: 'club-score', owner: 'public', writers: [], readers: [] },
    ],
    nodes: [
      {
        kind: '活动',
        id: 'rehearsal.resolve',
        file: 'scripts/activities/rehearsal.js',
        reads: ['phase'],
        writes: ['club-score'],
      },
    ],
    characters: [
      { characterId: 'character:lin', displayName: '夏空' },
      { characterId: 'character:yu', displayName: '长离' },
    ],
    locations: [
      { locationId: 'location:plaza', name: '广场' },
      { locationId: 'location:hall', name: '教学楼' },
    ],
    wakes: [{ actor: 'character:lin', statusKey: 'phase', to: 1, index: 0 }],
    reflections: [],
    pacing: { beats: [], definition: {} },
    world: {},
    entities: [],
    drafts: [],
    worldEvents: {},
    operations: [],
    communication: {},
    autonomy: {},
    memory: {},
    presets: { extraPresets: [] },
    presentation: {},
    scenes: [],
    activityHooks: [],
    audit: { references: [], notes: [] },
    rules: { choices: [], sections: {} },
  } as unknown as PackFlowReport
  const { districts } = flowContent(report)
  const stage = districts[1]!
  expect(stage.links).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        from: 'cue:cue:club',
        to: 'activity:rehearsal',
        label: '引出',
        tier: 'wings',
        kind: 'story',
      }),
      expect.objectContaining({
        from: 'activity:rehearsal',
        to: 'project:proj:club',
        label: '推进里程碑',
        tier: 'wings',
        kind: 'story',
      }),
      expect.objectContaining({
        from: 'cue:cue:council',
        to: 'activity:council-work',
        label: '同场',
        tier: 'wings',
        kind: 'story',
      }),
      expect.objectContaining({
        from: 'activity:council-work',
        to: 'project:proj:council',
        label: '推进里程碑',
        tier: 'wings',
        kind: 'story',
      }),
      expect.objectContaining({ from: 'vars', to: 'knowledge', label: '按状态筛选', tier: 'context', kind: 'data' }),
      expect.objectContaining({ from: 'rhythm', to: 'wakes', label: '监听唤醒', tier: 'context', kind: 'data' }),
    ]),
  )
  const map = layoutWorld(districts)
  const region = map.regions[1]!
  const get = (id: string) => region.items.find(i => i.card.nodeId === id)!
  expect(region.gate?.card).toMatchObject({ kind: '出口判定', title: '时段 8 · 进入百年校庆？' })
  for (const chain of [
    ['event:event:club', 'cue:cue:club', 'activity:rehearsal', 'project:proj:club'],
    ['cue:cue:council', 'activity:council-work', 'project:proj:council'],
  ]) {
    const items = chain.map(get)
    expect(new Set(items.map(p => p.x)).size).toBe(1)
    for (const [i, p] of items.entries()) expect(p.y).toBeGreaterThan((items[i - 1] ?? region.items[0]!).y)
    expect(region.gate!.y).toBeGreaterThan(items.at(-1)!.y)
  }
  expect(get('cue:cue:club').x).not.toBe(get('cue:cue:council').x)
  expect(region.items.filter(p => p.tier === 'context').map(p => p.card.kind)).toEqual([
    '权威状态变更',
    '节奏与反思',
    '自主机会',
    '条件知识库',
    '模型预设',
    '通讯与记忆',
  ])
  const all = region.items
  for (const [i, p] of all.entries()) {
    const box = p.tier === 'context' ? region.support! : region.zone
    expect(Math.min(p.x - box.x, box.x + box.width - p.x) - p.width / 2).toBeGreaterThanOrEqual(20)
    expect(Math.min(p.y - box.y, box.y + box.height - p.y) - p.height / 2).toBeGreaterThanOrEqual(20)
    expect(
      all
        .slice(i + 1)
        .some(q => Math.abs(q.x - p.x) < (q.width + p.width) / 2 && Math.abs(q.y - p.y) < (q.height + p.height) / 2),
    ).toBe(false)
  }
  expect(region.links.map(l => l.label)).toEqual(
    expect.arrayContaining(['注入上下文', '读写状态', '组装上下文', '联络与记忆', '触发节拍']),
  )
  expect(get('presets').card.target).toBe('presets')
  expect(get('communication').card.target).toBe('communication')
  expect(get('knowledge').x).toBeGreaterThan(get('vars').x)
  expect(get('vars').x).toBeGreaterThan(region.zone.x + region.zone.width)
  for (const link of region.links) {
    const ends = [link.fromKey, link.toKey].map(key => region.items.find(p => p.nodeKey === key)!)
    expect(link.tier).toBe(ends.some(p => p.tier === 'context') ? 'context' : 'wings')
    expect([link.fromLayer, link.toLayer]).toEqual(ends.map(p => p.card.layer))
  }
  expect(lodWeights(0.58).overview).toBe(0)
  expect(lodWeights(0.88).context).toBe(0)
})
it('回边和自环保留出口，分叉长路径决定汇合层', () => {
  const core = { kind: '阶段', title: '线索', lines: [] }
  const { regions, edges } = layoutWorld(
    [['1', '2'], ['3'], ['4'], ['4'], ['1', '4']].map((next, i) => ({ key: String(i), next, core, cards: [] })),
  )
  expect(regions[4]!.y).toBeGreaterThan(regions[3]!.y)
  expect(edges).toHaveLength(7)
  expect(edges.every(e => !e.path.includes('NaN'))).toBe(true)
})
it('10 到 15 个阶段单列向下，站牌、各尺寸卡片互不重叠，边界留白', () => {
  const core = { kind: '阶段', title: '春日', lines: [] }
  for (let count = 10; count <= 15; count++) {
    const map = layoutWorld(
      Array.from({ length: count }, (_, i) => ({ core, cards: Array.from({ length: i + 1 }, () => core) })),
    )
    expect(map.explicit).toBe(false)
    expect(map.edges.map(e => [e.from, e.to])).toEqual(map.regions.slice(1).map((r, i) => [map.regions[i]!.key, r.key]))
    const points = map.regions.flatMap(r => r.items)
    for (const [i, p] of points.entries()) {
      expect(Math.min(p.x, map.width - p.x) - p.width / 2).toBeGreaterThan(20)
      expect(Math.min(p.y, map.height - p.y) - p.height / 2).toBeGreaterThan(20)
      expect(
        points
          .slice(i + 1)
          .some(q => Math.abs(q.x - p.x) < (q.width + p.width) / 2 && Math.abs(q.y - p.y) < (q.height + p.height) / 2),
      ).toBe(false)
    }
    for (const height of [480, 720, 1080]) {
      const z = height / map.height
      const h = 52 * landmarkScale(z, map.minLayerGap, map.maxScale)
      for (const [i, r] of map.regions.entries()) {
        expect(r.x).toBe(map.width / 2)
        if (i) expect(r.y - map.regions[i - 1]!.y).toBeGreaterThan(h)
        expect(Math.min(r.y, map.height - r.y)).toBeGreaterThan(h / 2)
      }
    }
  }
})
it('整个插值过程保持光标锚点，四层权重单调且连续', () => {
  const start = { x: 40, y: -10, z: 0.06 },
    anchor = { x: 270, y: 250 },
    end = zoomAt(start, anchor, 1.6)
  let before = lodWeights(start.z)
  const levels = new Set<number>()
  for (let i = 0; i <= 500; i++) {
    const camera = interpolate(start, end, i / 500)
    for (const axis of ['x', 'y'] as const)
      expect((anchor[axis] - camera[axis]) / camera.z).toBeCloseTo((anchor[axis] - start[axis]) / start.z, 8)
    const next = lodWeights(camera.z)
    levels.add(next.level)
    expect(Math.max(next.core, next.overview)).toBeGreaterThan(0.3)
    expect(next.overview).toBeLessThanOrEqual(before.overview)
    for (const k of ['core', 'wings', 'context', 'detail'] as const) {
      expect(next[k] - before[k]).toBeGreaterThanOrEqual(0)
      expect(next[k] - before[k]).toBeLessThan(0.03)
    }
    before = next
  }
  expect([...levels]).toEqual([1, 2, 3, 4])
  expect(before.detail).toBe(1)
})
