import { expect, it } from 'vitest'
import type { ContentGenerator } from '@perspectra/sdk'
import { validatePluginConfig, PackCompositionError, type PackPluginDescriptor } from './composition.ts'
import { worldPackCliErrorEnvelope } from './creator-cli.ts'
const facts = { characterIds: [], locationIds: [], entityIds: [], entityLocations: {}, names: {} }
const hints = {
  editorFields: [
    { path: ['state'], reference: 'state' },
    { path: ['moves', '*'], reference: 'operation' },
  ],
} as const satisfies Pick<ContentGenerator, 'editorFields'>
it('accepts SDK field hints on the pack descriptor without treating them as validation constraints', () => {
  const descriptor = {
    id: 'studio',
    version: '1',
    configSchema: { type: 'object' },
    editorFields: hints.editorFields,
  } satisfies PackPluginDescriptor
  expect(() => validatePluginConfig(descriptor, { state: 'chosen-by-generator' }, facts)).not.toThrow()
})
const plugin = {
  id: 'studio',
  version: '1.0',
  configSchema: {
    type: 'object',
    properties: {
      'tilde~/': { type: 'integer', minimum: 1, maximum: 8 },
      zero: { type: 'boolean' },
      one: { type: 'string' },
    },
    required: ['tilde~/'],
    dependencies: { zero: ['one'] },
    additionalProperties: false,
  },
}

it.each([
  [{}, '/tilde~0~1'],
  [{ 'tilde~/': 0 }, '/tilde~0~1'],
  [{ 'tilde~/': 1, zero: false }, '/one'],
  [{ 'tilde~/': 1, 'extra/field': false }, '/extra~1field'],
])('retains a JSON pointer from the authoritative schema validator for %j', (value, path) => {
  try {
    validatePluginConfig(plugin, value, facts, 'studio.json')
    expect.fail('invalid config passed admission')
  } catch (error) {
    expect(error).toBeInstanceOf(PackCompositionError)
    const config = { pluginId: 'studio', file: 'studio.json', issues: [{ path, message: expect.any(String) }] }
    expect(error).toMatchObject({ config })
    expect(worldPackCliErrorEnvelope(error, ['validate'])).toMatchObject({
      details: {
        compositionCode: 'PACK_COMPOSITION_INVALID',
        ...config,
      },
    })
  }
})
it('returns only public issue fields from custom validators, not arbitrary plugin properties or config values', () => {
  try {
    validatePluginConfig(
      { ...plugin, validateConfig: () => [{ path: '/nested', message: 'not a member', raw: 'DO_NOT_SEND' }] },
      { 'tilde~/': 1 },
      facts,
    )
    expect.fail('validator was not called')
  } catch (error) {
    const result = worldPackCliErrorEnvelope(error, ['validate'])
    expect(result.details).toMatchObject({ pluginId: 'studio', issues: [{ path: '/nested', message: 'not a member' }] })
    expect(JSON.stringify(result)).not.toContain('DO_NOT_SEND')
  }
})
