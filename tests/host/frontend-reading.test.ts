import { expect, it } from 'vitest'
import { runInNewContext } from 'node:vm'
import { createReadingPlayback } from '../../packages/frontend/src/reading-playback.ts'
import { DEFAULT_PAGE, DEFAULT_SCRIPT } from '../../packages/frontend/src/default-template.ts'
import { playerViewPatch } from '../../packages/frontend/src/player-view.ts'
import { HOST_ACTIVITY_PAGE } from '../../apps/host/src/runtime/host-page.ts'
import { FrontendActions, projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import type { HostState } from '../../apps/host/src/runtime/http-server.ts'
import { brandId, type CharacterView } from '@perspectra/sdk/contracts'
import { playerTranscript, sceneChangedAt } from '../../apps/host/src/runtime/player-transcript.ts'

const line = (seq: number, text: string) => ({ seq, speaker: 'GPT-6', text, player: false })
it('keeps same-name and remote speaker identities from authorized observations through segmented reading', () => {
  const player = brandId('character:player', 'CharacterId'),
    local = brandId('character:local', 'CharacterId'),
    remote = brandId('character:remote', 'CharacterId')
  const view = {
    observations: [
      {
        sourceSeq: 1,
        value: {
          content: {
            status: 'accepted',
            speech: { characterId: local, segments: [{ type: 'speech', text: '我在这里。' }] },
          },
        },
      },
      {
        sourceSeq: 2,
        value: {
          content: {
            status: 'accepted',
            speech: {
              characterId: remote,
              medium: '电话',
              segments: [
                { type: 'narration', text: '电话里传来声音。' },
                { type: 'speech', text: '我在远处。' },
              ],
            },
          },
        },
      },
      {
        sourceSeq: 3,
        value: {
          content: {
            status: 'accepted',
            actorId: local,
            actionType: 'interact',
            activity: {},
            resultDescription: '活动结束。',
          },
        },
      },
    ],
  } as unknown as CharacterView
  const transcript = playerTranscript(
    view,
    new Map([
      [local, '同名角色'],
      [remote, '同名角色'],
    ]),
    player,
  )
  const state: HostState = {
    busy: false,
    paused: false,
    error: false,
    phaseLabel: '',
    notice: '',
    debug: {},
    transcript,
    world: {
      title: '测试',
      playerName: '玩家',
      npcNames: [],
      currentScene: {
        locationName: '房间',
        presentNpcNames: ['同名角色'],
        recipients: [{ id: local, name: '同名角色' }],
      },
    },
  }
  const projected = projectPlayerView(state),
    reading = createReadingPlayback()
  expect(projected.history.map(row => row.speakerId)).toEqual([local, remote, undefined])
  expect(projected.history[1]?.speaker).toBe('同名角色（电话）')
  reading.update(projected.history.slice(0, 1))
  expect(reading.current()?.speakerId).toBe(local)
  reading.advance()
  reading.update(projected.history)
  expect(reading.current()).toMatchObject({ speakerId: remote, type: 'narration', segmentIndex: 0 })
  reading.advance()
  expect(reading.current()).toMatchObject({ speakerId: remote, type: 'speech', segmentIndex: 1 })
  expect(projected.scene?.recipients.map(person => person.id)).toEqual([local])
  reading.advance()
  expect(reading.current()?.speakerId).toBeUndefined()
})
it('keeps reading independent of repeated snapshots and later committed publications', () => {
  const reading = createReadingPlayback()
  reading.update([
    line(1, '旧记录'),
    {
      ...line(2, '最新'),
      segments: [
        { type: 'narration', text: '抬起头' },
        { type: 'speech', text: '你好' },
      ],
    },
  ])
  expect(reading.current()?.text).toBe('抬起头')
  reading.advance()
  reading.update([
    line(1, '旧记录'),
    {
      ...line(2, '最新'),
      segments: [
        { type: 'narration', text: '抬起头' },
        { type: 'speech', text: '你好' },
      ],
    },
  ])
  expect(reading.current()?.text).toBe('你好')
  reading.skip()
  expect(reading.pending()).toBe(false)
  reading.update([
    line(1, '旧记录'),
    {
      ...line(2, '最新'),
      segments: [
        { type: 'narration', text: '抬起头' },
        { type: 'speech', text: '你好' },
      ],
    },
    line(3, '后续结果'),
  ])
  expect(reading.current()?.text).toBe('后续结果')
  expect(reading.remaining()).toBe(1)
})
it('replaces candidate playback at the common prefix without mixing old replies', () => {
  const reading = createReadingPlayback()
  reading.update([line(1, '玩家输入'), line(2, '候选 A')])
  reading.skip()
  reading.update([line(1, '玩家输入'), line(2, '候选 B'), line(3, '候选 B 后续')])
  expect(reading.current()?.text).toBe('候选 B')
  reading.advance()
  expect(reading.current()?.text).toBe('候选 B 后续')
  reading.update([])
  expect(reading.pending()).toBe(false)
  expect(reading.current()).toBeUndefined()
})
it('embeds a self-contained browser controller without transpiler helpers', () => {
  const controller = DEFAULT_SCRIPT.slice(
    DEFAULT_SCRIPT.indexOf('const playback=') + 'const playback='.length,
    DEFAULT_SCRIPT.indexOf(';\n const api='),
  )
  const reading = runInNewContext(controller, { structuredClone }) as ReturnType<typeof createReadingPlayback>
  reading.update([line(1, '你好')])
  expect(reading.current()?.text).toBe('你好')
  reading.advance()
  expect(reading.pending()).toBe(false)
})
it('holds scene membership while reading and flushes the latest authorized snapshot on skip', () => {
  const reading = createReadingPlayback()
  const before = { locationName: '图书馆', visibleCharacters: ['GPT-6'], recipients: [] }
  const after = { locationName: '长廊', visibleCharacters: [], recipients: [] }
  reading.update([line(1, '先说话')])
  expect(reading.stageScene(before)).toEqual(before)
  reading.update([line(1, '先说话'), line(2, '行动结果'), line(3, '后续对白')])
  expect(reading.stageScene(after)).toEqual(before)
  reading.advance()
  expect(reading.stageScene(after)).toEqual(before)
  reading.skip()
  expect(reading.stageScene(after)).toEqual(after)
})
it('changes place and people when the reader reaches the line where they changed, not before', () => {
  const reading = createReadingPlayback()
  const before = { locationName: '客厅', visibleCharacters: ['Claude'], recipients: [] }
  // DeepSeek walked in with the event at seq 3; the line about it is the third one.
  const after = { changedAt: 3, locationName: '客厅', visibleCharacters: ['Claude', 'DeepSeek'], recipients: [] }
  reading.update([line(1, '先说话')])
  expect(reading.stageScene(before)).toEqual(before)
  reading.update([
    line(1, '先说话'),
    line(2, 'Claude 的回答'),
    line(3, '（DeepSeek 走进客厅。）'),
    line(4, 'DeepSeek 开口'),
  ])
  expect(reading.stageScene(after)).toEqual(before)
  reading.advance()
  expect(reading.current()?.text).toBe('Claude 的回答')
  expect(reading.stageScene(after)).toEqual(before)
  reading.advance()
  expect(reading.current()?.text).toBe('（DeepSeek 走进客厅。）')
  expect(reading.stageScene(after)).toEqual(after)
})
it('dates a scene change by the last arrival or departure where the player is', () => {
  const at = (seq: number, eventType: string, data: object) => ({ seq, eventType, data })
  const events = [
    at(1, 'character.created', { characterId: 'character:player', locationId: 'location:a' }),
    at(2, 'character.created', { characterId: 'character:claude', locationId: 'location:a' }),
    at(3, 'character.created', { characterId: 'character:glm', locationId: 'location:b' }),
    at(4, 'character.speak', { characterId: 'character:claude', text: '你好' }),
    at(5, 'character.moved', { characterId: 'character:glm', toLocationId: 'location:a' }),
    at(6, 'character.speak', { characterId: 'character:glm', text: '我来了' }),
  ]
  expect(sceneChangedAt(events, 'character:player')).toBe(5)
  // Someone moving between other rooms does not change the player's scene.
  expect(
    sceneChangedAt(
      [...events, at(7, 'character.moved', { characterId: 'character:gpt', toLocationId: 'location:c' })],
      'character:player',
    ),
  ).toBe(5)
  expect(
    sceneChangedAt(
      [...events, at(8, 'character.moved', { characterId: 'character:player', toLocationId: 'location:b' })],
      'character:player',
    ),
  ).toBe(8)
})
it('invalidates held scene data when history is replaced by a different candidate', () => {
  const reading = createReadingPlayback()
  const a = { locationName: '候选 A 场景', visibleCharacters: ['GPT-6'], recipients: [] }
  const b = { locationName: '候选 B 场景', visibleCharacters: ['Claude'], recipients: [] }
  reading.update([line(1, '候选 A')])
  reading.stageScene(a)
  reading.update([line(1, '候选 B')])
  expect(reading.current()?.text).toBe('候选 B')
  expect(reading.stageScene(b)).toEqual(b)
})
it('can invalidate a candidate scene even when the visible dialogue is identical', () => {
  const reading = createReadingPlayback()
  const a = { locationName: '图书馆', visibleCharacters: ['GPT-6'], recipients: [] }
  const b = { locationName: '长廊', visibleCharacters: [], recipients: [] }
  reading.update([line(1, '再见')])
  reading.stageScene(a)
  reading.update([line(1, '再见')])
  reading.invalidateScene()
  expect(reading.current()?.text).toBe('再见')
  expect(reading.stageScene(b)).toEqual(b)
})
it('projects only the current player expression policy and patches permission changes', () => {
  const state: HostState = {
    busy: false,
    paused: false,
    error: false,
    phaseLabel: '',
    notice: '',
    world: { title: '测试', playerName: '玩家', npcNames: [] },
    transcript: [],
    debug: {},
    activity: {
      title: '活动',
      id: 'activity',
      revision: 1,
      participants: ['player'],
      game: { active: true, turn: 'player', public: {}, private: { answer: 42 } },
      policy: { speech: 'choices', speechChoices: ['接受', '拒绝'], narration: false, internalSecret: 'secret' },
    },
  }
  const before = projectPlayerView(state)
  expect(before.expression).toEqual({ speech: 'choices', speechChoices: ['接受', '拒绝'], narration: false })
  expect(JSON.stringify(before)).not.toContain('secret')
  // Host state is already scoped to the player, so its `private` is the player's own record and is shown as such.
  expect(before.activity?.private).toEqual({ answer: 42 })
  const after = projectPlayerView({ ...state, activity: { ...state.activity, game: { active: false, public: {} } } })
  expect(playerViewPatch(before, after)).toHaveProperty('expression', {
    speech: 'free',
    speechChoices: [],
    narration: true,
  })
})
/** A pure helper embedded in the default stage script, evaluated on its own like the reading controller. */
const embedded = (name: string, next: string) =>
  runInNewContext(
    DEFAULT_SCRIPT.slice(
      DEFAULT_SCRIPT.indexOf(' const ' + name + '=') + (' const ' + name + '=').length,
      DEFAULT_SCRIPT.indexOf(';\n const ' + next + '='),
    ),
  )
it('unlocks only the request whose committed action ID appears in the public progress view', () => {
  const start = DEFAULT_SCRIPT.indexOf(' function committedInput(')
  const end = DEFAULT_SCRIPT.indexOf('\n function render(view)', start)
  expect(start).toBeGreaterThan(0)
  const committedInput = runInNewContext('(' + DEFAULT_SCRIPT.slice(start, end).trim() + ')') as (
    view: { inputProgress?: { actionId: string; committed: true }; canInterrupt?: boolean },
    request: { actionId: string },
  ) => boolean

  expect(
    committedInput({ inputProgress: { actionId: 'action:current', committed: true } }, { actionId: 'action:current' }),
  ).toBe(true)
  expect(
    committedInput({ inputProgress: { actionId: 'action:other', committed: true } }, { actionId: 'action:current' }),
  ).toBe(false)
  expect(committedInput({ canInterrupt: true }, { actionId: 'action:current' })).toBe(false)
})

it('offers required and optional structured parameters in the action index', () => {
  const start = DEFAULT_SCRIPT.indexOf(' function describeIndexInputs(')
  const end = DEFAULT_SCRIPT.indexOf('\n function indexButton(', start)
  const describe = runInNewContext('(' + DEFAULT_SCRIPT.slice(start, end).trim() + ')', {
    publicText: (value: unknown) => (typeof value === 'string' ? value : ''),
    indexFieldLabels: {},
  })
  const option = {
    argumentSchema: {
      required: ['pattern'],
      properties: {
        pattern: { type: 'object', title: '图样' },
        accents: { type: 'array', title: '配色', default: [] },
      },
    },
  }
  expect(describe(option, { people: [] })).toEqual({ fields: { pattern: '图样', accents: '配色' }, recipients: [] })
})
it("lists an activity's public state and then what only the player knows", () => {
  const start = DEFAULT_SCRIPT.indexOf(' const activityRows=') + ' const activityRows='.length
  const activityRows = runInNewContext(
    '(' + DEFAULT_SCRIPT.slice(start, DEFAULT_SCRIPT.indexOf('\n // Keep statusRows', start)).trim().slice(0, -1) + ')',
    {
      readableCharacter: (id: string) => (id === 'character:friend' ? { name: '留守者' } : undefined),
    },
  ) as (shown: unknown, own: unknown) => { label: string; value: string; own: boolean }[]
  expect(
    activityRows(
      { statusText: '第 1 夜', 存活: ['玩家', 'GPT'], 第几天: 1, 票型: null, nested: { a: 1 } },
      { 身份: '狼人', 狼同伴: 'GLM', 验人记录: ['第 1 夜：GPT 是好人'], 轮到你: true },
    ),
  ).toEqual([
    { label: '存活', value: '玩家、GPT', own: false },
    { label: '第几天', value: '1', own: false },
    { label: '身份', value: '狼人', own: true },
    { label: '狼同伴', value: 'GLM', own: true },
    { label: '验人记录', value: '第 1 夜：GPT 是好人', own: true },
    { label: '轮到你', value: '是', own: true },
  ])
  expect(activityRows({}, undefined)).toEqual([])
  expect(activityRows({ invitee: 'character:friend', inviter: 'character:outside' }, undefined)).toEqual([
    { label: '受邀角色', value: '留守者', own: false },
  ])
})
it('distinguishes authorized responders from ordinary processing without naming them', () => {
  // Naming the responder would reveal who acts in hidden turns, such as who is awake at night in werewolf.
  const start = DEFAULT_SCRIPT.indexOf(' const statusText=') + ' const statusText='.length
  const statusText = runInNewContext(DEFAULT_SCRIPT.slice(start, DEFAULT_SCRIPT.indexOf(';\n', start))) as (
    view: unknown,
    reading: boolean,
  ) => string
  expect(statusText({ status: 'busy', responders: ['GPT', 'Claude'] }, false)).toBe('角色正在回应')
  expect(statusText({ status: 'busy', responders: ['GPT'], canInterrupt: true }, false)).toBe('角色正在回应')
  expect(statusText({ status: 'busy' }, false)).toBe('正在处理')
  expect(statusText({ status: 'busy', canInterrupt: true }, false)).toBe('正在处理')
  expect(statusText({ status: 'ready' }, true)).toBe('阅读中')
  expect(DEFAULT_SCRIPT).not.toContain('responders.join')
})
it('renders the status panel with labels and values and marks stale ones as last confirmed', () => {
  const statusRows = embedded('statusRows', 'roundTools') as (
    view: unknown,
  ) => { holder: string; items: { label: string; value: string; note: string }[] }[]
  const rows = statusRows({
    player: { name: '玩家' },
    statusBar: [
      { key: 'time', label: '时间', holderId: null, value: 10, current: true },
      {
        key: 'money',
        label: '余额',
        holderId: 'character:player',
        holderName: '玩家',
        self: true,
        value: 100,
        current: false,
      },
      { key: 'hp', label: '生命', holderId: 'character:companion', holderName: '阿七', value: 15, current: true },
      { key: 'armed', label: '持械', holderId: 'character:companion', holderName: '阿七', value: false, current: true },
    ],
  })
  expect(rows).toEqual([
    { holder: '世界', items: [{ label: '时间', value: '10', note: '' }] },
    { holder: '你', items: [{ label: '余额', value: '100', note: '上次确认' }] },
    {
      holder: '阿七',
      items: [
        { label: '生命', value: '15', note: '' },
        { label: '持械', value: '否', note: '' },
      ],
    },
  ])
  expect(statusRows({ player: { name: '玩家' } })).toEqual([])
  expect(
    statusRows({
      statusBar: [{ label: '委托', holderId: null, value: { stages: ['done'], reward: null }, current: true }],
    }),
  ).toEqual([{ holder: '世界', items: [{ label: '委托', value: '{"stages":["done"],"reward":null}', note: '' }] }])
  // A large composite value is shortened on the stage; the SDK view keeps the whole value.
  const notes = { notes: Array.from({ length: 40 }, (_, i) => '记录' + i) }
  const shown = statusRows({ statusBar: [{ label: '委托', holderId: null, value: notes, current: true }] })[0]!
    .items[0]!.value
  expect(Array.from(shown)).toHaveLength(121)
  expect(shown).toBe(Array.from(JSON.stringify(notes)).slice(0, 120).join('') + '…')
  expect(DEFAULT_SCRIPT).toContain("node('status-bar')")
})
it('keeps an NPC that shares the player name apart from the player in the status panel', () => {
  const statusRows = embedded('statusRows', 'roundTools') as (
    view: unknown,
  ) => { holder: string; items: { label: string; value: string; note: string }[] }[]
  expect(
    statusRows({
      player: { name: '小明' },
      statusBar: [
        { key: 'money', label: '余额', holderId: 'character:twin', holderName: '小明', value: 5, current: true },
        {
          key: 'money',
          label: '余额',
          holderId: 'character:player',
          holderName: '小明',
          self: true,
          value: 100,
          current: true,
        },
      ],
    }),
  ).toEqual([
    { holder: '小明', items: [{ label: '余额', value: '5', note: '' }] },
    { holder: '你', items: [{ label: '余额', value: '100', note: '' }] },
  ])
})
it('lifts text messages out of the action drawer into their own composer button and panel', () => {
  const source = DEFAULT_SCRIPT.slice(
    DEFAULT_SCRIPT.indexOf('function isMessage('),
    DEFAULT_SCRIPT.indexOf('\n let messageOptions'),
  )
  const isMessage = runInNewContext('(' + source + ')') as (option: unknown) => boolean
  const option = (bindingId: string) => ({ action: { actionType: 'interact', parameters: { bindingId } } })
  expect(isMessage(option('experiment:message'))).toBe(true)
  expect(isMessage(option('base:hold-hand'))).toBe(false)
  expect(isMessage({ action: { actionType: 'move', parameters: { locationId: 'location:a' } } })).toBe(false)
  expect(DEFAULT_PAGE).toContain('id="composer-message"')
  expect(DEFAULT_PAGE).toContain('id="message-panel"')
})
it('automatically starts the configured opening, queues it ahead of reading, and does not restart it', () => {
  expect(() => new Function(DEFAULT_SCRIPT)).not.toThrow()
  const start = DEFAULT_SCRIPT.indexOf(' function scheduleOpening(){')
  const end = DEFAULT_SCRIPT.indexOf('\n function canReplyNow(){', start)
  expect(start).toBeGreaterThan(0)
  const code = DEFAULT_SCRIPT.slice(start, end)
  const sent: string[] = [],
    timers: (() => void)[] = []
  let reading = false
  const startAction = {
    id: 'start',
    target: { id: 'prologue' },
    action: { parameters: { definitionRef: { id: 'host:activity-start' } } },
  }
  const nextAction = {
    id: 'next',
    target: { id: 'prologue' },
    action: { parameters: { definitionRef: { id: 'activity:next' } } },
  }
  const button = { setAttribute() {}, classList: { add() {}, toggle() {} } }
  const context = {
    stageConfig: { autoplay: { activity: 'prologue', operation: 'next' } },
    latest: {
      status: 'ready',
      activities: [{ key: 'prologue', active: false, phase: 'not-started' }],
      actions: [startAction],
    },
    openingSeen: false,
    openingPreviousAuto: false,
    openingHalted: false,
    openingRetried: '',
    openingConfirmed: new Set<string>(),
    openingTimer: null as unknown,
    connected: true,
    composerExpanded: true,
    auto: false,
    posting: false,
    pending: null,
    node: (id: string) => (id === 'save-dialog' ? { open: false } : button),
    document: { querySelector: () => null },
    playback: { pending: () => reading },
    scheduleAuto: () => {},
    setTimeout: (fn: () => void) => {
      timers.push(fn)
      return timers.length
    },
    send: (_method: string, payload: { optionId: string }, readingAhead?: boolean) => {
      expect(readingAhead).toBe(true)
      sent.push(payload.optionId)
    },
  }
  // The page routes every auto-read change through setAuto; here it only flips the flag the sliced code reads.
  Object.assign(context, { setAuto: (value: boolean) => (context.auto = value) })
  const schedule = runInNewContext(code + ';scheduleOpening', context) as () => void
  schedule()
  expect(timers).toHaveLength(0)
  expect(context.auto).toBe(false)
  context.composerExpanded = false
  schedule()
  context.composerExpanded = true
  timers.shift()!()
  expect(sent).toEqual([])
  context.composerExpanded = false
  schedule()
  timers.shift()!()
  expect(sent).toEqual(['start'])
  expect(context.auto).toBe(true)
  context.latest = {
    status: 'ready',
    activities: [{ key: 'prologue', active: true, phase: 'prologue' }],
    actions: [nextAction],
  }
  // Unread text does not hold the opening back: the next step is queued while the player reads.
  reading = true
  context.auto = false
  schedule()
  expect(timers).toHaveLength(0)
  context.auto = true
  schedule()
  timers.shift()!()
  expect(sent).toEqual(['start', 'next'])
  reading = false
  const retryAction = {
    id: 'retry',
    target: { id: 'prologue' },
    action: { parameters: { definitionRef: { id: 'host:activity-retry' } } },
  }
  context.latest = {
    status: 'ready',
    activities: [{ key: 'prologue', active: true, phase: 'prologue' }],
    actions: [retryAction],
  }
  schedule()
  timers.shift()!()
  expect(sent).toEqual(['start', 'next', 'retry'])
  context.latest = { status: 'ready', activities: [{ key: 'prologue', active: false, phase: 'finished' }], actions: [] }
  schedule()
  expect(context.auto).toBe(false)
  schedule()
  expect(timers).toHaveLength(0)
})

it('stops the opening on an error view after one retry, and resumes once the player turns auto-read back on', () => {
  const start = DEFAULT_SCRIPT.indexOf(' function scheduleOpening(){')
  const end = DEFAULT_SCRIPT.indexOf('\n function canReplyNow(){', start)
  const code = DEFAULT_SCRIPT.slice(start, end)
  const sent: string[] = [],
    timers: (() => void)[] = []
  const option = (id: string, definition: string) => ({
    id,
    target: { id: 'prologue' },
    action: { parameters: { definitionRef: { id: definition } } },
  })
  const retry = option('retry', 'host:activity-retry'),
    next = option('next', 'activity:next')
  const running = (status: string, actions: unknown[]) => ({
    status,
    activities: [{ key: 'prologue', active: true, phase: 'prologue' }],
    actions,
  })
  const button = { setAttribute() {}, classList: { add() {}, toggle() {} } }
  const context = {
    stageConfig: { autoplay: { activity: 'prologue', operation: 'next' } },
    latest: running('error', [retry]),
    openingSeen: true,
    openingPreviousAuto: false,
    openingHalted: false,
    openingRetried: '',
    openingConfirmed: new Set<string>(),
    openingTimer: null as unknown,
    connected: true,
    composerExpanded: false,
    auto: true,
    posting: false,
    pending: null,
    node: (id: string) => (id === 'save-dialog' ? { open: false } : button),
    document: { querySelector: () => null },
    playback: { pending: () => false },
    scheduleAuto: () => {},
    setTimeout: (fn: () => void) => {
      timers.push(fn)
      return timers.length
    },
    send: (_method: string, payload: { optionId: string }) => sent.push(payload.optionId),
  }
  Object.assign(context, { setAuto: (value: boolean) => (context.auto = value) })
  const [schedule, resume] = runInNewContext(code + ';[scheduleOpening,resumeOpening]', context) as (() => void)[]
  // A failed character turn arrives as an error view; the opening asks once more instead of waiting forever.
  schedule!()
  timers.shift()!()
  expect(sent).toEqual(['retry'])
  // The same failure again: stop, turn auto-read off and leave the card to the player.
  schedule!()
  expect(context.openingHalted).toBe(true)
  expect(context.auto).toBe(false)
  expect(timers).toHaveLength(0)
  // An error with nothing to retry stops at once, too.
  Object.assign(context, { openingHalted: false, openingRetried: '', auto: true, latest: running('error', []) })
  schedule!()
  expect(context.openingHalted).toBe(true)
  expect(context.auto).toBe(false)
  // The player continues by hand and then turns auto-read back on: the opening carries on by itself.
  resume!()
  expect(context.openingHalted).toBe(false)
  expect(context.openingRetried).toBe('')
  Object.assign(context, { auto: true, latest: running('ready', [next]) })
  schedule!()
  timers.shift()!()
  expect(sent).toEqual(['retry', 'next'])
})

it.each([false, true])('returns focus to editing only for an explicitly suspended draft (restore=%s)', restore => {
  const start = DEFAULT_SCRIPT.indexOf(' function advance(')
  const end = DEFAULT_SCRIPT.indexOf('\n // Only one drawer', start)
  const playback = createReadingPlayback()
  playback.update([line(1, '当前对白')])
  const focused: string[] = []
  const context = {
    playback,
    resumeDraft: restore,
    composerExpanded: false,
    stageOpen: false,
    document: { querySelector: () => null },
    node: (id: string) => ({ open: false, focus: () => focused.push(id) }),
    updateAutoProgress() {},
    rememberReadItems() {},
    renderStage() {},
    controls() {},
  }
  runInNewContext(DEFAULT_SCRIPT.slice(start, end) + '\n advance(); advance();', context)
  expect(playback.pending()).toBe(false)
  expect(context.composerExpanded).toBe(restore)
  expect(context.resumeDraft).toBe(false)
  expect(focused).toEqual(restore ? ['input'] : [])
})

it('keeps available scene shortcuts visible when the player opens the reply editor', () => {
  const shortcuts = new Map(['activity-discover', 'move-toggle', 'nearby-toggle'].map(id => [id, { hidden: true }]))
  const start = DEFAULT_SCRIPT.indexOf(' function updateActionBar(')
  const end = DEFAULT_SCRIPT.indexOf('\n // Item controls', start)
  const update = runInNewContext('(' + DEFAULT_SCRIPT.slice(start, end).trim() + ')', {
    node: (id: string) => shortcuts.get(id),
    document: { activeElement: null },
    stageOpen: false,
    activityReadActive: true,
    moveReadOptions: [{ id: 'kitchen' }],
    itemReadView: { items: [{ where: 'here' }] },
    currentComponents: {},
    placeComponents() {},
  }) as (mode: string, disabled: boolean) => void
  for (const mode of ['reading', 'response']) {
    update(mode, false)
    expect([...shortcuts.values()].map(button => button.hidden)).toEqual([false, false, false])
  }
})

it('closes the open character menu and returns focus when its trigger is activated again', () => {
  const menu = { hidden: false, replaceChildren() {} }
  const trigger = {
    isConnected: true,
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    focus: () => (focused = true),
  }
  const attributes = new Map([['aria-expanded', 'true']])
  let focused = false
  const open = DEFAULT_SCRIPT.slice(
    DEFAULT_SCRIPT.indexOf(' function characterMenu('),
    DEFAULT_SCRIPT.indexOf(' function positionCharacterMenu('),
  )
  const close = DEFAULT_SCRIPT.slice(
    DEFAULT_SCRIPT.indexOf(' function closeCharacterMenu('),
    DEFAULT_SCRIPT.indexOf(" document.addEventListener('click',event=>{if(!node('character-menu')"),
  )
  runInNewContext(open + close + "\ncharacterMenu('claude', characterMenuAnchor)", {
    characterMenuAnchor: trigger,
    node: () => menu,
    readableCharacter: () => ({ name: 'Claude' }),
    syncDialogueControl() {},
  })
  expect(menu.hidden).toBe(true)
  expect(attributes.get('aria-expanded')).toBe('false')
  expect(focused).toBe(true)
})

it('enters the first readable nearby item and recovers focus by identity when that list changes', () => {
  const start = DEFAULT_SCRIPT.indexOf(' function focusNearbyItem(')
  const end = DEFAULT_SCRIPT.indexOf('\n function itemCard(', start)
  const focused: string[] = []
  const item = (id: string) => ({
    parentElement: { dataset: { itemId: id } },
    focus: () => focused.push(id),
    getBoundingClientRect: () => ({ top: 20, bottom: 64 }),
  })
  let rows = [item('entity:cup-a'), item('entity:cup-b')]
  const list = {
    querySelectorAll: () => rows,
    getBoundingClientRect: () => ({ top: 0, bottom: 120 }),
  }
  const close = { focus: () => focused.push('close') }
  const focusNearbyItem = runInNewContext('(' + DEFAULT_SCRIPT.slice(start, end).trim() + ')', {
    node: (id: string) => (id === 'nearby-list' ? list : close),
  }) as (previousId?: string) => void

  focusNearbyItem()
  focusNearbyItem('entity:cup-b')
  rows = [item('entity:lamp')]
  focusNearbyItem('entity:cup-b')
  rows = []
  focusNearbyItem()
  expect(focused).toEqual(['entity:cup-a', 'entity:cup-b', 'entity:lamp', 'close'])
})

// Exercise the generated shell's publication guard and template's request loop together.
// The input is a real projected start offer. The tiny runtime has a player turn after start.
function openingSession(
  finished = false,
  unread = finished,
  finale = 'finished',
  failRefresh = false,
  mode: 'choice' | 'sequence' | 'committed' | 'unknown' = 'choice',
) {
  const state = (active: boolean, revision = active ? 1 : finished ? 2 : 0, ended = finished): HostState => {
    const activity = {
      title: '序幕',
      activityKey: 'prologue',
      id: active || ended ? 'instance' : null,
      revision,
      participants: ['player'],
      game: { active, phase: active ? 'playing' : ended ? finale : 'not-started', turn: 'player' },
    }
    return {
      busy: false,
      paused: false,
      error: false,
      phaseLabel: '',
      notice: '',
      world: { title: '测试', playerName: '玩家', npcNames: [] },
      transcript: [],
      debug: {},
      activity,
      activities: [activity],
      availableActions:
        active && mode === 'sequence'
          ? [
              {
                actionType: 'interact',
                actionVersion: 1,
                interactions: [
                  {
                    label: '继续',
                    targetRef: { kind: 'character', id: 'player' },
                    bindingId: 'instance',
                    definitionRef: { id: 'activity:next', version: 1 },
                    arguments: { activityId: 'instance', revision },
                  },
                ],
              },
            ]
          : [],
    }
  }
  let current = state(false)
  const read = async () => current
  const executed: string[] = []
  const host = new FrontendActions({
    state: read,
    submit: read,
    pause: read,
    resume: read,
    close: async () => {},
    async perform(action, _line, _key, progress) {
      const id = (action.parameters.definitionRef as { id: string }).id
      if (mode === 'unknown') {
        progress?.step?.(0, 'unknown')
        throw new Error('Outcome unavailable')
      }
      executed.push(id)
      const revision = Number(current.activity!.revision) + 1
      current = id === 'activity:next' ? state(revision < 3, revision, revision === 3) : state(true)
      progress?.step?.(0, 'committed')
      if (mode === 'committed') throw new Error('Interrupted after commit')
      return current
    },
  })
  const initial = projectPlayerView(current)
  const timers: (() => void)[] = []
  const sent: string[] = []
  const errors: string[] = []
  const responseBasis = new WeakMap()
  const refresh = Promise.withResolvers<void>()
  const part = (from: string, to: string, source = DEFAULT_SCRIPT) => {
    const begin = source.indexOf(from),
      end = source.indexOf(to, begin)
    if (begin < 0 || end < 0) throw new Error('Missing generated handler ' + from)
    return source.slice(begin, end)
  }
  const shell = {
    epoch: 1,
    streamController: {},
    responseBasis,
    playerView: initial,
    init: { frontend: 'default' },
    syncStage() {},
    post() {
      stage.render(shell.playerView)
    },
  }
  const applyView = runInNewContext(
    part('  function applyView(', '  const actionByteLimit=', HOST_ACTIVITY_PAGE) + ';applyView',
    shell,
  )
  const api = {
    newActionId: () => 'action:' + sent.length,
    async request(operation: 'perform', payload: { optionId: string }, actionId: string) {
      sent.push(payload.optionId)
      const { epoch, streamController, playerView } = shell
      const action = {
        operation,
        payload: JSON.parse(JSON.stringify(payload)),
        actionId,
        requestId: 'request:' + sent.length,
      }
      try {
        const reply = await host.perform(action)
        responseBasis.set(reply, { epoch, streamController, playerView })
        applyView(reply)
        return reply
      } catch (error) {
        // The HTTP error carries the correlated receipt even when perform() throws.
        const actionReceipt = host.receiptFor(action)
        if (actionReceipt) {
          const uncertain = actionReceipt.steps.some(step => step.status === 'unknown')
          const retryable =
            !(error instanceof TypeError || error instanceof RangeError) && !actionReceipt.committed && !uncertain
          throw Object.assign(new Error('HTTP action failed'), { actionReceipt, retryable })
        }
        if (!(error instanceof TypeError)) throw error
        errors.push(error.message)
        throw Object.assign(error, { retryable: false })
      }
    },
    async getView() {
      const { epoch, streamController, playerView } = shell
      await refresh.promise
      if (failRefresh) throw new Error('GET lost')
      const reply = await host.view()
      responseBasis.set(reply, { epoch, streamController, playerView })
      applyView(reply)
      return shell.playerView
    },
  }
  const stage = runInNewContext(
    part(' const classifyReply=', ' const successFeedback=') +
      part(' let latest,posting=', ' let stageOpen=') +
      part(' let requestIssue=', ' function hasActiveActivity(') +
      part(' let composerExpanded=', ' const toastTimers=') +
      part(' function liveOption(', ' function actionGate(') +
      part(' function requestCopy(', ' async function checkResult(') +
      part(' function send(method,', " node('regenerate-round').onclick=") +
      part(' function scheduleOpening(){', ' function canReplyNow(){') +
      `function controls(){scheduleOpening()}
     function render(view){latest=view;controls()}
     function setAuto(value){auto=value}
     connected=true;
     ({render,send,halted:()=>openingHalted,issue:()=>requestIssue&&requestCopy(requestIssue)})`,
    {
      api,
      stageConfig: { autoplay: { activity: 'prologue', operation: 'next' } },
      playback: { pending: () => unread },
      document: { querySelector: () => null },
      node: () => ({ hidden: true, open: false }),
      drawer() {},
      battleReading: null,
      successFeedback: { clear() {}, bind() {} },
      sceneArtLoading: false,
      isMessage: () => false,
      setTimeout: (fn: () => void) => timers.push(fn),
    },
  )
  stage.render(initial)
  const start = initial.actions.find(a => a.target?.id === 'prologue')!.id
  const settle = () => new Promise<void>(resolve => setImmediate(resolve))
  return {
    sent,
    start,
    errors,
    executed,
    phase: () => projectPlayerView(current).activity?.phase,
    issue: stage.issue,
    halted: stage.halted,
    snapshot: () => applyView(structuredClone(initial)),
    tick: () => timers.shift()?.(),
    async flush() {
      refresh.resolve()
      await settle()
    },
    settle,
    manualStart() {
      unread = false
      stage.render(shell.playerView)
      stage.send('perform', { optionId: start })
    },
  }
}

it.each([
  { race: false, earlyRefresh: false },
  { race: true, earlyRefresh: true },
  { race: true, earlyRefresh: false },
])('sends the opening offer once (racing snapshot $race, early GET $earlyRefresh)', async ({ race, earlyRefresh }) => {
  const s = openingSession()
  s.tick()
  // A delayed SSE snapshot can have identical content but supersede the pending POST's basis.
  if (race) s.snapshot()
  await s.settle()
  if (earlyRefresh) await s.flush()
  s.tick() // Next browser timer, before or after the GET /view resolves.
  await s.flush()
  expect({ sent: s.sent, errors: s.errors, issue: s.issue() }).toEqual({ sent: [s.start], errors: [], issue: null })
})

it('leaves a finished opening available for manual replay without auto-starting behind unread text', async () => {
  const s = openingSession(true)
  s.tick()
  await s.flush()
  expect(s.sent).toEqual([])
})

it('accepts explicit manual replay after reading a finished opening', async () => {
  const s = openingSession(true, false)
  s.tick()
  await s.flush()
  expect(s.sent).toEqual([])
  s.manualStart()
  await s.settle()
  expect(s.sent).toEqual([s.start])
  expect(s.issue()).toBeNull()
})
it('does not infer an updated opening menu solely from an early commit notification', () => {
  const i = DEFAULT_SCRIPT.indexOf(' function committedInput('),
    j = DEFAULT_SCRIPT.indexOf('\n function render(view)', i)
  const evaluate = runInNewContext('(' + DEFAULT_SCRIPT.slice(i, j).trim() + ')', { posting: true })
  const latest = { inputProgress: { actionId: 'action:current', committed: true } }
  expect(evaluate(latest, { actionId: 'action:current', readingAhead: true })).toBe(false)
  expect(evaluate(latest, { actionId: 'action:current', readingAhead: false })).toBe(true)
})
it('does not automatically restart an ended graph while its last messages remain unread', async () => {
  const s = openingSession(true, true, 'ended')
  s.tick()
  await s.flush()
  expect(s.sent).toEqual([])
})
it('halts an acknowledged opening when the new menu cannot be refreshed', async () => {
  const s = openingSession(false, true, 'ended', true)
  s.tick()
  s.snapshot()
  await s.settle()
  await s.flush()
  s.tick()
  await s.settle()
  expect(s.sent).toEqual([s.start])
  expect(s.halted()).toBe(true)
  expect(s.issue()).toBeNull()
})
it('does not replay a confirmed opening when a delayed snapshot supersedes the GET basis', async () => {
  const s = openingSession()
  s.tick()
  await s.settle()
  s.snapshot()
  await s.flush()
  s.tick()
  await s.settle()
  expect({ sent: s.sent, errors: s.errors, issue: s.issue() }).toEqual({ sent: [s.start], errors: [], issue: null })
})

it('advances the same opening operation across revisions and ignores a late initial snapshot after completion', async () => {
  const s = openingSession(false, false, 'finished', false, 'sequence')
  for (let step = 0; step < 3; step++) {
    s.tick()
    await s.flush()
  }
  expect(s.executed).toEqual(['host:activity-start', 'activity:next', 'activity:next'])
  expect(s.phase()).toBe('finished')
  expect(new Set(s.sent).size).toBe(3)
  const completed = [...s.sent]
  // A first SSE snapshot can arrive after both POST and GET have already advanced the menu.
  s.snapshot()
  s.tick()
  await s.settle()
  expect({ sent: s.sent, errors: s.errors, issue: s.issue() }).toEqual({ sent: completed, errors: [], issue: null })
})

it('keeps a committed error receipt without resending the opening before the menu refresh', async () => {
  const s = openingSession(false, false, 'finished', false, 'committed')
  s.tick()
  await s.settle()
  s.tick()
  await s.settle()
  const beforeRefresh = [...s.sent]
  await s.flush()
  expect(s.executed).toEqual(['host:activity-start'])
  expect({ beforeRefresh, sent: s.sent, errors: s.errors, issue: s.issue()?.[0] }).toEqual({
    beforeRefresh: [s.start],
    sent: [s.start],
    errors: [],
    issue: '已确认提交',
  })
})

it('retains an unknown opening result for read-only confirmation without an automatic retry', async () => {
  const s = openingSession(false, false, 'finished', false, 'unknown')
  s.tick()
  await s.settle()
  s.snapshot()
  s.tick()
  await s.flush()
  s.tick()
  await s.settle()
  expect(s.sent).toEqual([s.start])
  expect(s.issue()?.[0]).toBe('结果未确认')
  expect(s.issue()?.[1]).toContain('请勿重发')
})
