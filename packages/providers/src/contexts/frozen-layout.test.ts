import type { ContextSourceRef, WorldJsonObject } from '@perspectra/sdk/contracts'
import { expect, it } from 'vitest'
import type { CommittedTurn } from '../chat/turn-proposal.ts'
import { FrozenContext } from './frozen.ts'

function windowForActor() {
  const sources: ContextSourceRef[] = []
  const frozen = new FrozenContext({
    softLimitTokens: 20000,
    read: () => ({
      scope: 'actor',
      sources: [...sources],
      activeHabits: [],
      activeSentinels: [],
      changes: [],
      invalidated: false,
      valid: refs => refs.every(ref => sources.some(source => source.sourceSeq === ref.sourceSeq)),
    }),
  })
  return (fields: WorldJsonObject) => {
    const seq = sources.length + 1
    sources.push({ sourceSeq: seq } as ContextSourceRef)
    const history = [{ kind: 'observed', content: { content: { text: 'row-' + seq } } }]
    const context = { character: { characterId: 'actor' }, history, scene: { locationId: 'room' }, ...fields }
    const input = { context, toolProtocolMode: 'native_multi', continuation: false }
    const outcome: CommittedTurn = {}
    const plan = frozen.prepare(
      [{ role: 'user', content: '' }],
      { input, sections: [] },
      0,
      'actor',
      seq,
      [seq],
      [],
      outcome,
    )
    const frame = plan.preflight({ messages: [...plan.initial.messages, ...(plan.initial.tail ?? [])] })
    frame.commit()
    outcome.calls = []
    expect(frame.segments.rotation).toBe(seq === 1 ? 'initial' : 'append')
    expect(frame.segments.wireAppended).toBeUndefined()
    const wire = frame.transport.messages[0]!.content
    expect(frame.rendered.rows!.history.map(at => wire.slice(at, at + 5))).toEqual(
      sources.map(source => 'row-' + source.sourceSeq),
    )
    return wire
  }
}

function commonPrefix(first: string, second: string) {
  let n = 0
  while (n < first.length && first[n] === second[n]) n++
  return n
}

it('keeps the unchanged inventory ahead of observations when the actor learns something and the scene changes', () => {
  const send = windowForActor()
  const items = {
    current: Array.from({ length: 67 }, (_, i) => ({ entityId: 'object-' + i, label: '物品'.repeat(20) })),
  }
  const step = (name: string) => send({ items, cognition: { impression: name }, scene: { people: [name] } })
  const first = step('old-guest')
  const second = step('new-guest')
  expect(commonPrefix(first, second)).toBeGreaterThan(first.indexOf('object-66'))
  expect(second).toMatch(/object-66.*row-2.*new-guest/s)
  expect(second).not.toContain('old-guest')
  const third = send({
    items,
    cognition: { impression: 'new-guest' },
    scene: { people: ['new-guest'] },
    turnLimits: {},
  })
  expect(third).toMatch(/object-66.*row-2.*row-3.*new-guest/s)
})

it('keeps the granted queries and rules before changing candidates and drops them as soon as permission changes', () => {
  const send = windowForActor()
  const grant = { turnQueries: [{ name: 'read_map' }], actionRules: [{ definition: 'invite' }] }
  const first = send({ ...grant, affordances: ['guest-A'] })
  const second = send({ ...grant, affordances: ['guest-B'] })
  expect(commonPrefix(first, second)).toBeGreaterThanOrEqual(first.indexOf('\n当前候选'))
  expect(second).toMatch(/【当前处境】.*read_map.*invite.*row-2.*guest-B/s)
  expect(second).not.toContain('guest-A')
  const restricted = send({ turnQueries: [], actionRules: [], affordances: [] })
  expect(restricted).not.toMatch(/read_map|invite|guest-/)
  const again = send({ ...grant, affordances: ['guest-C'] })
  expect(again).toMatch(/row-2.*row-3.*row-4.*read_map.*invite.*guest-C/s)
})

it('retains the stable menu across activity revisions while replacing the private view and withdrawing choices on exit', () => {
  const send = windowForActor()
  const step = (revision: number) =>
    send({
      activity: { id: 'game', revision, game: { private: { card: 'private-' + revision } } },
      expressionPolicy: { speech: 'free' },
      actionRules: [{ definition: 'bet' }],
      affordances: ['bet-one'],
      actionIndex: ['bet 1'],
      stimulus: [{ content: { text: 'now-' + revision } }],
    })
  const first = step(1)
  const second = step(2)
  expect(commonPrefix(first, second)).toBeGreaterThan(first.indexOf('bet-one'))
  expect(second).toMatch(/bet-one.*row-2.*当前活动.*private-2.*候选编号.*bet 1.*now-2/s)
  expect(second).not.toMatch(/private-1|now-1/)
  const exit = send({ turnQueries: [{ name: 'read_map' }] })
  expect(exit).toMatch(/row-2.*row-3.*read_map/s)
  expect(exit).not.toMatch(/private-|当前活动|bet|free/)
})
