import { runInNewContext } from 'node:vm'
import { it, expect, vi } from 'vitest'
import { frontendActionRequest } from '@perspectra/frontend'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { ACTIVITY_PAGE_CLIENT } from '../../apps/host/src/runtime/activity-page-client.ts'
import type { HostState } from '../../apps/host/src/runtime/http-server.ts'

async function send(respond?: (id: string) => unknown) {
  const state: HostState = {
    busy: false,
    paused: false,
    error: false,
    phaseLabel: '可以输入',
    notice: '',
    world: {
      title: '演练',
      playerName: '玩家',
      npcNames: ['同行者'],
      currentScene: { locationName: '前室', presentNpcNames: ['同行者'] },
    },
    transcript: [],
    debug: {},
    availableActions: [],
  }
  // A pause races a valid click. The Host may return a current view without committing the line.
  const paused = {
    ...state,
    paused: true,
    playerFeedback: { phase: '暂停', message: 'NPC 已暂停：这次输入没有提交。恢复后再试。' },
  }
  const actions = new FrontendActions({
    state: async () => state,
    submit: async () => paused,
    pause: async () => paused,
    resume: async () => state,
    close: async () => {},
  })
  let actionId = ''
  const ctx = {
    window: { addEventListener: vi.fn() },
    playerView: {
      status: 'ready',
      expression: { speech: 'free' },
      scene: { recipients: [{ id: 'peer', name: '同行者' }] },
      history: [],
      activity: { key: 'talk', id: 'a', active: true, public: {} },
      actions: [],
    },
    stageOpen: true,
    stageFailed: null,
    stageSession: 'a',
    init: { activityPages: { talk: { html: 'page.html', sceneChat: true } }, capabilities: ['speak'] },
    child: { contentWindow: {}, style: {}, remove: vi.fn() },
    frame: { inert: true },
    currentNotice: null,
    crypto,
    clearTimeout,
    publicApi: vi.fn(async (path: string, body: unknown) => {
      if (path === 'action') {
        const request = frontendActionRequest(body)
        actionId = request.actionId
        return respond ? respond(actionId) : actions.perform(request)
      }
      if (path.startsWith('action?actionId=')) return actions.actionResult(decodeURIComponent(path.split('=')[1]!))
      throw new Error(path)
    }),
    applyView: vi.fn(),
    setNotice: vi.fn(),
  }
  runInNewContext(
    ACTIVITY_PAGE_CLIENT + "\npageFrame=child;pageEntry=JSON.stringify(['talk','a','page.html']);pageMount='mount'",
    ctx,
  )
  const port = {
    close: vi.fn(),
    postMessage: vi.fn(),
    onmessage: undefined as undefined | ((event: unknown) => Promise<void>),
  }
  ctx.window.addEventListener.mock.calls[0]![1]({
    source: ctx.child.contentWindow,
    origin: 'null',
    ports: [port],
    data: { type: 'activity-page-ready', mount: 'mount' },
  })
  const projection = port.postMessage.mock.calls[0]![0].view
  expect(projection.canSpeak).toBe(true)
  await port.onmessage!({
    data: { type: 'speak', requestId: 'talk', identity: projection.identity, text: '一起出发？' },
  })
  if (!respond) expect(actions.actionResult(actionId)).toMatchObject({ state: 'complete', committed: false })
  const ack = port.postMessage.mock.calls.find(([message]) => message.type === 'result')?.[0]
  return ack
}
it('does not acknowledge an uncommitted activity page message just because the request returned a view', async () => {
  expect(await send()).toMatchObject({ requestId: 'talk', ok: false })
})
it.each(['rejected', 'unknown', 'committed'])('uses the receipt for an activity page %s line', async status => {
  const ack = await send(actionId => ({
    status: 'ready',
    actionReceipt: { actionId, committed: status === 'committed', steps: [{ kind: 'speech', status }] },
  }))
  expect(ack).toMatchObject({ requestId: 'talk', ok: status === 'committed' })
})
it('does not invite a retry after the activity page line committed before an HTTP failure', async () => {
  const ack = await send(actionId => {
    throw Object.assign(new Error('lost result'), {
      retryable: false,
      actionReceipt: { actionId, committed: true, steps: [{ kind: 'speech', status: 'committed' }] },
    })
  })
  expect(ack).toMatchObject({ requestId: 'talk', ok: true })
})
