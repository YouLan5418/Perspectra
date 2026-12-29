import { expect, it } from 'vitest'
import { activityObject } from '@perspectra/core'
import { CognitionProjectionRebuilder, WorldStore } from '@perspectra/core/store'
import { ActivityScript } from '@perspectra/providers/activities'
import {
  brandId,
  hashWorldJson,
  readState,
  type ActivityState,
  type CharacterCognitionView,
  type WorldEventDraft,
} from '@perspectra/sdk/contracts'
import { activityScript, parseGraph } from '../../../apps/host/src/editor/activity-graph.ts'
import { ActivityStateRules } from '../../../apps/host/src/gameplay/activity-state.ts'
import { characterRequestText } from '../../../packages/providers/src/chat/character-context-text.ts'

const mia = brandId('character:mia', 'CharacterId')
const lin = brandId('character:lin', 'CharacterId')
const address = {
  tenantId: brandId('tenant:festival', 'TenantId'),
  worldId: brandId('world:festival', 'WorldId'),
  branchId: brandId('branch:main', 'BranchId'),
}

function attitude(
  id: string,
  characterId: string,
  target: string,
  facet: string,
  intensityPermille: number,
  awareness = 'conscious',
): WorldEventDraft {
  const source = { sourceKind: 'worldpack-test/v2', sourceId: id, sourceHash: hashWorldJson('festival', { id }) }
  return {
    eventType: 'relationship-attitude.upsert',
    eventVersion: 1,
    data: {
      id,
      characterId,
      value: {
        target,
        facet,
        type: 'trust',
        intensityPermille,
        confidencePermille: 500,
        awareness,
        status: 'active',
        source,
        basisRefs: [source],
      },
    },
  }
}

async function project(store: WorldStore) {
  store.createBranch(address)
  const commit = async (id: string, events: WorldEventDraft[]) => {
    const head = store.head(address)
    await store.commitRound({
      address,
      transactionId: brandId('transaction:' + id, 'TransactionId'),
      roundId: brandId('round:' + id, 'InteractionRoundId'),
      expectedHeadSeq: head.headSeq,
      expectedTick: head.tick,
      nextTick: head.tick + 1,
      events,
      outbox: [],
      correlationId: id,
    })
    return store.head(address).headSeq
  }
  const opening = await commit('opening', [
    attitude('first', mia, lin, 'reliability', 300),
    attitude('second', mia, lin, 'reliability', 400),
    attitude('latent', mia, lin, 'judgment', 500, 'unrecognized'),
    attitude('reverse', lin, mia, 'reliability', 600),
  ])
  const closing = await commit('closing', [attitude('first', mia, lin, 'reliability', 700)])
  const builder = new CognitionProjectionRebuilder(store)
  return {
    before: builder.rebuildCharacterAt(address, mia, opening),
    after: builder.rebuildCharacterAt(address, mia, closing),
    reverse: builder.rebuildCharacterAt(address, lin, closing),
  }
}

function read(
  view: CharacterCognitionView,
  recordId: string,
  facet = 'reliability',
  targetId = lin,
  actorId = view.characterId,
) {
  return readState({ scope: 'relationship', key: 'attitude', actorId, targetId, facet, recordId, view })
}

it('reads the matching owner, target, facet and record at the committed cognition watermark', async () => {
  const store = new WorldStore(':memory:')
  try {
    const { before, after, reverse } = await project(store)
    expect(read(before, 'first')).toMatchObject({ intensityPermille: 300 })
    expect(read(after, 'first')).toMatchObject({ intensityPermille: 700 })
    expect(read(after, 'second')).toMatchObject({ intensityPermille: 400 })
    expect(read(reverse, 'reverse', 'reliability', mia)).toMatchObject({ intensityPermille: 600 })
    expect(read(after, 'reverse', 'reliability', mia)).toBeUndefined()
    expect(read(after, 'first', 'reliability', mia)).toBeUndefined()
    expect(read(after, 'first', 'reliability', lin, lin)).toBeUndefined()
    expect(read(after, 'first', 'judgment')).toBeUndefined()
    expect(read(after, 'latent', 'judgment')).toMatchObject({ awareness: 'unrecognized', intensityPermille: 500 })
    expect(read(after, 'first')).not.toBe(after.relationships.find(row => row.id === 'first')?.value)
  } finally {
    store.close()
  }
})

