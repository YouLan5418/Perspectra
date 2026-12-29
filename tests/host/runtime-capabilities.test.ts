import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import type { ContentGameplay } from '@perspectra/sdk'
import { WorldStore } from '@perspectra/core/store'
import { turnToolDeclarations } from '@perspectra/providers/chat'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { gameplayDeclarations } from '../../apps/host/src/gameplay-declarations.ts'
import { availableGameplayServices } from '../../apps/host/src/gameplay/required-services.ts'
import { HostCapabilities } from '../../apps/host/src/host-capabilities.ts'
import { parsePluginManifest } from '../../apps/host/src/host-plugin-manifest.ts'
import { officialWorldOrder } from '../../apps/host/src/official-bundle.ts'
import { createCharacterRecallQueries } from '../../apps/host/src/runtime/character-recall-queries.ts'
import { runtimeDefinitions } from '../../apps/host/src/runtime-capability-definitions.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels } from '../support/fake-provider.ts'
import { investigationFixture } from '../support/investigation-fixture.ts'
import { copyCards } from '../support/cards-fixture.ts'
import { packFixture } from '../support/pack-fixture.ts'

it('registers every world, installer and gameplay service seam', () => {
  const services = runtimeDefinitions()
    .filter(d => d.kind === 'service')
    .map(d => d.key)
  expect(services.toSorted()).toEqual(
    [...officialWorldOrder, 'content', 'worldEvents', 'capabilities', 'frontendServices', 'playerFeed'].sort(),
  )
  expect(parsePluginManifest({ name: 'fixture', version: '1', services }).services).toEqual(services)
  expect(services).toEqual(
    expect.arrayContaining([...availableGameplayServices({ status: true, dice: true, activities: true })]),
  )
})

it('keeps static, project and mounted definitions in sync with turn and recall tools', async () => {
  const pack = packFixture('porch-note')
  const project = await projectCapabilities(pack)
  const sim = await LensSimulation.open(pack)
  const store = new WorldStore(':memory:')
  try {
    const current = sim.previewRuntime.creatorInspection()
    const tools = [
      ...turnToolDeclarations().map(d => d.name),
      ...createCharacterRecallQueries(store, current.address).keys(),
    ].sort()
    for (const entries of [runtimeDefinitions(), project.entries, current.runtimeCapabilities!]) {
      expect(
        entries
          .filter(d => d.kind === 'tool')
          .map(d => d.key)
          .sort(),
      ).toEqual(tools)
    }
    const installed = current.runtimeCapabilities!
    const ids = new Set(installed.map(d => d.id))
    expect(ids.size).toEqual(installed.length)
    for (const entry of project.entries.filter(d =>
      ['activity', 'operation', 'plugin', 'state', 'module', 'event', 'pacing', 'debug'].includes(d.kind),
    ))
      expect(ids.has(entry.id), entry.id).toEqual(true)
    expect(installed.find(d => d.id === 'service/activities')?.providers?.length).toBeGreaterThan(0)
    expect(installed.find(d => d.id === 'activity/read-note')?.running).toBe(false)
    const id = 'operation/read-note/activity:ask-alin'
    expect(installed.find(d => d.id === id)?.offeredToPlayer).toBe(false)
    installed[0]!.title = 'mutation'
    expect(sim.previewRuntime.creatorInspection().runtimeCapabilities![0]!.title).not.toEqual('mutation')
    await sim.previewRuntime.activityAction({
      activityKey: 'read-note',
      activityId: null,
      revision: 0,
      operation: 'start',
      parameters: {},
      requestId: randomUUID(),
    })
    const live = sim.previewRuntime.creatorInspection().runtimeCapabilities!
    expect(live.find(d => d.id === 'activity/read-note')?.running).toBe(true)
    expect(live.find(d => d.id === id)?.offeredToPlayer).toBe(true)
    const projection = sim.previewRuntime.creatorInspection({ characterId: 'character:player' }).character!
      .operationProjection!
    const ask = { id: 'activity:read-note:ask-alin', version: 1 }
    expect(projection.registered).toContainEqual(expect.objectContaining(ask))
    expect(projection.candidates?.operations).toContainEqual(ask)
    expect(live.find(d => d.id === 'operation/read-note/activity:open-note')?.offeredToPlayer).toBe(false)
    expect(JSON.stringify(live)).not.toMatch(/character:companion|activityId|bindingId|arguments|apiKey/)
    expect(await sim.state()).not.toHaveProperty('runtimeCapabilities')
  } finally {
    store.close()
    await sim.close()
  }
})

