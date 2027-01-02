import { it, expect } from 'vitest'
import { prepareToolCall } from '../chat/character-turn-call.ts'
import { FrozenContext } from './frozen.ts'
import type { CommittedTurn } from '../chat/turn-proposal.ts'
import { estimateRequestTokens } from '../chat/request-inspector.ts'
import type { ContextSourceRef, WorldJsonObject } from '@perspectra/sdk/contracts'
import { gameplaySections } from './gameplay-text.ts'

it('shares identical fresh values within one module and owner only, preserving stale and extra information', () => {
  const big = { secret: 'reference'.repeat(30) }
  const row = (holderId: string | null, key: string, value: unknown, current = true) => ({
    key,
    label: key + '说明',
    holderId,
    value,
    current,
  })
  const gameplay = [
    {
      moduleId: 'one',
      state: { public: { k: big, flag: false, qty: 0 }, self: { text: '', empty: null, v: 1 } },
      known: [
        row(null, 'k', big),
        row(null, 'flag', false),
        row(null, 'qty', 0),
        row('me', 'text', ''),
        row('me', 'empty', null),
        row('other', 'v', 1),
        row('me', 'v', 1, false),
        row('me', 'k', 'old'),
      ],
    },
    { moduleId: 'two', state: { public: { flag: true } }, known: [row(null, 'flag', false)] },
    { moduleId: 'custom', known: [{ extension: 'preserve' }] },
  ] as WorldJsonObject[]
  const original = structuredClone(gameplay)
  const { roster, current } = gameplaySections(gameplay, 'me')
  expect(gameplay).toEqual(original)
  expect(roster.split(big.secret)).toHaveLength(2)
  expect(roster).toContain(JSON.stringify(gameplay[2]))
  expect(roster).toContain('"self":{"v":1}')
  expect(roster).toContain('"public":{"flag":true}')
  expect(current.split('\n').sort()).toEqual(
    [
      '"one" 公共当前 "flag"（flag说明）=false',
      '"one" 公共当前 "qty"（qty说明）=0',
      '"one" 本人当前 "text"（text说明）=""',
      '"one" 本人当前 "empty"（empty说明）=null',
      '"one" 当前 "v"（v说明） "other"=1',
      '"one" 本人失效，仅上次确认 "v"（v说明） "me"=1',
      '"one" 本人当前 "k"（k说明） "me"="old"',
      '"two" 公共当前 "flag"（flag说明） null=false',
    ].sort(),
  )
})
it('keeps literal keys and separates expired rows from the current roster', () => {
  function render(who: string | null, points: number, stale = false) {
    const value = Object.fromEntries(
      ['a.b', 'b', 'c', 'd'].map((id, i) => [id, { title: '项目'.repeat(50), owner: i === 0 ? who : null }]),
    )
    const known = [
      { key: 'tasks', label: '任务', holderId: null, value, current: true },
      ...['a', 'b', 'c', 'd'].map(id => ({
        key: 'points',
        label: '关系',
        holderId: id,
        current: !(id === 'b' && stale),
        value: id === 'b' ? points : 0,
      })),
    ]
    return gameplaySections([{ moduleId: 'm', state: { public: { tasks: value } }, known }], 'actor')
  }
  const base = render(null, 0)
  const changed = render('private-name', 3)
  expect(changed.roster).toEqual(base.roster)
  expect(changed.current).toContain('"a.b"=["private-name"]，其余=[null]')
  expect(changed.current).toContain('"b"=3，其余=0')
  const lost = render(null, 4, true)
  expect(JSON.stringify(lost)).not.toMatch(/private-name|exceptions|holders/)
  expect(lost.current).toMatch(/失效.*"b"=4/)
  expect(lost.current).not.toContain('其余=0')
  expect(render(null, 0)).toEqual(base)
})

