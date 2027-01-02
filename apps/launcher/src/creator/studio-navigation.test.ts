import { describe, expect, it } from 'vitest'
import { openingLocationIssues, sceneBindingIssues, type WorldRecord } from '@perspectra/world-pack/editor-fields'
import { buildOutline, domainOf, domains, morePlugins, sectionLabels, type Domain } from './studio-navigation.ts'

const records: WorldRecord[] = [
  { kind: 'character', id: 'me', name: '我', values: { initialLocationId: 'hall' }, file: 'actors' },
  { kind: 'character', id: 'lin', name: '阿林', values: { initialLocationId: 'hall' }, file: 'actors' },
  { kind: 'slot', id: 'one', name: '我', values: { characterId: 'me' }, file: 'slots' },
  { kind: 'location', id: 'hall', name: '前厅', values: {}, file: 'locations' },
  {
    kind: 'scene',
    id: 'welcome',
    name: '初遇',
    values: { participantIds: ['me'], lifecycle: 'active', locationId: 'hall' },
    file: 'scenes',
  },
  { kind: 'item', id: 'key', name: '黄铜钥匙', values: { locationId: 'hall' }, file: 'items' },
]
function outline(domain: Domain, plugins?: string[], query = '', source = records) {
  return buildOutline({
    domain,
    query,
    plugins,
    records: source,
    graphs: [{ key: 'hello', title: '问候', graphVersion: 2 }],
    scripts: ['visit'],
    issues: openingLocationIssues(source),
    bindings: sceneBindingIssues(source),
  })
}

describe('创作域与大纲', () => {
  it('每个公开目标都能从对应域到达，设置位于最后', () => {
    expect(domains.map(d => d.title)).toEqual(['开局', '空间', '角色', '规则', '舞台', '调试', '设置'])
    for (const domain of domains) {
      expect(domainOf[domain.main]).toBe(domain.title)
      const kinds = new Set(outline(domain.title).flatMap(group => group.entries.map(row => row.kind)))
      for (const [kind, owner] of Object.entries(domainOf))
        if (owner === domain.title) expect(kinds.has(kind as keyof typeof sectionLabels), kind).toBe(true)
    }
    expect(outline('开局').flatMap(g => g.entries.map(r => r.kind))).toEqual(['overview', 'setup'])
    expect(outline('舞台').flatMap(g => g.entries.map(r => r.kind))).toEqual(['stage', 'presets'])
  })
  it('区分未指定插件、空选择和部分启用，保留跨域快捷搜索', () => {
    const visible = (domain: Domain, plugins?: string[]) =>
      outline(domain, plugins)
        .filter(g => g.name !== morePlugins)
        .flatMap(g => g.entries.map(e => e.kind))
    expect(visible('角色', [])).not.toContain('autonomy')
    expect(visible('角色', ['official-autonomy'])).toContain('autonomy')
    expect(visible('角色')).toContain('actor-tree')
    expect(visible('规则', [])).not.toContain('gameplay')
    expect(visible('规则', ['official-rpg'])).toContain('gameplay')
    const search = (query: string) => outline('开局', [], query).flatMap(g => g.entries)
    for (const [q, id] of [
      ['黄铜', 'key'],
      ['LIN', 'lin'],
      ['前厅', 'hall'],
      ['初遇', 'welcome'],
      ['问候', 'hello'],
      ['visit', 'activity/visit'],
    ] as const)
      expect(search(q).some(row => row.id === id)).toBe(true)
    expect(search('角色行为树')[0]?.kind).toBe('actor-tree')
    expect(search('直接目标')[0]?.field).toBe('goals')
    expect(search('世界帧')[0]?.field).toBe('frames')
    expect(search('统一状态')[0]?.kind).toBe('states')
    expect(search('世界事件').some(r => r.field === 'event')).toBe(true)
  })
  it('同地场外与玩家分别标记，场景、地点、角色共享开局冲突提示', () => {
    const roster = outline('角色', []).find(g => g.create === 'character')!
    expect(roster.entries.map(e => e.tag)).toEqual(['玩家', '场外'])
    expect(outline('空间').find(g => g.create === 'location')?.entries[0]?.tag).toBe('在场 1 人')
    const inconsistent = records.map(r => (r.id === 'me' ? { ...r, values: { initialLocationId: 'other' } } : r))
    for (const kind of ['character', 'location', 'scene'] as const) {
      const group = outline(domainOf[kind], [], '', inconsistent).find(g => g.create === kind)
      expect(group?.entries[0]?.warning).toContain('冲突')
    }
  })
})