it('coalesces mirrored state and hides instance-specific card choices', async () => {
  const fixture = copyCards({ reward: { rule: 'auction', amount: 5, minimumBid: 1 } })
  try {
    const sim = await LensSimulation.open(fixture.pack)
    try {
      const entries = sim.previewRuntime.creatorInspection().runtimeCapabilities!
      expect(entries.filter(d => d.id === 'state/cards-credit')).toHaveLength(1)
      const project = await projectCapabilities(fixture.pack)
      const ids = new Set(entries.map(d => d.id))
      for (const d of project.entries.filter(d =>
        ['activity', 'state', 'operation', 'plugin', 'debug', 'module'].includes(d.kind),
      ))
        expect(ids.has(d.id), d.id).toBe(true)
      expect(entries.some(d => d.key.startsWith('activity:choose-'))).toBe(false)
      const projection = sim.previewRuntime.creatorInspection({ characterId: 'character:player' }).character!
        .operationProjection!
      // This pack has only the generated card choice. It has no stable operation to grant.
      expect(entries.filter(row => row.kind === 'operation')).toEqual([])
      expect(projection).toMatchObject({
        sealed: true,
        registered: [],
        candidates: { source: 'player', operations: [] },
      })
      expect(JSON.stringify(projection)).not.toMatch(/:choose-/u)
    } finally {
      await sim.close()
    }
  } finally {
    fixture.cleanup()
  }
})

it('exposes script requirements and custom query names without executing reads or forwarding credentials', async () => {
  const { root, pack, data } = investigationFixture()
  const read = vi.fn(async () => ({ value: 0, sourceRefs: [] }))
  try {
    const project = await projectCapabilities(pack)
    expect(project.entries.map(d => d.id)).toContain('service/status')
    const runtime = await WorldHostRuntime.create({
      dataDirectory: data,
      packPath: pack,
      models: fakeModels('https://fixture.invalid/v1/chat/completions', 'openai', 'secret-model', 'secret-key'),
      queries: new Map([['check_clock', { description: 'private-note', schema: { type: 'object' }, read }]]),
    })
    try {
      const entries = runtime.creatorInspection().runtimeCapabilities!
      const ids = entries.map(d => d.id)
      expect(ids).toContain('plugin/scripts%2Fgameplay')
      expect(ids).toContain('tool/check_clock')
      expect(project.entries.map(d => d.id)).toContain('hook/example-investigation%2FplayerView')
      expect(ids).toContain('hook/example-investigation%2FplayerView')
      expect(ids).toContain('hook/example-investigation%2FinitializeState')
      const definitions = project.entries.filter(
        entry => entry.kind === 'operation' && entry.key.startsWith('investigation:'),
      )
      expect(definitions.map(entry => entry.key).sort()).toEqual(['investigation:search', 'investigation:set-enabled'])
      for (const def of definitions) {
        expect(def.signature).toBeTruthy()
        expect(entries.find(value => value.id === def.id)).toMatchObject({ title: def.title, signature: def.signature })
      }
      expect(entries.find(d => d.id === 'service/content')?.providers).toContainEqual({
        id: 'example-investigation',
        version: '1',
      })
      for (const d of project.entries.filter(d =>
        ['state', 'operation', 'plugin', 'service', 'hook', 'method', 'restriction'].includes(d.kind),
      ))
        expect(ids, d.id).toContain(d.id)
      expect(JSON.stringify(entries)).not.toMatch(
        /secret-model|secret-key|private-note|fixture.invalid|character:player/,
      )
      expect(read).not.toHaveBeenCalled()
    } finally {
      await runtime.close()
    }
  } finally {
    rmSync(root, { force: true, recursive: true })
  }
})

