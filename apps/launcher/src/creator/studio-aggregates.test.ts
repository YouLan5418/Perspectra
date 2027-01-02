import { expect, it } from 'vitest'
import type { WorldRecord, WorldVariable } from '@perspectra/world-pack/editor-fields'
import type { KnowledgeRow } from '../../../host/src/editor/knowledge.ts'
import type { ProjectCapabilities } from '../../../host/src/editor/capabilities.ts'
import { cognitionRows, summarizeEvidence } from './cognition-matrix.ts'
import { collectStates, filterStates, referenceTarget, stateDescription } from './state-hub.ts'

const variable: WorldVariable = {
  key: 'gate',
  label: '门锁',
  type: 'boolean',
  initial: false,
  readable: true,
  writable: true,
  editable: true,
}
const local = { key: 'gate', label: '门锁', type: 'boolean', initial: true, scope: 'private' } as const
const plugin: ProjectCapabilities['entries'][number] = {
  kind: 'state',
  key: 'score',
  title: '分数',
  id: 'state/score',
  version: '1',
  dependencies: [],
  source: { kind: 'official', id: 'official-cards', version: '1' },
  stateDefinition: {
    id: 'world.score',
    ref: { scope: 'world', key: 'score' },
    label: '分数',
    type: 'number',
    version: 1,
    owner: 'official-cards',
    lifecycle: 'world',
    initial: { kind: 'initializer' },
    read: { audience: 'revealed' },
    write: { via: 'status', proposers: [] },
    notice: { observation: 'none', wake: 'none' },
  },
}
it('用作用域和活动标识区分同名状态，只读声明不显示占位初值', () => {
  const rows = collectStates(
    {
      rules: { variables: [variable, { ...variable, key: 'clock', editable: false }] },
      graphs: ['a', 'b'].map(key => ({ key, title: '活动' + key, variables: [local] })),
    },
    {
      mode: 'managed',
      draft: {
        version: 1,
        interactions: [],
        travelLocks: [],
        variables: [
          { ...variable, key: 'money', owner: 'character' },
          { ...variable, key: 'tide' },
        ],
      },
    },
    [plugin, plugin],
  )
  expect(rows.map(r => r.id)).toEqual([
    'world.gate',
    'world.clock',
    'character.money',
    'world.tide',
    'activity.a.private.gate',
    'activity.b.private.gate',
    'world.score',
  ])
  expect(rows[0]?.target).toEqual(['rules', 'gate', 'variable'])
  expect(rows[1]?.initial).not.toContain('false')
  expect(filterStates(rows, 'character', 'MONEY')[0]).toMatchObject({
    query: { kind: 'character', id: 'money' },
    target: ['interactions', 'money', 'variables'],
  })
  expect(filterStates(rows, 'interaction', 'tide')[0]?.query).toEqual({ kind: 'world', id: 'tide' })
  expect(filterStates(rows, 'local', '活动b')[0]).toMatchObject({
    query: { kind: 'local', activity: 'b', id: 'gate' },
    target: ['activity', 'b', 'local/gate'],
  })
  expect(filterStates(rows, 'plugin', '分数')[0]).toMatchObject({
    initial: '由初始化器提供',
    target: ['plugins', 'official-cards'],
  })
  expect(rows.at(-1)?.query).toEqual({ kind: 'world', id: 'score' })
  expect(
    collectStates(undefined, {
      mode: 'handwritten',
      draft: { version: 1, interactions: [], travelLocks: [], variables: [variable] },
    }),
  ).toEqual([])
})
it('保留状态引用的记录、字段和目标页', () => {
  const use = { id: 'a', field: 'conditions/1', label: '', source: '', path: '', access: 'read' } as const
  expect(referenceTarget({ ...use, section: 'interaction' })).toEqual([
    'interactions',
    'a',
    'interactions/conditions/1',
  ])
  expect(referenceTarget({ ...use, section: 'travelLock' })).toEqual(['interactions', 'a', 'travelLocks/conditions/1'])
  expect(referenceTarget({ ...use, section: 'event' })).toEqual(['rules', 'a', 'event'])
  expect(referenceTarget({ ...use, section: 'grant', choice: 'a/b' })).toEqual(['rules', 'a/b', 'grant'])
  expect(referenceTarget({ ...use, section: 'knowledge' })).toEqual(['knowledge', 'a'])
  expect(referenceTarget({ ...use, section: 'reflection', choice: '2' })).toEqual(['reflection', '2'])
  expect(referenceTarget({ ...use, section: 'pacing', field: 'stagnation.progress' })).toEqual([
    'rules',
    undefined,
    'tempo',
  ])
})

