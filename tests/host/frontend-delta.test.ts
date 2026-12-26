import { it, expect } from 'vitest'
import * as frontend from '@perspectra/frontend'
import type { PlayerView } from '@perspectra/frontend'

const line = (seq: number, text = '早安') => ({ seq, speaker: '旅人', text, player: false })
function view(history: PlayerView['history'], generation?: object): PlayerView {
  if (generation) frontend.markPlayerHistory?.(history, generation)
  Object.freeze(history)
  return { game: { title: '测试' }, player: { name: '你' }, status: 'ready', scene: null, actions: [], history }
}
it('does not re-read unchanged history or a proven append prefix', () => {
  let reads = 0
  const generation = { secret: 'private-hint' }
  const history = () =>
    Array.from({ length: 32 }, (_, seq) =>
      Object.freeze({
        ...line(seq),
        get text() {
          reads++
          return '早安'
        },
      }),
    )
  const before = view(history(), generation)
  const same = view(history(), generation)
  const appended = view([...history(), line(32)], generation)
  expect(frontend.playerViewPatch(before, same)).toBeNull()
  expect(frontend.playerViewPatch(before, appended)).toEqual({ historyAppend: [line(32)] })
  expect(reads).toBe(0)
  expect(JSON.stringify(before)).not.toContain('private-hint')
})

it('compares unmarked snapshots exactly, including edits in the middle of otherwise equal prefixes', () => {
  const original = [line(1), line(2), line(3)],
    edited = [line(1), line(2, '新线索'), line(3)]
  const before = view(original)
  expect(frontend.playerViewPatch(before, view(structuredClone(original)))).toBeNull()
  expect(frontend.playerViewPatch(before, view([...original, line(4)]))).toEqual({ historyAppend: [line(4)] })
  expect(frontend.playerViewPatch(before, view(edited))).toEqual({ history: edited })
  expect(frontend.playerViewPatch(before, view([...edited, line(4)], {}))).toEqual({ history: [...edited, line(4)] })
})

it('forces replacement after a generation change and never treats a rewind as an append', () => {
  const generation = {}
  const before = view([line(1), line(2)], generation)
  const next = view([line(1), line(2), line(3)], {})
  expect(frontend.playerViewPatch(before, next)).toEqual({ history: next.history })
  expect(frontend.playerViewPatch(before, view([line(1)], generation))).toEqual({ history: [line(1)] })
})

it('forces replacement when switching candidates even for identical visible prefixes', () => {
  const generation = {}
  const tail = {
    id: 't',
    worldVersion: 'w',
    candidateIds: ['a', 'b'],
    candidateIndex: 1,
    canRegenerate: true,
    regenerating: false,
  }
  const before = { ...view([line(1)], generation), tailRound: tail }
  for (const tailRound of [
    { ...tail, candidateIndex: 2 },
    { ...tail, worldVersion: 'w2' },
  ]) {
    const next = { ...view([line(1), line(2)], generation), tailRound }
    expect(frontend.playerViewPatch(before, next)).toEqual({ history: next.history, tailRound })
  }
})
