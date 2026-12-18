import Ajv from 'ajv'
import { expect, it } from 'vitest'
import { parseReflection, reflectionCall } from './reflection-proposal.ts'

const base = {
  habitId: 'patrol',
  version: 1,
  summary: '空闲时巡视窗户',
  evidenceSeq: 12,
}
const trigger = { period: 3, from: 0, until: 3, locationId: 'location:hall' }
const move = { kind: 'move', locationId: 'location:archive' }
const interact = {
  kind: 'interact',
  bindingId: 'rule:window',
  definitionId: 'window',
  version: 1,
  entityId: 'window:a',
}
const avoid = {
  kind: 'avoid_place_fallback',
  avoidLocationId: 'location:hall',
  fallbackLocationId: 'location:archive',
  interaction: interact,
}
const draft = (change: object) => ({ habitProposals: [{ ...base, trigger, actionTemplate: move, ...change }] })

it('advertises named executable fields and keeps all three supported templates', () => {
  const schema = reflectionCall({}, true).schema
  const encoded = JSON.stringify(schema)
  for (const field of ['period', 'from', 'until', 'locationId', 'bindingId', 'fallbackLocationId'])
    expect(encoded).toContain('"' + field + '"')
  const validate = new Ajv({ strict: true }).compile(schema)
  for (const actionTemplate of [move, interact, avoid]) {
    const output = draft({ actionTemplate, trigger: { ...trigger, knownStatus: { key: 'x', value: { ready: true } } } })
    expect(validate(output)).toBe(true)
    expect(parseReflection(output)?.habits).toEqual(output.habitProposals)
  }
  expect(validate(draft({ trigger: {} }))).toBe(false)
  expect(validate(draft({ actionTemplate: {} }))).toBe(false)
  expect(validate(draft({ actionTemplate: { ...move, unlisted: true } }))).toBe(false)
})

it('leaves non-executable drafts and parsing compatibility intact', () => {
  const output = draft({ trigger: { rain: false }, actionTemplate: { target: 'garden' } })
  const validate = new Ajv({ strict: true }).compile(reflectionCall({}, false).schema)
  expect(validate(output)).toBe(true)
  expect(parseReflection(output)?.habits).toEqual(output.habitProposals)
  expect(parseReflection(draft({ actionTemplate: {} }))?.habits).toEqual([])
})
