import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { capabilityContent } from '../../apps/host/src/editor/capability-content.ts'
import { testsBook } from '../../apps/host/src/editor/tests.ts'

it('offers legacy status parameters to authors from the same declaration, without exposing the raw schema in the public directory', async () => {
  const pack = resolve('examples/public-world')
  const { registry } = await capabilityContent(pack)
  const { candidates } = await testsBook(pack)
  const id = 'status:give'
  expect(candidates.interactions).toContain(id)
  const summary = registry.get('operation', id)
  expect(summary?.parameterSummary).toEqual({ count: 1, required: 1 })
  expect(JSON.stringify(summary)).not.toContain('recipientId')
  const schema = registry.operationParameters(id)
  expect(schema).toMatchObject({ properties: { recipientId: { type: 'string' } }, required: ['recipientId'] })
  expect(candidates.interactionParameters.filter(row => row.id === id)).toEqual([
    {
      id,
      label: summary!.title,
      schema,
      hints: [{ path: ['recipientId'], reference: 'character' }],
    },
  ])
})