function directDialogue(
  softLimitTokens = 200000,
  serialize: (messages: { role: string; content: unknown }[]) => Record<string, unknown> = messages => ({ messages }),
) {
  const grants = new Map<number, ContextSourceRef>()
  const past = new Map<number, WorldJsonObject>()
  const dialogue = { session: Symbol() }
  let shortTermAfterSeq = 0
  const renderer = new FrozenContext({
    softLimitTokens,
    read: () => ({
      scope: 'player',
      shortTermAfterSeq,
      dialogue,
      sources: [...grants.values()],
      valid: refs => refs.every(ref => grants.has(ref.sourceSeq)),
      activeHabits: [],
      activeSentinels: [],
      changes: [],
      invalidated: false,
    }),
  })
  let seq = 0
  const add = (row: WorldJsonObject) => {
    grants.set(++seq, { sourceSeq: seq } as ContextSourceRef)
    past.set(seq, row)
  }
  function send(text: string, preset = 'closing', capacity?: number) {
    const speech = {
      characterId: 'player',
      scope: 'direct',
      addresseeIds: ['actor'],
      segments: [{ type: 'speech', text }],
    }
    const seqs = [...grants.keys()].filter(n => n > shortTermAfterSeq)
    const history = seqs.map(n => past.get(n))
    const input = {
      context: {
        character: { characterId: 'actor' },
        history,
        stimulus: [{ content: { speech } }],
        affordances: [],
        memories: [],
      },
      expressionOnly: true,
      continuation: false,
      canPerform: false,
      toolProtocolMode: 'native_multi',
    } as WorldJsonObject & { context: WorldJsonObject }
    const content = JSON.stringify(input)
    const messages = [
      { role: 'system', content: 'rules' },
      { role: 'user', content },
      { role: 'system', content: preset },
    ]
    const outcome: CommittedTurn = {}
    const plan = renderer.prepare(messages, { input, sections: [] }, 1, 'actor', seq, seqs, [], outcome)
    const combine = (choice: typeof plan.initial) => [...choice.messages, ...(choice.tail ?? [])]
    const payload = serialize(combine(plan.initial))
    const before = structuredClone(payload)
    const selected = plan.preflight(payload, capacity)
    selected.commit()
    expect(payload).toEqual(before)
    const { segments } = selected
    const wire = combine(selected.transport)
    expect(segments.requestTokens).toBe(estimateRequestTokens(JSON.stringify(serialize(wire))))
    const commit = (reply: string, stated = reply) => {
      add({
        kind: 'observed',
        content: { content: { status: 'accepted', actionType: 'speak', actorId: 'player', speech } },
      })
      add({ kind: 'self', content: { actionType: 'speak', segments: [{ type: 'speech', text: reply }] } })
      outcome.calls = [{ id: 'reply-' + seq, name: 'express', args: { segments: [{ type: 'speech', text: stated }] } }]
    }
    return { commit, segments, wire, logical: selected.messages, serialized: JSON.stringify(wire) }
  }
  return {
    send,
    grants,
    add,
    archive(through: number) {
      shortTermAfterSeq = through
    },
  }
}

it('drops archived exchanges despite valid grants, retains the raw overlap and resumes appending', () => {
  const { send, archive } = directDialogue()
  send('first').commit('archived reply')
  const second = send('recent')
  expect(second.segments.wireAppended).toBe(true)
  second.commit('retained reply')
  archive(2)
  const third = send('after archive')
  expect(third.segments.rotation).toBe('invalidated')
  expect(third.serialized).not.toMatch(/archived reply|first|reply-/)
  expect(third.serialized).toContain('retained reply')
  third.commit('recent answer')
  const fourth = send('newest')
  expect(fourth.wire.slice(0, -3)).toEqual(third.wire)
  expect(fourth.serialized).not.toContain('archived reply')
})

it('replays only granted exchanges and forgets the old wire when a source is revoked', () => {
  const { send, grants } = directDialogue()
  const first = send('sensitive')
  first.commit('confidential')
  const second = send('visible')
  expect(second.wire.slice(0, -3)).toEqual(first.wire)
  expect(second.logical).toHaveLength(3)
  expect(second.serialized).toContain('reply-2')
  second.commit('public')
  grants.delete(1)
  grants.delete(2)
  const third = send('next')
  expect(third.segments.rotation).toBe('invalidated')
  expect(third.serialized).not.toMatch(/sensitive|confidential|reply-/)
  expect(third.serialized).toContain('visible')
  expect(third.wire).toEqual(third.logical)
})

