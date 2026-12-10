import { expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import { HOST_ACTIVITY_PAGE } from '../../apps/host/src/runtime/host-page.ts'
import { stagePreferences } from '../../packages/frontend/src/stage-preferences.ts'
import { playerViewPatch, type PlayerView } from '../../packages/frontend/src/player-view.ts'

it('keeps stored display preferences bounded and excludes unrelated data', () => {
  const normalize = runInNewContext('(' + stagePreferences.toString() + ')') as typeof stagePreferences
  expect(normalize({ fontSize: 24, appearance: 'dark', token: 'secret', volume: -1, lineHeight: Infinity })).toEqual({
    playView: 'stage',
    fontSize: 24,
    lineHeight: 1.9,
    autoFollow: true,
    autoSpeed: 1,
    volume: 80,
    muted: false,
    voiceEnabled: false,
    appearance: 'dark',
  })
  expect(normalize({}, { fontSize: 17, volume: 35 })).toMatchObject({ fontSize: 17, volume: 35 })
  expect(normalize({}, { playView: 'chat' }).playView).toBe('chat')
  expect(normalize({ playView: 'unknown' }).playView).toBe('stage')
})

function bridge(frontend: string) {
  const replies: unknown[] = [],
    api = vi.fn(async () => ({ node: { id: 'node-1', title: '窗边' } }))
  const channel = {
    port1: {
      onmessage: null as null | ((event: unknown) => Promise<void>),
      postMessage: (value: unknown) => replies.push(value),
      start() {},
    },
    port2: {},
  }
  const context = {
    connected: false,
    frameLoaded: true,
    pageFrame: null,
    frontendReady: true,
    epoch: 1,
    init: { frontend, capabilities: [] as string[], canSave: true },
    playerView: {},
    port: null,
    MessageChannel: function () {
      return channel
    },
    frame: { contentWindow: { postMessage() {} } },
    node: () => ({}),
    post: (value: unknown) => replies.push(value),
    panelPresentation() {},
    // The extracted bridge delegates lifecycle synchronization to its enclosing shell.
    syncStage: vi.fn(),
    readPreferences: () => ({}),
    normalizePreferences: stagePreferences,
    syncShellAppearance: vi.fn(),
    localStorage: { setItem: vi.fn() },
    api,
  }
  const start = HOST_ACTIVITY_PAGE.indexOf('  async function connect(){'),
    end = HOST_ACTIVITY_PAGE.indexOf("  window.addEventListener('message'", start)
  runInNewContext(HOST_ACTIVITY_PAGE.slice(start, end) + ';connect()', context)
  return {
    api,
    context,
    replies,
    send: (method: string, payload: unknown) =>
      channel.port1.onmessage!({ data: { type: 'request', requestId: 'request:1', method, payload } }),
  }
}

it('allows only the bundled stage to save or persist local display preferences', async () => {
  const custom = bridge('custom')
  await custom.send('saveProgress', { title: '窗边' })
  await custom.send('stagePreferences', { fontSize: 22 })
  expect(custom.api).not.toHaveBeenCalled()
  expect(custom.context.localStorage.setItem).not.toHaveBeenCalled()
  expect(custom.replies.slice(1)).toEqual([
    expect.objectContaining({ ok: false, error: '仅官方默认舞台可使用此操作' }),
    expect.objectContaining({ ok: false, error: '仅官方默认舞台可使用此操作' }),
  ])
  const bundled = bridge('default')
  expect(bundled.context.syncStage).toHaveBeenCalledOnce()
  await bundled.send('saveProgress', { title: '窗边' })
  expect(bundled.api).toHaveBeenCalledWith('/api/story-save', { title: '窗边' })
  await bundled.send('saveProgress', { title: '窗边', path: 'private' })
  expect(bundled.api).toHaveBeenCalledTimes(1)
  await bundled.send('stagePreferences', { fontSize: 22, token: 'secret' })
  expect(bundled.context.localStorage.setItem).toHaveBeenCalledWith(
    'perspectra.stage.preferences',
    expect.not.stringContaining('secret'),
  )
})

it('requires the BGM capability before forwarding music requests through the public bridge', async () => {
  const custom = bridge('custom')
  const publicApi = vi.fn(async () => ({ track: { id: 'calm', title: '日常' } }))
  Object.assign(custom.context, { publicApi })
  const payload = { seq: 1, segmentIndex: 0, text: '你好' }
  await custom.send('selectBgm', payload)
  await custom.send('getBgmAudio', { id: 'calm' })
  expect(publicApi).not.toHaveBeenCalled()
  expect(custom.replies.slice(1)).toEqual([
    expect.objectContaining({ ok: false, error: '前端没有该能力' }),
    expect.objectContaining({ ok: false, error: '前端没有该能力' }),
  ])
  custom.context.init.capabilities.push('bgm')
  await custom.send('selectBgm', payload)
  expect(publicApi).toHaveBeenCalledWith('bgm', payload)
  expect(custom.replies.at(-1)).toMatchObject({ ok: true, result: { track: { id: 'calm', title: '日常' } } })
  expect(custom.api).not.toHaveBeenCalled()
})

it('forwards changed visible items, known status and responders through both patch steps', () => {
  const before: PlayerView = {
    game: { title: 'test' },
    player: { name: 'you' },
    scene: null,
    status: 'ready',
    history: [],
    actions: [],
    items: [],
  }
  const after: PlayerView = {
    ...before,
    items: [{ id: 'cup', name: '杯子', kind: '杯', where: 'held' }],
    statusBar: [{ key: 'time', label: '时间', holderId: null, value: '18:21', current: true }],
    responders: ['同行者'],
    inputProgress: { actionId: 'action:move', committed: true },
  }
  const changes = playerViewPatch(before, after)
  expect(changes).toMatchObject({ items: after.items, statusBar: after.statusBar, responders: after.responders })
  const post = vi.fn(),
    syncStage = vi.fn()
  const start = HOST_ACTIVITY_PAGE.indexOf('  function applyView('),
    end = HOST_ACTIVITY_PAGE.indexOf('  async function connect()', start)
  runInNewContext(HOST_ACTIVITY_PAGE.slice(start, end) + ';applyView(next)', {
    playerView: before,
    next: after,
    init: { frontend: 'custom' },
    post,
    syncStage,
  })
  expect(post).toHaveBeenCalledWith({ type: 'view-patch', changes })
  expect(syncStage).toHaveBeenCalledOnce()
})

it('hides the host fallback activity card whenever a custom frontend owns perform actions', () => {
  const start = HOST_ACTIVITY_PAGE.indexOf('  function render(state) {')
  const end = HOST_ACTIVITY_PAGE.indexOf('  function panelPresentation(){', start)
  const renderFn = HOST_ACTIVITY_PAGE.slice(start, end)
  const makeNode = () => ({
    hidden: false,
    disabled: false,
    open: false,
    textContent: '',
    dataset: {} as Record<string, string>,
    replaceChildren() {},
    append() {},
    setAttribute() {},
  })
  const runHiddenCheck = (init: unknown) => {
    const nodes = new Map<string, ReturnType<typeof makeNode>>()
    const getNode = (id: string) => {
      if (!nodes.has(id)) nodes.set(id, makeNode())
      return nodes.get(id)!
    }
    const ctx = {
      init,
      latest: null,
      posting: false,
      readingPending: false,
      historyOpen: false,
      signature: 'same',
      pending: null,
      shownActivity: undefined,
      readHistorySignature: '',
      currentNotice: null,
      playerView: null,
      document: { createElement: () => makeNode() },
      structuredClone,
      node: getNode,
      renderNotice() {},
      panelPresentation() {},
    }
    runInNewContext(
      renderFn + ';render({ activity: { title: "校园事务协同", options: [] }, activities: [], transcript: [] })',
      ctx,
    )
    return getNode('game').hidden
  }

  expect(runHiddenCheck(null)).toBe(true)
  expect(runHiddenCheck({ frontend: 'default', capabilities: ['view'] })).toBe(true)
  expect(runHiddenCheck({ frontend: 'custom', capabilities: ['view', 'perform'] })).toBe(true)
  expect(runHiddenCheck({ frontend: 'custom', capabilities: ['view', 'speak'] })).toBe(false)
})
