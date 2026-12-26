import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolutionAuthority, type ActionAffordance, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { WorldApplication } from '@perspectra/core'
import { createCoreRulebookRegistry } from '@perspectra/core/kernel'
import { createGameplayRuntime } from '../../../apps/host/src/gameplay/index.ts'
import { investigationGameplay, searchOperation } from '../../../packages/sdk/src/gameplay.example.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../../fixtures/frozen-interaction-world.ts'
import { WorldStore } from '@perspectra/core/store'
import { WorldHostRuntime } from '../../../apps/host/src/runtime/world-runtime.ts'
import { writeFixture } from '../../fixtures/world-source.ts'
import { fakeModels } from '../../support/fake-provider.ts'

const operation = 'audit:observe'
const friend = 'character:friend'
const companion = 'character:companion'
const player = 'character:player'
const parameters = (actor: string) => ({
  targetRef: { kind: 'character', id: actor },
  bindingId: 'gameplay',
  definitionRef: { id: operation, version: 1 },
  arguments: {},
})
const offers = (values: readonly ActionAffordance[]) =>
  values
    .flatMap(value => value.interactions ?? [])
    .filter(item => (item.definitionRef as WorldJsonObject).id === operation)

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function open(
  name: 'character-autonomy' | 'launcher-demo',
  options: {
    interactions: string[]
    targetIds?: string[]
    fixed?: boolean
  },
  proposal?: WorldJsonObject,
) {
  const root = mkdtempSync(join(tmpdir(), 'host-rule-intersection-'))
  cleanup.push(async () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const packPath = join(root, 'pack')
  writeFixture(packPath, name)
  // An ordinary native operation offered to everyone, independent of the legacy activity script.
  writeFileSync(
    join(packPath, 'scripts/gameplay.cjs'),
    `
    const empty = {type:'object',properties:{},required:[],additionalProperties:false};
    module.exports = {
      id:'audit-observer', version:'1', dataVersion:1, requiredServices:[], configSchema:empty,
      operations:[{
        id:'${operation}', argumentSchema:${options.fixed ? "{type:'object',properties:{choice:{type:'string',enum:['A','B']}},required:['choice'],additionalProperties:false}" : 'empty'}, resultSchema:{type:'null',nullable:true},
        offer:()=>${options.fixed ? "['A','B'].map(choice=>({id:'observe-'+choice,label:'观察'+choice,parameters:{choice}}))" : "[{id:'observe', label:'观察', parameters:{}}]"},
        resolve:()=>({status:'accepted', outcome:null, effects:[]})
      }]
    };
  `,
  )
  if (name === 'character-autonomy') {
    const path = join(packPath, 'autonomy.json')
    const config = JSON.parse(readFileSync(path, 'utf8'))
    Object.assign(config.characters[0], options)
    writeFileSync(path, JSON.stringify(config))
  } else {
    const path = join(packPath, 'scripts/activity.js')
    writeFileSync(
      path,
      readFileSync(path, 'utf8')
        .replace('1 + Math.floor(Math.random() * 100)', '73')
        .replace('interactions: []', 'interactions: ' + JSON.stringify(options.interactions)),
    )
  }
  const actor = name === 'character-autonomy' ? friend : companion
  const seen: WorldJsonObject[][] = []
  const outcomes: string[] = []
  const runtime = await WorldHostRuntime.create({
    dataDirectory: join(root, 'data'),
    packPath,
    models: fakeModels('http://127.0.0.1:1/v1/chat/completions'),
    plugins: {
      characterLoop: {
        id: 'direct-proposal',
        version: '1.0.0',
        open: async () => ({
          async run(activation) {
            const request = activation.prepare({ canPerform: true, continuation: false })
            if (activation.characterId === actor && !seen.length) {
              seen.push(offers(request.context.affordances as unknown as ActionAffordance[]))
              // Propose directly even if the candidate was removed. Hiding a tool alone is insufficient.
              const result = await activation.submit({
                decision: 'perform',
                actionType: 'interact',
                parameters:
                  proposal ??
                  (options.fixed ? { ...parameters(actor), arguments: { choice: 'B' } } : parameters(actor)),
              })
              outcomes.push(result.status)
            } else await activation.submit({ decision: 'abstain' })
            return 'abstained'
          },
        }),
      },
    },
  })
  cleanup.push(() => runtime.close())
  const observed = (id: string) => {
    const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address).filter(event => {
        if (event.eventType !== 'observation.upsert') return false
        const value = (event.data as WorldJsonObject).value as WorldJsonObject
        const content = value.content as WorldJsonObject
        return (
          value.observerId === id &&
          content.actorId === id &&
          content.operationId === operation &&
          content.status === 'accepted'
        )
      })
    } finally {
      store.close()
    }
  }
  return { runtime, actor, seen, outcomes, observed }
}