it('keeps the authorized window if the Host reply, new events or trailing preset disagree', () => {
  const { send, add } = directDialogue()
  send('first').commit('approved', 'unapproved replacement')
  const changed = send('second')
  expect(changed.serialized).toContain('approved')
  expect(changed.serialized).not.toMatch(/unapproved|reply-/)
  changed.commit('another')
  add({ kind: 'observed', content: { content: { text: 'other speaker' } } })
  const newEvent = send('third')
  expect(newEvent.wire).toEqual(newEvent.logical)
  expect(newEvent.serialized).toContain('other speaker')
  newEvent.commit('ok')
  const preset = send('fourth', 'different')
  expect(preset.wire).toEqual(preset.logical)
  expect(preset.serialized).not.toContain('closing')
})

it('drops only the optional transcript if the model fits the grant but not its expanded messages', () => {
  const sample = directDialogue()
  sample.send('first').commit('ok')
  const expanded = sample.send('second')
  const capacity = expanded.segments.requestTokens - 1
  const { send } = directDialogue()
  send('first').commit('ok')
  const full = send('second', 'closing', capacity)
  expect(expanded.segments.wireAppended).toBe(true)
  expect(full.segments.wireAppended).toBeUndefined()
  expect(full.wire).toEqual(full.logical)
  expect(full.segments.requestTokens).toBeLessThanOrEqual(capacity)
  full.commit('yes')
  const third = send('third')
  expect(third.segments.wireAppended).toBe(true)
  expect(third.wire.slice(0, -3)).toEqual(full.wire)
})

it('never replays the earlier transcript across a budget rotation', () => {
  const { send } = directDialogue(600)
  const first = send('small')
  expect(first.segments.requestTokens).toBeLessThan(600)
  first.commit('reply')
  const second = send('short')
  expect(second.wire).toHaveLength(6)
  second.commit('石'.repeat(700))
  const third = send('current')
  expect(third.segments.rotation).toBe('budget')
  expect(third.segments.requestTokens).toBeLessThanOrEqual(600)
  expect(third.wire).toEqual(third.logical)
  expect(third.serialized).not.toMatch(/reply-|石/)
})

it.each(['input', 'contents', 'messages'])('measures the actual %s envelope when dropping replay', key => {
  const { send } = directDialogue(200000, messages => {
    const user = (text: unknown) =>
      key === 'contents' ? { role: 'user', parts: [{ text }] } : { role: 'user', content: text }
    const opening = user(messages.find(m => m.role === 'user')!.content)
    // Responses can expand one assistant into multiple items. Google and Anthropic
    // can combine several results into one message. Neither has a fixed tail length.
    const appended = messages.some(m => m.role === 'assistant')
    const calls =
      key === 'input'
        ? [
            { type: 'function_call' },
            { type: 'function_call' },
            { type: 'function_call_output' },
            { type: 'function_call_output' },
          ]
        : [{ role: key === 'contents' ? 'model' : 'assistant' }, user('merged results')]
    return {
      system: 'rules',
      [key]: appended ? [opening, ...calls, user('长'.repeat(4000))] : [opening],
    }
  })
  send('first').commit('ok')
  const full = send('second', 'closing', 2000)
  expect(full.segments.wireAppended).toBeUndefined()
  expect(full.segments.rotation).toBe('append')
  expect(full.wire).toEqual(full.logical)
  full.commit('yes')
  expect(send('third').segments.wireAppended).toBe(true)
})