it('observes attachment and revocation without disclosing grants or invoking device methods', async () => {
  const ctx = new Context()
  const dataDirectory = mkdtempSync(join(tmpdir(), 'runtime-bindings-'))
  const packPath = packFixture('plugin-capabilities-demo')
  const capabilities = new HostCapabilities(ctx)
  const method = { effect: 'external' as const, arguments: { type: 'object' }, result: { type: 'object' } }
  const availability = vi.fn(() => 'online' as const)
  const unregister = capabilities.register({
    id: 'demo-device',
    version: '0.1.0',
    methods: { confirm: method, queue: method },
    open: async () => ({
      availability,
      invoke: async () => {
        throw new Error('unexpected call')
      },
      close: async () => {},
    }),
  })
  try {
    const runtime = await WorldHostRuntime.create({
      packPath,
      dataDirectory,
      capabilities,
      models: fakeModels('https://fixture.invalid/v1/chat/completions', 'openai', 'fixture', 'fixture'),
    })
    try {
      availability.mockClear()
      const read = () => runtime.creatorInspection().runtimeCapabilities!
      const snapshot = read()
      expect(snapshot.filter(d => d.kind === 'external')).toEqual([
        { id: 'external/demo-device', kind: 'external', key: 'demo-device', title: 'demo-device', version: '0.1.0' },
      ])
      expect(snapshot.find(d => d.id === 'module/greetings')).toBeDefined()
      expect(availability).not.toHaveBeenCalled()
      await unregister()
      expect(read().filter(d => d.kind === 'external' || d.id === 'service/capabilities')).toEqual([])
    } finally {
      await runtime.close()
    }
  } finally {
    await ctx.fiber.dispose()
    rmSync(dataDirectory, { force: true, recursive: true })
  }
})

it('scopes gameplay methods, restrictions, subscriptions and lifecycle hooks without executing any', () => {
  const sample = createRequire(import.meta.url)('../../examples/gameplay/investigation.cjs') as ContentGameplay
  const forbidden = vi.fn(() => {
    throw new Error('must not execute')
  })
  const subscription = { activityKey: 'reading', point: 'settled', derive: forbidden }
  const definition: ContentGameplay = {
    ...sample,
    id: 'module:a',
    version: '3',
    methods: [{ ...sample.operations[0]!, id: 'method:b', resolve: forbidden }],
    restrictions: [{ id: 'scope', operations: ['private-operation'], check: forbidden }],
    activityHooks: [subscription, subscription, { ...subscription, activityKey: 'writing' }],
    wakeupSources: [{ id: 'visit', nominate: forbidden }],
    afterAction: forbidden,
    onCycleEnd: forbidden,
    playerView: forbidden,
    validateState: forbidden,
    projectState: forbidden,
    validateConfig: forbidden,
    combineChanges: forbidden,
    initializeState: forbidden,
    statusPolicy: { characterIds: ['private-actor'], operations: [], policy: forbidden },
  }
  const rows = gameplayDeclarations(definition)
  const hooks = [
    'initializeState',
    'projectState',
    'validateState',
    'combineChanges',
    'validateConfig',
    'playerView',
    'afterAction',
    'onCycleEnd',
    'statusPolicy',
    'wakeup/visit',
    'activity/reading/settled',
    'activity/writing/settled',
  ]
  expect(rows.map(d => d.kind + '/' + d.key).sort()).toEqual(
    ['method/module:a/method:b', 'restriction/module:a/scope', ...hooks.map(name => 'hook/module:a/' + name)].sort(),
  )
  for (const row of rows) {
    expect(row.version).toBe('3')
    expect(Object.keys(row).sort()).toEqual(['key', 'kind', 'title', 'version'])
  }
  expect(JSON.stringify(rows)).not.toContain('private-')
  expect(forbidden).not.toHaveBeenCalled()
})