it.each([
  { reason: 'empty interaction list', interactions: [], allowed: false },
  { reason: 'excluded target', interactions: [operation], targetIds: [companion], allowed: false },
  { reason: 'allowed operation and target', interactions: [operation], targetIds: [friend], allowed: true },
])('uses the role limits for both preview and a direct autonomous proposal ($reason)', async row => {
  const { runtime, actor, seen, outcomes, observed } = await open('character-autonomy', {
    interactions: row.interactions,
    ...(row.targetIds ? { targetIds: row.targetIds } : {}),
  })
  const preview = offers(runtime.characterAffordances(actor))
  expect(preview).toHaveLength(row.allowed ? 1 : 0)
  await runtime.submit('继续。')
  expect.soft(seen).toEqual([preview])
  expect.soft(outcomes).toEqual([row.allowed ? 'accepted' : 'rejected'])
  expect(observed(actor)).toHaveLength(row.allowed ? 1 : 0)
})

it('keeps both fixed arguments when an activity participant receives two bindings for the same operation', async () => {
  const { runtime, actor, seen, outcomes, observed } = await open('launcher-demo', {
    interactions: [operation],
    fixed: true,
  })
  const started = await runtime.activityAction({
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: 'start',
  })
  const args = (items: WorldJsonObject[]) => items.map(item => item.arguments)
  const preview = offers(runtime.characterAffordances(actor))
  expect(args(preview)).toEqual([{ choice: 'A' }, { choice: 'B' }])
  await runtime.activityAction({
    activityId: String(started.activity!.id),
    revision: Number(started.activity!.revision),
    operation: 'pass',
    parameters: {},
    requestId: 'pass',
  })
  expect.soft(seen.map(args)).toEqual([args(preview)])
  expect(outcomes).toEqual(['accepted'])
  expect(observed(actor)).toHaveLength(1)
})

it.each([false, true])(
  'applies the running activity policy to native player and NPC proposals (allowed=%s)',
  async allowed => {
    const { runtime, actor, seen, outcomes, observed } = await open('launcher-demo', {
      interactions: allowed ? [operation] : [],
    })
    expect(offers(runtime.characterAffordances(actor))).toHaveLength(1)
    const started = await runtime.activityAction({
      activityId: null,
      revision: 0,
      operation: 'start',
      parameters: {},
      requestId: 'start',
    })
    expect(started.activity?.game).toMatchObject({ active: true })
    const preview = offers(runtime.characterAffordances(actor))
    expect.soft(preview).toHaveLength(allowed ? 1 : 0)
    const proposal = runtime.submit('/act interact ' + JSON.stringify(parameters(player)))
    if (allowed) await proposal
    else await expect.soft(proposal.then(() => undefined)).rejects.toThrow(/活动期间禁止此交互|这次操作未被规则接受/u)
    expect.soft(observed(player)).toHaveLength(allowed ? 1 : 0)
    await runtime.activityAction({
      activityId: String(started.activity!.id),
      revision: Number(started.activity!.revision),
      operation: 'pass',
      parameters: {},
      requestId: 'pass',
    })
    expect.soft(seen.map(values => values.length)).toEqual([allowed ? 1 : 0])
    expect.soft(outcomes).toEqual([allowed ? 'accepted' : 'rejected'])
    expect(observed(actor)).toHaveLength(allowed ? 1 : 0)
  },
)