function fixture(limit = 200000, selectInput?: Parameters<ReturnType<FrozenContext['prepare']>['preflight']>[2]) {
  const grants = new Map<number, ContextSourceRef>()
  const renderer = new FrozenContext({
    softLimitTokens: limit,
    read: () => ({
      scope: 'actor',
      sources: [...grants.values()],
      activeHabits: [],
      activeSentinels: [],
      changes: [],
      invalidated: false,
      valid: () => true,
    }),
  })
  function render(
    through: number,
    rows: [number, string][],
    fields: WorldJsonObject = {},
    _focus = through,
    contract = 'rules',
  ) {
    const history = rows.map(([sourceSeq, text]) => {
      grants.set(sourceSeq, { sourceSeq } as ContextSourceRef)
      return { kind: 'observed', content: { content: { text } } }
    })
    const input = {
      context: {
        character: { characterId: 'actor' },
        history,
        stimulus: [{ content: { text: rows.at(-1)?.[1] ?? '' }, audienceHint: 'private' }],
        ...fields,
      },
    } as WorldJsonObject & { context: WorldJsonObject }
    const content = JSON.stringify(input)
    const messages = [
      { role: 'system', content: contract },
      { role: 'user', content },
    ]
    const plan = renderer.prepare(
      messages,
      { input, sections: [] },
      1,
      'actor',
      through,
      rows.map(r => r[0]),
      [],
    )
    expect(Object.isFrozen(plan.initial.messages)).toBe(true)
    expect(plan.initial.messages.every(Object.isFrozen)).toBe(true)
    const payload = { messages: plan.initial.messages }
    const original = structuredClone(payload)
    const selected = plan.preflight(payload, undefined, selectInput)
    expect(payload).toEqual(original)
    expect(messages[1]!.content).toBe(content)
    selected.commit()
    const wire = selected.messages[1]!.content
    expect(selected.segments.requestTokens).toBe(estimateRequestTokens(JSON.stringify({ messages: selected.messages })))
    return { wire, segments: selected.segments, context: selected.rendered.input.context as Record<string, any> }
  }
  return { render, grants }
}

it('keeps granted knowledge before growing history when a change in live state prevents message replay', () => {
  const { render } = fixture()
  const content = '固定的参考资料。'.repeat(500)
  const knowledge = { entries: [{ documentId: 'guide', content }] }
  const step = (n: number) => render(n, [[n, 'letter-' + n]], { knowledge, knownStatus: [{ key: 'time', value: n }] })
  const first = step(1)
  const second = step(2)
  const third = step(3)
  const end = first.wire.indexOf('\n【当前处境】')
  expect(first.wire.slice(0, end)).toContain(content)
  expect(second.wire.slice(0, end)).toBe(first.wire.slice(0, end))
  expect(third.wire.slice(0, third.wire.indexOf('letter-2'))).toBe(
    second.wire.slice(0, second.wire.indexOf('letter-2')),
  )
  expect(third.wire).toMatch(/letter-1.*固定的参考资料.*letter-2.*letter-3/s)
  expect(third.context.history).toHaveLength(3)
  expect(third.segments).toMatchObject({ rotation: 'append', baselineSeq: 1, deltaCount: 2 })
  expect(render(4, [[4, 'new']]).wire).not.toContain(content)
})

it('keeps the same prefix through activity entry, policy changes and exit without carrying old grants', () => {
  const { render } = fixture()
  const step = (seq: number, grants: WorldJsonObject) =>
    render(seq, [[seq, 'history-' + seq]], { knowledge: 'reference', ...grants })
  const ordinary = { turnQueries: [{ name: 'read_map' }], actionRules: [{ definition: 'outside' }] }
  const before = step(1, ordinary)
  const entered = step(2, { activity: { id: 'game', revision: 1 }, actionRules: [{ tool: 'play' }] })
  const muted = step(3, { activity: { id: 'game', revision: 2 }, actionRules: [] })
  const after = step(4, ordinary)
  const prefix = before.wire.slice(0, before.wire.indexOf('【当前处境】'))
  expect(prefix).toContain('reference')
  expect(prefix).not.toMatch(/read_map|outside/)
  for (const frame of [entered, muted, after]) {
    expect(frame.segments).toMatchObject({ rotation: 'append', epoch: 1 })
    expect(frame.wire.startsWith(prefix)).toBe(true)
  }
  expect(entered.wire).toMatch(/history-2.*play/s)
  expect(entered.wire).not.toMatch(/read_map|outside/)
  expect(muted.wire).not.toMatch(/read_map|outside|play/)
  expect(after.wire).toMatch(/history-2.*history-3.*history-4.*read_map.*outside/s)
  expect(after.wire).not.toMatch(/game|play/)
})

