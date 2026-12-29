import { expect, it } from 'vitest'
import { scriptConfigFields } from './interaction-config.ts'

const schema = {
  type: 'object',
  properties: {
    energy: { type: 'integer', title: '精力', minimum: 1, maximum: 20 },
    search: {
      type: 'object',
      required: ['enabled'],
      properties: {
        enabled: { type: 'boolean' },
        mode: { enum: [false, 'false', 0] },
        list: { type: 'array' },
        custom: { type: 'string', oneOf: [{ const: 'x' }, { const: 'y' }] },
      },
    },
  },
}
it('patches a single script field, preserving unrepresented siblings and distinguishing false, zero and missing', () => {
  const config = { energy: 2, search: { enabled: false, mode: 0, list: [1, 2], custom: 'x' }, extra: { key: 1 } }
  const fields = scriptConfigFields(schema, JSON.stringify(config))!
  expect(fields.map(f => f.label)).toEqual(['精力', 'search › enabled', 'search › mode'])
  expect(fields[1]).toMatchObject({ required: true, value: false })
  expect(fields[2]).toMatchObject({ required: false, value: 0, choices: [false, 'false', 0] })
  expect(JSON.parse(fields[2]!.update('false'))).toEqual({ ...config, search: { ...config.search, mode: 'false' } })
  expect(JSON.parse(fields[2]!.update(undefined))).toEqual({
    ...config,
    search: { enabled: false, list: [1, 2], custom: 'x' },
  })
  expect(config.search.mode).toBe(0)
})
it('does not overwrite invalid JSON, a non-object configuration or an unsupported nested shape', () => {
  expect(scriptConfigFields(schema, '{')).toBeUndefined()
  expect(scriptConfigFields(schema, '[]')).toBeUndefined()
  const data = { search: [1, 2], energy: 2 }
  const fields = scriptConfigFields(schema, JSON.stringify(data))!
  expect(fields.map(f => f.label)).toEqual(['精力'])
  expect(JSON.parse(fields[0]!.update(7))).toEqual({ ...data, energy: 7 })
})
