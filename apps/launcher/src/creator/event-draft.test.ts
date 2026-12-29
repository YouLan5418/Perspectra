import { afterEach, expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { parseEventBook } from '@perspectra/sdk'
import type { RuleRow, PaceRow } from '../../../host/src/editor/rule-source.ts'
import RuleEditor from './RuleEditor.vue'

const hooks = vi.hoisted(() => ({ mounted: [] as (() => void)[] }))
vi.mock('vue', async original => ({
  ...(await original<typeof import('vue')>()),
  onMounted: (fn: () => void) => hooks.mounted.push(fn),
}))
afterEach(() => {
  hooks.mounted.length = 0
  vi.unstubAllGlobals()
})

const event = {
  id: 'story:event-1',
  type: 'story.event-2@1',
  round: 1,
  location: 'location:hall',
  observation: '钟声响起。',
  set: { key: 'heard', value: true },
}
const facts = {
  characterIds: [],
  locationIds: [event.location],
  playerId: 'player',
  entityIds: [],
  entityLocations: {},
  names: {},
}
async function editor(initialTab = 'event') {
  const writes: unknown[] = []
  const options = {
    types: [event.type],
    plugins: [],
    grants: [],
    actors: [],
    items: [],
    locations: [],
    periods: [],
    clocks: [],
  }
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (body.operation === 'open') return Response.json({ rules: { variables: [], events: [event], pacing: [] } })
    if (body.operation === 'event-candidates') return Response.json(options)
    if (body.operation.endsWith('-references')) return Response.json([])
    if (body.operation === 'rule-save') {
      writes.push(body)
      if (body.row.id === event.id)
        return Response.json({ ...body, current: event, proposed: body.row, error: '冲突' }, { status: 409 })
      try {
        parseEventBook({ rules: [event, body.row] }, facts)
      } catch (e) {
        return Response.json({ error: (e as Error).message }, { status: 400 })
      }
      throw Error('unexpected successful validation')
    }
    throw Error(body.operation)
  })
  const app = createSSRApp(RuleEditor, {
    records: [{ kind: 'location', id: event.location, name: '礼堂' }],
    initialTab,
  })
  let state!: {
    active: boolean
    dirty: boolean
    tab: string
    error: string
    event: RuleRow
    pace: PaceRow
    newFlag: { key: string; label: string } | undefined
    data: { events: RuleRow[] }
    conflict?: { current: RuleRow; proposed: RuleRow }
    createPaced(): Promise<void>
    reset(): Promise<void>
    select(kind: string, id?: string): Promise<void>
    suggestEvent(): void
  }
  let handle!: { flush(): Promise<void> }
  app.mixin({
    async serverPrefetch() {
      if (this.$parent) return
      hooks.mounted[0]!()
      handle = Reflect.get(this.$, 'exposed')
      state = Reflect.get(this.$, 'setupState')
      await handle.flush()
      if (initialTab === 'event') await state.select('event')
    },
  })
  const html = await renderToString(app)
  return { html, state, handle, writes }
}

it('explains first arrival and allows closing an untouched new rule without a write', async () => {
  const { html, state, handle, writes } = await editor()
  expect(html).toContain('取消新建')
  expect(html).toContain('首次到达')
  expect(html).toContain('遭遇地图')
  await state.reset()
  await handle.flush()
  expect(state.active).toBe(false)
  expect(writes).toHaveLength(0)
})

it('keeps a failed draft on in-panel or workbench navigation, then cancels without retrying the write', async () => {
  const { state, handle, writes } = await editor()
  state.event.observation = '待确认的观察'
  await state.select('variable')
  expect(state.error).toContain('事件键')
  expect(state.tab).toBe('event')
  state.event.id = 'bell:open'
  await expect(handle.flush()).rejects.toThrow('事件类型')
  expect(state.error).toContain('取消新建')
  expect(state.event.observation).toBe('待确认的观察')
  await state.reset()
  await state.select('variable')
  expect(state.tab).toBe('variable')
  expect(state.data.events).toEqual([event])
  expect(writes).toHaveLength(2)
})

it('offers an unused SDK-compatible event identity and never replaces authored fields', async () => {
  const { state, writes } = await editor()
  state.suggestEvent()
  const { id, type } = state.event
  expect(id).not.toBe(event.id)
  expect(id).toContain(':')
  expect(type).not.toBe(event.type)
  expect(parseEventBook({ rules: [event, { ...event, id, type }] }, facts).rules).toHaveLength(2)
  state.event.id = 'hall:bell'
  state.event.type = ''
  state.suggestEvent()
  expect(state.event.id).toBe('hall:bell')
  expect(state.event.type).toBe(type)
  expect(writes).toHaveLength(0)
})

it('returns to the unsaved pacing row on cancel, protecting a nested variable draft', async () => {
  const { state, writes } = await editor('tempo')
  state.pace.intensity = 'high'
  await state.createPaced()
  state.newFlag = { key: 'open', label: '开门' }
  await state.reset()
  expect(state.newFlag.key).toBe('open')
  expect(state.error).toContain('布尔变量')
  state.newFlag = undefined
  await state.reset()
  expect(state.tab).toBe('pacing')
  expect(state.pace.intensity).toBe('high')
  expect(state.dirty).toBe(true)
  expect(writes).toHaveLength(0)
})

it('keeps a new event with a duplicate key separate from the existing rule', async () => {
  const { state, handle, writes } = await editor()
  state.event.id = event.id
  state.event.observation = '另一条事件'
  await expect(handle.flush()).rejects.toThrow('事件键已被占用')
  expect(state.event.observation).toBe('另一条事件')
  expect(state.conflict).toBeUndefined()
  await state.reset()
  await state.select('event', event.id)
  expect(state.event).toEqual(event)
  expect(writes).toHaveLength(1)
})

it('retains conflict details when the workbench flushes a modified existing rule', async () => {
  const { state, handle, writes } = await editor()
  await state.select('event', event.id)
  state.event.observation = '本次修改'
  await expect(handle.flush()).rejects.toThrow('冲突')
  expect(state.conflict?.current).toEqual(event)
  expect(state.conflict?.proposed.observation).toBe('本次修改')
  await expect(handle.flush()).rejects.toThrow('并发修改')
  expect(writes).toHaveLength(1)
})
