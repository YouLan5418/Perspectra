import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { WorldApplication, characterVisibleItems } from '@perspectra/core'
import { createCoreRulebookRegistry, currentEntityState } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import { officialCharacterLoop } from '@perspectra/providers/character-loop'
import { brandId, type CharacterId, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { actorWorldView } from '../../apps/host/src/gameplay/world-view.ts'
import { characterExecutionResult } from '../../apps/host/src/runtime/execution-feedback.ts'
import { basicInteractionPackage } from '../fixtures/frozen-interaction-world.ts'
import { frozenIntentWorld } from '../fixtures/player-intent-world.ts'

const npc = brandId('character:npc', 'CharacterId')
const player = brandId('character:player', 'CharacterId')
const bob = brandId('character:bob', 'CharacterId')
const transfer = {
  entityId: 'entity:cup',
  characterId: bob,
  interactionId: 'base:take',
  fromLocationId: 'location:room',
  fromHolderId: null,
  toHolderId: bob,
  toLocationId: null,
}
const action = {
  actionType: 'interact',
  parameters: {
    bindingId: 'binding:entity:cup:base:take',
    targetRef: { kind: 'entity', id: 'entity:cup' },
    definitionRef: { id: 'base:take', version: 1 },
    arguments: {},
  },
}
const draft = (eventType: string, data: WorldJsonObject): WorldEventDraft => ({ eventType, eventVersion: 1, data })

async function attempt(witnesses: CharacterId[], revoke?: 'remove' | 'replace') {
  const root = mkdtempSync(join(tmpdir(), 'item-witness-'))
  const world = frozenIntentWorld()
  const { address } = world.manifest
  const worldPath = join(root, 'world.sqlite'),
    sessionPath = join(root, 'session.sqlite')
  const interactionPackages = [basicInteractionPackage]
  const app = new WorldApplication({
    worldPath,
    sessionPath,
    memoryPath: join(root, 'memory.sqlite'),
    interactionPackages,
  })
  const store = new WorldStore(worldPath)
  onTestFinished(async () => {
    store.close()
    await app.close()
    rmSync(root, { recursive: true, force: true })
  })
  app.activate(world)
  const events = [draft('entity.transferred', transfer)]
  for (const observerId of witnesses) {
    const id = 'seen-' + observerId
    events.push(
      draft('observation.upsert', {
        id,
        value: { observerId, content: { actorId: bob, status: 'accepted', interaction: transfer } },
      }),
    )
    if (revoke === 'remove') events.push(draft('observation.remove', { id }))
    if (revoke === 'replace')
      events.push(
        draft('observation.upsert', {
          id,
          value: {
            observerId,
            content: { actorId: bob, status: 'accepted', speech: { text: '另一个观察', characterId: bob } },
          },
        }),
      )
  }
  events.push(draft('world.tick-advanced', { tick: 1 }))
  await store.commitRound({
    address,
    expectedHeadSeq: store.head(address).headSeq,
    expectedTick: 0,
    nextTick: 1,
    transactionId: brandId('test:take', 'TransactionId'),
    roundId: brandId('test:take', 'InteractionRoundId'),
    events,
    outbox: [],
    correlationId: 'take',
  })
  const prefix = store.readEvents(address)
  const scope = await app.createInstanceScope()
  const script = actorWorldView(worldPath, address, world.manifest, prefix, player, prefix.length)
  const items = characterVisibleItems(world.manifest, prefix, player, [npc, player, bob])
  const result = await app.withExecutionResources({ address, scope }, async ({ createTurn }) =>
    createTurn({
      loop: officialCharacterLoop,
      rulebooks: createCoreRulebookRegistry({ interactionPackages }),
      executionResult: characterExecutionResult,
      decide: async ({ request }) =>
        request.continuation ? { decision: 'abstain' } : { decision: 'perform', ...action },
    }).run(npc),
  )
  expect(result.performResult?.status).toBe('rejected')
  await app.deliver(address, 'feedback')
  const latest = store.readEvents(address)
  expect(currentEntityState(latest, 'entity:cup')?.holderId).toBe(bob)
  const observations = latest
    .slice(prefix.length)
    .filter(e => e.eventType === 'observation.upsert')
    .map(e => (e.data as WorldJsonObject).value as WorldJsonObject)
  const description = (id: CharacterId) =>
    (observations.find(o => o.observerId === id)!.content as WorldJsonObject).resultDescription
  const db = new DatabaseSync(sessionPath, { readOnly: true })
  try {
    const rows = db.prepare('SELECT payload_json FROM session_events ORDER BY session_event_seq').all()
    expect(rows).toHaveLength(1)
    expect(JSON.parse(String(rows[0]!.payload_json)).value.content.resultDescription).toBe(description(player))
  } finally {
    db.close()
  }
  return { actor: description(npc), recipient: description(player), items, scriptItems: script.items }
}

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
] as const)(
  'reveals a rejected move of custody only to a witness (actor=%s, recipient=%s)',
  async (actor, recipient) => {
    const result = await attempt([...(actor ? [npc] : []), ...(recipient ? [player] : [])])
    expect(String(result.actor).includes('Bob')).toBe(actor)
    expect(String(result.recipient).includes('Bob')).toBe(recipient)
  },
)

it.each(['remove', 'replace'] as const)(
  'revokes the evidence from feedback and script inventory after %s',
  async mode => {
    const result = await attempt([npc, player], mode)
    expect.soft(result.actor).not.toContain('Bob')
    expect.soft(result.recipient).not.toContain('Bob')
    for (const items of [result.items, result.scriptItems]) {
      expect.soft(JSON.stringify(items)).not.toContain('entity:cup')
      expect.soft(JSON.stringify(items)).not.toContain('character:bob')
    }
  },
)
