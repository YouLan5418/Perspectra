import { createRequire } from 'node:module'
import { expect, it, vi } from 'vitest'
import type { ContentGameplay, OperationAvailability, OperationToolProjection } from '@perspectra/sdk'
import { gameplayDescriptor } from '../../../apps/host/src/gameplay/operation-descriptor.ts'
import { declarationSignature } from '../../../apps/host/src/authoring-registry.ts'
import { investigationGameplay, searchOperation } from '../../../packages/sdk/src/gameplay.example.ts'

it('describes every authored operation without running handlers or projecting private values', () => {
  const script = createRequire(import.meta.url)('../../../examples/gameplay/investigation.cjs') as ContentGameplay
  const forbidden = vi.fn(() => {
    throw new Error('must not execute')
  })
  for (const source of [script, investigationGameplay]) {
    const descriptions = source.operations.map(operation =>
      gameplayDescriptor({ ...operation, offer: forbidden, resolve: forbidden }),
    )
    expect(descriptions.map(entry => entry.id)).toEqual(source.operations.map(op => op.id))
    for (const [i, desc] of descriptions.entries()) {
      const operation = source.operations[i]!
      expect(desc).toMatchObject({
        label: operation.ui?.label,
        availability: { scope: 'world', access: 'everyone' },
        kind: 'interaction',
        signature: declarationSignature({ args: operation.argumentSchema, result: operation.resultSchema }),
      })
      expect(Object.isFrozen(desc)).toBe(true)
      expect(JSON.stringify(desc)).not.toMatch(/locationId|energy|clue:letter|argumentSchema|resultSchema/)
    }
  }
  expect(forbidden).not.toHaveBeenCalled()
})

it('keeps the stable operation identity independent of the presentation and snapshots the declaration', () => {
  const availability: OperationAvailability = { scope: 'world', access: 'assigned' }
  const tool: OperationToolProjection = { presentation: 'native', name: 'search_site', description: '搜查现场' }
  const descriptor = gameplayDescriptor({ ...searchOperation, availability, tool })
  expect(descriptor).toMatchObject({ id: searchOperation.id, availability, tool })
  expect(descriptor.signature).not.toBe(gameplayDescriptor(searchOperation).signature)
  expect(Object.isFrozen(descriptor.availability)).toBe(true)
  expect(Object.isFrozen(descriptor.tool)).toBe(true)
  expect(descriptor.tool).not.toBe(tool)
  expect(descriptor.availability).not.toBe(availability)
  expect(gameplayDescriptor({ ...searchOperation, activity: { key: 'site', operationId: 'search' } })).toMatchObject({
    availability: { scope: 'activity', access: 'participant' },
    kind: 'activity',
  })
})

it.each([
  { availability: { scope: 'world', access: 'participant' } },
  { availability: { scope: 'activity', access: 'everyone' } },
  { availability: { scope: 'typo', access: 'assigned' } },
  { tool: { presentation: 'automatic' } },
  { tool: { presentation: 'native', name: 'two words' } },
  { tool: { presentation: 'native', description: '  ' } },
])('rejects an invalid operation declaration before activation %j', fields => {
  expect(() => gameplayDescriptor({ ...searchOperation, ...fields } as unknown as typeof searchOperation)).toThrow(
    /GAMEPLAY_OPERATION_/,
  )
})
