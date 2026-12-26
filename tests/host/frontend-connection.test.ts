import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { DEFAULT_SCRIPT, FRONTEND_SDK, type PlayerView } from '@perspectra/frontend'
import { HOST_ACTIVITY_PAGE } from '../../apps/host/src/runtime/host-page.ts'

const view = (title: string): PlayerView => ({
  game: { title },
  player: { name: '旅人' },
  scene: null,
  status: 'ready',
  history: [],
  actions: [],
})
const flush = () => new Promise<void>(resolve => setImmediate(resolve))

/** Exercise the generated shell and SDK. Only the browser transports and DOM are stand-ins. */
async function stage(initial = view('初始'), failure?: unknown, frontend: 'default' | 'custom' = 'default') {
  const nodes = new Map<string, ReturnType<typeof makeNode>>()
  const makeNode = () => ({ dataset: {}, setAttribute() {}, onload() {}, contentWindow: {} })
  function node(id: string) {
    if (!nodes.has(id)) nodes.set(id, makeNode())
    return nodes.get(id)!
  }
  const listeners: ((event: unknown) => void)[] = []
  const hostWindow = {
    addEventListener(type: string, fn: (event: unknown) => void) {
      if (type === 'message') listeners.push(fn)
    },
  }
  const streams: ReadableStreamDefaultController<Uint8Array>[] = []
  const timers = new Map<number, () => void>()
  const serialized: string[] = []
  const get = Promise.withResolvers<PlayerView>(),
    action = Promise.withResolvers<PlayerView>()
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith('/events'))
      return {
        ok: true,
        body: new ReadableStream<Uint8Array>({
          start(c) {
            streams.push(c)
          },
        }),
      }
    if (url.endsWith('/view')) return { ok: true, json: () => get.promise }
    if (url.endsWith('/action'))
      return failure ? { ok: false, status: 500, json: () => failure } : { ok: true, json: () => action.promise }
    if (url.endsWith('/api/state')) return { ok: true, json: () => ({ transcript: [] }) }
    if (!url.includes('/init')) throw new Error(url)
    return {
      ok: true,
      json: () => ({ view: initial, frontend, capabilities: ['subscribe', 'view', 'speak', 'perform'] }),
    }
  })
  class Channel {
    port1 = {
      start() {},
      close() {},
      onmessage: (_event: unknown) => {},
      postMessage: (data: unknown) => this.port2.onmessage({ data }),
    }
    port2 = {
      start() {},
      onmessage: (_event: unknown) => {},
      postMessage: (data: unknown) => this.port1.onmessage({ data }),
    }
  }
  const parent = {
    postMessage(data: unknown) {
      for (const fn of listeners) fn({ data, origin: 'null', source: node('experience').contentWindow, ports: [] })
    },
  }
  const window = {
    addEventListener(_type: string, fn: (event: unknown) => void) {
      Object.assign(node('experience').contentWindow, {
        postMessage: (data: unknown, _target: string, ports: unknown[]) => fn({ source: parent, data, ports }),
      })
    },
    Perspectra: undefined as unknown as {
      ready: Promise<unknown>
      subscribe(fn: (event: { type: string }) => void): void
      getView(): Promise<PlayerView>
      perform(id: string, actionId: string, npcIds: undefined, extra: object): Promise<PlayerView>
      speak(text: string, actionId?: string): Promise<PlayerView>
    },
  }
  runInNewContext(HOST_ACTIVITY_PAGE.match(/<script>([\s\S]+?)<\/script>/)![1]!, {
    window: hostWindow,
    JSON: {
      parse: JSON.parse,
      stringify(value: unknown) {
        return JSON.stringify(value, (_key, entry) => {
          if (typeof entry === 'string') serialized.push(entry)
          return entry
        })
      },
    },
    history: { replaceState() {} },
    location: { hash: '', pathname: '/' },
    document: { getElementById: node, documentElement: node('html'), body: node('body') },
    URLSearchParams,
    TextDecoder,
    TextEncoder,
    AbortController,
    fetch,
    MessageChannel: Channel,
    structuredClone,
    setTimeout(fn: () => void, ms: number) {
      timers.set(ms, fn)
    },
    clearTimeout() {},
    setInterval() {},
  })
  await flush()
  node('experience').onload()
  runInNewContext(FRONTEND_SDK, { window, parent, setTimeout() {}, clearTimeout() {} })
  const api = window.Perspectra
  await api.ready
  const render = vi.fn()
  const ui = { api, connected: true, stageOpen: false, pending: null, render, controls: vi.fn() }
  runInNewContext(
    DEFAULT_SCRIPT.slice(
      DEFAULT_SCRIPT.indexOf(' api.subscribe('),
      DEFAULT_SCRIPT.indexOf(' controls();api.ready.then('),
    ),
    ui,
  )
  const emit = async (event: unknown) => {
    streams.at(-1)!.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'))
    await flush()
  }
  const snapshot = (next: PlayerView) => emit({ type: 'snapshot', view: next })
  await snapshot(initial)
  return {
    ui,
    api,
    get,
    action,
    fetch,
    initial,
    serialized,
    emit,
    snapshot,
    async disconnect() {
      streams.at(-1)!.close()
      await flush()
    },
    async retry() {
      timers.get(1500)!()
      await flush()
    },
    async remount() {
      const reload = node('reload-frontend') as unknown as { onclick(): void }
      reload.onclick()
      await flush()
      node('experience').onload()
      runInNewContext(FRONTEND_SDK, { window, parent, setTimeout() {}, clearTimeout() {} })
      await window.Perspectra.ready
      window.Perspectra.subscribe(e => {
        if (e.type === 'view-patch') render(e)
      })
    },
  }
}