it('在状态中心保留 Gameplay 组件的静态作用域、绑定来源与 entity/template 交集', () => {
  const modules: NonNullable<ProjectCapabilities['gameplayModules']> = [
    {
      id: 'module:lock',
      version: '2',
      sourceId: 'scripts/gameplay',
      requiredServices: [],
      components: [
        {
          key: 'seal',
          label: '封印状态',
          scope: 'entity',
          type: 'string',
          entityIds: ['case-a', 'case-b'],
          templateIds: ['template:case'],
          alwaysKnown: true,
          playerTruth: false,
        },
        {
          key: 'empty-scope',
          label: '无匹配目标',
          scope: 'entity',
          type: 'boolean',
          entityIds: [],
          templateIds: [],
          alwaysKnown: false,
          playerTruth: false,
        },
        {
          key: 'weather',
          label: '地点天气',
          scope: 'location',
          type: 'string',
          locationIds: ['hall', 'missing-room'],
          alwaysKnown: false,
          playerTruth: true,
        },
        {
          key: 'global-object',
          label: '对象标记',
          scope: 'entity',
          type: 'boolean',
          alwaysKnown: false,
          playerTruth: false,
        },
      ],
      timeHooks: [],
    },
  ]
  const records: WorldRecord[] = [
    { kind: 'item', id: 'case-a', name: '红盒', file: 'entities.json', values: { templateId: 'template:case' } },
    { kind: 'item', id: 'case-b', name: '蓝盒', file: 'entities.json', values: { templateId: 'template:chest' } },
    { kind: 'item', id: 'case-c', name: '旧盒', file: 'entities.json', values: { templateId: 'template:case' } },
    { kind: 'location', id: 'hall', name: '前厅', file: 'locations.json', values: {} },
  ]
  const rows = collectStates(undefined, undefined, [], modules, records)
  const seal = rows.find(row => row.key === 'seal')!
  expect(seal).toMatchObject({
    scope: 'entity',
    source: 'Gameplay module:lock · scripts/gameplay',
    target: ['plugins', 'scripts/gameplay'],
    component: {
      moduleId: 'module:lock',
      entityIds: [
        { id: 'case-a', name: '红盒', matchesTemplate: true },
        { id: 'case-b', name: '蓝盒', matchesTemplate: false },
      ],
      templateIds: [
        {
          id: 'template:case',
          items: [
            { id: 'case-a', name: '红盒', includedByEntityIds: true },
            { id: 'case-c', name: '旧盒', includedByEntityIds: false },
          ],
        },
      ],
    },
  })
  expect(seal.query).toBeUndefined()
  expect(stateDescription(seal)).toContain('运行时实际值请在世界帧中核对')
  const empty = rows.find(row => row.key === 'empty-scope')!
  expect(empty.component).toMatchObject({ entityIds: [], templateIds: [] })
  const global = rows.find(row => row.key === 'global-object')!
  expect(global.component).not.toHaveProperty('entityIds')
  expect(global.component).not.toHaveProperty('templateIds')
  const weather = rows.find(row => row.key === 'weather')!
  expect(weather).toMatchObject({
    scope: 'location',
    component: { locationIds: [{ id: 'hall', name: '前厅' }, { id: 'missing-room' }] },
  })
  expect(filterStates(rows, 'location', '前厅').map(row => row.key)).toEqual(['weather'])
})
const records: WorldRecord[] = [
  { kind: 'character', id: 'a', name: '阿林', values: { initialLocationId: 'hall' }, file: 'actors' },
  { kind: 'character', id: 'b', name: '我', values: { initialLocationId: 'hall' }, file: 'actors' },
  { kind: 'character', id: 'c', name: '她', values: { initialLocationId: 'hall' }, file: 'actors' },
  { kind: 'slot', id: 'one', name: '我', values: { characterId: 'b' }, file: 'slots' },
  { kind: 'location', id: 'hall', name: '前厅', values: {}, file: 'locations' },
  {
    kind: 'scene',
    id: 'welcome',
    name: '初遇',
    values: { participantIds: ['b', 'c'], lifecycle: 'active', locationId: 'hall' },
    file: 'scenes',
  },
  { kind: 'item', id: 'key', name: '黄铜钥匙', values: { locationId: 'hall' }, file: 'items' },
]
it('区分知情名单、投递资格、同场和地点，不把玩家前端真值当角色知识', () => {
  const base: KnowledgeRow = {
    documentId: 'seed',
    usage: 'memory_seed',
    audience: 'character_private',
    characterIds: ['a'],
    text: '私密原文',
    delivery: null,
  }
  const delivery = { constant: true, keywords: [], priority: 0 }
  const docs: KnowledgeRow[] = [
    base,
    { ...base, documentId: 'note', usage: 'author_note', audience: 'author_only' },
    { ...base, documentId: 'invite', usage: 'world_context', delivery: { ...delivery, when: {} } },
    { ...base, documentId: 'always', usage: 'world_context', audience: 'public', delivery },
    {
      ...base,
      documentId: 'keywords',
      usage: 'world_context',
      audience: 'public',
      delivery: { ...delivery, constant: false, keywords: ['开门'] },
    },
  ]
  const states = collectStates({
    rules: {
      variables: [
        variable,
        { ...variable, key: 'far', locations: ['elsewhere'] },
        { ...variable, key: 'secret', readable: false, alwaysKnown: false, playerTruth: true },
      ],
    },
    graphs: [],
  })
  const rows = cognitionRows(records, docs, { initialFacts: [{ factId: 'key', initialAudience: ['b'] }] }, states)
  const player = rows[0]!
  const npc = rows[1]!
  expect(player.player).toBe(true)
  expect(player.cells.scene[0]?.reason).toContain('她')
  expect(player.cells.scene[0]?.reason).not.toContain('阿林')
  expect(npc.cells.scene).toEqual([])
  expect(npc.cells.items[0]?.status).toBe('placed')
  expect(player.cells.knowledge.map(r => r.status)).toEqual([
    'known',
    'isolated',
    'isolated',
    'isolated',
    'eligible',
    'conditional',
  ])
  expect(npc.cells.knowledge.map(r => r.status)).toEqual([
    'isolated',
    'known',
    'isolated',
    'conditional',
    'eligible',
    'conditional',
  ])
  expect(player.cells.variables.map(r => r.status)).toEqual(['known', 'conditional', 'isolated'])
  expect(player.cells.variables[2]?.reason).toContain('玩家前端')
  expect(npc.cells.variables[2]?.reason).not.toContain('玩家前端')
  expect(summarizeEvidence(player.cells.knowledge)).toContainEqual({ status: 'isolated', count: 3 })
  expect(JSON.stringify(rows)).not.toContain('私密原文')
  const conflict = records.map(r => (r.id === 'c' ? { ...r, values: { initialLocationId: 'elsewhere' } } : r))
  expect(cognitionRows(conflict, [], {}, [])[0]?.cells.scene[0]?.status).toBe('review')
})
