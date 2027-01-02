import { expect, it } from 'vitest'
import { brandId, type CharacterView, type StoredWorldEvent } from '@perspectra/sdk/contracts'
import { playerViewPatch, type PlayerView } from '@perspectra/frontend'
import { PlayerReadout, projectPlayerHistory } from '../../apps/host/src/runtime/player-readout.ts'
import { playerTranscript } from '../../apps/host/src/runtime/player-transcript.ts'
import type { HostState } from '../../apps/host/src/runtime/http-server.ts'

const actor = brandId('character:player', 'CharacterId')
type Observation = CharacterView['observations'][number]
const event = (seq: number, eventType: string, data: unknown) =>
  Object.freeze({ seq, eventType, data }) as StoredWorldEvent
function observe(seq: number, id: string, text: string, started = false) {
  const actionId = 'action:' + id
  const content = {
    status: 'accepted',
    ...(started
      ? { activity: { lifecycle: 'started' }, resultDescription: text }
      : { speech: { characterId: actor, text } }),
  }
  const value = { actionId, observerId: actor, content }
  return {
    row: { id, sourceSeq: seq, value, kind: 'observation' } as Observation,
    event: event(seq, 'observation.upsert', { id, value }),
  }
}
const start = (seq: number) =>
  event(seq, 'activity.updated', { operation: 'start', actionId: 'action:game', description: '开场' })

function reader() {
  const cursor = new PlayerReadout()
  let transcript: HostState['transcript'] = []
  return (events: StoredWorldEvent[], observations: CharacterView['observations'], allow = true) => {
    const change = cursor.prepare({ characterId: actor, observations }, events, allow)
    const lines = playerTranscript(change.view, new Map(), actor, change.labels)
    transcript = change.publish(transcript, lines)
    const history = projectPlayerHistory(transcript)
    return { change, transcript, history, view: { history } as PlayerView }
  }
}

it('remembers an early transition and invalidates a displayed duplicate when its receipt arrives late', () => {
  const early = reader(),
    late = reader()
  const receipt = start(1)
  const after = observe(2, 'game', '开场', true)
  early([receipt], [])
  const suppressed = early([receipt, after.event], [after.row])
  expect(suppressed.change.append).toBe(true)
  expect(suppressed.history).toEqual([])
  const before = observe(1, 'game', '开场', true)
  const displayed = late([before.event], [before.row])
  expect(displayed.history[0]?.text).toBe('开场')
  const revised = late([before.event, start(2)], [before.row])
  expect(revised.change.append).toBe(false)
  expect(revised.history).toEqual([])
  expect(playerViewPatch(displayed.view, revised.view)).toEqual({ history: [] })
})

it('labels an immediate player activity result the same on append and rebuild without relabeling other actions', () => {
  const render = reader()
  const before = observe(1, 'a', '早安')
  render([before.event], [before.row])
  const interaction = (sourceSeq: number, actionId: string) => {
    const content = { status: 'accepted', actorId: actor, actionType: 'interact', resultDescription: '收回了。' }
    const value = { actionId, observerId: actor, content }
    return {
      row: { id: actionId, kind: 'observation', sourceSeq, value } as Observation,
      event: event(sourceSeq, 'observation.upsert', { id: actionId, value }),
    }
  }
  const local = interaction(3, 'book')
  const other = interaction(4, 'other')
  const events = [
    before.event,
    event(2, 'activity.updated', {
      actorId: actor,
      actionId: 'book',
      operation: 'reclaim-book',
      description: '收回了。',
    }),
    local.event,
    other.event,
  ]
  const observations = [before.row, local.row, other.row]
  const after = render(events, observations)
  expect(after.change.append).toBe(true)
  expect(after.history[1]).toMatchObject({ speaker: '活动结果', sceneNotice: true, interactionReceipt: true })
  expect(after.history[1]).not.toHaveProperty('speakerId')
  expect(after.history[2]).toMatchObject({ speakerId: actor, interactionReceipt: true })
  expect(reader()(events, observations).history).toEqual(after.history)
})

it('replaces withdrawn, overwritten and forked observations even at equal event heights', () => {
  const render = reader()
  const a = observe(1, 'line', '原话'),
    b = observe(2, 'line', '新话')
  const initial = render([a.event], [a.row])
  const replacement = render([a.event, b.event], [b.row])
  expect(replacement.history.map(row => row.text)).toEqual(['新话'])
  expect(playerViewPatch(initial.view, replacement.view)).toEqual({ history: replacement.history })
  const branch = observe(2, 'other', '另一支')
  const fork = render([a.event, branch.event], [a.row, branch.row])
  expect(fork.history.map(row => row.text)).toEqual(['原话', '另一支'])
  expect(playerViewPatch(replacement.view, fork.view)).toEqual({ history: fork.history })
  const revoked = render([a.event, branch.event, event(3, 'observation.remove', { id: 'line' })], [branch.row])
  expect(revoked.history.map(row => row.text)).toEqual(['另一支'])
  expect(initial.history.map(row => row.text)).toEqual(['原话'])
  expect(Object.isFrozen(initial.history[0])).toBe(true)
  expect(render([a.event], [a.row], false).change.append).toBe(false)
})

it('reads a logarithmic number of indexed records when an append sorts before the old keys', () => {
  const render = reader()
  const rows = Array.from({ length: 4096 }, (_, i) => observe(i + 1, 'x' + String(i).padStart(5, '0'), '话' + i))
  const events = rows.map(v => v.event),
    observations = rows.map(v => v.row)
  const before = render(events, observations)
  const addition = observe(rows.length + 1, 'a', '最新')
  let hits = 0
  const active = new Proxy([addition.row, ...observations], {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/u.test(key)) hits++
      return Reflect.get(target, key, receiver)
    },
  })
  const after = render([...events, addition.event], active)
  expect(hits).toBeLessThan(24)
  expect(after.change.view.observations).toEqual([addition.row])
  expect(after.history[0]).toBe(before.history[0])
  expect(playerViewPatch(before.view, after.view)).toEqual({ historyAppend: [after.history.at(-1)] })
  expect(projectPlayerHistory(before.transcript)).toEqual(before.history)
})

it('reuses an immutable store prefix reloaded by another read scope only when the boundary hash agrees', () => {
  const render = reader()
  const a = observe(1, 'line', '第一条')
  const one = Object.freeze({ ...a.event, eventHash: 'sha256:' + 'a'.repeat(64) }) as StoredWorldEvent
  const first = render([one], [a.row])
  const next = observe(2, 'next', '第二条')
  const otherScope = render([Object.freeze({ ...one }), next.event], [a.row, next.row])
  expect(otherScope.history[0]).toBe(first.history[0])
  const another = observe(1, 'else', '撤销后的历史')
  const reset = render(
    [Object.freeze({ ...another.event, eventHash: 'sha256:' + 'b'.repeat(64) }) as StoredWorldEvent],
    [another.row],
  )
  expect(reset.history.map(line => line.text)).toEqual(['撤销后的历史'])
  expect(playerViewPatch(otherScope.view, reset.view)).toEqual({ history: reset.history })
})
