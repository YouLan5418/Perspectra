import { expect, it } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { WorldVariable } from '@perspectra/world-pack/editor-fields'
import type { InteractionsDraft } from '../../../host/src/editor/interaction-compiler.ts'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import ManagedInteractions from './ManagedInteractions.vue'

const shared: WorldVariable = {
  key: 'fair',
  label: '校庆开幕',
  type: 'boolean',
  initial: false,
  readable: true,
  writable: true,
  editable: true,
}
const rules: WorldVariable[] = [
  { ...shared, key: 'gates', label: '礼堂开门', editable: false, locations: ['hall'] },
  { ...shared, key: 'stage', label: '活动结果', activities: ['booth'] },
  { ...shared, key: 'notice', label: '只读告示', writable: false },
  { ...shared, key: 'shared-1', label: '隐蔽线索', readable: false },
  shared,
]
function source(): InteractionsDraft {
  const when = { kind: 'world', ref: 'gates', value: true } as const
  return {
    version: 1,
    interactions: [
      {
        id: 'fair:visit',
        label: '逛摊',
        targetKind: 'self',
        allowNpc: false,
        responders: 'none',
        when,
        effects: [{ kind: 'set-world-var', ref: 'fair', value: true }],
      },
    ],
    travelLocks: [{ id: 'entry', toLocationId: 'hall', condition: when, rejectMessage: '暂未开门' }],
  }
}
async function render(
  draft: InteractionsDraft,
  tab: 'interactions' | 'travelLocks' | 'variables',
  edit?: 'append' | 'choose' | 'stale' | 'new-personal' | 'choose-personal',
  variables = rules,
) {
  const project: EditorProject = {
    playerId: undefined,
    packId: 'pack:fair' as EditorProject['packId'],
    graphs: [],
    scenes: [],
    scripts: [],
    plugins: [],
    adjudications: [],
    characters: [],
    partyCharacters: [],
    items: [],
    locations: [{ id: 'hall', name: '礼堂' }],
    rules: { variables, events: [], pacing: [] },
  }
  const app = createSSRApp(ManagedInteractions, { project, draft })
  app.mixin({
    serverPrefetch() {
      if (this.$parent) return
      const state = Reflect.get(this.$, 'setupState')
      state.tab = tab
      if (edit === 'append') state.append()
      if (edit === 'new-personal') state.appendPersonal()
      if (edit === 'choose-personal') state.setEffect(0, 'set-character-var')
      if (edit === 'stale') state.setEffect(0, 'set-world-var', 'stage')
      if (edit === 'choose') state.setEffect(0, 'set-world-var')
    },
  })
  return renderToString(app)
}
it.each(['interactions', 'travelLocks'] as const)(
  'offers readable conditions for %s without claiming declarations',
  async tab => {
    const draft = source()
    const html = await render(draft, tab)
    const choices = html.split('aria-label="条件"')[1]!.split('</select>')[0]!
    expect(choices).toContain('礼堂开门')
    expect(choices).toContain('world.gates')
    expect(choices).toContain('限地点')
    expect(choices).toContain('只读告示')
    expect(choices).toContain('活动结果')
    expect(choices).toContain('校庆开幕')
    expect(choices).not.toContain('隐蔽线索')
    expect(choices).not.toContain('失效')
    expect(draft).toEqual(source())
  },
)
it('uses writable managed targets only, including the initial target for a new effect', async () => {
  const draft = source()
  const html = await render(draft, 'interactions', 'choose')
  const effects = html.split('执行效果')[1]!
  expect(draft.interactions[0]!.effects).toEqual([{ kind: 'set-world-var', ref: 'fair', value: false }])
  expect(effects).toContain('world.fair')
  expect(effects).not.toMatch(/活动结果|只读告示|礼堂开门|隐蔽线索/)
  expect(draft.variables).toBeUndefined()
})
it('preserves old owned definitions and dangling effects, and reserves hidden keys when adding a definition', async () => {
  const draft = source()
  draft.variables = [{ key: 'stock', label: '旧库存', type: 'number', initial: 5 }]
  const original = structuredClone(draft)
  const html = await render(draft, 'interactions')
  expect(html.split('执行效果')[1]).toContain('world.stock')
  await render(draft, 'interactions', 'stale')
  expect(draft).toEqual(original)
  await render(draft, 'variables', 'append')
  expect(draft.variables.map(v => v.key)).toEqual(['stock', 'shared-2'])
  const stale = source()
  const changed = await render(stale, 'interactions', undefined, rules.slice(0, -1))
  expect(changed).toContain('失效')
  expect(changed).toMatch(/value="set-world-var"[^>]*disabled/)
  expect(stale).toEqual(source())
})

it('opens a referenced lock by stable id, retaining the unsaved draft and warning on stale links', async () => {
  const draft = source()
  draft.travelLocks.unshift({ ...draft.travelLocks[0]!, id: 'first', rejectMessage: '另一条规则' })
  const before = structuredClone(draft)
  const open = (initialId: string) =>
    renderToString(
      createSSRApp(ManagedInteractions, {
        project: { locations: [], characters: [], items: [], rules: { variables: rules } },
        draft,
        initialId,
        initialField: 'travelLocks/condition',
      }),
    )
  const html = await open('entry')
  expect(html).toContain('通行方向')
  expect(html.split('通行方向').at(-1)).toContain('value="entry"')
  const stale = await open('missing')
  expect(stale).toContain('引用的记录 missing 已变化')
  expect(stale).not.toContain('删除地点通行锁')
  expect(draft).toEqual(before)
})

it('将自己持有的状态同公共状态分开选取，条件与两组赋值均不串范围', async () => {
  const d = source()
  d.variables = [{ key: 'visit', owner: 'character', type: 'number', label: '余票', initial: 0 }]
  const original = structuredClone(d)
  const html = await render(d, 'interactions')
  expect(html).toContain('操作者个人状态')
  expect(html).toContain('character.visit')
  expect(html).not.toContain('world.visit')
  const writers = html.split('执行效果')[1]!
  expect(writers).toContain('set-character-var')
  expect(writers).not.toContain('character.visit')
  expect(await render(d, 'travelLocks')).toContain('character.visit')
  expect(await render(d, 'variables')).toContain('每名角色各自保留')
  expect(d).toEqual(original)
  const ui = await render(d, 'interactions', 'choose-personal')
  expect(ui.split('执行效果')[1]).toContain('character.visit')
  expect(ui.split('执行效果')[1]).not.toContain('world.fair')
  expect(d.interactions[0]!.effects[0]).toEqual({ kind: 'set-character-var', ref: 'visit', value: 0 })
  const blank = source()
  await render(blank, 'variables', 'new-personal')
  expect(blank.variables?.[0]).toMatchObject({ owner: 'character', initial: false, type: 'boolean' })
})