it('restores a subscribed custom frame when the new snapshot is unchanged', async () => {
  const s = await stage(view('定制'), undefined, 'custom')
  const signals: string[] = []
  s.api.subscribe(event => signals.push(event.type))
  await s.disconnect()
  await s.retry()
  await s.snapshot(s.initial)
  expect(signals).toEqual(['disconnected', 'presentation', 'reconnected'])
  expect(s.ui.connected).toBe(true)
})

it('holds back a lagging stream append until it reaches the published HTTP prefix but still accepts replacements', async () => {
  const rows = ['甲', '乙', '丙', '丁'].map((text, i) => ({ text, seq: i + 1, speaker: '旅人', player: false }))
  const initial = { ...view('初始'), history: rows.slice(0, 1) }
  const s = await stage(initial)
  const ahead = { ...initial, history: rows.slice(0, 3) }
  s.get.resolve(ahead)
  expect(await s.api.getView()).toEqual(ahead)
  await s.emit({ type: 'view-patch', changes: { historyAppend: [rows[1]] } })
  expect(s.ui.render.mock.calls.at(-1)?.[0]).toEqual(ahead)
  await s.emit({ type: 'view-patch', changes: { historyAppend: [rows[2]] } })
  await s.emit({ type: 'view-patch', changes: { historyAppend: [rows[3]] } })
  expect(s.ui.render.mock.calls.at(-1)?.[0].history).toEqual(rows)
  await s.emit({ type: 'view-patch', changes: { history: initial.history } })
  expect(s.ui.render.mock.calls.at(-1)?.[0].history).toEqual(initial.history)
})

it('forwards a full legal action argument from the SDK through the shell', async () => {
  const s = await stage()
  s.action.resolve(view('完成'))
  const extra = { arguments: { memo: '语'.repeat(16373) } }
  expect(JSON.stringify(extra.arguments)).toHaveLength(16384)
  await expect(s.api.perform('field', 'action:note', undefined, extra)).resolves.toEqual(view('完成'))
  expect(s.fetch).toHaveBeenCalledWith('/frontend-api/v1/action', expect.anything())
})

it('unlocks the default stage on a fresh snapshot even when the view is unchanged', async () => {
  const s = await stage()
  await s.disconnect()
  expect(s.ui.connected).toBe(false)
  await s.retry()
  expect(s.ui.connected).toBe(false)
  await s.snapshot(s.initial)
  expect(s.ui.connected).toBe(true)
  expect(s.ui.render).not.toHaveBeenCalled()
})

