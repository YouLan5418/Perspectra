import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AutonomyPolicy } from '@perspectra/providers/scheduler'
import type { ActivityState } from '@perspectra/sdk/contracts'
import { activityOperationOptions } from '../../../apps/host/src/gameplay/activity-projection.ts'
import { AutonomyRuntime } from '../../../apps/host/src/runtime/autonomy-runtime.ts'
import { frozenInteractionWorld } from '../../fixtures/frozen-interaction-world.ts'
import { fieldStudyFixture } from '../../support/field-study.ts'
import { openRpgWorld } from '../../support/rpg-fixture.ts'

const npc = 'character:npc'
const player = 'character:player'
const short = 'activity:play'
const full = 'activity:cards:play'
const world = frozenInteractionWorld()
function setup(id: string, targetIds?: string[], collision = false) {
  const config = {
    characters: [
      {
        characterId: npc,
        everyPlayerTurns: 1,
        opportunities: 1,
        locationIds: ['location:room'],
        interactions: [id],
        triggers: [{ actionType: 'interact', definitionId: id }],
        ...(targetIds ? { targetIds } : {}),
      },
    ],
  }
  const source = {
    config,
    characterIds: [player, npc],
    locationIds: ['location:room'],
    targetIds: [player, npc],
    definitionIds: [full, 'activity:child:play', ...(collision ? [short] : [])],
  }
  const policy = AutonomyPolicy.parse(config, source, player)
  const resolve = vi.fn(() => ({ status: 'accepted' as const, events: [] }))
  const state: ActivityState = {
    id: 'game',
    revision: 3,
    participants: [player, npc],
    game: { active: true, phase: 'open', round: 1, turn: npc, public: {}, private: {}, internal: {} },
  }
  const option = activityOperationOptions(
    state,
    { speech: 'free', speechChoices: [], narration: true, move: false, interactions: [], operations: ['play'] },
    [{ id: 'play', label: '出牌', requiresTurn: true, quick: false, schema: {} }],
    npc,
  )[0]!
  const business = { ...option, bindingId: 'gameplay', arguments: {} }
  const base = {
    affordances: () => [
      { actionType: 'interact', actionVersion: 2, interactions: collision ? [business, option] : [option] },
    ],
    resolve,
  }
  const rules = new AutonomyRuntime(policy, source, player).rulebooks(base).resolve('builtin:speak-move', 2, 'test')
  const context = (key: string, participants = state.participants) => ({
    manifest: world.manifest,
    characterId: npc,
    events: [
      ...world.genesisEvents,
      {
        eventType: 'activity.updated',
        data: {
          activityKey: 'cards',
          state: { ...state, id: 'parent', suspendedTurn: npc, game: { ...state.game, active: false } },
        },
      },
      { eventType: 'activity.updated', data: { activityKey: key, state: { ...state, participants } } },
    ],
  })
  const action = {
    actionType: 'interact',
    parameters: {
      definitionRef: option.definitionRef!,
      bindingId: option.bindingId!,
      targetRef: option.targetRef!,
      arguments: option.arguments!,
    },
  }
  return { rules, context, action, policy, resolve, option, business }
}

it.each([full, short])('accepts %s on both autonomy checks while retaining the activity wire reference', id => {
  const { rules, context, action, resolve, option } = setup(id)
  const view = context('cards')
  expect(rules.affordances(view)[0]?.interactions).toEqual([option])
  expect(rules.resolve({ ...view, action }).status).toBe('accepted')
  expect(resolve).toHaveBeenCalledWith({ ...view, action })
  expect(action.parameters.definitionRef).toEqual({ id: short, version: 1 })
})

it('keeps scoped grants tied to the actual foreground, its participant and the declared targets', () => {
  const { rules, context, action, resolve } = setup(full)
  for (const view of [context('child'), context('cards', [player])]) {
    expect(rules.affordances(view)).toEqual([])
    expect(rules.resolve({ ...view, action }).status).toBe('rejected')
  }
  expect(resolve).not.toHaveBeenCalled()
  expect(setup(full, []).rules.affordances(context('cards'))).toEqual([])
})

it.each([short, full])('keeps autonomous permission %s unambiguous when a world action occupies the short name', id => {
  const { rules, context, option, action, resolve, business } = setup(id, undefined, true)
  const view = context('cards')
  expect(rules.affordances(view)[0]?.interactions).toEqual([id === full ? option : business])
  expect(rules.resolve({ ...view, action }).status).toBe(id === full ? 'accepted' : 'rejected')
  expect(
    rules.resolve({
      ...view,
      action: { ...action, parameters: { ...action.parameters, bindingId: 'gameplay', arguments: {} } },
    }).status,
  ).toBe(id === short ? 'accepted' : 'rejected')
  expect(resolve).toHaveBeenCalledTimes(1)
})

it('does not count a bound business action with the same short name as a scoped autonomy trigger', () => {
  const { policy } = setup(full, undefined, true)
  const business = {
    transactionId: 't',
    seq: 1,
    pause: false,
    actionType: 'interact',
    activityKey: 'cards',
    operation: 'play',
    definitionId: short,
  }
  expect(policy.due({ actions: [business], afterSeq: 0 })).toEqual([])
  expect(policy.due({ actions: [{ ...business, definitionId: full }], afterSeq: 0 })).toEqual([npc])
})

it('counts a scoped trigger for its activity only and keeps ordinary bound identities distinct', () => {
  const action = {
    transactionId: 'turn',
    seq: 1,
    pause: false,
    actionType: 'interact',
    activityKey: 'cards',
    operation: 'play',
    definitionId: short,
  }
  const { policy } = setup(full)
  expect(policy.due({ actions: [action], afterSeq: 0 })).toEqual([npc])
  expect(policy.due({ actions: [{ ...action, activityKey: 'child' }], afterSeq: 0 })).toEqual([])
  expect(policy.due({ actions: [{ ...action, definitionId: 'base:give' }], afterSeq: 0 })).toEqual([])
  expect(setup(short).policy.due({ actions: [action], afterSeq: 0 })).toEqual([npc])
})

it('includes the selected script activity operations when opening a world with scoped autonomy', async () => {
  const { root, pack, data } = fieldStudyFixture()
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const source = join(pack, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(source, 'utf8'))
  manifest.plugins['official-autonomy'] = {}
  manifest.assetFiles.push('autonomy.json')
  writeFileSync(source, JSON.stringify(manifest))
  const { characters } = JSON.parse(readFileSync(join(pack, 'characters.json'), 'utf8'))
  const actor = characters.find((row: { characterId: string }) => row.characterId === 'character:cheng')
  writeFileSync(
    join(pack, 'autonomy.json'),
    JSON.stringify({
      characters: [
        {
          characterId: actor.characterId,
          everyPlayerTurns: 1,
          opportunities: 1,
          locationIds: [actor.initialLocationId],
          interactions: ['activity:field-study:leave'],
          triggers: [{ actionType: 'interact', definitionId: 'activity:field-study:pass-book' }],
        },
      ],
    }),
  )
  const game = await openRpgWorld(pack, data)
  await game.close()
})
