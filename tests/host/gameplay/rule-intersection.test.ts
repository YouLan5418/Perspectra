import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ActionAffordance, WorldJsonObject } from '@perspectra/sdk/contracts'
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
  },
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
        id:'${operation}', argumentSchema:empty, resultSchema:{type:'null',nullable:true},
        offer:()=>[{id:'observe', label:'观察', parameters:{}}],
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
              // Propose the valid binding even if the candidate was removed. Hiding a tool alone is insufficient.
              const result = await activation.submit({
                decision: 'perform',
                actionType: 'interact',
                parameters: parameters(actor),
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