it('keeps newer SSE state when an earlier view request finishes late', async () => {
  const s = await stage()
  const query = s.api.getView()
  await flush()
  expect(s.fetch).toHaveBeenCalledWith('/frontend-api/v1/view', expect.anything())
  await s.emit({ type: 'view-patch', changes: { game: { title: '新' } } })
  s.get.resolve(view('旧'))
  expect((await query).game.title).toBe('新')
  expect(s.ui.render).toHaveBeenCalledExactlyOnceWith(view('新'))
})

it('keeps the original action reply separate from the newer subscription', async () => {
  const s = await stage()
  const request = s.api.speak('出发')
  await flush()
  expect(s.fetch).toHaveBeenCalledWith('/frontend-api/v1/action', expect.anything())
  await s.emit({ type: 'view-patch', changes: { game: { title: '新' } } })
  s.action.resolve(view('动作回执'))
  expect((await request).game.title).toBe('动作回执')
  expect(s.ui.render).toHaveBeenCalledExactlyOnceWith(view('新'))
})

it('does not let a revoked frame publish its pending GET into the replacement frame', async () => {
  const s = await stage()
  void s.api.getView()
  await flush()
  expect(s.fetch).toHaveBeenCalledWith('/frontend-api/v1/view', expect.anything())
  await s.remount()
  s.get.resolve(view('上代'))
  await flush()
  expect(s.ui.render).not.toHaveBeenCalled()
})

it('does not unlock a disconnected stage on incidental HTTP results before the stream snapshot', async () => {
  const s = await stage()
  await s.disconnect()
  const query = s.api.getView()
  s.get.resolve(view('独立查询'))
  expect((await query).game.title).toBe('独立查询')
  expect(s.ui.connected).toBe(false)
  await s.retry()
  await s.snapshot(view('独立查询'))
  expect(s.ui.connected).toBe(true)
})

it('does not allow a retry timer from an old mount to replace a fresh subscription', async () => {
  const s = await stage()
  await s.disconnect()
  await s.remount()
  const count = () => s.fetch.mock.calls.filter(([url]) => url.endsWith('/events')).length
  expect(count()).toBe(2)
  await s.retry()
  expect(count()).toBe(2)
})

it('forwards an aligned SSE append without serializing the old transcript again', async () => {
  const first = { seq: 1, text: '长记录', speaker: '旅人', player: false }
  const second = { ...first, seq: 2, text: '新记录' }
  const raw = { ...view('初始'), history: [first] }
  const s = await stage(raw)
  s.serialized.length = 0
  await s.emit({ type: 'view-patch', changes: { status: 'busy' } })
  await s.emit({ type: 'view-patch', changes: { historyAppend: [second] } })
  expect(s.ui.render.mock.calls.at(-1)?.[0].history).toEqual([first, second])
  expect(s.serialized).not.toContain('长记录')
  expect(raw.history).toEqual([first])
})

it('passes a nonretryable HTTP failure receipt through the shell and SDK', async () => {
  const actionReceipt = { actionId: 'a:message', committed: true, steps: [{ kind: 'speech', status: 'committed' }] }
  const s = await stage(view('初始'), { error: '确认前中断', retryable: false, actionReceipt })
  await expect(s.api.speak('出发', 'a:message')).rejects.toMatchObject({ retryable: false, actionReceipt })
})

it('reconciles an HTTP baseline already containing the new row before forwarding the next stream append', async () => {
  const first = { seq: 1, text: '旧线', speaker: '旅人', player: false }
  const second = { ...first, seq: 2, text: '新记录' }
  const s = await stage({ ...view('初始'), history: [first] })
  s.get.resolve({ ...view('初始'), history: [first, second] })
  await s.api.getView()
  await s.emit({ type: 'view-patch', changes: { historyAppend: [second] } })
  expect(s.ui.render.mock.calls.at(-1)?.[0]).toEqual({ ...view('初始'), history: [first, second] })
})
