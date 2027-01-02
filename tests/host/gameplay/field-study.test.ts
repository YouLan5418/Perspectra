import { randomBytes } from 'node:crypto'
import { listenOnSafePort } from '../../../apps/host/src/safe-port.ts'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorldStore } from '@perspectra/core/store'
import type { AutonomyAction } from '@perspectra/sdk'
import { AutonomyRuntime } from '../../../apps/host/src/runtime/autonomy-runtime.ts'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { expect, it, onTestFinished } from 'vitest'
import { frontendActionRequest } from '@perspectra/frontend'
import { brandId, type ActionAffordance, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { assembleRoleplay } from '../../../apps/host/src/official-bundle.ts'
import { preflightSave } from '../../../apps/host/src/save-preflight.ts'
import { FrontendActions, projectPlayerView } from '../../../apps/host/src/runtime/frontend-adapter.ts'
import { createHostServer, type HostState } from '../../../apps/host/src/runtime/http-server.ts'
import { fieldStudyFixture } from '../../support/field-study.ts'
import { openRpgWorld } from '../../support/rpg-fixture.ts'

const player = 'character:player'
const cheng = 'character:cheng'
const search = 'investigation:search'
const activityKey = 'field-study'
type World = Awaited<ReturnType<typeof openRpgWorld>>
function setup() {
  const { root, pack, data } = fieldStudyFixture()
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  return (options?: Parameters<typeof openRpgWorld>[2]) => openRpgWorld(pack, data, options)
}

function option(state: HostState) {
  const rows = projectPlayerView(state).actions.filter(
    row => (row.action.parameters.definitionRef as WorldJsonObject | undefined)?.id === search,
  )
  expect(rows).toHaveLength(1)
  return rows[0]!
}

function charge(events: ReturnType<World['events']>, actor: string, energy: number) {
  const updates = events.filter(e => e.eventType === 'status.updated')
  expect(updates).toHaveLength(1)
  expect((updates[0]!.data as WorldJsonObject).changes).toEqual([
    { holderId: actor, key: 'energy', value: energy },
    { holderId: actor, key: 'clues', value: ['clue:letter'] },
  ])
  return updates[0]!.transactionId
}

it('reuses the generated search through the public HTTP player interface with one charge and one stage receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'study-player-http-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const pack = join(root, 'pack')
  execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', pack])
  const world = await openRpgWorld(pack, join(root, 'data'))
  onTestFinished(() => world.close())
  const token = randomBytes(32).toString('hex')
  const server = createHostServer(world.runtime, token)
  const port = await listenOnSafePort(server)
  onTestFinished(async () => {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  })
  const base = 'http://127.0.0.1:' + port + '/frontend-api/v1/'
  const headers = { 'x-playtest-token': token, 'content-type': 'application/json' }
  const view = async () => {
    const response = await fetch(base + 'view', { headers })
    expect(response.status).toBe(200)
    const result = (await response.json()) as ReturnType<typeof projectPlayerView>
    expect(result).not.toHaveProperty('operationProjection')
    return result
  }
  const perform = async (optionId: string, actionId: string, status = 200) => {
    const response = await fetch(base + 'action', {
      method: 'POST',
      headers,
      body: JSON.stringify({ actionId, requestId: actionId, operation: 'perform', payload: { optionId } }),
    })
    await response.json()
    expect(response.status).toBe(status)
  }
  const select = async (id: string) => {
    const candidates = (await view()).actions.filter(
      row => (row.action.parameters.definitionRef as WorldJsonObject | undefined)?.id === id,
    )
    expect(candidates).toHaveLength(1)
    return candidates[0]!.id
  }
  const ordinary = await select(search)
  const initial = world.events().length
  await perform(ordinary, 'ordinary')
  const before = world.events().slice(initial)
  charge(before, player, 2)
  expect(before.some(e => e.eventType === 'activity.updated')).toBe(false)
  await perform(await select('host:activity-start'), 'start')
  const bound = await select(search)
  expect(bound).not.toEqual(ordinary)
  const atStart = world.events()
  await perform(ordinary, 'stale', 400)
  expect(world.events()).toEqual(atStart)
  await perform(bound, 'bound')
  const committed = world.events()
  const recent = committed.slice(atStart.length)
  const tx = charge(recent, player, 1)
  expect(recent.filter(e => e.eventType === 'activity.updated')).toMatchObject([
    {
      transactionId: tx,
      data: { operation: 'record', operationRef: { id: search, version: 1 } },
    },
  ])
  await perform(bound, 'bound')
  expect(world.events()).toEqual(committed)
})

