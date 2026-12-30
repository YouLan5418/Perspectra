import { afterEach, expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import RuleEditor from './RuleEditor.vue'

// Run just the editor's mounted read in the server renderer. Keep the request pending
// until navigation has called flush, as it does when the author immediately switches pages.
const hooks = vi.hoisted(() => ({ mounted: [] as (() => void)[] }))
vi.mock('vue', async original => ({
  ...(await original<typeof import('vue')>()),
  onMounted: (fn: () => void) => hooks.mounted.push(fn),
}))
afterEach(() => {
  hooks.mounted.length = 0
  vi.unstubAllGlobals()
})

it('waits for the initial rule read on immediate navigation without saving a default rule', async () => {
  const response = Promise.withResolvers<Response>()
  const fetch = vi.fn(() => response.promise)
  vi.stubGlobal('fetch', fetch)
  const app = createSSRApp(RuleEditor, { records: [] })
  let navigation: Promise<void> | undefined
  app.mixin({
    async serverPrefetch() {
      if (this.$parent) return
      hooks.mounted[0]!()
      navigation = Reflect.get(this.$, 'exposed').flush()
      response.resolve(Response.json({ rules: { variables: [], events: [], pacing: [] } }))
      await Promise.allSettled([navigation])
    },
  })
  await renderToString(app)
  await expect(navigation).resolves.toBeUndefined()
  expect(fetch).toHaveBeenCalledOnce()
})

it('waits for the rule save and its reference refresh if the user immediately exports', async () => {
  const pending = Promise.withResolvers<Response>()
  const requested = Promise.withResolvers<void>()
  const data = {
    key: 'lamp',
    label: '灯',
    type: 'boolean',
    initial: false,
    readable: true,
    writable: true,
    editable: true,
  }
  const rules = { variables: [data], events: [], pacing: [] }
  const report = { defined: true, stateId: 'world.lamp', references: [], unresolved: [] }
  const sent: string[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    sent.push(body.operation)
    if (body.operation === 'open') return Response.json({ rules })
    if (body.operation === 'rule-save') return Response.json({ ...rules, variables: [{ ...data, ...body.row }] })
    if (body.operation === 'state-references') {
      expect(body.action).toBeUndefined()
      if (sent.includes('rule-save')) {
        requested.resolve()
        return pending.promise
      }
      return Response.json(report)
    }
    throw Error('unexpected: ' + body.operation)
  })
  const app = createSSRApp(RuleEditor, { records: [] })
  let navigation: Promise<void> | undefined
  app.mixin({
    async serverPrefetch() {
      if (this.$parent) return
      hooks.mounted[0]!()
      const handle = Reflect.get(this.$, 'exposed')
      await handle.flush()
      const state = Reflect.get(this.$, 'setupState')
      state.variable.label = '门廊灯'
      const save = state.run(state.save)
      await requested.promise
      navigation = handle.flush()
      pending.resolve(Response.json(report))
      await Promise.allSettled([save, navigation])
    },
  })
  await renderToString(app)
  await expect(navigation).resolves.toBeUndefined()
  expect(sent).toEqual(['open', 'state-references', 'rule-save', 'state-references'])
})
it.each(['rule-save', 'state-references'])(
  'keeps one new record request during %s and never writes it to the previous key',
  async hold => {
    const pending = Promise.withResolvers<Response>()
    const seen = Promise.withResolvers<void>()
    const old = {
      key: 'garden',
      label: '花园',
      type: 'boolean',
      initial: false,
      editable: true,
      readable: true,
      writable: true,
    }
    const rules = { variables: [] as (typeof old)[], events: [], pacing: [] }
    const written: string[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const { operation, row } = JSON.parse(String(init.body))
      if (operation === 'open') return Response.json({ rules })
      if (operation === 'rule-save') {
        written.push(row.key)
        rules.variables.push({ ...old, ...row })
      }
      if (operation === hold && written.length === 1) {
        seen.resolve()
        return pending.promise
      }
      return Response.json(operation === 'rule-save' ? rules : { references: [], unresolved: [] })
    })
    const app = createSSRApp(RuleEditor, { records: [] })
    let blank, current
    app.mixin({
      async serverPrefetch() {
        if (this.$parent) return
        hooks.mounted[0]!()
        const handle = Reflect.get(this.$, 'exposed')
        await handle.flush()
        const state = Reflect.get(this.$, 'setupState')
        Object.assign(state.variable, { key: old.key, label: old.label })
        const saved = state.run(state.save)
        await seen.promise
        const first = state.select('variable')
        const duplicate = state.select('variable')
        const joining = handle.flush()
        pending.resolve(Response.json(hold === 'rule-save' ? rules : { references: [], unresolved: [] }))
        await Promise.all([saved, first, duplicate, joining])
        blank = [state.variable.key, state.variable.label, state.base, state.dirty]
        if (!state.base) {
          Object.assign(state.variable, { key: 'orchard', label: '果园' })
          await handle.flush()
          current = [state.variable.key, state.variable.label]
        }
      },
    })
    await renderToString(app)
    expect(blank).toEqual(['', '', null, false])
    expect(written).toEqual(['garden', 'orchard'])
    expect(current).toEqual(['orchard', '果园'])
    expect(rules.variables.map(v => v.label)).toEqual(['花园', '果园'])
  },
)
it('lets a new draft retry a duplicate key without merging into the other variable', async () => {
  const current = { key: 'library', label: '已登记', type: 'boolean', initial: false }
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const { operation, row, base } = JSON.parse(String(init.body))
    const rules = { variables: [], events: [], pacing: [] }
    if (operation === 'open') return Response.json({ rules })
    if (operation === 'state-references') return Response.json({ references: [], unresolved: [] })
    writes.push({ key: row.key, label: row.label, base })
    if (writes.length === 1) return Response.json({ current, proposed: row, base, error: '冲突' }, { status: 409 })
    return Response.json({
      ...rules,
      variables: [
        { ...current, editable: true, readable: true, writable: true },
        { ...row, editable: true, readable: true, writable: true },
      ],
    })
  })
  const app = createSSRApp(RuleEditor, { records: [] })
  let blocked, saved
  app.mixin({
    async serverPrefetch() {
      if (this.$parent) return
      hooks.mounted[0]!()
      const handle = Reflect.get(this.$, 'exposed')
      await handle.flush()
      const state = Reflect.get(this.$, 'setupState')
      Object.assign(state.variable, { key: 'library', label: '新馆' })
      await state.run(state.save, true)
      blocked = [state.error, state.variable.key, state.variable.label, state.dirty, state.base, state.conflict]
      state.variable.key = 'annex'
      await state.run(state.save)
      saved = [state.variable.key, state.variable.label, state.dirty, state.error]
    },
  })
  await renderToString(app)
  expect(blocked).toEqual([expect.stringContaining('变量键已被占用'), 'library', '新馆', true, null, undefined])
  expect(saved).toEqual(['annex', '新馆', false, ''])
  expect(writes).toEqual([
    { key: 'library', label: '新馆', base: null },
    { key: 'annex', label: '新馆', base: null },
  ])
})
const eventChoices = {
  actors: [],
  grants: [],
  plugins: [],
  locations: [],
  items: [],
  types: [],
  writes: [],
  days: [],
  periods: [],
  clocks: [],
  operations: [],
}

