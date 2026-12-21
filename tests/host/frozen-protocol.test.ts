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
