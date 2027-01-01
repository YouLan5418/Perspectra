import { it, expect } from 'vitest'
import { FrozenContext } from './frozen.ts'
import type { CommittedTurn } from '../chat/turn-proposal.ts'
import { estimateRequestTokens } from '../chat/request-inspector.ts'
import type { ContextSourceRef, WorldJsonObject } from '@perspectra/sdk/contracts'
import { gameplayText } from './gameplay-text.ts'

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
  const result = gameplayText(gameplay, 'me')
  expect(gameplay).toEqual(original)
  expect(JSON.stringify(result).split(big.secret)).toHaveLength(2)
  expect(result).toMatchObject({
    gameplay: [
      {
        known: {
          public: [
            ['k', 'k说明'],
            ['flag', 'flag说明'],
            ['qty', 'qty说明'],
          ],
          self: [
            ['text', 'text说明'],
            ['empty', 'empty说明'],
          ],
          others: [
            {
              key: 'v',
              rows: [
                ['other', true, 1],
                ['me', false, 1],
              ],
            },
            { key: 'k', rows: [['me', true, 'old']] },
          ],
        },
        state: { public: { k: big }, self: { v: 1 } },
      },
      { known: { others: [{ key: 'flag', rows: [[null, true, false]] }] }, state: { public: { flag: true } } },
      gameplay[2],
    ],
    gameplayNow: [{ moduleId: 'one', public: { flag: false, qty: 0 }, self: { text: '', empty: null } }],
  })
})
it('splits sparse state from definitions using only this grant and drops expired exceptions', () => {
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
    return gameplayText([{ moduleId: 'm', state: { public: { tasks: value } }, known }], 'actor')
  }
  const base = render(null, 0)
  const changed = render('private-name', 3)
  expect(changed.gameplay).toEqual(base.gameplay)
  expect(changed).toMatchObject({
    gameplayNow: [
      {
        moduleId: 'm',
        updates: [{ scope: 'public', key: 'tasks', entries: [[['a.b', 'owner'], 'private-name']] }],
        exceptions: [[1, 'b', 3]],
      },
    ],
  })
  const lost = render(null, 4, true)
  expect(JSON.stringify(lost)).not.toMatch(/private-name|exceptions|holders/)
  expect(JSON.stringify(lost)).toContain('["b",false,4]')
  expect(render(null, 0)).toEqual(base)
})

function directDialogue(softLimitTokens = 200000) {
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
    const payload = { messages: structuredClone(messages) }
    const outcome: CommittedTurn = {}
    const { segments } = renderer.render(payload, messages, input, 1, 'actor', seq, seqs, [], outcome, capacity)
    expect(segments.requestTokens).toBe(estimateRequestTokens(JSON.stringify(payload)))
    const commit = (reply: string, stated = reply) => {
      add({
        kind: 'observed',
        content: { content: { status: 'accepted', actionType: 'speak', actorId: 'player', speech } },
      })
      add({ kind: 'self', content: { actionType: 'speak', segments: [{ type: 'speech', text: reply }] } })
      outcome.calls = [{ id: 'reply-' + seq, name: 'express', args: { segments: [{ type: 'speech', text: stated }] } }]
    }
    return { commit, segments, wire: payload.messages, logical: messages, serialized: JSON.stringify(payload.messages) }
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

function fixture(limit = 200000, selectInput?: Parameters<FrozenContext['render']>[10]) {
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
    focus = through,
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
    const payload = { messages: structuredClone(messages) }
    const { segments } = renderer.render(
      payload,
      messages,
      input,
      1,
      'actor',
      through,
      rows.map(r => r[0]),
      [focus],
      undefined,
      undefined,
      selectInput,
    )
    const wire = payload.messages[1]!.content
    expect(messages[1]!.content).toEqual(wire)
    return { wire, segments, context: JSON.parse(wire).context }
  }
  return { render, grants }
}