it('keeps an unchanged view ahead of activity updates, then yields that position to history on change', () => {
  const { render } = fixture()
  const send = (seq: number, name: string) =>
    render(seq, [[seq, 'row-' + seq]], { scene: { name }, activity: { id: 'play', revision: seq } })
  const first = send(1, 'old-room')
  const next = send(2, 'old-room')
  expect(next.wire.startsWith(first.wire.split('当前活动')[0]!)).toBe(true)
  expect(next.wire).toMatch(/old-room.*row-2.*当前活动/s)
  const moved = send(3, 'new-room')
  expect(moved.wire).not.toContain('old-room')
  expect(moved.wire).toMatch(/row-2.*row-3.*new-room/s)
  expect(send(4, 'new-room').wire).toMatch(/row-3.*row-4.*new-room/s)
})

it.each(['silence', 'public speech'])(
  'replays settled %s only within the same activity grant and never transfers its private view',
  mode => {
    const sources: ContextSourceRef[] = []
    const history: WorldJsonObject[] = []
    const segments = [{ type: 'speech', text: '我看到了。' }]
    const renderer = new FrozenContext({
      softLimitTokens: 20000,
      read: () => ({
        scope: 'actor',
        sources,
        activeHabits: [],
        activeSentinels: [],
        changes: [],
        invalidated: false,
        valid: () => true,
      }),
    })
    let seq = 0
    const send = (activity?: WorldJsonObject, locationId = 'room') => {
      const context = {
        character: { characterId: 'actor' },
        history: history.slice(),
        locationId,
        scene: { locationId },
        affordances: [{ actionType: 'move', destinations: [{ locationId: 'room' }, { locationId: 'hall' }] }],
        ...(activity && { activity }),
      }
      const input = {
        context,
        toolProtocolMode: 'native_multi',
        continuation: false,
        canPerform: mode === 'silence',
        expressionOnly: mode === 'public speech',
      }
      const messages = [
        { role: 'system', content: 'rules' },
        { role: 'user', content: '' },
      ]
      const outcome: CommittedTurn = {}
      const plan = renderer.prepare(
        messages,
        { input, sections: [] },
        1,
        'actor',
        ++seq,
        sources.map(s => s.sourceSeq),
        [],
        outcome,
      )
      const { messages: opening, tail = [] } = plan.initial
      const wire = [...opening, ...tail]
      const selected = plan.preflight({ messages: wire })
      selected.commit()
      if (mode === 'public speech') {
        outcome.calls = [{ id: 'reply-' + seq, name: 'express', args: { scope: 'scene_public', segments } }]
        sources.push({ sourceSeq: seq + 1 } as ContextSourceRef)
        history.push({ kind: 'self', content: { actionType: 'speak', segments } })
      } else outcome.calls = []
      return { wire: JSON.stringify(wire), appended: !!selected.segments.wireAppended }
    }
    const state = { id: 'game', revision: 1, game: { private: { value: 'previous-secret' } } }
    expect(send().appended).toBe(false)
    expect(send(state).appended).toBe(false)
    const continued = send(state)
    expect(continued.appended).toBe(true)
    if (mode === 'public speech') expect(continued.wire).toContain('reply-2')
    // Even a public move menu cannot erase a position change inside an activity.
    expect(send(state, 'hall').appended).toBe(false)
    expect(send(state).appended).toBe(false)
    const changed = send({ ...state, game: { private: {} } })
    expect(changed.appended).toBe(false)
    expect(changed.wire).not.toContain('previous-secret')
    expect(send(state).appended).toBe(false)
    expect(send({ ...state, revision: 2 }).appended).toBe(false)
    expect(send({ ...state, id: 'child', revision: 2 }).appended).toBe(false)
    const exit = send()
    expect(exit.appended).toBe(false)
    expect(exit.wire).not.toMatch(/previous-secret|child/)
  },
)