it.each(['gameplay', 'status'])(
  'checks offered targets for a direct proposal using the %s binding',
  async bindingId => {
    // The role permits the thermos, but this operation only offers the actor. The intersection is empty.
    const targetRef = { kind: 'entity', id: 'entity:thermos' }
    const { runtime, actor, seen, outcomes, observed } = await open(
      'character-autonomy',
      { interactions: [operation], targetIds: [targetRef.id] },
      { ...parameters(friend), targetRef, bindingId },
    )
    expect(offers(runtime.characterAffordances(actor))).toEqual([])
    await runtime.submit('继续。')
    expect(seen).toEqual([[]])
    expect.soft(outcomes).toEqual(['rejected'])
    expect(observed(actor)).toHaveLength(0)
  },
)

it('never treats an unrelated native operation as an activity control to skip its offered targets', async () => {
  const { runtime, observed } = await open('launcher-demo', { interactions: [operation] })
  const started = await runtime.activityAction({
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: 'start',
  })
  expect(started.activity?.game).toMatchObject({ active: true })
  for (const bindingId of ['gameplay', String(started.activity!.id)]) {
    const action = { ...parameters(player), bindingId, targetRef: { kind: 'entity', id: 'entity:thermos' } }
    const result = runtime.submit('/act interact ' + JSON.stringify(action))
    await expect
      .soft(result.then(() => undefined))
      .rejects.toThrow(bindingId === 'gameplay' ? '当前目标不可执行该操作。' : '当前操作绑定无效或已过期。')
  }
  expect(observed(player)).toHaveLength(0)
})

it('keeps implicit binding idempotent but intersects explicit limits on an already bound resolver', async () => {
  const root = mkdtempSync(join(tmpdir(), 'host-rule-rebind-'))
  const world = frozenInteractionWorld()
  const address = world.manifest.address
  const app = new WorldApplication({
    worldPath: join(root, 'world.sqlite'),
    sessionPath: join(root, 'session.sqlite'),
    memoryPath: join(root, 'memory.sqlite'),
    interactionPackages: [basicInteractionPackage],
  })
  cleanup.push(async () => {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  app.activate(world)
  const scope = await app.createInstanceScope()
  const engine = await app.createExecutionEngine({ scope, address })
  const native = await createGameplayRuntime(app, {
    scope,
    address,
    engine,
    availableServices: ['status', 'activities'],
  })
  native.register(investigationGameplay, { cluePrefix: 'clue:', maxEnergy: 3 })
  await native.initialize()
  const core = createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] })
  const original = native.resolver(core.resolve('builtin:speak-move', 2, 'rebind', address))
  const restricted = native.resolver(original, { interactions: [] })
  const wider = native.resolver(restricted, { interactions: [searchOperation.id] })
  await app.withExecutionResources({ scope, address }, async ({ store }) => {
    const context = {
      manifest: world.manifest,
      manifestHash: world.manifestHash,
      events: store.readEvents(address),
      asOfWorldSeq: store.head(address).headSeq,
      characterId: player,
      resolutionAuthority: resolutionAuthority('player', 'standard'),
    }
    const action = {
      actionType: 'interact',
      parameters: {
        targetRef: { kind: 'location', id: 'location:room' },
        bindingId: 'gameplay',
        definitionRef: { id: searchOperation.id, version: 1 },
        arguments: { locationId: 'location:room', effort: 1 },
      },
    }
    for (const [rules, allowed] of [
      [original, true],
      [native.resolver(original), true],
      [restricted, false],
      [wider, false],
    ] as const) {
      const choices = rules
        .affordances(context)
        .flatMap(row => row.interactions ?? [])
        .filter(option => (option.definitionRef as WorldJsonObject).id === searchOperation.id)
      expect.soft(choices).toHaveLength(allowed ? 1 : 0)
      expect.soft(rules.resolve({ ...context, action }).status).toBe(allowed ? 'accepted' : 'rejected')
    }
  })
})