it('can fold obsolete state without any replay and leaves a rejected baseline probe off the wire', () => {
  let select = false
  const { render } = fixture(200000, (input, measure) => {
    const fresh = measure()
    expect(fresh).toBeLessThan(input)
    return select ? fresh : input
  })
  const rows: [number, string][] = []
  const step = (i: number) => {
    rows.push([i, 'memory-' + i])
    return render(i, rows, { cognition: { status: 'state-' + i + '海'.repeat(200) } })
  }
  step(1)
  const kept = step(2)
  expect(kept.segments.rotation).toBe('append')
  expect(kept.context.cognition.status).toContain('state-1')
  expect(kept.context.deltas.at(-1).cognition.status).toContain('state-2')
  expect(kept.context.stimulus[0].observation).toBe('context.deltas[0]')
  select = true
  const fresh = step(3)
  expect(fresh.segments).toMatchObject({ rotation: 'budget', epoch: 2, baselineSeq: 3, deltaCount: 0 })
  expect(fresh.context.cognition.status).toContain('state-3')
  expect(fresh.wire).not.toMatch(/state-[12]|replaceState/)
  expect(fresh.context.history).toHaveLength(3)
  expect(fresh.context.stimulus[0].observation).toBe('context.history[2]')
  select = false
  const after = step(4)
  expect(after.segments).toMatchObject({ rotation: 'append', epoch: 2, baselineSeq: 3, deltaCount: 2 })
  expect(after.context.stimulus[0].observation).toBe('context.deltas[0]')
  expect(after.wire).not.toMatch(/state-[12]/)
})
it('keeps the initial subjective view stable, appends a revision once and forgets revoked evidence on rebase', () => {
  const { render, grants } = fixture()
  const before = [{ perspective: 'relationship', text: '旧印象' }]
  const now = [
    { perspective: 'relationship', text: '修正判断' },
    { perspective: 'self', text: '自己的偏好' },
  ]
  const a = render(1, [[1, 'first']], { understandings: before })
  const b = render(2, [[2, 'second']], { understandings: now })
  expect(b.context.understandings).toEqual(a.context.understandings)
  expect(b.context.deltas.at(-1)).toEqual({ op: 'replaceUnderstandings', understandings: now })
  const c = render(3, [[3, 'third']], { understandings: now })
  expect(c.wire.match(/replaceUnderstandings/g)).toHaveLength(1)
  const fresh = render(4, [[4, 'reload']], { understandings: now }, 4, 'new contract')
  expect(fresh.context.understandings).toEqual(now)
  expect(fresh.wire).not.toMatch(/旧印象|replaceUnderstandings/)
  grants.delete(4)
  const revoked = render(5, [[5, 'other']])
  expect(revoked.segments.rotation).toBe('invalidated')
  expect(revoked.wire).not.toMatch(/修正判断|自己的偏好/)
})
it('appends across public and personal lists but rebuilds every visible entry from this grant', () => {
  const { render } = fixture()
  function frame(step: number, posts: string[], notices: string[]) {
    const state = { public: { posts }, self: { notices } }
    const known = [
      { key: 'posts', label: '论坛', holderId: null, current: true, value: posts },
      { key: 'notices', label: '公告', holderId: 'actor', current: true, value: notices },
    ]
    return render(step, [[step, 'seen']], gameplayText([{ moduleId: 'school', state, known }], 'actor'))
  }
  const a = frame(1, ['old'], ['private-notice'])
  const b = frame(2, ['old', 'added'], ['private-notice'])
  expect(b.context.gameplay).toEqual(a.context.gameplay)
  expect(b.context.gameplayLists.slice(0, 2)).toEqual(a.context.gameplayLists)
  expect(b.context.gameplayLists[2]).toEqual({ moduleId: 'school', scope: 'public', key: 'posts', entries: ['added'] })
  const c = frame(3, ['edited'], [])
  expect(c.wire).not.toMatch(/private-notice|old|added/)
  expect(c.context.gameplayLists.map((list: WorldJsonObject) => list.entries)).toEqual([['edited'], []])
  const d = frame(4, ['edited'], ['new'])
  expect(d.context.gameplayLists.slice(0, 2)).toEqual(c.context.gameplayLists)
  expect(d.context.gameplayLists[2].entries).toEqual(['new'])
  expect(render(5, [[5, 'seen']]).wire).not.toMatch(/gameplayLists|edited|private-notice/)
})
it('keeps changing targets after the growing history without retaining rules on a restricted step', () => {
  const { render } = fixture()
  const step = (i: number, target: string) =>
    render(i, [[i, 'observation']], { actionRules: [{ definition: 'invite' }], affordances: [target] })
  const a = step(1, 'first-target')
  const b = step(2, 'second-target')
  expect(b.wire.slice(0, b.wire.indexOf('"actionRules"'))).toEqual(a.wire.slice(0, a.wire.indexOf('"actionRules"')))
  expect(b.wire.indexOf('second-target')).toBeGreaterThan(b.wire.indexOf('"deltas"'))
  expect(b.wire).not.toContain('first-target')
  expect(render(3, [[3, 'seen']], { actionRules: [], affordances: [] }).wire).not.toMatch(/invite|second-target/)
})
it('carries a large authorized burst past archive advancement, keeps only current grant and indexes the right stimulus', () => {
  const { render, grants } = fixture()
  const start = render(1, [[1, 'first']], { knowledge: 'former-lore', memories: ['one-time'] })
  expect(start.context.stimulus[0]).toEqual({ observation: 'context.history[0]', audienceHint: 'private' })
  const burst = Array.from({ length: 36 }, (_, i): [number, string] => [2 + i, 'event-' + i + '树'.repeat(2100)])
  const a = render(37, burst, { knowledge: 'former-lore' })
  expect(a.context.deltas).toHaveLength(36)
  expect(a.wire).not.toContain('one-time')
  const b = render(38, [[38, 'same text']], {
    knowledge: 'new-lore',
    gameplay: [{ moduleId: 'a', state: { secret: 'once' } }],
  })
  expect(b.context.priorDeltas).toEqual(a.context.deltas)
  expect(b.wire).not.toContain('former-lore')
  const c = render(39, [[39, 'same text']], {}, 39)
  expect(c.wire).not.toMatch(/new-lore|once/)
  expect(c.context.stimulus[0]).toMatchObject({ observation: 'context.deltas[0]' })
  expect(c.context.priorDeltas).toHaveLength(37)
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
  expect(result.context.stimulus[0].observation).toBe('context.history[28]')
  expect(result.segments.requestTokens).toBeLessThanOrEqual(result.segments.softLimitTokens)
})

it('reuses unchanged knowledge across a small gameplay change without carrying the former value into history', () => {
  const { render } = fixture()
  const common = { knowledge: ['校规'.repeat(600)], affordances: [{ actionType: 'speak' }] }
  const first = render(1, [[1, 'first']], { ...common, gameplay: [{ state: 'former grant' }] })
  const next = render(2, [[2, 'second']], { ...common, gameplay: [{ state: 'former grant' }] })
  const changed = render(3, [[3, 'third']], { ...common, gameplay: [{ state: 'new grant' }] })
  expect(changed.wire).not.toContain('former grant')
  expect(changed.wire).toContain('new grant')
  expect(changed.context.deltas).toHaveLength(2)
  expect(changed.wire.slice(0, first.wire.indexOf('former grant'))).toBe(
    next.wire.slice(0, first.wire.indexOf('former grant')),
  )
})
