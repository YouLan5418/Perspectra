import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { WorldApplication } from '@perspectra/core'
import { createCoreRulebookRegistry, currentEntityState } from '@perspectra/core/kernel'
import { CharacterViewBuilder } from '@perspectra/core/store'
import { officialCharacterLoop } from '@perspectra/providers/character-loop'
import { RequestInspector, completeTurnTools } from '@perspectra/providers/chat'
import { officialLlmProvider } from '@perspectra/providers/llm'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { runDecision } from '../../apps/host/src/runtime/character-decision.ts'
import { characterExecutionResult } from '../../apps/host/src/runtime/execution-feedback.ts'
import { createWorldReader } from '../../apps/host/src/runtime/world-reader.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../fixtures/frozen-interaction-world.ts'
import { useDecisionInputs } from '../support/decision-inputs.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'

const inputFor = useDecisionInputs()
const actor = brandId('character:npc', 'CharacterId')
const cup = 'entity:cup'
type Option = [number, string, string, { recipientId?: string }?]

it.each([
  ['native_multi', 'character:player'],
  ['native_multi', 'character:bob'],
  ['batch_single', 'character:bob'],
  ['legacy_single', 'character:player'],
] as const)('commits the selected gift to %s / %s once and closes the correct call', async (mode, recipient) => {
  const directory = mkdtempSync(join(tmpdir(), 'operation-tools-'))
  const worldPath = join(directory, 'world.sqlite')
  const interactionPackages = [basicInteractionPackage]
  const app = new WorldApplication({
    worldPath,
    sessionPath: join(directory, 'session.sqlite'),
    memoryPath: join(directory, 'memory.sqlite'),
    interactionPackages,
  })
  onTestFinished(async () => {
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const world = frozenInteractionWorld()
  const { address, characters, locations, entities } = world.manifest
  app.activate(world)
  const scope = await app.createInstanceScope()
  const native = mode === 'native_multi'
  const legacy = mode === 'legacy_single'
  let gifts: Option[] = []
  const server = await startFakeProvider('openai', call => {
    if (gifts.length)
      return native ? { text: 'abstain' } : { tool: legacy ? { decision: 'abstain' } : { abstain: true } }
    const groups = inputFor(call).context.affordances as { options?: Option[] }[]
    // Correlate both authorized choices with the real serialized request.
    expect(call.userText).toContain('当前候选\n' + groups.map(group => JSON.stringify(group)).join('\n'))
    gifts = groups.flatMap(group => group.options ?? []).filter(row => row[2] === cup && row[3]?.recipientId)
    const choice = gifts.find(row => row[3]?.recipientId === recipient)?.[0]
    const parameters = { choice, arguments: {} }
    if (native) return { calls: [{ name: 'interact', args: parameters }] }
    const action = { actionType: 'interact', parameters }
    return {
      tool: legacy
        ? { decision: 'perform', ...action }
        : { ops: [{ kind: 'world_action', callId: 'gift', ...action }] },
    }
  })
  onTestFinished(server.close)
  await app.withExecutionResources({ address, scope }, async ({ createTurn, store }) => {
    const target = fakeModels(server.endpoint).default.decision
    const llm = await officialLlmProvider({
      models: { default: { decision: { ...target, toolProtocolMode: mode } }, characters: {} },
      inspector: new RequestInspector(),
      settings: { publicationCharacters: 2000, modelTimeoutSeconds: 10 },
      onCall: () => {},
      onRoleCall: () => {},
      epoch: {
        softLimitTokens: 40000,
        read: (_, through) => {
          const events = store.readEventPrefix(address, through)
          const { sources } = new CharacterViewBuilder(store).contextSources(address, actor, events)
          return {
            scope: 'scene',
            sources,
            changes: [],
            activeHabits: [],
            activeSentinels: [],
            invalidated: false,
            valid: refs => refs.every(ref => events[ref.sourceSeq - 1]?.eventHash === ref.sourceHash),
          }
        },
      },
    }).open(
      {
        address,
        worldVersion: 'v1',
        instanceDirectory: directory,
        dataDirectory: directory,
        candidate: false,
        world: createWorldReader(worldPath, address),
        cast: {
          characterIds: [actor],
          characterNames: new Map(characters.map(c => [c.characterId, c.name])),
          locationNames: new Map(locations.map(l => [l.locationId, l.name])),
          entityIds: entities.map(e => e.entityId),
          playerName: 'Player',
          playerId: 'character:player',
        },
      },
      scope.signal,
    )

    const shared = {
      rulebooks: createCoreRulebookRegistry({ interactionPackages }),
      loop: officialCharacterLoop,
      executionResult: characterExecutionResult,
    }
    const take = await createTurn({
      ...shared,
      decide: async ({ request }) =>
        request.continuation
          ? { decision: 'abstain' }
          : {
              decision: 'perform',
              actionType: 'interact',
              parameters: {
                targetRef: { kind: 'entity', id: cup },
                bindingId: 'binding:entity:cup:base:take',
                definitionRef: { id: 'base:take', version: 1 },
                arguments: {},
              },
            },
    }).run(actor)
    expect(take.performResult?.status).toBe('accepted')
    const before = store.head(address)
    const session = {}
    const receipts: WorldJsonObject[] = []
    const result = await createTurn({
      ...shared,
      propagateDecisionError: () => true,
      batchEnabled: () => !legacy,
      decide: ({ request, signal, reserveFormatRetry: reserve, beforeModelCall: spendCall }) =>
        runDecision(
          {
            llm,
            presetsPrepare: true,
            simulate: () => undefined,
            spendCall,
            trace: () => {},
          },
          request,
          signal,
          reserve,
          session,
        ),
      onReceipts(_signal, rows, reset) {
        receipts.push(...rows)
        completeTurnTools(session, rows, reset)
      },
    }).run(actor, { maxModelCalls: 2 })

    expect(gifts.map(row => row[3]?.recipientId).sort()).toEqual(['character:bob', 'character:player'])
    expect(new Set(gifts.map(row => row[0])).size).toBe(2)
    expect(result).toMatchObject({ status: 'abstained', calls: 2, performResult: { status: 'accepted' } })
    const events = store.readEvents(address)
    expect(currentEntityState(events, cup)?.holderId).toBe(recipient)
    expect(events.filter(e => e.seq > before.headSeq && e.eventType === 'entity.transferred')).toHaveLength(1)
    expect(store.head(address).tick - before.tick).toBe(1)
    expect(receipts).toEqual([
      { kind: 'world_action', status: 'accepted', ...(legacy ? {} : { callId: native ? 'call_0' : 'gift' }) },
    ])
    expect(server.calls).toHaveLength(2)
    const messages = server.calls[1]!.body.messages as WorldJsonObject[]
    const results = messages.filter(m => m.role === 'tool')
    if (legacy) expect(results).toEqual([])
    else {
      expect(results).toMatchObject([{ tool_call_id: native ? 'call_0' : 'call_fake' }])
      expect(JSON.parse(String(results[0]!.content))).toEqual(native ? receipts[0] : { receipts })
    }
  })
})
