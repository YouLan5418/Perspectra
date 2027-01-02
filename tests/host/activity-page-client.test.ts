import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { ACTIVITY_PAGE_CLIENT } from '../../apps/host/src/runtime/activity-page-client.ts'

it('only offers mail actions to an opted-in page and keeps each contact’s read position separate', () => {
  const sms = (id: string, bindingId: string) => ({
    id,
    kind: 'interact',
    target: { kind: 'character', id: 'peer', name: '林澄' },
    action: { parameters: { bindingId } },
  })
  const run = (mailbox: boolean, sceneInteractions?: string[], readMessageIds = ['first']) =>
    runInNewContext(
      ACTIVITY_PAGE_CLIENT +
        '\n;({ actions: pageActions().map(o=>o.id), mailbox: boundPage().mailbox ? pageMailbox() : null })',
      {
        window: { addEventListener() {} },
        init: { activityPages: { home: { mailbox, sceneInteractions } }, readMessageIds },
        playerView: {
          activity: { key: 'home', id: 'instance', active: true },
          status: 'ready',
          scene: { recipients: [{ id: 'peer' }] },
          actions: [
            sms('send', 'experiment:message'),
            sms('gift', 'give'),
            { ...sms('invite', 'gameplay'), messageAttachment: true },
            { ...sms('in-person', 'gameplay'), action: { parameters: { definitionRef: { id: 'dream:invite-here' } } } },
            {
              ...sms('off-scene', 'gameplay'),
              target: { kind: 'character', id: 'summer' },
              action: { parameters: { definitionRef: { id: 'dream:invite-here' } } },
            },
          ],
          messages: [
            { id: 'first', seq: 1, outgoing: false, text: '周末见', contactId: 'peer', name: '林澄' },
            { id: 'second', seq: 2, outgoing: false, text: '谱子收好了', contactId: 'summer', name: '林遥' },
          ],
        },
      },
    )
  expect(run(false)).toEqual({ actions: [], mailbox: null })
  expect(run(false, ['dream:invite-here']).actions).toEqual(['in-person'])
  const enabled = run(true)
  expect(enabled.actions).toEqual(['send', 'invite'])
  expect(enabled.mailbox.readThrough).toEqual({ peer: 1 })
  expect(run(true, undefined, ['second']).mailbox.readThrough).toEqual({ summer: 2 })
  expect(enabled.mailbox.contacts.map((c: { id: string }) => c.id)).toEqual(['peer', 'summer'])
  expect(enabled.mailbox.messages[0]).not.toHaveProperty('id')
})

it('submits the current activity option once and retires the page port on leaving', async () => {
  const view = {
    status: 'ready',
    expression: { speech: 'free' },
    scene: { locationId: 'field', recipients: [{ id: 'peer', name: '林澄' }] },
    history: [
      { seq: 1, speaker: '林澄', text: '上次的聊天', sceneSpeech: true },
      { seq: 2, speaker: '收件人', text: '飞讯私信' },
      { seq: 3, speaker: '活动结果', text: '活动回执', sceneNotice: true },
      { seq: 4, speaker: '林澄', text: '我再试一次。', sceneSpeech: true, player: false },
    ],
    activity: { key: 'read-note', id: 'instance-1', active: true, revision: 1, public: {} },
    actions: [
      { id: 'opt-1', kind: 'activity', target: { kind: 'activity', id: 'read-note' }, action: { parameters: {} } },
      {
        id: 'pick',
        label: '登记拾取',
        kind: 'interact',
        activityBinding: { key: 'read-note', id: 'collect' },
        target: { kind: 'item', id: 'entity:cup' },
        action: {
          parameters: { definitionRef: { id: 'status:take', version: 1 }, arguments: { privateRoute: 'local' } },
        },
      },
      {
        id: 'wrong',
        kind: 'interact',
        activityBinding: { key: 'another', id: 'collect' },
        target: { kind: 'item', id: 'entity:cup' },
        action: { parameters: { definitionRef: { id: 'status:take', version: 1 } } },
      },
    ],
  }
  const ctx = {
    window: { addEventListener: vi.fn() },
    playerView: view,
    stageOpen: true,
    stageFailed: null,
    stageSession: 'instance-1',
    init: {
      activityPages: { 'read-note': { html: 'activities/note.html', sceneChat: true } },
      capabilities: ['perform', 'speak', 'history'],
    },
    child: { contentWindow: {}, style: {}, remove: vi.fn() },
    frame: { inert: true },
    currentNotice: null,
    crypto,
    clearTimeout,
    publicApi: vi.fn(async () => view),
    applyView: vi.fn(),
  }
  const dispose: () => void = runInNewContext(
    ACTIVITY_PAGE_CLIENT +
      `
    pageFrame = child
    pageEntry = JSON.stringify(['read-note', 'instance-1', 'activities/note.html'])
    pageMount = 'test-mount'
    sceneStart = 1
    chatLocation = 'field'
    ;() => clearPage()
    `,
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
    data: { type: 'activity-page-ready', mount: 'test-mount' },
  })
  const projection = port.postMessage.mock.calls[0]![0].view
  expect(projection.dialogue).toEqual([{ seq: 4, speaker: '林澄', text: '我再试一次。', player: false }])
  expect(projection.canSpeak).toBe(true)
  expect(projection.actions[0]).not.toHaveProperty('action')
  expect(projection.actions.map((a: { id: string }) => a.id)).toEqual(['opt-1', 'pick'])
  expect(projection.actions[1]).toMatchObject({ operation: 'activity:collect', label: '登记拾取' })
  expect(JSON.stringify(projection.actions[1])).not.toContain('privateRoute')
  const submit = (optionId = 'opt-1') =>
    port.onmessage!({
      data: {
        type: 'perform',
        requestId: 'click',
        optionId,
        identity: projection.identity,
        args: {},
      },
    })
  await submit('unavailable')
  expect(ctx.publicApi).not.toHaveBeenCalled()
  await Promise.all([submit(), submit()])
  expect(ctx.publicApi).toHaveBeenCalledTimes(1)
  expect(ctx.publicApi).toHaveBeenCalledWith('action', expect.objectContaining({ payload: { optionId: 'opt-1' } }))
  const speak = () =>
    port.onmessage!({
      data: {
        type: 'speak',
        requestId: 'talk',
        identity: projection.identity,
        text: '/move 只是台词',
        scope: 'private',
      },
    })
  await speak()
  expect(ctx.publicApi).toHaveBeenCalledWith(
    'action',
    expect.objectContaining({
      operation: 'speak',
      payload: { text: '/move 只是台词', scope: 'scene_public' },
    }),
  )
  ctx.init.activityPages['read-note'].sceneChat = false
  await speak()
  ctx.init.activityPages['read-note'].sceneChat = true
  view.expression.speech = 'none'
  await speak()
  expect(ctx.publicApi).toHaveBeenCalledTimes(2)
  view.activity.revision++
  await submit()
  expect(port.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'result', ok: false }))
  dispose()
  expect(port.close).toHaveBeenCalledOnce()
  await submit()
  expect(ctx.publicApi).toHaveBeenCalledTimes(2)
})