it('selects the current grant under pressure without mutating a rejected candidate', () => {
  let select = false
  let probes = 0
  const { render } = fixture(200000, (input, measure) => {
    if (!measure) return input
    probes++
    const fresh = measure()
    expect(fresh).toBeLessThan(input)
    return select ? fresh : input
  })
  const step = (i: number) =>
    render(i, [[i, 'memory-' + i]], { cognition: { status: 'state-' + i + '海'.repeat(200) } })
  step(1)
  const kept = step(2)
  expect(kept.segments.rotation).toBe('append')
  expect(kept.context.history).toHaveLength(2)
  expect(kept.wire).toContain('state-2')
  expect(kept.wire).not.toContain('state-1')
  select = true
  const fresh = step(3)
  expect(probes).toBe(2)
  expect(fresh.segments).toMatchObject({ rotation: 'budget', epoch: 2, baselineSeq: 3, deltaCount: 0 })
  expect(fresh.context.cognition.status).toContain('state-3')
  expect(fresh.wire).not.toMatch(/state-[12]|memory-[12]|replaceState/)
  expect(fresh.context.history).toHaveLength(1)
  expect(fresh.context.stimulus[0]).toEqual({ content: { text: 'memory-3' }, audienceHint: 'private' })
  select = false
  const after = step(4)
  expect(after.segments).toMatchObject({ rotation: 'append', epoch: 2, baselineSeq: 3, deltaCount: 1 })
  expect(after.context.history).toHaveLength(2)
  expect(after.wire).not.toMatch(/state-[123]/)
})
it('keeps history stable, shows the latest subjective view once and forgets revoked evidence', () => {
  const { render, grants } = fixture()
  const before = [{ perspective: 'relationship', text: '旧印象' }]
  const now = [
    { perspective: 'relationship', text: '修正判断' },
    { perspective: 'self', text: '自己的偏好' },
  ]
  const a = render(1, [[1, 'first']], { understandings: before })
  const b = render(2, [[2, 'second']], { understandings: now })
  expect(a.context.understandings).toEqual(before)
  expect(b.context.understandings).toEqual(now)
  expect(b.wire).not.toContain('旧印象')
  const c = render(3, [[3, 'third']], { understandings: now })
  expect(c.wire.match(/修正判断/g)).toHaveLength(1)
  const fresh = render(4, [[4, 'reload']], { understandings: now }, 4, 'new contract')
  expect(fresh.context.understandings).toEqual(now)
  expect(fresh.wire).not.toMatch(/旧印象|replaceUnderstandings/)
  grants.delete(4)
  const revoked = render(5, [[5, 'other']])
  expect(revoked.segments.rotation).toBe('invalidated')
  expect(revoked.wire).not.toMatch(/修正判断|自己的偏好/)
})
it('preserves order within public and personal lists and rebuilds every visible entry from this grant', () => {
  const { render } = fixture()
  function frame(step: number, posts: string[], notices: string[]) {
    const state = { public: { posts }, self: { notices } }
    const known = [
      { key: 'posts', label: '论坛', holderId: null, current: true, value: posts },
      { key: 'notices', label: '公告', holderId: 'actor', current: true, value: notices },
    ]
    return render(step, [[step, 'seen']], { gameplay: [{ moduleId: 'school', state, known }] })
  }
  const a = frame(1, ['old'], ['private-notice'])
  const b = frame(2, ['old', 'added'], ['private-notice'])
  expect(a.wire).toContain('公共当前 "posts"（论坛）=["old"]')
  expect(b.wire).toContain('公共当前 "posts"（论坛）=["old","added"]')
  expect(b.wire).toContain('本人当前 "notices"（公告）=["private-notice"]')
  const c = frame(3, ['edited'], [])
  expect(c.wire).not.toMatch(/private-notice|old|added/)
  expect(c.wire).toContain('公共当前 "posts"（论坛）=["edited"]')
  expect(c.wire).toContain('本人当前 "notices"（公告）=[]')
  const d = frame(4, ['edited'], ['new'])
  expect(d.wire).toContain('本人当前 "notices"（公告）=["new"]')
  expect(d.wire).toContain('公共当前 "posts"（论坛）=["edited"]')
  expect(render(5, [[5, 'seen']]).wire).not.toMatch(/school|edited|private-notice/)
})
it('keeps changing targets after the growing history without retaining rules on a restricted step', () => {
  const { render } = fixture()
  const step = (i: number, target: string) =>
    render(i, [[i, 'observation']], { actionRules: [{ definition: 'invite' }], affordances: [target] })
  const a = step(1, 'first-target')
  const b = step(2, 'second-target')
  expect(b.wire.startsWith(a.wire.split('【本次资料】')[0]!.trimEnd())).toBe(true)
  expect(b.wire.indexOf('second-target')).toBeGreaterThan(b.wire.indexOf('【当前处境】'))
  expect(b.wire).not.toContain('first-target')
  expect(render(3, [[3, 'seen']], { actionRules: [], affordances: [] }).wire).not.toMatch(/invite|second-target/)
})
it('carries a large authorized burst past archive advancement, keeps only current grant and delivers the right stimulus', () => {
  const { render, grants } = fixture()
  const start = render(1, [[1, 'first']], { knowledge: 'former-lore', memories: ['one-time'] })
  expect(start.context.stimulus[0]).toEqual({ content: { text: 'first' }, audienceHint: 'private' })
  const burst = Array.from({ length: 36 }, (_, i): [number, string] => [2 + i, 'event-' + i + '树'.repeat(2100)])
  const a = render(37, burst, { knowledge: 'former-lore' })
  expect(a.context.history).toHaveLength(37)
  expect(a.wire).not.toContain('one-time')
  const b = render(38, [[38, 'same text']], {
    knowledge: 'new-lore',
    gameplay: [{ moduleId: 'a', state: { secret: 'once' } }],
  })
  expect(b.context.history.slice(0, 37)).toEqual(a.context.history)
  expect(b.wire).not.toContain('former-lore')
  const c = render(39, [[39, 'same text']], {}, 39)
  expect(c.wire).not.toMatch(/new-lore|once/)
  expect(c.context.stimulus[0]).toMatchObject({ content: { text: 'same text' } })
  expect(c.context.history).toHaveLength(39)
  expect(c.wire.slice(0, 74000)).toEqual(b.wire.slice(0, 74000))
  const d = render(40, [[40, 'same text']], {}, 1)
  expect(d.context.stimulus[0]).toEqual({ content: { text: 'same text' }, audienceHint: 'private' })
  grants.delete(38)
  const fresh = render(41, [[41, 'new']])
  expect(fresh.segments.rotation).toBe('invalidated')
  expect(fresh.wire).not.toMatch(/same text|event-0/)
})
it('rebuilds for rewritten preset history and never references trimmed or transformed content', () => {
  const { render } = fixture()
  render(1, [[1, 'INPUT_ONLY']])
  const b = render(2, [
    [1, 'history rewrite'],
    [2, 'current'],
  ])
  expect(b.segments.rotation).toBe('contract')
  expect(b.wire).not.toContain('INPUT_ONLY')
  expect(b.wire).toContain('history rewrite')
  const c = render(3, [[3, 'current']], {}, 3, 'new preset')
  expect(c.segments.rotation).toBe('contract')
  const tiny = fixture(30).render(1, [[1, 'too long']])
  expect(tiny.context.history).toEqual([])
  expect(tiny.context.stimulus[0]).toEqual({ content: { text: 'too long' }, audienceHint: 'private' })
})