it.each([true, false])(
  'keeps the saved event identity if its refreshed options fail (%s) and never fetches them twice',
  async fail => {
    const rules = { variables: [], events: [] as unknown[], pacing: [] }
    let refreshes = 0
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const { operation, row } = JSON.parse(String(init.body))
      if (operation === 'open') return Response.json({ rules })
      if (operation === 'rule-save') {
        rules.events.push(row)
        return Response.json(rules)
      }
      if (operation === 'event-candidates') {
        if (rules.events.length && (++refreshes > 1 || fail))
          return Response.json({ error: '选项读取失败' }, { status: 503 })
        return Response.json(eventChoices)
      }
      return Response.json([])
    })
    const app = createSSRApp(RuleEditor, { records: [], initialTab: 'event' })
    let observed
    app.mixin({
      async serverPrefetch() {
        if (this.$parent) return
        hooks.mounted[0]!()
        await Reflect.get(this.$, 'exposed').flush()
        const state = Reflect.get(this.$, 'setupState')
        Object.assign(state.event, { id: 'harbor:open', type: 'harbor.open@1', observation: '开放' })
        await state.run(state.save, true)
        observed = [state.base?.id, state.event.id, state.event.observation, state.dirty, state.error]
      },
    })
    await renderToString(app)
    expect(observed).toEqual(
      fail
        ? ['harbor:open', 'harbor:open', '开放', false, expect.stringContaining('选项读取失败')]
        : [undefined, '', '', false, ''],
    )
    expect(refreshes).toBe(1)
    expect(rules.events).toHaveLength(1)
  },
)
it('resolves an existing rule conflict with the latest draft, keeping unrelated remote changes', async () => {
  const old = { key: 'garden', label: '花园', type: 'boolean', initial: false }
  const current = { ...old, bar: true }
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const { operation, row } = JSON.parse(String(init.body))
    if (operation === 'open')
      return Response.json({
        rules: { variables: [{ ...old, editable: true, writable: true, readable: true }], events: [], pacing: [] },
      })
    if (operation === 'state-references') return Response.json({ references: [], unresolved: [] })
    return Response.json({ current, proposed: row, base: old, error: '冲突' }, { status: 409 })
  })
  const app = createSSRApp(RuleEditor, { records: [] })
  let observed
  app.mixin({
    async serverPrefetch() {
      if (this.$parent) return
      hooks.mounted[0]!()
      await Reflect.get(this.$, 'exposed').flush()
      const state = Reflect.get(this.$, 'setupState')
      state.variable.label = '山坡'
      await state.run(state.save, true)
      state.variable.label = '山坡与花园'
      state.resolveConflict(true)
      observed = [state.base.label, state.variable.label, state.variable.bar, state.dirty]
    },
  })
  await renderToString(app)
  expect(observed).toEqual(['花园', '山坡与花园', true, true])
})
it('节奏表新建事件保存后直接回填原草稿，不会被离开页面的附属读取困住', async () => {
  const rules = { variables: [], events: [] as unknown[], pacing: [] as unknown[] }
  const writes: string[] = []
  let after = 0
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const { operation, kind, row } = JSON.parse(String(init.body))
    if (operation === 'open') return Response.json({ rules })
    if (operation === 'rule-save') {
      writes.push(kind)
      ;(kind === 'event' ? rules.events : rules.pacing).push(row)
      return Response.json(rules)
    }
    if (rules.events.length) {
      after++
      return Response.json({ error: '刷新不可用' }, { status: 503 })
    }
    return Response.json(eventChoices)
  })
  const app = createSSRApp(RuleEditor, { records: [] })
  let observed
  app.mixin({
    async serverPrefetch() {
      if (this.$parent) return
      hooks.mounted[0]!()
      const handle = Reflect.get(this.$, 'exposed')
      await handle.flush()
      const state = Reflect.get(this.$, 'setupState')
      await state.select('pacing')
      state.pace.intensity = 'high'
      await state.createPaced()
      Object.assign(state.event, { id: 'town:bells', type: 'town.bells@1', observation: '钟声' })
      await state.run(state.save)
      observed = [state.tab, state.pace.id, state.pace.intensity, state.error, state.dirty, state.returnPace]
      if (state.tab === 'pacing') await handle.flush()
    },
  })
  await renderToString(app)
  expect(observed).toEqual(['pacing', 'town:bells', 'high', '', true, undefined])
  expect(writes).toEqual(['event', 'pacing'])
  expect(after).toBe(0)
  expect(rules.pacing).toEqual([{ id: 'town:bells', intensity: 'high' }])
})
it.each([true, false])('事件并发核对后修改写入值不污染下一次保存的基线（保留本次 %s）', async keep => {
  const initial = {
    id: 'town:bells',
    type: 'town.bells@1',
    observation: '开门',
    set: { key: 'gate', value: false },
    location: 'harbor',
    trigger: 'hard',
    round: 2,
  }
  const current = { ...initial, observation: '已开门' }
  const sent: { base: typeof initial; row: typeof initial }[] = []
  const rules = { variables: [], events: [initial], pacing: [] }
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const { operation, row, base } = JSON.parse(String(init.body))
    if (operation === 'open') return Response.json({ rules })
    if (operation === 'event-candidates') return Response.json(eventChoices)
    if (operation !== 'rule-save') return Response.json([])
    sent.push({ base, row })
    if (sent.length === 1) return Response.json({ error: '并发', base, current, proposed: row }, { status: 409 })
    return Response.json({ ...rules, events: [row] })
  })
  const app = createSSRApp(RuleEditor, { records: [], initialTab: 'event' })
  app.mixin({
    async serverPrefetch() {
      if (this.$parent) return
      hooks.mounted[0]!()
      const handle = Reflect.get(this.$, 'exposed')
      await handle.flush()
      const state = Reflect.get(this.$, 'setupState')
      state.event.observation = '钟响'
      await state.run(state.save)
      state.resolveConflict(keep)
      state.event.set.value = true
      await handle.flush()
    },
  })
  await renderToString(app)
  expect(sent).toHaveLength(2)
  expect(sent[1]).toEqual({
    base: current,
    row: { ...current, observation: keep ? '钟响' : '已开门', set: { key: 'gate', value: true } },
  })
})
it.each(['saved', 'mine'] as const)(
  '409 之后改值与他人修改的目标同时存在，必须先明确选择整项写入（%s）',
  async pick => {
    const initial = {
      id: 'town:bells',
      type: 'town.bells@1',
      observation: '开门',
      set: { key: 'gate', value: false },
      location: 'harbor',
      trigger: 'hard',
      round: 2,
    }
    const current = { ...initial, set: { key: 'door', value: false }, round: 3 }
    const sent: { base: typeof initial; row: typeof initial }[] = []
    const rules = { variables: [], events: [initial], pacing: [] }
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const { operation, row, base } = JSON.parse(String(init.body))
      if (operation === 'open') return Response.json({ rules })
      if (operation === 'event-candidates') return Response.json(eventChoices)
      if (operation !== 'rule-save') return Response.json([])
      sent.push({ base, row })
      if (sent.length === 1) return Response.json({ error: '并发', base, current, proposed: row }, { status: 409 })
      return Response.json({ ...rules, events: [row] })
    })
    const app = createSSRApp(RuleEditor, { records: [], initialTab: 'event' })
    app.mixin({
      async serverPrefetch() {
        if (this.$parent) return
        hooks.mounted[0]!()
        const handle = Reflect.get(this.$, 'exposed')
        await handle.flush()
        const state = Reflect.get(this.$, 'setupState')
        state.event.observation = '钟响'
        await state.run(state.save)
        expect(state.conflict).toBeTruthy()
        state.event.set.value = true
        state.resolveConflict(true)
        await expect(handle.flush()).rejects.toThrow('并发')
        expect(state.assignmentConflict).toEqual({ mine: { key: 'gate', value: true }, saved: current.set })
        expect(sent).toHaveLength(1)
        expect(state.event.observation).toBe('钟响')
        expect(state.event.set).toEqual({ key: 'gate', value: true })
        state.resolveConflict(true, pick)
        expect(state.conflict).toBeUndefined()
        await handle.flush()
      },
    })
    await renderToString(app)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual({
      base: current,
      row: { ...current, observation: '钟响', set: pick === 'saved' ? current.set : { key: 'gate', value: true } },
    })
  },
)