it('refuses to open a second world in an existing save after replacing the activity script', async () => {
  const open = setup()
  const world = await open()
  const { pack, data } = world
  const file = join(pack, 'scripts/activities/field-study.js')
  const source = readFileSync(file, 'utf8')
  const events = world.events()
  await world.close()

  writeFileSync(file, source.replace('收回勘查簿', '取回勘查簿'))
  await expect(preflightSave(pack, data)).rejects.toThrow(/世界包与存档中的世界不一致/)
  await expect(open().then(changed => changed.close())).rejects.toThrow(/世界包与存档中的世界不一致/)

  writeFileSync(file, source)
  const restored = await open()
  onTestFinished(() => restored.close())
  expect(restored.events()).toEqual(events)
})

it('shares a search between the player and the stage, settling only its active binding and preserving retries across reopen', async () => {
  const open = setup()
  const world = await open()
  const { runtime, events } = world
  let submitted: ReturnType<typeof option>['action']
  try {
    const ordinary = option(await runtime.state())
    const first = events().length
    await runtime.perform(ordinary.action, undefined, 'ordinary')
    const outside = events().slice(first)
    charge(outside, player, 2)
    expect(outside.filter(e => e.eventType === 'activity.updated')).toHaveLength(0)
    const started = await runtime.activityAction({
      activityKey,
      activityId: null,
      revision: 0,
      operation: 'start',
      parameters: {},
      requestId: 'start',
    })
    const bound = option(started)
    submitted = bound.action
    expect(bound.action.parameters.definitionRef).toEqual(ordinary.action.parameters.definitionRef)
    expect(bound.id).not.toBe(ordinary.id)
    const atStart = events()
    await expect(runtime.perform(ordinary.action, undefined, 'stale-before-start')).rejects.toThrow()
    expect(events()).toEqual(atStart)
    const stage = new FrontendActions(runtime)
    const perform = (actionId: string) =>
      stage.perform(
        frontendActionRequest({ actionId, requestId: actionId, operation: 'perform', payload: { optionId: bound.id } }),
      )
    const from = events().length
    await perform('inside')
    const after = events()
    const inside = after.slice(from)
    const tx = charge(inside, player, 1)
    const updates = inside.filter(e => e.eventType === 'activity.updated')
    expect(updates).toHaveLength(1)
    expect(updates[0]!.transactionId).toBe(tx)
    expect(updates[0]!.data).toMatchObject({ operationRef: { id: search, version: 1 }, operation: 'record' })
    // Count the single accepted action through its ordinary identity and its activity alias.
    const observed: AutonomyAction[] = []
    const scheduler = new AutonomyRuntime(
      {
        instruction: '',
        roles: [
          {
            characterId: brandId(cheng, 'CharacterId'),
            opportunities: 1,
            everyPlayerTurns: 1,
            locationIds: ['location:archive'],
            interactions: [search],
            triggers: [
              { actionType: 'interact', definitionId: search },
              { activityKey, operation: 'record' },
            ],
          },
        ],
        permits: () => true,
        due: ({ actions }) => {
          observed.push(...actions)
          return []
        },
      },
      {
        config: {},
        characterIds: [player, cheng],
        locationIds: ['location:archive'],
        targetIds: [],
        definitionIds: [search],
      },
      player,
    )
    const store = new WorldStore(join(world.data, 'world.sqlite'))
    try {
      scheduler.due(store, runtime.address, player, 0, after.at(-1)!.seq)
    } finally {
      store.close()
    }
    expect(observed.filter(action => action.transactionId === tx)).toEqual([
      expect.objectContaining({ definitionId: search, activityKey, operation: 'record' }),
    ])

    const state = await runtime.state()
    expect(state.activity).toMatchObject({
      revision: Number(started.activity!.revision) + 1,
      game: { round: 2, public: { records: 1 } },
    })
    expect(option(state).id).not.toBe(bound.id)
    await perform('inside')
    await expect(perform('stale-stage')).rejects.toThrow('不在玩家当前可用操作中')
    await expect(runtime.perform(bound.action, undefined, 'stale-direct')).rejects.toThrow()
    expect(events()).toEqual(after)
    expect(JSON.stringify(world.inputs)).not.toContain('clue:letter')
    const witness = inside.filter(
      e =>
        e.eventType === 'observation.upsert' &&
        ((e.data as WorldJsonObject).value as WorldJsonObject).observerId === cheng,
    )
    expect(witness.length).toBeGreaterThan(0)
    expect(JSON.stringify(witness)).not.toContain('clue:letter')
  } finally {
    await world.close()
  }
  const restored = await open()
  try {
    const state = await restored.runtime.state()
    expect(state.activity).toMatchObject({ game: { active: true, round: 2, public: { records: 1 } } })
    // This retry reaches the durable authority after the frontend's local deduplication cache is gone.
    const reloaded = restored.events()
    await restored.runtime.perform(submitted, undefined, 'inside')
    expect(restored.events()).toEqual(reloaded)
    const request = {
      activityKey,
      operation: 'leave',
      parameters: {},
      requestId: 'leave',
      activityId: String(state.activity!.id),
      revision: Number(state.activity!.revision),
    }
    const before = restored.events().length
    await restored.runtime.activityAction(request)
    const after = restored.events()
    const ending = after.slice(before)
    expect(ending.filter(e => e.eventType === 'activity.updated')).toHaveLength(1)
    expect(ending.filter(e => e.eventType === 'status.updated')).toHaveLength(0)
    await restored.runtime.activityAction(request)
    expect(restored.events()).toEqual(after)
    expect((await restored.runtime.state()).activity).toMatchObject({
      game: { active: false, round: 3, public: { records: 1 } },
    })
  } finally {
    await restored.close()
  }
})

