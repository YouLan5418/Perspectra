import { expect, it, vi } from 'vitest'
import { brandId } from '@perspectra/sdk/contracts'
import { evaluateHabit, evaluateTrigger } from './habit.ts'

const actorId = brandId('character:a', 'CharacterId')
const other = brandId('character:b', 'CharacterId')
const context = {
  location: 'square',
  now: 7,
  periodicWindow: () => ({ open: true, period: 24 }),
  knownStatus: () => [{ holderId: other, key: 'open', value: true }],
}

it('checks a trigger on its own and reads only the owner’s status after the cheap conditions', () => {
  const knownStatus = vi.fn(context.knownStatus)
  const input = { ...context, knownStatus }
  const trigger = { period: 24, locationId: 'square', knownStatus: { key: 'open', value: true } }
  expect(evaluateTrigger({ actorId, trigger: { period: 24 } }, input)).toEqual({
    period: 24,
    maxPerCycle: 1,
    timeOnly: true,
    applicable: true,
  })
  expect(evaluateTrigger({ actorId, trigger }, { ...input, location: 'elsewhere' })?.applicable).toBe(false)
  expect(
    evaluateTrigger({ actorId, trigger }, { ...input, periodicWindow: () => ({ open: false, period: 24 }) })
      ?.applicable,
  ).toBe(false)
  expect(knownStatus).not.toHaveBeenCalled()
  expect(evaluateTrigger({ actorId, trigger }, input)).toMatchObject({ timeOnly: false, applicable: false })
  expect(evaluateTrigger({ actorId: other, trigger }, input)?.applicable).toBe(true)
  for (const bad of [{}, { maxPerCycle: 0 }, { unknown: true }, { knownStatus: { key: 'open' } }]) {
    expect(evaluateTrigger({ actorId, trigger: bad }, input)).toBeUndefined()
  }
})

it('another actor’s avoidance cannot veto this move', () => {
  const habit = { actorId, trigger: { period: 24 }, actionTemplate: { kind: 'move', locationId: 'library' } }
  const avoid = {
    actorId: other,
    trigger: habit.trigger,
    actionTemplate: { kind: 'avoid_place_fallback', avoidLocationId: 'library', fallbackLocationId: 'garden' },
  }
  const check = (peer: typeof avoid) => evaluateHabit({ ...context, habit, habits: [habit, peer] })
  expect(check(avoid)).toMatchObject({ destination: 'library', applicable: true })
  expect(check({ ...avoid, actorId })?.applicable).toBe(false)
})
