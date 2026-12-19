import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mockDebug, mockHistory, mockRecords, MOCK_RECORDS } from './mock.ts'
import { useCreatorStore } from './store.ts'

type Reply = (url: URL) => unknown
const lin = 'character:lin'
const lu = 'character:lu'

function fixture() {
  let head = 80
  let version = mockDebug().worldVersion
  let fail = false
  let hook: Reply = () => undefined
  const queries: URL[] = []
  const respond = async (input: string) => {
    const url = new URL(input, 'http://localhost')
    queries.push(url)
    if (fail) return new Response(null, { status: 409 })
    const params = url.searchParams
    let result = await hook(url)
    if (result === undefined) {
      if (url.pathname.endsWith('debug')) {
        const snapshot = mockDebug(params.get('characterId') ?? undefined)
        const character = snapshot.character
        if (character) character.currentView = { ...character.currentView, asOfWorldSeq: head }
        result = { ...snapshot, worldVersion: version, headSeq: head }
      } else if (url.pathname.endsWith('history')) {
        const snapshot = mockHistory()
        const items = snapshot.items.filter(item => item.event.seq > Number(params.get('afterSeq')))
        result = {
          ...snapshot,
          worldVersion: version,
          headSeq: head,
          items: version === 'another' ? [] : items,
          selection: { ...snapshot.selection, worldVersion: version, candidateId: version, candidateIds: [version] },
          nextAfterSeq: head,
        }
      } else if (url.pathname.endsWith('records')) {
        result = {
          scope: { ...MOCK_RECORDS[0]!.scope, worldVersion: version },
          items: [],
          record: null,
          total: 0,
          nextOffset: 0,
        }
      } else throw Error(url.pathname)
    }
    return Response.json(result)
  }
  vi.stubGlobal('fetch', respond)
  const store = useCreatorStore()
  store.attach('a'.repeat(64))
  return {
    store,
    queries,
    advance() {
      head++
    },
    branch() {
      version = 'another'
    },
    fail(value: boolean) {
      fail = value
    },
    intercept(reply: Reply) {
      hook = reply
    },
  }
}