it.each(['ordinary', 'activity', 'unassigned'] as const)(
  'lets a local decision tree use exactly the permitted search in %s without a model or a separate writer',
  async mode => {
    const results: string[] = []
    const observed: string[] = []
    function preparePack() {
      if (mode === 'ordinary') return setup()
      // Use the runnable pack, including its real grant and explicit native tool hint.
      const root = mkdtempSync(join(tmpdir(), 'study-decision-'))
      onTestFinished(() => rmSync(root, { recursive: true, force: true }))
      const pack = join(root, 'pack')
      execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', pack])
      if (mode === 'unassigned') {
        const path = join(pack, 'worldpack.source.json')
        const manifest = JSON.parse(readFileSync(path, 'utf8'))
        delete manifest.operationGrants.characters[cheng]
        writeFileSync(path, JSON.stringify(manifest))
      }
      return (options?: Parameters<typeof openRpgWorld>[2]) => openRpgWorld(pack, join(root, 'world'), options)
    }
    const world = await preparePack()({
      composition: assembleRoleplay({
        characterLoop: {
          id: 'field-study-observer',
          version: '1.0.0',
          open: async () => ({
            async run(activation) {
              const request = activation.prepare({ canPerform: true, continuation: false })
              const offers = request.context.affordances as unknown as ActionAffordance[]
              const selected = offers
                .flatMap(a => a.interactions ?? [])
                .find(o => (o.definitionRef as WorldJsonObject).id === search)
              if (activation.characterId === cheng) observed.push(selected ? search : 'absent')
              if (activation.characterId === cheng && !results.length && selected) {
                const { definitionRef, targetRef, bindingId, arguments: args } = selected
                const result = await activation.submit({
                  decision: 'perform',
                  actionType: 'interact',
                  parameters: { definitionRef, targetRef, bindingId, arguments: args },
                })
                results.push(result.status)
              } else await activation.submit({ decision: 'abstain' })
              return 'abstained'
            },
          }),
        },
      }),
    })
    try {
      const start =
        mode === 'ordinary'
          ? undefined
          : await world.runtime.activityAction({
              activityKey,
              activityId: null,
              revision: 0,
              operation: 'start',
              parameters: {},
              requestId: 'begin',
            })
      const before = world.events().length
      if (start)
        await world.runtime.activityAction({
          activityKey,
          activityId: String(start.activity!.id),
          revision: Number(start.activity!.revision),
          operation: 'pass-book',
          parameters: {},
          requestId: 'pass',
        })
      else await world.runtime.submit('澄，看看房里有没有留下什么。')
      expect(observed.length).toBeGreaterThan(0)
      expect(world.inputs).toEqual([])
      const events = world.events().slice(before)
      const settlements = events.filter(
        e => e.eventType === 'activity.updated' && (e.data as WorldJsonObject).operation === 'record',
      )
      if (mode === 'unassigned') {
        expect(observed).not.toContain(search)
        expect(results).toEqual([])
        expect(events.filter(e => e.eventType === 'status.updated')).toEqual([])
        expect(settlements).toHaveLength(0)
        return
      }
      expect(results).toEqual(['accepted'])
      const tx = charge(events, cheng, 2)
      expect(settlements.map(e => e.transactionId)).toEqual(start ? [tx] : [])
      if (start)
        expect((await world.runtime.state()).activity).toMatchObject({ game: { round: 2, public: { records: 1 } } })
    } finally {
      await world.close()
    }
  },
)
