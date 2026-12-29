import { Context } from '@deepseek-ai/cordis'
import type { ActionAffordance } from '@perspectra/core/kernel'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { HostCapabilities } from '../../apps/host/src/host-capabilities.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { CarrierContext } from '../../apps/host/src/runtime/carrier-context.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { ScriptedModel } from '../../packages/providers/src/scripted-model/index.ts'
import { writeFixture } from '../fixtures/world-source.ts'

const player = 'character:player'
const schema = { type: 'object', properties: {}, additionalProperties: false }
const align = (actions: readonly ActionAffordance[] = []) =>
  actions
    .flatMap(action => action.interactions ?? [])
    .find(option => (option.definitionRef as WorldJsonObject | undefined)?.id === 'status:observatory-align')

it('keeps the activity allow alias when the player menu refreshes between world ticks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'activity-context-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const packPath = join(root, 'pack')
  writeFixture(packPath, 'observatory')
  cpSync('examples/unity-activity-lab/v2-pack', packPath, { recursive: true, force: true })
  const path = join(packPath, 'plugins.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  manifest.modules[0].capabilities[0].contexts = [
    { key: 'battle-menu', scope: 'character', characters: [player], maxAgeMs: 30000, schema },
  ]
  writeFileSync(path, JSON.stringify(manifest))
  const script = join(packPath, 'scripts/activities/observatory.js')
  writeFileSync(
    script,
    readFileSync(script, 'utf8')
      .replace(
        'opening, operations: [],',
        "opening, bindings: [{id:'mirror',operation:{id:'status:observatory-align',version:1},mode:'allow',label:'调整镜面'}], operations: [],",
      )
      .replace(
        "interactions: ['status:observatory-align','status:observatory-seal'], operations: []",
        "interactions: ['status:observatory-seal'], operations: ['mirror']",
      ),
  )

  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
  })
  const capabilities = new HostCapabilities(ctx)
  const method = { arguments: schema, result: schema, effect: 'external' } as const
  let reads = 0
  let menu!: CarrierContext
  capabilities.register({
    id: 'unity-observatory',
    version: '0.1.0',
    methods: { align: method, seal: method },
    open: async world => {
      menu = new CarrierContext(world)
      return {
        readContext: (key, actor, activityId) => {
          reads++
          return menu.read(key, actor, activityId)
        },
        invoke: async () => {
          throw new Error('Menu projection must not dispatch a device operation')
        },
        close: async () => {},
      }
    },
  })
  const model = new ScriptedModel()
  const runtime = await WorldHostRuntime.create({
    packPath,
    dataDirectory: join(root, 'data'),
    capabilities,
    models: model.models,
    composition: assembleRoleplay({ llmTransport: model.provider }),
  })
  onTestFinished(() => runtime.close())
  const start = await runtime.activityAction({
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: 'start',
  })
  expect(align(start.availableActions)).toBeUndefined()

  const alias = { key: 'observatory', id: 'mirror' }
  let previous
  for (const revision of [1, 2]) {
    expect(
      menu.put({
        contextGeneration: menu.contextGeneration,
        key: 'battle-menu',
        characterId: player,
        revision,
        value: {},
      }),
    ).toBe('accepted')
    const offered = align(runtime.characterAffordances(player))
    expect(offered).toMatchObject({ label: '调整镜面', activityBinding: { ...alias, mode: 'allow' } })
    expect(offered?.bindingId).toMatch(/^statusctx:/u)
    expect(offered?.bindingId).not.toBe(previous)
    previous = offered?.bindingId
    const state = await runtime.state()
    const count = reads
    const snapshot = runtime.creatorInspection({ characterId: player })
    expect
      .soft(snapshot.runtimeCapabilities?.find(e => e.key === 'status:observatory-align')?.offeredToPlayer)
      .toBe(true)
    expect
      .soft(snapshot.character?.operationProjection?.candidates?.operations)
      .toContainEqual({ id: 'status:observatory-align', version: 1 })
    expect(reads).toBe(count)
    expect
      .soft(align(state.availableActions))
      .toMatchObject({ bindingId: previous, label: '调整镜面', activityBinding: { ...alias, mode: 'allow' } })
    expect.soft(projectPlayerView(state).actions).toContainEqual(
      expect.objectContaining({
        label: '调整镜面',
        activityBinding: alias,
        statusOperation: true,
        target: expect.objectContaining({ kind: 'self', id: player }),
      }),
    )
  }
})
