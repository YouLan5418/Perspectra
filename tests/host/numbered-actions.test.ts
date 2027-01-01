import { useModelInput } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import { isJsonObject } from '@perspectra/sdk/contracts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { createRoleplayCore } from '../support/roleplay-runtime.ts'

const inputFromWire = useModelInput()

it.each(['legacy_single', 'batch_single', 'native_multi'] as const)(
  'binds an authorized move after an invalid choice in %s without duplicating user windows',
  async toolProtocolMode => {
    const dataDirectory = mkdtempSync(join(tmpdir(), 'numbered-move-'))
    const actor = 'character:companion'
    const attempts: Record<string, unknown>[] = []
    const provider = await startFakeProvider('openai', call => {
      const messages = call.body.messages as { role: string; content: string }[]
      const context = messages.find(m => m.role === 'user' && m.content?.startsWith('【角色档案】'))
      if (context && inputFromWire(call.body).context.character.characterId === actor) {
        attempts.push(call.body)
        if (attempts.length <= 2) {
          const c = inputFromWire(call.body).context
          const destination = c.affordances
            .find((o: { actionType: string }) => o.actionType === 'move')
            ?.destinations?.find((row: unknown[]) => row[2] === 'location:back-room')
          const parameters = { choice: attempts.length === 1 ? 9999 : destination?.[0] }
          if (toolProtocolMode === 'native_multi') return { calls: [{ name: 'move', args: parameters }] }
          if (toolProtocolMode === 'batch_single')
            return { tool: { ops: [{ kind: 'world_action', actionType: 'move', parameters }] } }
          return { tool: { decision: 'perform', actionType: 'move', parameters } }
        }
      }
      return toolProtocolMode === 'native_multi'
        ? { text: 'abstain' }
        : toolProtocolMode === 'batch_single'
          ? { tool: { abstain: true } }
          : { tool: { decision: 'abstain' } }
    })
    const models = fakeModels(provider.endpoint)
    const host = await createRoleplayCore({
      dataDirectory,
      packPath: packFixture('prototype-g1'),
      models: {
        default: { ...models.default, decision: { ...models.default.decision, toolProtocolMode } },
        characters: {},
      },
      frozenContext: { softLimitTokens: 40000 },
    })
    onTestFinished(async () => {
      await host.close()
      await provider.close()
      rmSync(dataDirectory, { recursive: true, force: true })
    })
    await host.submit('在吗？')
    expect(attempts.length).toBeGreaterThanOrEqual(2)
    expect(attempts[1]!.tools).toEqual(attempts[0]!.tools)
    expect(JSON.stringify(attempts[1])).toContain('choice')
    for (const attempt of attempts) {
      const messages = attempt.messages as { role: string; content: string }[]
      expect(messages.filter(m => m.role === 'user' && m.content?.startsWith('【角色档案】'))).toHaveLength(1)
      expect(JSON.stringify(attempt)).not.toContain('actionExplanations')
    }
    const store = new WorldStore(join(dataDirectory, 'world.sqlite'))
    try {
      const results = store
        .readEvents(host.address)
        .filter(
          e =>
            e.eventType === 'action.resolved' &&
            isJsonObject(e.data) &&
            e.data.actorId === actor &&
            e.data.actionType === 'move',
        )
      expect(results).toHaveLength(1)
      expect(results[0]!.data).toMatchObject({ accepted: true })
      expect(JSON.stringify(store.readRoundAuthority(host.address, results[0]!.transactionId))).toContain(
        'location:back-room',
      )
    } finally {
      store.close()
    }
  },
)