it('renders unrecognized attitudes only in the owning character’s subjective cognition', async () => {
  const store = new WorldStore(':memory:')
  try {
    const { after, reverse } = await project(store)
    const render = (view: CharacterCognitionView) =>
      characterRequestText({ context: { character: { characterId: view.characterId }, cognition: view } })
    // Awareness describes the owner's subjective state. It does not transfer the record to its target.
    const owner = render(after)
    const target = render(reverse)
    expect(owner).toContain('judgment')
    expect(owner).toContain('unrecognized')
    expect(owner).not.toContain('"intensityPermille":600')
    expect(target).toContain('"intensityPermille":600')
    expect(target).not.toContain('judgment')
    expect(target).not.toContain('unrecognized')
  } finally {
    store.close()
  }
})

const base = {
  key: 'festival',
  title: '校庆',
  variables: [
    { scope: 'private', key: 'ticket', label: '已盖章', type: 'boolean', initial: false },
    { scope: 'shared', key: 'count', label: '人数', type: 'number', initial: 0 },
    { scope: 'internal', key: 'winner', label: '奖品', type: 'string', initial: '红花' },
  ],
}
const port = { id: 'stamp', label: '盖章', condition: { kind: 'always' } }
const effect = { kind: 'local', ref: 'ticket', value: true }
const choices = { ...base, opening: '', choices: [{ ...port, speech: '', result: '已盖章', next: 'stay', effect }] }
const flow = {
  ...base,
  graphVersion: 2,
  entryStageId: 'desk',
  nodes: [
    { kind: 'stage', id: 'desk', title: '柜台', description: '', ports: [port] },
    { kind: 'effect', id: 'mark', title: '记录', description: '已盖章', effects: [effect] },
  ],
  edges: [
    { id: 'mark', fromNode: 'desk', fromPort: 'stamp', toNode: 'mark' },
    { id: 'return', fromNode: 'mark', fromPort: 'next', toNode: 'desk' },
  ],
}

for (const [name, raw] of [
  ['choices', choices],
  ['flow', flow],
] as const) {
  it('reads the generated ' + name + ' instance before and after a private assignment', () => {
    const graph = parseGraph(raw)
    const script = new ActivityScript({
      key: graph.key,
      entry: 'scripts/activities/festival.js',
      source: activityScript(graph),
    })
    const rules = new ActivityStateRules(script.definition, mia, graph.key)
    const state: ActivityState = {
      id: 'festival-1',
      revision: 1,
      participants: [mia],
      game: rules.game(
        script.initialize({ playerId: mia }, () => 0.5),
        [mia],
      ),
    }
    const instances = new Map([[graph.key, state]])
    const request = {
      scope: 'activity',
      activity: graph.key,
      instanceId: state.id,
      revision: state.revision,
      actorId: mia,
      instances,
    } as const
    const ticket = { ...request, area: 'private', key: 'ticket' } as const
    expect(readState(ticket)).toBe(false)
    expect(readState({ ...request, area: 'shared', key: 'count' })).toBe(0)
    expect(readState({ ...request, area: 'shared', key: 'count', actorId: lin })).toBeUndefined()
    expect(readState({ ...ticket, actorId: lin })).toBeUndefined()
    expect(readState({ ...ticket, area: 'shared' })).toBeUndefined()
    expect(state.game.internal).toMatchObject({ variables: { winner: '红花' } })
    expect(readState({ ...request, area: 'internal', key: 'winner' })).toBeUndefined()
    expect(rules.scoped(state, mia).game).not.toHaveProperty('internal')
    const result = activityObject(
      script.resolve(state, mia, port.id, {}, { characterIds: [mia], items: { current: [] } }, null),
    )
    const next = { ...state, revision: 2, game: rules.game(result.game, state.participants) }
    expect(readState(ticket)).toBe(false)
    instances.set(graph.key, next)
    expect(readState(ticket)).toBeUndefined()
    expect(readState({ ...ticket, revision: next.revision })).toBe(true)
  })
}