describe('live creator inspection', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  it('refreshes only the open character in the same world read without closing the inspector', async () => {
    const f = fixture(),
      { store } = f
    await store.load()
    store.selectCharacter(lin)
    await store.loadCharacterDetail(lin)
    f.queries.length = 0
    f.advance()
    await store.poll()
    expect(store.characterDetail(lin)?.currentView.asOfWorldSeq).toBe(81)
    expect(store.detailOpen).toBe(true)
    expect(f.queries.filter(url => url.pathname.endsWith('debug')).map(u => u.searchParams.get('characterId'))).toEqual(
      [lin],
    )
    store.closeDetail()
    f.advance()
    await store.poll()
    store.selectCharacter(lin)
    await store.loadCharacterDetail(lin)
    expect(store.characterDetail(lin)?.currentView.asOfWorldSeq).toBe(82)
  })
  it('keeps the last snapshot during disconnection, then discards the old branch even at the same event number', async () => {
    const f = fixture(),
      { store } = f
    await store.load()
    expect(store.history.length).toBeGreaterThan(0)
    store.selectCharacter(lin)
    await store.loadCharacterDetail(lin)
    store.selectNode(store.trace[0]!)
    f.fail(true)
    await store.poll()
    expect(store.pollError).toBeTruthy()
    expect(store.selection).not.toBeNull()
    f.fail(false)
    f.branch()
    await store.poll()
    expect(store.pollError).toBe('')
    expect(store.candidate.id).toBe('another')
    expect(store.history).toHaveLength(0)
    expect(store.detailOpen).toBe(false)
    expect(store.canGoBack).toBe(false)
    expect(store.characterDetail(lin)).toBeNull()
  })
  it('opens an actor timeline even if the previous query excluded that actor', async () => {
    const { store } = fixture()
    await store.applyServer({ characterId: lin, search: '票据', entityId: 'entity:ticket' })
    store.setLocal({ tones: ['danger'] })
    store.timelineFilters.abnormalOnly = true
    await store.timelineForCharacter(lu)
    expect(store.view).toBe('timeline')
    expect(store.server).toEqual({ characterId: '', search: '', entityId: '' })
    expect(store.timelineFilters.characterIds).toEqual([lu])
    expect(store.timelineFilters.abnormalOnly).toBe(false)
    expect(store.local.tones).toEqual([])
  })
  it('keeps the visible action chain and only fetches a folded silent request on demand', async () => {
    const f = fixture(),
      { store } = f
    const record = MOCK_RECORDS.find(r => r.kind === 'request')!
    const silent = { ...record, id: 'silent-request', decisionId: 'silent-decision' }
    f.intercept(url => {
      if (!url.pathname.endsWith('records')) return
      const id = url.searchParams.get('recordId')
      if (id) return id === silent.id ? { ...mockRecords(), record: silent } : mockRecords({ recordId: id })
      const page = mockRecords()
      return { ...page, items: [...page.items, silent], total: page.total + 1, nextOffset: page.nextOffset + 1 }
    })
    await store.load()
    expect(store.details[record.id]).toBeDefined()
    expect(store.details[silent.id]).toBeUndefined()
    expect(store.trace.some(n => n.key === silent.id)).toBe(true)
    store.showProcess = true
    await vi.waitFor(() => expect(store.details[silent.id]).toBeDefined())
    await store.poll()
    expect(f.queries.filter(url => url.searchParams.get('recordId') === silent.id)).toHaveLength(1)
  })
  it('only queries event history for entity filters that record search cannot interpret', async () => {
    const { store, queries } = fixture()
    await store.applyServer({ entityId: 'entity:ticket' })
    await store.poll()
    expect(
      queries.some(u => u.pathname.endsWith('history') && u.searchParams.get('entityId') === 'entity:ticket'),
    ).toBe(true)
    expect(queries.some(u => u.pathname.endsWith('records'))).toBe(false)
    expect(store.error).toBe('')
    await store.resetFilters()
    expect(queries.some(u => u.pathname.endsWith('records'))).toBe(true)
  })
  it('advances past events excluded by the query without rescanning them on each poll', async () => {
    const f = fixture(),
      { store } = f
    f.intercept(url =>
      url.pathname.endsWith('history') ? { ...mockHistory(), items: [], nextAfterSeq: 80 } : undefined,
    )
    await store.applyServer({ search: '无匹配内容' })
    f.queries.length = 0
    await store.poll()
    expect(f.queries.some(u => u.pathname.endsWith('history'))).toBe(false)
    f.advance()
    await store.poll()
    const history = f.queries.filter(u => u.pathname.endsWith('history'))
    expect(history.map(u => u.searchParams.get('afterSeq'))).toEqual(['80'])
  })
  it('does not mix two candidates when the game switches between snapshot and event reads', async () => {
    const f = fixture(),
      { store } = f
    await store.load()
    const previous = store.candidate.id
    const events = store.history
    f.advance()
    f.intercept(url => (url.pathname.endsWith('history') ? { ...mockHistory(), worldVersion: 'another' } : undefined))
    await store.poll()
    expect(store.pollError).toBeTruthy()
    expect(store.history).toBe(events)
    expect(store.candidate.id).toBe(previous)
  })
  it('keeps the last filter when two lookups finish out of order', async () => {
    const f = fixture(),
      { store } = f
    await store.load()
    let release!: (result: unknown) => void
    const first = new Promise(resolve => {
      release = resolve
    })
    const snapshot = mockHistory()
    f.intercept(url =>
      url.pathname.endsWith('history')
        ? url.searchParams.get('characterId') === lin
          ? first
          : { ...snapshot, items: snapshot.items.slice(-1) }
        : undefined,
    )
    const earlier = store.applyServer({ characterId: lin })
    await vi.waitFor(() => expect(f.queries.at(-1)?.searchParams.get('characterId')).toBe(lin))
    const latest = store.applyServer({ characterId: lu })
    release({ ...snapshot, items: snapshot.items.slice(0, 1) })
    await Promise.all([earlier, latest])
    expect(store.server.characterId).toBe(lu)
    expect(store.history.map(item => item.event.seq)).toEqual([snapshot.items.at(-1)!.event.seq])
    expect(store.busy).toBe(false)
  })
})