it('drops only the oldest overflow from an initial long window and keeps the live reference valid', () => {
  const rows = Array.from({ length: 30 }, (_, i): [number, string] => [i + 1, 'record-' + i + '石'.repeat(200)])
  const measured = fixture().render(30, rows)
  const result = fixture(measured.segments.requestTokens - 10).render(30, rows)
  expect(result.context.history).toEqual(measured.context.history.slice(1))
  expect(result.context.stimulus[0].content.text).toBe(rows.at(-1)![1])
  expect(result.segments.requestTokens).toBeLessThanOrEqual(result.segments.softLimitTokens)
})

it('reuses unchanged knowledge across a small gameplay change without carrying the former value into history', () => {
  const { render } = fixture()
  const common = { knowledge: ['校规'.repeat(600)], affordances: [{ actionType: 'speak' }] }
  const first = render(1, [[1, 'first']], { ...common, gameplay: [{ state: 'former grant' }] })
  const next = render(2, [[2, 'second']], { ...common, gameplay: [{ state: 'former grant' }] })
  const third = render(3, [[3, 'third']], { ...common, gameplay: [{ state: 'former grant' }] })
  const changed = render(3, [[3, 'third']], { ...common, gameplay: [{ state: 'new grant' }] })
  expect(changed.wire).not.toContain('former grant')
  expect(changed.wire).toContain('new grant')
  expect(changed.context.history).toHaveLength(3)
  expect(next.wire.startsWith(first.wire.split('【本次资料】')[0]!.trimEnd())).toBe(true)
  expect(changed.wire.startsWith(third.wire.split('former grant')[0]!)).toBe(true)
})

