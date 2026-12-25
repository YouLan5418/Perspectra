import { packFixture } from '../support/pack-fixture.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, onTestFinished } from 'vitest'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { createRoleplayCore } from '../support/roleplay-runtime.ts'
import { estimateRequestTokens } from '@perspectra/providers/chat'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { executeWorldRound } from '@perspectra/core'

it('charges both tool fallbacks to one decision and publishes only the accepted response', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'protocol-fallback-'))
  const provider = await startFakeProvider('openai', call => {
    if (call.body.tool_choice === 'auto') return { status: 400, body: 'multiple tools not supported' }
    if (JSON.stringify(call.body.tools).includes('"ops"')) return { status: 422, body: 'invalid tool schema' }
    return { tool: { decision: 'publish', segments: [{ type: 'speech', text: '听见了。' }] } }
  })
  const target = fakeModels(provider.endpoint, 'openai', 'google-vertex/gemini-3.8-flash').default.memory
  const host = await createRoleplayCore({
    dataDirectory,
    packPath: packFixture('cross-scene-activity'),
    models: { default: { decision: target, memory: target }, characters: {} },
    executionBudget: { maxActivations: 1 },
    frozenContext: { softLimitTokens: 24000 },
  })
  onTestFinished(async () => {
    await host.close()
    await provider.close()
    rmSync(dataDirectory, { recursive: true, force: true })
  })
  host.requestInspection(true)
  const state = await host.submit('在吗？')
  expect(state.transcript.filter(line => line.text === '听见了。')).toHaveLength(1)
  expect(provider.calls).toHaveLength(3)
  expect(JSON.stringify(provider.calls[0]!.body.tools)).toContain('recall_observations')
  const ops = '0.function.parameters.properties.ops'
  expect(provider.calls[1]!.body.tools).toHaveProperty(ops + '.items.properties.parameters.properties.choice')
  expect(provider.calls[1]!.body.tools).toHaveProperty(ops + '.maxItems', 16)
  const detail = host.creatorInspection({ characterId: 'character:companion' }).character!
  expect(detail.mind.decision?.usage).toMatchObject({ logicalDecisions: 1, sends: 3, observedHttpAttempts: 3 })
})

it.each(['native_multi', 'batch_single'] as const)(
  'budgets %s repairs with private tool history and only inspects logical messages',
  async toolProtocolMode => {
    const dataDirectory = mkdtempSync(join(tmpdir(), 'epoch-repair-'))
    const actor = 'character:companion'
    let first = true
    const provider = await startFakeProvider('openai', call => {
      if (first && call.userText.includes(actor) && JSON.parse(call.userText).context.character.characterId === actor) {
        first = false
        return {
          thinking: 'PRIVATE_THOUGHT' + '想'.repeat(7000),
          calls: [{ name: toolProtocolMode === 'native_multi' ? 'express' : 'submit_actions', args: {} }],
        }
      }
      return toolProtocolMode === 'native_multi' ? { text: 'abstain' } : { tool: { abstain: true } }
    })
    const models = fakeModels(provider.endpoint)
    const host = await createRoleplayCore({
      dataDirectory,
      packPath: packFixture('prototype-g1'),
      models: {
        default: { ...models.default, decision: { ...models.default.decision, toolProtocolMode } },
        characters: {},
      },
      frozenContext: { softLimitTokens: 16000 },
    })
    onTestFinished(async () => {
      await host.close()
      await provider.close()
      rmSync(dataDirectory, { recursive: true, force: true })
    })
    host.requestInspection(true)
    const path = join(dataDirectory, 'world.sqlite')
    const store = new WorldStore(path),
      leases = new WriterLeaseService(path)
    try {
      await executeWorldRound({ store, leases, address: host.address, owner: 'history' }, () => ({
        authority: { source: 'test' },
        events: [
          {
            eventType: 'observation.upsert',
            eventVersion: 1,
            data: { id: 'long', value: { observerId: actor, content: { text: '旧'.repeat(8000) } } },
          },
        ],
      }))
    } finally {
      leases.close()
      store.close()
    }
    await host.submit('在吗？')
    const retries = provider.calls.filter(call => JSON.stringify(call.body).includes('PRIVATE_THOUGHT'))
    expect(retries).toHaveLength(1)
    const retry = retries[0]!
    expect(provider.calls.some(call => call.userText.includes('旧'.repeat(8000)))).toBe(true)
    expect(JSON.stringify(retry.body)).not.toContain('旧'.repeat(8000))
    expect(JSON.stringify(retry.body)).toContain('format_error')
    expect(JSON.stringify(retry.body)).toContain('criticalHistory')
    const detail = host.creatorInspection({ characterId: actor }).character!
    expect(JSON.stringify(detail)).not.toContain('PRIVATE_THOUGHT')
    expect(detail.mind.decision?.segments?.requestTokens).toBe(estimateRequestTokens(JSON.stringify(retry.body)))
    expect(detail.mind.decision?.segments).toMatchObject({ epoch: 2, rotation: 'budget' })
    expect(detail.mind.decision!.segments!.requestTokens).toBeLessThanOrEqual(16000)
    expect(detail.mind.decision?.usage).toMatchObject({ logicalDecisions: 1, sends: 2, observedHttpAttempts: 2 })
  },
)