it('D3 groups only current scalar peers and keeps 64 rooms and 64 people stable in both directions', () => {
  const ids = Array.from({ length: 64 }, (_, i) => i + 1)
  const action = { choice: 9, arguments: { 'a.b': ['未改', null, { literal: false }] } }
  function sample(hot: number) {
    const rooms = Object.fromEntries(
      ids.map(i => [
        'room' + i,
        {
          title: '完整房间说明' + i + '光'.repeat(20),
          owner: hot === i ? '小青' : null,
          locked: hot === i ? false : null,
        },
      ]),
    )
    const known = [
      { key: 'rooms', label: '房间', holderId: null, current: true, value: rooms },
      ...ids.map(i => ({
        key: 'points',
        label: '关系',
        holderId: 'person' + i,
        current: true,
        value: hot === i ? 5 : 0,
      })),
      { key: 'points', label: '关系', holderId: 'absent', current: false, value: 8 },
      { key: 'points', label: '关系', holderId: 'me', current: true, value: 2 },
    ]
    const gameplay = [{ moduleId: 'campus', state: { public: { rooms }, self: { points: 2 } }, known }]
    const call = prepareToolCall(
      {
        context: { character: { characterId: 'me' }, gameplay, action },
        continuation: false,
        toolProtocolMode: 'native_multi',
      },
      undefined,
      { frozen: true },
    )
    const body = call.messages[1]!.content
    const [front, tail] = body.split('【当前处境】')
    expect(tail !== undefined).toBe(true)
    expect(body).not.toMatch(/templates|updates|exceptions|priorDeltas|deltas/)
    expect(body).toContain(JSON.stringify(action))
    expect(body.match(/完整房间说明/g)).toHaveLength(64)
    expect(front).toContain('owner')
    expect(front).toContain('locked')
    for (const i of ids) {
      expect(front).toContain('"room' + i + '"')
      expect(front).toContain('"person' + i + '"')
    }
    expect(tail).toContain('本人')
    expect(tail).toMatch(/失效.*absent.*8/)
    expect(tail).toMatch(/本人.*points.*2/)
    expect(tail).toContain(hot ? '"room' + hot + '"=["小青",false]，其余=[null,null]' : '全部=[null,null]')
    expect(tail).toContain(hot ? '"person' + hot + '"=5，其余=0' : '全部=0')
    expect(tail!.match(/小青/g)?.length ?? 0).toBe(hot ? 1 : 0)
    return body
  }
  const base = sample(0),
    a = sample(1),
    b = sample(64)
  for (const [before, after] of [
    [base, a],
    [a, base],
    [a, b],
  ] as const) {
    let n = 0
    while (n < before.length && before[n] === after[n]) n++
    console.info('64×64 offline prefix', n, 'suffix', after.length - n)
    expect(after.length - n).toBeLessThan(190)
  }
})

it('drops clipped notices when their author rendering changes or the grant disappears', () => {
  const { render, grants } = fixture()
  const notices = (text: string) => ({ history: [{ kind: 'observed', content: { content: { eventNotice: text } } }] })
  const initial = render(1, [[1, 'original']], notices('旧通知'))
  expect(initial.wire).toContain('旧通知')
  const corrected = render(2, [[1, 'updated']], notices('新通知'))
  expect(corrected.segments.rotation).toBe('contract')
  expect(corrected.wire).toContain('新通知')
  expect(corrected.wire).not.toContain('旧通知')
  grants.delete(1)
  const next = render(3, [[3, '独立观察']])
  expect(next.segments.rotation).toBe('invalidated')
  expect(next.wire).not.toContain('通知')
})
