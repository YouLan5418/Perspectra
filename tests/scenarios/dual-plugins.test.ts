import { useModelInput } from '../support/decision-inputs.ts'
import { seedWakeHistory } from '../support/wake-history.ts'
import { packFixture } from '../support/pack-fixture.ts'
import type { SeamProvider, StatusInstance } from '@perspectra/sdk'
import { StatusScripts } from '@perspectra/providers/status'
import { Context } from '@deepseek-ai/cordis'
import { type Server } from 'node:http'
import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import { brandId, hashWorldJson, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { CharacterRuntimeAvailabilityService, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { CharacterTurn, WorldExecutionEngine } from '@perspectra/core'
import { frontendActionRequest, playerViewPatch } from '@perspectra/frontend'
import { RulebookRegistry } from '@perspectra/core/kernel'
import { WorldEventRuntime } from '../../apps/host/src/runtime/world-events.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { FrontendActions, projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { startCarrierGateway } from '../../apps/host/src/runtime/carrier-gateway.ts'
import { CarrierDevices } from '../../apps/host/src/runtime/carrier-capabilities.ts'
import { carrierClient } from '../support/carrier-client.ts'
import { statusFromSource } from '../support/status-runtime.ts'
import { PackModules } from '../../apps/host/src/runtime/pack-modules.ts'
import { readStoryNodes, restoreStoryNode, saveStoryNode } from '../../apps/host/src/story-nodes.ts'
import { assertSettled } from '../../apps/host/src/tail-storage.ts'
import * as tailStorage from '../../apps/host/src/tail-storage.ts'
import {
  HostCapabilities,
  MissingCapabilityError,
  type CapabilityProvider,
  type CapabilityWorld,
} from '../../apps/host/src/host-capabilities.ts'
import { createChatServer, fakeModels } from '../support/fake-provider.ts'

const inputFromWire = useModelInput()

const PLAYER = 'character:player',
  ALLY = 'character:companion',
  OTHER = 'character:friend'
const roots: string[] = [],
  runtimes: WorldHostRuntime[] = [],
  contexts: Context[] = [],
  servers: Server[] = []
const obj = (value: unknown) => value as WorldJsonObject
afterEach(async () => {
  vi.restoreAllMocks()
  for (const runtime of runtimes.splice(0)) await runtime.close()
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
})

function files(modify?: (path: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'dual-plugins-'))
  roots.push(root)
  const packPath = join(root, 'pack'),
    dataDirectory = join(root, 'data')
  cpSync(packFixture('plugin-capabilities-demo'), packPath, { recursive: true })
  modify?.(packPath)
  return { packPath, dataDirectory }
}

async function fixture(
  options: {
    provider?: CapabilityProvider
    otherProvider?: CapabilityProvider
    model?: string
    modelReply?: (input: WorldJsonObject, signal: AbortSignal) => Promise<WorldJsonObject>
    status?: SeamProvider<StatusInstance>
    modify?: (path: string) => void
  } = {},
) {
  const paths = files(options.modify),
    root = new Context()
  contexts.push(root)
  const catalog = new HostCapabilities(root)
  let scopedWorld: CapabilityWorld | undefined
  if (options.provider) {
    const provider = options.provider
    root.effect(() =>
      catalog.register({
        ...provider,
        open: async (world, config) => {
          scopedWorld = world
          return provider.open(world, config)
        },
      }),
    )
  } else {
    const plugin = await import(pathToFileURL(resolve('examples/host-plugins/demo-device.mjs')).href)
    await root.plugin(plugin.default)
  }
  if (options.otherProvider) root.effect(() => catalog.register(options.otherProvider!))
  const compiled = await compileWorldPackSource(paths.packPath, [])
  const modules = PackModules.load(paths.packPath, compiled, catalog)!
  const status = statusFromSource({ modules: modules.sources }, compiled)
  const requests: WorldJsonObject[] = []
  let mode: 'perform' | 'abstain' = 'abstain'
  const server = createChatServer((request, response) => {
    let body = ''
    request.on('data', chunk => {
      body += String(chunk)
    })
    request.on('end', () => {
      const messages = JSON.parse(body).messages as { role: string; content: string }[]
      const input = inputFromWire({ messages }) as WorldJsonObject
      requests.push(input)
      const actor = obj(obj(input.context).character).characterId
      const decision = input.continuation
        ? { decision: 'publish', segments: [{ type: 'speech', text: '我按刚收到的结果继续。' }] }
        : actor === ALLY && mode === 'perform'
          ? {
              decision: 'perform',
              actionType: 'interact',
              parameters: {
                targetRef: { kind: 'character', id: ALLY },
                bindingId: 'status',
                definitionRef: { id: 'status:greetings-confirm', version: 1 },
                arguments: {},
              },
            }
          : { decision: 'abstain' }
      const finish = (value: WorldJsonObject) => {
        if (response.destroyed) return
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ message: { content: JSON.stringify(value) } }))
      }
      if (!options.modelReply) finish(decision as unknown as WorldJsonObject)
      else {
        const controller = new AbortController()
        response.on('close', () => controller.abort())
        void options.modelReply(input, controller.signal).then(finish, error => response.destroy(error as Error))
      }
    })
  })
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const runtime = await WorldHostRuntime.create({
    ...paths,
    capabilities: catalog,
    ...(options.status ? { plugins: { status: options.status } } : {}),
    models: fakeModels(
      'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/chat',
      'openai',
      options.model,
    ),
    timeoutMs: 5000,
  })
  runtimes.push(runtime)
  const events = () => {
    const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address)
    } finally {
      store.close()
    }
  }
  const authorities = () => {
    const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
    try {
      return store
        .readEvents(runtime.address)
        .filter(event => event.eventType === 'world.tick-advanced')
        .flatMap(event => {
          const authority = store.readRoundAuthority(runtime.address, event.transactionId)?.authority
          return authority ? [authority] : []
        })
    } finally {
      store.close()
    }
  }
  const view = async () => projectPlayerView(await runtime.state())
  const action = async (label: string) => {
    const option = (await view()).actions.find(a => a.label === label)
    expect(option, label).toBeDefined()
    return option!.action
  }
  const device = options.provider
    ? undefined
    : (root.get('demoDevice') as {
        worlds(): string[]
        requestCharacter(worldVersion: string, characterId: string): Promise<WorldJsonObject>
      })
  const ask = (characterId: string) =>
    device ? device.requestCharacter(device.worlds()[0]!, characterId) : scopedWorld!.requestCharacter(characterId)
  return {
    ...paths,
    runtime,
    events,
    authorities,
    view,
    action,
    catalog,
    requests,
    ask,
    scope: () => scopedWorld!,
    act: async (label: string) => runtime.perform(await action(label)),
    truth: () => status.truth(events()),
    setMode(value: typeof mode) {
      mode = value
    },
  }
}

it('composes a pack module with a real Cordis provider and reuses the authorized character turn', async () => {
  const f = await fixture()
  expect(f.catalog.list()).toEqual([expect.objectContaining({ id: 'demo-device', version: '0.1.0' })])
  await f.act('请求设备确认')
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(1)
  expect(f.truth().characters[ALLY]!['greetings-count']).toBe(0)
  f.setMode('perform')
  const reply = await f.ask(ALLY)
  expect(reply).toMatchObject({
    status: 'published',
    calls: 2,
    expressions: [expect.objectContaining({ speakerId: ALLY, text: '我按刚收到的结果继续。' })],
  })
  expect(Object.keys(reply).sort()).toEqual(['calls', 'expressions', 'status'])
  expect(f.truth().characters[ALLY]!['greetings-count']).toBe(1)
  expect(f.truth().characters[OTHER]!['greetings-count']).toBe(0)
  const request = f.requests.find(r => !r.continuation && obj(obj(r.context).character).characterId === ALLY)!
  const known = obj(request.context).knownStatus as WorldJsonObject[]
  expect(known.some(entry => entry.holderId === PLAYER && entry.key === 'greetings-count')).toBe(false)
  expect(known.some(entry => entry.holderId === OTHER && entry.key === 'greetings-count')).toBe(false)
  const update = f.events().findLast(e => e.eventType === 'status.updated' && obj(obj(e.data).source).actorId === ALLY)!
  expect(
    f
      .events()
      .some(
        e =>
          e.eventType === 'action.resolved' &&
          e.transactionId === update.transactionId &&
          obj(e.data).accepted === true,
      ),
  ).toBe(true)
  await expect(f.ask(OTHER)).rejects.toThrow('not bound')
  await expect(f.ask(PLAYER)).rejects.toThrow('not bound')
}, 60_000)

it('records a queued acknowledgement without applying the module completion effects', async () => {
  const f = await fixture()
  await f.act('排队请求设备')
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(0)
  expect(
    f.events().some(e => e.eventType === 'status.updated' && String(obj(e.data).description).includes('尚未确认执行')),
  ).toBe(true)
  await f.act('请求设备确认')
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(1)
  expect((await f.runtime.state()).tailRound!.canRegenerate).toBe(false)
  await expect(f.runtime.regenerate('external-no-tail', 'no-external-replay')).rejects.toThrow('不支持')
}, 60_000)

it('filters module actions by policy and rechecks stale options without executing them', async () => {
  let calls = 0
  const f = await fixture({
      provider: provider(async (_method, _args, actorId) => {
        calls++
        return { completion: 'completed', data: { confirmed: true, actorId } }
      }),
    }),
    old = await f.action('请求设备确认')
  await f.act('切换设备可用状态')
  expect((await f.view()).actions.some(a => a.label === '请求设备确认')).toBe(false)
  const head = f.events().length
  await expect(f.runtime.perform(old)).rejects.toThrow()
  expect(f.events()).toHaveLength(head)
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(0)
  expect(calls).toBe(0)
}, 60_000)

it('fails missing required capabilities before world creation and supports a pure pack module', async () => {
  const missing = files()
  const failure = await WorldHostRuntime.create({
    ...missing,
    models: fakeModels('http://127.0.0.1:1/api/chat', 'openai', 'unused'),
  }).catch((error: unknown) => error)
  // The launcher names this capability to the player, so the error must carry it.
  expect(failure).toBeInstanceOf(MissingCapabilityError)
  expect((failure as MissingCapabilityError).capability).toBe('demo-device@0.1.0')
  expect(existsSync(join(missing.dataDirectory, 'world.sqlite'))).toBe(false)
  expect(existsSync(join(missing.dataDirectory, 'current-world.json'))).toBe(false)
  const f = await fixture({
    modify(path) {
      const file = join(path, 'plugins.json'),
        declaration = JSON.parse(readFileSync(file, 'utf8'))
      declaration.modules[0].capabilities = []
      writeFileSync(file, JSON.stringify(declaration))
      const script = join(path, 'plugins/greetings.js')
      writeFileSync(
        script,
        readFileSync(script, 'utf8')
          .replace("capability: 'demo-device', method: 'confirm'", '')
          .replace("capability: 'demo-device', method: 'queue'", ''),
      )
    },
  })
  await f.act('切换设备可用状态')
  expect(f.truth().public['greetings-enabled']).toBe(false)
}, 60_000)

function sharedCapabilityModules(path: string, conflicting = false) {
  const file = join(path, 'plugins.json'),
    declaration = JSON.parse(readFileSync(file, 'utf8'))
  const first = declaration.modules[0]
  first.capabilities[0].config = { channel: 'greetings', options: { primary: 1, fallback: 2 } }
  declaration.modules.push({
    id: 'second',
    entry: 'plugins/second.js',
    characters: first.characters,
    capabilities: [
      {
        config: { options: { fallback: conflicting ? 3 : 2, primary: 1 }, channel: 'greetings' },
        required: true,
        version: '0.1.0',
        id: 'demo-device',
      },
    ],
  })
  writeFileSync(file, JSON.stringify(declaration))
  writeFileSync(
    join(path, 'plugins/second.js'),
    readFileSync(join(path, 'plugins/greetings.js'), 'utf8')
      .replaceAll('greetings-', 'second-')
      .replace('请求设备确认', '请求第二模块确认'),
  )
  const manifestPath = join(path, 'worldpack.source.json'),
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.assetFiles.push('plugins/second.js')
  writeFileSync(manifestPath, JSON.stringify(manifest))
}

it('shares a capability across modules regardless of declaration and nested config key order', async () => {
  const f = await fixture({ modify: path => sharedCapabilityModules(path) })
  await f.act('请求设备确认')
  await f.act('请求第二模块确认')
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(1)
  expect(f.truth().characters[PLAYER]!['second-count']).toBe(1)
}, 60_000)

it('still rejects genuinely conflicting shared capability config', async () => {
  await expect(fixture({ modify: path => sharedCapabilityModules(path, true) })).rejects.toThrow(
    'Conflicting module capability requirement',
  )
})

it('keeps optional missing capabilities out of options while allowing local game rules', async () => {
  const f = await fixture({
    modify(path) {
      const file = join(path, 'plugins.json'),
        declaration = JSON.parse(readFileSync(file, 'utf8'))
      declaration.modules[0].capabilities[0].id = 'optional-device'
      declaration.modules[0].capabilities[0].required = false
      writeFileSync(file, JSON.stringify(declaration))
      const script = join(path, 'plugins/greetings.js')
      writeFileSync(
        script,
        readFileSync(script, 'utf8').replaceAll("capability: 'demo-device'", "capability: 'optional-device'"),
      )
    },
  })
  expect((await f.view()).actions.some(a => a.label === '请求设备确认')).toBe(false)
  await f.act('切换设备可用状态')
  expect(f.truth().public['greetings-enabled']).toBe(false)
}, 60_000)

const empty = { type: 'object', additionalProperties: false, properties: {} }
function patchExternalV2(path: string, policy: object, hook?: string) {
  const file = join(path, 'plugins.json')
  const config = JSON.parse(readFileSync(file, 'utf8'))
  Object.assign(config.modules[0].capabilities[0], policy)
  writeFileSync(file, JSON.stringify(config))
  const script = join(path, 'plugins/greetings.js')
  let code = readFileSync(script, 'utf8').replace(
    "return { message: operation === 'queue' ? '排队招呼' : '你好' }",
    "return operation === 'queue' ? {} : { message: 'test' }",
  )
  if (hook) code = code.replace('globalThis.packPlugin = {', 'globalThis.packPlugin = {\n' + hook + ',')
  writeFileSync(script, code)
}
function provider(invoke: Awaited<ReturnType<CapabilityProvider['open']>>['invoke']): CapabilityProvider {
  return {
    id: 'demo-device',
    version: '0.1.0',
    methods: {
      confirm: {
        arguments: {
          type: 'object',
          additionalProperties: false,
          required: ['message'],
          properties: { message: { type: 'string' } },
        },
        result: { type: 'object', additionalProperties: true },
        effect: 'external',
      },
      queue: { arguments: empty, result: empty, effect: 'external' },
    },
    open: async () => ({ invoke, close: async () => {} }),
  }
}

it('records terminal evidence without a partial reward, and retries only the local authored hook', async () => {
  let invokes = 0
  const f = await fixture({
    provider: provider(async () => {
      invokes++
      return { completion: 'queued', data: {} }
    }),
    modify: path =>
      patchExternalV2(
        path,
        {
          asyncReceipts: [
            {
              method: 'queue',
              onReceipt: true,
              dataSchema: {
                type: 'object',
                required: ['amount'],
                properties: { amount: { const: 3 } },
                additionalProperties: false,
              },
            },
          ],
        },
        `onReceipt(truth, actor, operation, receipt) {
      if (actor !== 'character:player' || operation !== 'queue') throw Error('wrong origin')
      if (truth.public['greetings-enabled']) { while (true) {} }
      return { status: { changes: [{ holderId: actor, key: 'greetings-count', value: receipt.data.amount }],
        reveals: [], description: 'author-confirmed local reward', audience: 'self' } }
    }`,
      ),
  })
  await f.act('排队请求设备')
  const { actionId } = f.runtime.externalActionLedger().at(-1)!
  const deliver = f.scope().submitActionReceipt!
  const oldEvents = f.events()
  await expect(deliver({ actionId, outcome: 'applied', data: { amount: 5 } })).rejects.toThrow('schema')
  expect(f.runtime.externalActionLedger().at(-1)).toMatchObject({ dispatch: 'queued', settlement: 'none' })
  const receipt = { actionId, outcome: 'applied' as const, data: { amount: 3 }, text: 'receipt proof' }
  await expect(deliver(receipt)).resolves.toEqual({
    admission: 'accepted',
    processing: 'recorded',
    settlement: 'failed',
  })
  expect(f.runtime.externalActionLedger().at(-1)).toMatchObject({
    dispatch: 'terminal',
    settlement: 'failed',
    attempt: 1,
    errorCode: 'EXTERNAL_RECEIPT_HOOK_TIMEOUT',
  })
  expect(f.events()).toEqual(oldEvents)
  await expect(deliver(receipt)).resolves.toMatchObject({ admission: 'duplicate', settlement: 'failed' })
  await expect(deliver({ ...receipt, text: 'conflicting different terminal' })).rejects.toThrow('Conflicting')
  expect(f.runtime.externalActionLedger().at(-1)?.conflicts).toBe(1)
  await f.act('切换设备可用状态')
  await expect(f.runtime.retryExternalSettlement(actionId)).resolves.toMatchObject({
    admission: 'accepted',
    settlement: 'settled',
  })
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(3)
  const row = f.runtime.externalActionLedger().at(-1)!
  expect(row).toMatchObject({ terminal: receipt, attempt: 2, settlement: 'settled' })
  const reward = f
    .events()
    .findLast(
      event =>
        event.eventType === 'status.updated' &&
        ((obj(event.data).changes ?? []) as WorldJsonObject[]).some(
          change => change.key === 'greetings-count' && change.value === 3,
        ),
    )!
  expect(
    f
      .events()
      .filter(event => event.transactionId === reward.transactionId && event.eventType === 'observation.upsert'),
  ).toHaveLength(1)
  await expect(f.runtime.retryExternalSettlement(actionId)).resolves.toEqual({ admission: 'unavailable' })
  await expect(deliver(receipt)).resolves.toMatchObject({ admission: 'duplicate', settlement: 'settled' })
  expect(invokes).toBe(1)
}, 20_000)

it('requires a trusted local retry after a terminal is recorded but no game effect commits', async () => {
  let calls = 0
  const f = await fixture({
    provider: provider(async () => {
      calls++
      return { completion: 'queued', data: {} }
    }),
    modify: path =>
      patchExternalV2(
        path,
        {
          asyncReceipts: [
            {
              method: 'queue',
              onReceipt: true,
              dataSchema: { type: 'object' },
            },
          ],
        },
        `onReceipt(_truth, actor) { return { status: { changes: [
      { holderId: actor, key: 'greetings-count', value: 7 },
    ], reveals: [], description: 'local reconciliation', audience: 'self' } } }`,
      ),
  })
  await f.act('排队请求设备')
  const address = f.runtime.address
  const { actionId } = f.runtime.externalActionLedger().at(-1)!
  const receipt = { actionId, outcome: 'applied' as const, data: {}, wakeCharacter: false, text: '' }
  const path = join(f.runtime.dataDirectory, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  try {
    const lease = leases.acquire(address, 'fixture-terminal-commit')
    try {
      // This is the exact durable state left if the Host died after recording terminal evidence but
      // before executing the pure authored resolver. The second test uses a real process kill.
      await store.withExternalActionFence(address, lease.fencingToken, () =>
        expect(
          store.acceptExternalTerminal(
            address,
            actionId,
            receipt,
            hashWorldJson('external-action-terminal', receipt),
            'provider',
            'pending',
          ),
        ).toBe('recorded'),
      )
    } finally {
      leases.release(address, lease.ownerId, lease.fencingToken)
    }
  } finally {
    leases.close()
    store.close()
  }
  await expect(f.scope().submitActionReceipt!({ actionId, outcome: 'applied', data: {} })).resolves.toMatchObject({
    admission: 'duplicate',
    settlement: 'pending',
  })
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(0)
  await expect(f.runtime.retryExternalSettlement(actionId)).resolves.toMatchObject({
    admission: 'accepted',
    settlement: 'settled',
  })
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(7)
  expect(f.runtime.externalActionLedger().at(-1)?.attempt).toBe(1)
  expect(calls).toBe(1)
}, 20_000)

it('coalesces opted-in idle hints without autonomously processing silent or legacy observations', async () => {
  const f = await fixture({
    provider: provider(async () => ({ completion: 'rejected', data: null })),
    modify: path =>
      patchExternalV2(path, {
        observations: [
          {
            type: 'demo.room@1',
            location: 'location:front-room',
            audience: 'global',
            wakeCharacters: [ALLY],
            idleWake: true,
          },
          { type: 'demo.legacy@1', location: 'location:front-room', audience: 'global', wakeCharacters: [ALLY] },
        ],
      }),
  })
  const at = f.requests.length
  const deliver = f.scope().submitObservation!
  await deliver({
    id: 'legacy-idle',
    type: 'demo.legacy@1',
    text: 'not an idle request',
    stimulateCharacterIds: [ALLY],
  })
  await deliver({ id: 'silent-idle', type: 'demo.room@1', text: 'observation only' })
  await delay(400)
  expect(f.requests).toHaveLength(at)
  const before = f.events().filter(event => event.eventType === 'status.updated').length
  for (let i = 0; i < 3; i++)
    await deliver({
      id: 'idle-' + i,
      type: 'demo.room@1',
      text: 'authorized ' + i,
      stimulateCharacterIds: [OTHER, ALLY],
    })
  await vi.waitFor(() => expect(f.requests).toHaveLength(at + 1), { timeout: 3500, interval: 50 })
  const call = f.requests.at(-1)!
  expect(obj(obj(call.context).character).characterId).toBe(ALLY)
  expect(call.canPerform).toBe(false)
  await delay(450)
  expect(f.requests).toHaveLength(at + 1)
  expect(f.events().filter(event => event.eventType === 'status.updated')).toHaveLength(before)
}, 20_000)

const idlePolicy = {
  observations: [
    {
      type: 'demo.idle@1',
      location: 'location:front-room',
      audience: 'global',
      wakeCharacters: [ALLY, OTHER],
      idleWake: true,
    },
  ],
}
const idleMessage = (id: string, target = ALLY) => ({
  id,
  type: 'demo.idle@1',
  text: id,
  stimulateCharacterIds: [target],
})
const modelRole = (request: WorldJsonObject) => obj(obj(request.context).character).characterId

it('finishes an idle decision after a stale activity choice interrupts the previous round', async () => {
  const f = await fixture({
    provider: provider(async () => ({ completion: 'rejected', data: null })),
    modify: path => patchExternalV2(path, idlePolicy),
  })
  const original = CharacterTurn.prototype.run
  let entered = false
  vi.spyOn(CharacterTurn.prototype, 'run').mockImplementation(async function (this: CharacterTurn, role, opts) {
    if (opts?.publicationOnly || !opts?.signal) return original.call(this, role, opts)
    entered = true
    if (!opts.signal.aborted)
      await new Promise<void>(resolve => opts.signal!.addEventListener('abort', () => resolve(), { once: true }))
    return { status: 'interrupted', calls: 0, controlledCommitted: false, publicationCommitted: false }
  })
  const player = f.runtime.submit(
    '/act speak ' + JSON.stringify({ text: '有人吗？', scope: 'scene_public', addresseeIds: [] }),
  )
  await vi.waitFor(() => expect(entered).toBe(true), { timeout: 3500 })
  await expect(
    f.runtime.perform({
      actionType: 'interact',
      parameters: {
        definitionRef: { id: 'host:activity-start', version: 1 },
        activityKey: 'expired',
        previousId: null,
        previousRevision: 0,
      },
    }),
  ).rejects.toThrow('活动入口已失效')
  const interrupted = await player
  expect(interrupted.debug.execution).toMatchObject({ status: 'interrupted' })

  // No replacement player round is admitted. The next eligible work is a fresh, publication-only request.
  const idle = vi.spyOn(WorldExecutionEngine.prototype, 'beginRequest')
  expect(await f.scope().submitObservation!(idleMessage('after-stale-choice'))).toMatchObject({ admission: 'accepted' })
  await vi.waitFor(() => expect(idle.mock.results[0]?.value?.signal.aborted).toBe(true), { timeout: 5000 })
  expect(f.requests).toHaveLength(1)
  expect(f.requests[0]).toMatchObject({ expressionOnly: true, canPerform: false })
  expect(
    f
      .authorities()
      .filter(row => row.wakeKey)
      .map(row => row.to),
  ).toEqual(['claimed', 'completed'])
  expect((await f.runtime.state()).debug.execution).toEqual(interrupted.debug.execution)
}, 14_000)

it.each(['before', 'after'] as const)(
  'does not replay an idle decision in a foreground round when confirmation fails %s its commit',
  async when => {
    const f = await fixture({
      provider: provider(async () => ({ completion: 'rejected', data: null })),
      modify: path => patchExternalV2(path, idlePolicy),
    })
    const turn = vi.spyOn(CharacterTurn.prototype, 'run')
    const requests = vi.spyOn(WorldExecutionEngine.prototype, 'beginRequest')
    const write = WorldStore.prototype.commitRound
    let failed = false
    const fault = vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementation(async function (
      this: WorldStore,
      input,
    ) {
      if (!failed && input.authority?.to === 'completed' && input.authority.wakeKey) {
        failed = true
        if (when === 'after') await write.call(this, input)
        throw new Error('lost idle confirmation')
      }
      return write.call(this, input)
    })
    expect(await f.scope().submitObservation!(idleMessage('lost-confirmation'))).toMatchObject({
      admission: 'accepted',
    })
    await vi.waitFor(() => expect(requests.mock.results[0]?.value?.signal.aborted).toBe(true), { timeout: 5000 })
    fault.mockRestore()
    expect(failed).toBe(true)
    expect(f.requests).toHaveLength(1)
    const transitions = () =>
      f
        .authorities()
        .filter(row => row.wakeKey)
        .map(row => row.to)
    const receipts = when === 'after' ? ['claimed', 'completed'] : ['claimed']
    expect(transitions()).toEqual(receipts)

    await f.act('切换设备可用状态')
    expect(f.truth().public['greetings-enabled']).toBe(false)
    expect(transitions()).toEqual(receipts)
    expect(turn.mock.calls.filter(([, options]) => options?.focusObservationSeq !== undefined)).toHaveLength(1)
  },
  14_000,
)

it.each(['disabled', 'full'] as const)(
  'does not cycle idle claims for an unavailable witness (%s)',
  async reason => {
    const f = await fixture({
      provider: provider(async () => ({ completion: 'rejected', data: null })),
      modify: path => patchExternalV2(path, idlePolicy),
      model: reason === 'full' ? 'gpt-4' : 'fixture',
    })
    const availability = new CharacterRuntimeAvailabilityService(join(f.runtime.dataDirectory, 'world.sqlite'))
    try {
      if (reason === 'disabled')
        availability.set(f.runtime.address, brandId(ALLY, 'CharacterId'), 'disabled', 'fixture')
      else await seedWakeHistory(f.runtime, ALLY)
      const begin = vi.spyOn(WorldExecutionEngine.prototype, 'beginRequest')
      expect(await f.scope().submitObservation!(idleMessage('blocked'))).toMatchObject({ admission: 'accepted' })
      const transitions = () =>
        f
          .authorities()
          .filter(row => row.wakeKey)
          .map(row => row.to)
      if (reason === 'full') {
        await vi.waitFor(() => expect(transitions()).toEqual(['claimed', 'pending']), { timeout: 5000 })
        expect((await f.runtime.state()).debug.lastProviderCall).toMatchObject({
          httpAttempts: 0,
          preflightLimit: 'context',
        })
      }
      await delay(450)
      expect(begin).toHaveBeenCalledTimes(reason === 'full' ? 1 : 0)
      // A later observation prompts another idle scan after both cooldowns.
      const now = Date.now
      vi.spyOn(Date, 'now').mockImplementation(() => now() + 12_000)
      expect(await f.scope().submitObservation!(idleMessage('available', OTHER))).toMatchObject({
        admission: 'accepted',
      })
      await vi.waitFor(() => expect(f.requests.map(modelRole)).toEqual([OTHER]), { timeout: 5000 })
      await vi.waitFor(() =>
        expect(transitions()).toEqual(
          reason === 'full' ? ['claimed', 'pending', 'claimed', 'completed'] : ['claimed', 'completed'],
        ),
      )
      expect(begin).toHaveBeenCalledTimes(reason === 'full' ? 2 : 1)
    } finally {
      availability.close()
    }
  },
  14_000,
)

it('reschedules an existing timer when another character can wake sooner than the cooled-down head', async () => {
  const f = await fixture({
    provider: provider(async () => ({ completion: 'rejected', data: null })),
    modify: path => patchExternalV2(path, idlePolicy),
  })
  const scope = f.scope()
  await scope.submitObservation!(idleMessage('first-a'))
  await vi.waitFor(() => expect(f.authorities().filter(a => a.to === 'completed')).toHaveLength(1))
  await vi.waitFor(async () =>
    expect(await scope.submitObservation!(idleMessage('second-a'))).toMatchObject({ admission: 'accepted' }),
  )
  // Let the previous implementation's initial 2s global timer fire and arm A's 10s cooldown timer.
  await delay(2300)
  expect(f.requests.map(modelRole)).toEqual([ALLY])
  expect(await scope.submitObservation!(idleMessage('first-b', OTHER))).toMatchObject({ admission: 'accepted' })
  // The old timer waited ~10s for A. B must enter under that interval (2s instance cooldown).
  await vi.waitFor(() => expect(f.requests.map(modelRole)).toEqual([ALLY, OTHER]), { timeout: 5000, interval: 60 })
}, 14_000)

it.each([false, true])(
  'lets real player admission preempt idle (provider called: %s)',
  async postModel => {
    let enter!: () => void
    const entered = new Promise<void>(done => {
      enter = done
    })
    let awaken = true
    const waitForAbort = async (signal: AbortSignal) => {
      if (!signal.aborted) await new Promise<void>(end => signal.addEventListener('abort', () => end(), { once: true }))
    }
    const f = await fixture({
      provider: provider(async () => ({ completion: 'rejected', data: null })),
      modify: path => patchExternalV2(path, idlePolicy),
      modelReply: async (input, signal) => {
        if (postModel && awaken && input.expressionOnly === true) {
          awaken = false
          enter()
          await waitForAbort(signal)
        }
        return { decision: 'abstain' }
      },
    })
    if (!postModel) {
      const original = CharacterTurn.prototype.run
      vi.spyOn(CharacterTurn.prototype, 'run').mockImplementation(async function (this: CharacterTurn, role, opts) {
        if (awaken && opts?.publicationOnly && opts.signal) {
          awaken = false
          enter()
          await waitForAbort(opts.signal)
          return { status: 'interrupted', calls: 0, controlledCommitted: false, publicationCommitted: false }
        }
        return original.call(this, role, opts)
      })
    }
    expect(await f.scope().submitObservation!(idleMessage('preempt-case'))).toMatchObject({ admission: 'accepted' })
    await Promise.race([
      entered,
      delay(5000, undefined, { ref: false }).then(() => {
        throw new Error('idle barrier not reached')
      }),
    ])
    const claim = f.authorities().findLast(row => row.to === 'claimed')!
    expect(claim.wakeKey).toBeDefined()
    expect(f.requests).toHaveLength(postModel ? 1 : 0)
    await expect(f.act('切换设备可用状态')).resolves.toBeDefined()
    expect(f.truth().public['greetings-enabled']).toBe(false)
    const transitions = () =>
      f
        .authorities()
        .filter(row => row.wakeKey === claim.wakeKey)
        .map(row => row.to)
    if (postModel) {
      expect(transitions()).toEqual(['claimed'])
      expect(f.requests.filter(input => input.expressionOnly === true && modelRole(input) === ALLY)).toHaveLength(1)
      await f.act('切换设备可用状态')
      expect(transitions()).toEqual(['claimed'])
    } else expect(transitions().slice(0, 2)).toEqual(['claimed', 'pending'])
  },
  14_000,
)

it('lets Carrier player input preempt an actually active idle response without sharing its private context', async () => {
  let started!: () => void
  let aborted!: () => void
  const entered = new Promise<void>(done => {
    started = done
  })
  const reclaimed = new Promise<void>(done => {
    aborted = done
  })
  let blocked = false
  const f = await fixture({
    provider: provider(async () => ({ completion: 'rejected', data: null })),
    modify(path) {
      patchExternalV2(path, {
        observations: [{ ...idlePolicy.observations[0]!, location: 'location:back-room', audience: 'scene' }],
      })
      const chars = join(path, 'characters.json'),
        scenes = join(path, 'scenes.json')
      const cast = JSON.parse(readFileSync(chars, 'utf8')),
        map = JSON.parse(readFileSync(scenes, 'utf8'))
      cast.characters.find((c: { characterId: string }) => c.characterId === ALLY).initialLocationId =
        'location:back-room'
      map.scenes[0].participantIds = map.scenes[0].participantIds.filter((id: string) => id !== ALLY)
      map.scenes[1].lifecycle = 'active'
      map.scenes[1].participantIds = [ALLY]
      writeFileSync(chars, JSON.stringify(cast))
      writeFileSync(scenes, JSON.stringify(map))
    },
    modelReply: async (input, signal) => {
      if (!blocked && input.expressionOnly === true) {
        blocked = true
        started()
        if (!signal.aborted)
          await new Promise<void>(done => signal.addEventListener('abort', () => done(), { once: true }))
        aborted()
      }
      return { decision: 'abstain' }
    },
  })
  const token = randomBytes(32).toString('hex')
  const gateway = await startCarrierGateway(
    { token, permissions: ['view', 'player-input'] },
    () => ({ ...f.runtime.address, playerId: f.runtime.playerId }),
    new FrontendActions(f.runtime),
  )
  try {
    const peer = (await carrierClient(gateway, token))!
    const snap = await peer.wait('view.snapshot')
    const option = (snap.view as Awaited<ReturnType<FrontendActions['view']>>).actions.find(
      a => a.label === '切换设备可用状态',
    )
    expect(option).toBeDefined()
    const privateObservation = idleMessage('private-carrier-idle')
    expect(await f.scope().submitObservation!(privateObservation)).toMatchObject({ admission: 'accepted' })
    await Promise.race([
      entered,
      delay(5000, undefined, { ref: false }).then(() => {
        throw new Error('idle barrier not reached')
      }),
    ])
    const claim = f.authorities().findLast(row => row.to === 'claimed')!
    expect(claim.wakeKey).toBeDefined()
    peer.send({
      type: 'player.input',
      id: 'preempt',
      inputId: 'preempt',
      kind: 'perform',
      payload: { optionId: option!.id },
    })
    expect(await peer.wait('player.ack')).toMatchObject({ status: 'received' })
    await reclaimed
    expect(await peer.wait('player.result')).toMatchObject({ state: 'complete', committed: true })
    expect(f.truth().public['greetings-enabled']).toBe(false)
    expect(
      f
        .authorities()
        .filter(row => row.wakeKey === claim.wakeKey)
        .map(row => row.to),
    ).toEqual(['claimed'])
    // Neither the private machine context nor raw external records are the player's projection.
    expect(JSON.stringify(f.requests.filter(input => input.expressionOnly === true))).toContain('private-carrier-idle')
    expect(JSON.stringify(peer.frames)).not.toMatch(/private-carrier-idle|wakeRecipients|expressionOnly|tenantId/)
  } finally {
    await gateway.close()
  }
}, 15_000)

it('keeps a Carrier lost pre-commit dispatch in the SQLite ledger while ordinary play stays available', async () => {
  const { id, version, methods } = provider(async () => {
    throw new Error('use the carrier transport')
  })
  const definition = { id, version, methods }
  const devices = new CarrierDevices([definition])
  const f = await fixture({
    provider: devices.providers()[0]!,
    modify: path =>
      patchExternalV2(
        path,
        { asyncReceipts: [{ method: 'queue', wakeCharacter: false, onReceipt: true, dataSchema: empty }] },
        "onReceipt() { throw new Error('An uncommitted original must not reach authored settlement') }",
      ),
  })
  const token = randomBytes(32).toString('hex')
  const gateway = await startCarrierGateway(
    { token, permissions: ['view', 'player-input', 'capabilities'], capabilities: [definition] },
    () => ({ ...f.runtime.address, playerId: f.runtime.playerId, worldVersion: f.runtime.worldVersion }),
    new FrontendActions(f.runtime),
    devices,
  )
  const select = async (label: string) => {
    const option = (await f.view()).actions.find(choice => choice.label === label)
    expect(option, label).toBeDefined()
    return option!.id
  }
  try {
    const ordinary = (await carrierClient(gateway, token))!
    const queue = await select('排队请求设备')
    ordinary.send({
      type: 'player.input',
      id: 'offline',
      inputId: 'offline',
      kind: 'perform',
      payload: { optionId: queue },
    })
    await ordinary.wait('player.result')
    expect(f.runtime.externalActionLedger()).toMatchObject([
      { dispatch: 'terminal', terminal: { outcome: 'not-executed' } },
    ])
    expect((await f.view()).externalCapabilityNotice).toBeUndefined()
    expect(await select('排队请求设备')).toBe(queue)

    const hello = { capabilities: ['demo-device@0.1.0'] }
    const device = (await carrierClient(gateway, token, { hello }))!
    device.send({
      type: 'player.input',
      id: 'queued',
      inputId: 'queued',
      kind: 'perform',
      payload: { optionId: queue },
    })
    const invoke = await device.wait('capability.invoke')
    const { actionId, capabilityId, version, deviceScope } = invoke
    expect(f.runtime.externalActionLedger().find(row => row.actionId === actionId)).toMatchObject({
      dispatch: 'intent',
    })
    const pair = { capabilityId, version, deviceScope }
    device.send({
      type: 'capability.queued_check',
      id: 'before',
      ...pair,
      actionId,
      method: 'queue',
      activityId: 'fixture:uncommitted',
    })
    expect(await device.wait('capability.queued_result')).toMatchObject({ queued: false })

    // An actual second authorized native socket takes over while the first has no queue/result ACK.
    const next = (await carrierClient(gateway, token, { hello }))!
    await device.close
    next.send({ type: 'player.query', id: 'previous', inputId: 'queued' })
    const result = await next.wait('player.status', row => row.id === 'previous')
    if (result.state === 'pending') {
      await vi.waitFor(async () => expect((await f.view()).status).not.toBe('busy'))
      next.send({ type: 'player.query', id: 'settled-request', inputId: 'queued' })
      expect(await next.wait('player.status', row => row.id === 'settled-request')).toMatchObject({
        state: 'failed',
        committed: false,
      })
    } else expect(result).toMatchObject({ state: 'failed', committed: false })
    expect(f.runtime.externalActionLedger().find(row => row.actionId === actionId)).toMatchObject({
      dispatch: 'intent',
    })
    await vi.waitFor(async () => expect((await f.view()).externalCapabilityNotice).toContain('demo-device'))
    expect((await f.view()).actions.some(choice => choice.label === '排队请求设备')).toBe(false)

    const unrelated = await select('切换设备可用状态')
    next.send({
      type: 'player.input',
      id: 'ordinary',
      inputId: 'ordinary',
      kind: 'perform',
      payload: { optionId: unrelated },
    })
    expect(await next.wait('player.result', row => row.id === 'ordinary')).toMatchObject({ committed: true })
    expect(f.truth().public['greetings-enabled']).toBe(false)
    // Even a terminal from the correct device cannot retroactively authorize the lost original action.
    next.send({
      type: 'capability.receipt',
      id: 'actual-terminal',
      ...pair,
      receipt: { actionId, outcome: 'applied', data: {} },
    })
    expect(await next.wait('capability.receipt_ack')).toMatchObject({ admission: 'accepted', settlement: 'failed' })
    expect(f.runtime.externalActionLedger().find(row => row.actionId === actionId)).toMatchObject({
      dispatch: 'terminal',
      settlement: 'failed',
      errorCode: 'EXTERNAL_RECEIPT_ORIGINAL_ACTION_UNCOMMITTED',
    })
    expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(0)
    expect(next.frames.some(row => row.type === 'capability.invoke')).toBe(false)
  } finally {
    await gateway.close()
  }
}, 17000)

it('keeps the scoped Carrier receipt authority when the same real save and Host services reopen', async () => {
  const { id, version, methods } = provider(async () => {
    throw new Error('use the carrier transport')
  })
  const definition = { id, version, methods }
  const devices = new CarrierDevices([definition])
  const f = await fixture({
    provider: devices.providers()[0]!,
    modify: path =>
      patchExternalV2(path, {
        asyncReceipts: [{ method: 'queue', wakeCharacter: false }],
        observations: [{ type: 'fixture.bound@1', location: 'location:front-room', audience: 'global' }],
      }),
  })
  const permissions = ['view', 'player-input', 'capabilities'] as const
  const token = randomBytes(32).toString('hex')
  const open = (runtime: WorldHostRuntime, registry: CarrierDevices) =>
    startCarrierGateway(
      { token, permissions, capabilities: [definition] },
      () => ({ ...runtime.address, playerId: runtime.playerId, worldVersion: runtime.worldVersion }),
      new FrontendActions(runtime),
      registry,
    )
  const first = await open(f.runtime, devices)
  let second: Awaited<ReturnType<typeof open>> | undefined
  try {
    const hello = { capabilities: ['demo-device@0.1.0'] }
    const native = (await carrierClient(first, token, { hello }))!
    const option = (await f.view()).actions.find(choice => choice.label === '排队请求设备')!
    expect(option).toBeDefined()
    native.send({
      type: 'player.input',
      id: 'first',
      inputId: 'first',
      kind: 'perform',
      payload: { optionId: option.id },
    })
    const invoke = await native.wait('capability.invoke')
    const pair = { capabilityId: invoke.capabilityId, version: invoke.version, deviceScope: invoke.deviceScope }
    native.send({ type: 'capability.result', id: invoke.id, ...pair, completion: 'queued', data: {} })
    expect(await native.wait('player.result')).toMatchObject({ committed: true })
    const expected = f.runtime.externalActionLedger().find(row => row.actionId === invoke.actionId)
    expect(expected).toMatchObject({ dispatch: 'queued' })
    await first.close()
    await f.runtime.close()

    // A new runtime, provider, transport and player request table open the existing SQLite save.
    const reopenedDevices = new CarrierDevices([definition])
    const context = new Context()
    contexts.push(context)
    const catalog = new HostCapabilities(context)
    context.effect(() => catalog.register(reopenedDevices.providers()[0]!))
    const { plugins: _alreadyComposed, ...options } = f.runtime.options
    const runtime = await WorldHostRuntime.create({ ...options, capabilities: catalog })
    runtimes.push(runtime)
    second = await open(runtime, reopenedDevices)
    expect(second.instanceId).not.toBe(first.instanceId)
    const client = (await carrierClient(second, token, { hello }))!
    expect((await client.wait('session.ready')).capabilities).toMatchObject([
      { online: true, deviceScope: pair.deviceScope },
    ])
    client.send({ type: 'player.query', id: 'query-old', inputId: 'first' })
    expect(await client.wait('player.status')).toMatchObject({ state: 'missing' })
    expect(runtime.externalActionLedger().find(row => row.actionId === invoke.actionId)).toMatchObject({
      dispatch: 'queued',
    })
    const terminal = {
      actionId: invoke.actionId,
      outcome: 'not-executed',
      text: 'same authority explicitly did not act',
    }
    client.send({ type: 'capability.receipt', id: 'first-receipt', ...pair, receipt: terminal })
    expect(await client.wait('capability.receipt_ack')).toMatchObject({ admission: 'accepted', processing: 'recorded' })
    client.send({ type: 'capability.receipt', id: 'later-same-receipt', ...pair, receipt: terminal })
    expect(await client.wait('capability.receipt_ack', row => row.id === 'later-same-receipt')).toMatchObject({
      admission: 'duplicate',
      processing: 'recorded',
    })
    expect(runtime.externalActionLedger().find(row => row.actionId === invoke.actionId)).toMatchObject({
      dispatch: 'terminal',
      settlement: 'settled',
      terminal,
      attempt: 1,
    })
    const observed = { id: 'post-reopen', type: 'fixture.bound@1', text: 'authorized device message after reopen' }
    client.send({ type: 'world.observe', id: 'observe-first', ...pair, observation: observed })
    expect(await client.wait('world.observe_ack')).toMatchObject({ admission: 'accepted' })
    client.send({ type: 'world.observe', id: 'observe-repeat', ...pair, observation: observed })
    expect(await client.wait('world.observe_ack', row => row.id === 'observe-repeat')).toMatchObject({
      admission: 'duplicate',
    })
    expect(
      projectPlayerView(await runtime.state()).history.filter(row => row.text.includes(observed.text)),
    ).toHaveLength(1)
    expect(client.frames.some(frame => frame.type === 'capability.invoke')).toBe(false)
  } finally {
    await second?.close()
    await first.close()
  }
}, 15000)

it('includes format retries in two provider calls and never admits scene-conversation operations during idle', async () => {
  let attemptedExternal = 0,
    resolutions = 0
  const conversation = {
    bindingId: 'fixture-scene-conversation',
    targetRef: { kind: 'character', id: PLAYER },
    definitionRef: { id: 'fixture-scene-conversation', version: 1 },
    arguments: {},
  } as const
  const f = await fixture({
    provider: provider(async () => {
      attemptedExternal++
      return { completion: 'rejected', data: null }
    }),
    modify: path => patchExternalV2(path, idlePolicy),
    modelReply: async () => ({ decision: 'perform', actionType: 'interact', parameters: conversation }),
  })
  const original = RulebookRegistry.prototype.resolve
  vi.spyOn(RulebookRegistry.prototype, 'resolve').mockImplementation(function (this: RulebookRegistry, ...args) {
    const base = original.apply(this, args)
    return {
      affordances: context => [
        ...base.affordances(context),
        { actionType: 'interact', actionVersion: 2, interactions: [{ ...conversation, sceneConversation: true }] },
      ],
      resolve: context => {
        if (obj(context.action.parameters).bindingId === conversation.bindingId) resolutions++
        return base.resolve(context)
      },
    }
  })
  await f.scope().submitObservation!(idleMessage('malformed-conversation'))
  await vi.waitFor(() => expect(f.requests).toHaveLength(2), { timeout: 5500, interval: 50 })
  await delay(550)
  expect(f.requests).toHaveLength(2)
  for (const request of f.requests) {
    expect(request.expressionOnly).toBe(true)
    expect(request.canPerform).toBe(false)
    expect(JSON.stringify(obj(request.context).affordances)).not.toContain('fixture-scene-conversation')
  }
  expect(resolutions).toBe(0)
  expect(attemptedExternal).toBe(0)
}, 14_000)

it('refuses a receipt sent to the wrong branch of the same SQLite file', async () => {
  const f = await fixture({
    provider: provider(async () => ({ completion: 'queued', data: {} })),
    modify: path => patchExternalV2(path, { asyncReceipts: [{ method: 'queue' }] }),
  })
  await f.act('排队请求设备')
  const entry = f.runtime.externalActionLedger().at(-1)!
  const path = join(f.runtime.dataDirectory, 'world.sqlite'),
    store = new WorldStore(path)
  const parent = f.runtime.address,
    child = { ...parent, branchId: brandId('branch:receipt-fork', 'BranchId') }
  const receipt = { actionId: entry.actionId, outcome: 'applied' as const, text: 'private evidence' }
  const service = new WorldEventRuntime(
    store,
    child,
    'pack:plugin-capabilities-demo',
    { rules: [], grants: [] },
    [],
    undefined,
    new Set(),
  )
  try {
    store.forkBranch(parent, child, store.head(parent).headSeq)
    service.select()
    const head = store.head(child)
    await expect(
      service.submitExternalActionReceipt(
        path,
        {
          id: entry.capability,
          version: entry.version,
          characters: [PLAYER],
          methods: new Map([[entry.method, { method: entry.method, wakeCharacter: false }]]),
        },
        receipt,
        AbortSignal.timeout(5000),
      ),
    ).resolves.toEqual({ admission: 'unavailable' })
    expect(store.head(child)).toEqual(head)
    expect(store.externalActions(child)).toEqual([])
    expect(store.externalAction(parent, entry.actionId)?.dispatch).toBe('queued')
  } finally {
    service.close()
  }
  await expect(f.scope().submitActionReceipt!(receipt)).resolves.toMatchObject({ admission: 'accepted' })
}, 15_000)

it('filters only live-quarantined writes without a new world event and restores them on reconciliation', async () => {
  const calls: string[] = []
  const base = provider(async method => {
    calls.push(method)
    return method === 'queue'
      ? { completion: 'queued', data: {} }
      : { completion: 'completed', data: { confirmed: true, actorId: PLAYER } }
  })
  const f = await fixture({
    provider: { ...base, methods: { ...base.methods, confirm: { ...base.methods.confirm!, effect: 'read' } } },
    otherProvider: { ...base, id: 'other-device', methods: { queue: base.methods.queue! } },
    modify: path => {
      patchExternalV2(path, { asyncReceipts: [{ method: 'queue', deadlineMs: 1000 }] })
      const configFile = join(path, 'plugins.json'),
        config = JSON.parse(readFileSync(configFile, 'utf8'))
      config.modules[0].capabilities.push({ id: 'other-device', required: true, version: '0.1.0', config: {} })
      writeFileSync(configFile, JSON.stringify(config))
      const script = join(path, 'plugins/greetings.js')
      writeFileSync(
        script,
        readFileSync(script, 'utf8')
          .replace(
            "{ id: 'toggle',",
            "{ id: 'other', label: '其他能力', schema: empty, capability: 'other-device', method: 'queue' },\n      { id: 'toggle',",
          )
          .replace("['confirm', 'queue']", "['confirm', 'queue', 'other']")
          .replace("operation === 'queue' ? {}", "['queue','other'].includes(operation) ? {}"),
      )
    },
  })
  const labels = async () => (await f.view()).actions.map(action => action.label)
  const stale = await f.action('排队请求设备')
  await f.act('排队请求设备')
  const queued = f.runtime.externalActionLedger().find(row => row.capability === 'demo-device')!
  const seq = f.events().at(-1)!.seq
  const beforeDeadline = await f.view()
  expect(await labels()).toContain('排队请求设备')
  await delay(Math.max(5, queued.deadlineMs - Date.now() + 10))
  expect(f.events().at(-1)?.seq).toBe(seq)
  expect(await labels()).not.toContain('排队请求设备')
  expect(await labels()).toEqual(expect.arrayContaining(['请求设备确认', '切换设备可用状态', '其他能力']))
  expect(JSON.stringify(await f.runtime.characterAffordances(ALLY))).not.toContain('status:greetings-queue')
  await expect(f.runtime.perform(stale)).rejects.toThrow('外部执行结果尚未确认')
  const failedView = await f.view()
  expect(failedView.externalCapabilityNotice).toContain('外部能力待核对：demo-device')
  expect(failedView.externalCapabilityNotice).not.toContain(queued.actionId)
  expect(playerViewPatch(beforeDeadline, failedView)?.externalCapabilityNotice).toBe(
    failedView.externalCapabilityNotice,
  )
  await f.act('请求设备确认')
  await f.act('其他能力')
  expect(calls).toEqual(['queue', 'confirm', 'queue'])
  await expect(
    f.scope().submitActionReceipt!({ actionId: queued.actionId, outcome: 'applied' }),
  ).resolves.toMatchObject({ admission: 'accepted' })
  expect(await labels()).toContain('排队请求设备')
  const reconciled = await f.view()
  expect(reconciled.externalCapabilityNotice).toBeUndefined()
  expect(playerViewPatch(failedView, reconciled)?.externalCapabilityNotice).toBeNull()
}, 18_000)

it('correlates an outbound capability with the authoritative game action ID', async () => {
  const observed: { method: string; actor: string; id: string | undefined }[] = []
  const stub = provider(async (method, _args, actor, _signal, id) => {
    observed.push({ method, actor, id })
    return method === 'queue'
      ? { completion: 'queued', data: {} }
      : { completion: 'completed', data: { confirmed: true, actorId: actor } }
  })
  const f = await fixture({
    provider: {
      ...stub,
      methods: { ...stub.methods, queue: { ...stub.methods.queue!, arguments: stub.methods.confirm!.arguments } },
    },
  })
  await f.act('排队请求设备')
  await f.act('请求设备确认')
  f.setMode('perform')
  await expect(f.ask(ALLY)).resolves.toMatchObject({ status: 'published' })
  expect(observed.map(call => [call.method, call.actor])).toEqual([
    ['queue', PLAYER],
    ['confirm', PLAYER],
    ['confirm', ALLY],
  ])
  expect(new Set(observed.map(call => call.id)).size).toBe(3)
  for (const { id, actor } of observed) {
    expect(typeof id).toBe('string')
    expect(f.events().find(e => e.eventType === 'action.resolved' && obj(e.data).actionId === id)?.data).toMatchObject({
      actorId: actor,
      accepted: true,
    })
  }
}, 60_000)

it('keeps a confirmed external refusal local and permits a subsequent deliberate action', async () => {
  const actionIds: (string | undefined)[] = []
  const f = await fixture({
    provider: provider(async (_method, _args, actorId, _signal, actionId) => {
      actionIds.push(actionId)
      if (actionIds.length === 1) return { completion: 'rejected', data: null }
      return { completion: 'completed', data: { confirmed: true, actorId } }
    }),
  })
  const head = f.events().length
  await expect(f.act('请求设备确认')).rejects.toThrow('外部程序已拒绝')
  expect(f.events()).toHaveLength(head)
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(0)
  await f.act('请求设备确认')
  f.setMode('perform')
  await f.ask(ALLY)
  expect(actionIds).toHaveLength(3)
  expect(new Set(actionIds).size).toBe(3)
  for (const [actor, actionId] of [
    [PLAYER, actionIds[1]],
    [ALLY, actionIds[2]],
  ]) {
    expect(typeof actionId).toBe('string')
    expect(
      f.events().some(event => {
        if (event.eventType !== 'observation.upsert') return false
        const observation = obj(obj(event.data).value)
        return observation.observerId === actor && observation.actionId === actionId
      }),
    ).toBe(true)
  }
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(1)
}, 60_000)

it('rolls back invalid completion effects and prevents repeating an external effect after a local failure', async () => {
  let calls = 0
  const f = await fixture({
    provider: provider(async (_method, _args, actorId) => {
      calls++
      return { completion: 'completed', data: { confirmed: true, actorId } }
    }),
    modify(path) {
      const script = join(path, 'plugins/greetings.js')
      writeFileSync(
        script,
        readFileSync(script, 'utf8').replace("truth.characters[actorId]['greetings-count'] + 1", "'invalid-count'"),
      )
    },
  })
  const action = await f.action('请求设备确认'),
    head = f.events().length
  await expect(f.runtime.perform(action)).rejects.toThrow()
  expect(f.events()).toHaveLength(head)
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(0)
  await expect(f.runtime.perform(action)).rejects.toThrow('外部执行结果尚未确认')
  expect(calls).toBe(1)
  const quarantined = await f.view()
  expect(quarantined.externalCapabilityNotice).toContain('demo-device')
  expect(quarantined.actions.some(choice => choice.label === '请求设备确认')).toBe(false)
  const actionId = f.runtime.externalActionLedger().at(-1)!.actionId
  await expect(f.runtime.acknowledgeUnsettledInlineAction(actionId)).resolves.toMatchObject({ admission: 'accepted' })
  // A trusted inline acknowledgment does not append world events or refresh a prefix, but it must restore choices.
  expect(f.events()).toHaveLength(head)
  expect((await f.view()).actions.some(choice => choice.label === '请求设备确认')).toBe(true)
  expect(calls).toBe(1)
}, 60_000)

it('cancels an in-flight external request on pause and discards a late completion', async () => {
  let entered!: () => void, release!: (value: { completion: 'completed'; data: WorldJsonObject }) => void
  const started = new Promise<void>(done => {
    entered = done
  })
  const f = await fixture({
    provider: provider(async () => {
      entered()
      return new Promise(done => {
        release = done
      })
    }),
  })
  const head = f.events().length
  const request = expect(f.act('请求设备确认')).rejects.toThrow('EXTERNAL_RESULT_UNKNOWN')
  await started
  await f.runtime.pause()
  await request
  release({ completion: 'completed', data: { confirmed: true, actorId: PLAYER } })
  expect(f.events()).toHaveLength(head)
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(0)
}, 60_000)

it('uses activity policy and the same commit boundary for asynchronous module operations', async () => {
  let calls = 0
  const f = await fixture({
    provider: provider(async (_method, _args, actorId) => {
      calls++
      return { completion: 'completed', data: { confirmed: calls === 1, actorId } }
    }),
    modify(path) {
      mkdirSync(join(path, 'scripts/activities'), { recursive: true })
      writeFileSync(
        join(path, 'scripts/activities/device.js'),
        readFileSync('tests/fixtures/status-duel.js', 'utf8').replace(
          'status:drink-potion',
          'status:greetings-confirm',
        ),
      )
      const manifestPath = join(path, 'worldpack.source.json'),
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      manifest.assetFiles.push('scripts/activities/device.js')
      writeFileSync(manifestPath, JSON.stringify(manifest))
    },
  })
  await f.runtime.activityAction({
    activityKey: 'device',
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: 'start-device',
  })
  expect((await f.view()).actions.some(a => a.label === '排队请求设备')).toBe(false)
  await f.act('请求设备确认')
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(1)
  const head = f.events().length
  const stale = await f.action('请求设备确认')
  await expect(f.runtime.perform(stale)).rejects.toThrow('设备没有确认')
  expect(f.events()).toHaveLength(head)
  expect((await f.view()).actions.some(a => a.label === '请求设备确认')).toBe(false)
  await expect(f.runtime.perform(stale)).rejects.toThrow('外部执行结果尚未确认')
  expect(calls).toBe(2)
}, 60_000)

it('loads the shipped RPG Maker pack adapter and commits only the actor-scoped observed status', async () => {
  const f = await fixture({
    provider: {
      id: 'rpg-maker',
      version: '0.1.0',
      methods: {
        observe: { arguments: empty, result: { type: 'object' }, effect: 'read' },
        'queue-common-event': { arguments: { type: 'object' }, result: { type: 'object' }, effect: 'external' },
      },
      open: async () => ({
        invoke: async () => ({
          completion: 'completed',
          data: { engine: 'RPG Maker MZ', mapId: 7, actor: { id: 1, hp: 34 } },
        }),
        close: async () => {},
      }),
    },
    modify(path) {
      cpSync('examples/rpg-maker/pack-module.js', join(path, 'plugins/rpg-maker.js'))
      cpSync('examples/rpg-maker/plugins.example.json', join(path, 'plugins.json'))
      const manifestPath = join(path, 'worldpack.source.json'),
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      manifest.assetFiles = ['plugins.json', 'plugins/rpg-maker.js']
      delete manifest.scripts
      writeFileSync(manifestPath, JSON.stringify(manifest))
    },
  })
  await f.act('查看外部游戏')
  expect(f.truth().characters[PLAYER]!['rm-view']).toMatchObject({ mapId: 7 })
  expect(f.truth().characters[ALLY]!['rm-view']).toEqual({})
  expect((await f.view()).scene!.locationId).not.toBe('7')
}, 60_000)

it('prepares native actions through the selected status mechanism using authorized values', async () => {
  let calls = 0
  const f = await fixture({
    status: {
      id: 'module-status',
      version: '1.0.0',
      open: async world => {
        const instance = new StatusScripts(world.statusSource),
          prepare = instance.prepareModule.bind(instance)
        instance.prepareModule = (...args) => {
          calls++
          const known = args[1]
          expect(Object.keys(known.characters as Record<string, unknown>)).toEqual([args[2]])
          return prepare(...args)
        }
        return instance
      },
    },
  })
  await f.act('请求设备确认')
  expect(calls).toBe(1)
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(1)
})

it('A28 keeps compound step IDs disjoint from standalone IDs and deduplicates a real retry', async () => {
  const f = await fixture()
  const toggle = await f.action('切换设备可用状态')
  await f.runtime.perform(toggle, { speech: { text: '先说再做' }, order: 'before' }, 'job')
  expect(f.truth().public['greetings-enabled']).toBe(false)
  await f.runtime.perform(toggle, undefined, 'job:1')
  expect(f.truth().public['greetings-enabled']).toBe(true)
  await f.runtime.perform(toggle, undefined, 'job:1')
  expect(f.truth().public['greetings-enabled']).toBe(true)
}, 30_000)

it.each(['lost', 'partial', 'action-first', 'inline', 'refused'] as const)(
  'preserves external outcome certainty through the player receipt (%s)',
  async mode => {
    let invocations = 0
    const f = await fixture({
      provider: provider(async () => {
        invocations++
        if (mode === 'refused') return { completion: 'rejected', data: null }
        if (mode === 'inline') return { completion: 'completed', data: { confirmed: false } }
        throw new Error('lost acknowledgement')
      }),
      modify: path => patchExternalV2(path, { asyncReceipts: [{ method: 'queue' }] }),
    })
    const ui = new FrontendActions(f.runtime)
    const entry = (await ui.view()).actions.find(
      row => row.label === (mode === 'inline' || mode === 'refused' ? '请求设备确认' : '排队请求设备'),
    )!
    const request = frontendActionRequest({
      requestId: 'test:receipt',
      actionId: 'test:device',
      operation: 'perform',
      payload: {
        optionId: entry.id,
        ...(mode === 'partial' || mode === 'action-first'
          ? {
              say: { text: '请确认。', scope: 'scene_public', addresseeIds: [] },
              order: mode === 'partial' ? 'before' : 'after',
            }
          : {}),
      },
    })
    const steps = [
      ...(mode === 'partial' ? [{ kind: 'speech', status: 'committed' }] : []),
      { kind: 'action', status: mode === 'refused' ? 'rejected' : 'unknown' },
      ...(mode === 'action-first' ? [{ kind: 'speech', status: 'not_attempted' }] : []),
    ]
    for (let n = 0; n < 2; n++) {
      await expect(ui.perform(request)).rejects.toThrow()
      expect(invocations).toBe(1)
      expect(f.runtime.externalActionLedger().at(-1)).toMatchObject(
        mode === 'refused'
          ? { dispatch: 'terminal', settlement: 'none' }
          : mode === 'inline'
            ? { dispatch: 'terminal', settlement: 'pending' }
            : { dispatch: 'intent' },
      )
      expect(ui.actionResult(request.actionId)).toMatchObject({
        state: 'failed',
        committed: mode === 'partial',
        failure: { retryable: false },
        steps,
      })
      expect(ui.receiptFor(request)).toMatchObject({ committed: mode === 'partial', steps })
      if (mode === 'inline')
        expect(ui.actionResult(request.actionId)).toMatchObject({
          failure: { message: expect.stringContaining('本地') },
        })
    }
    expect(f.events().filter(event => event.eventType === 'character.speak')).toHaveLength(mode === 'partial' ? 1 : 0)
    await f.act('切换设备可用状态')
    expect(f.truth().public['greetings-enabled']).toBe(false)
    expect(invocations).toBe(1)
  },
)

it('retains the authored local refusal for the Host while HTTP reports a pending device settlement', async () => {
  let sent = 0
  const f = await fixture({
    provider: provider(async () => {
      sent++
      return { completion: 'completed', data: { confirmed: false } }
    }),
  })
  const perform = vi.spyOn(f.runtime, 'perform')
  const actions = new FrontendActions(f.runtime)
  const entry = (await actions.view()).actions.find(row => row.label === '请求设备确认')!
  const request = frontendActionRequest({
    requestId: 'test:local',
    actionId: 'test:pending',
    operation: 'perform',
    payload: { optionId: entry.id },
  })
  const token = randomBytes(32).toString('hex')
  const server = createHostServer(f.runtime, token, undefined, undefined, { frontendActions: actions })
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/frontend-api/v1/action'
  const headers = { 'x-playtest-token': token, 'content-type': 'application/json' }
  const receipt = { committed: false, steps: [{ kind: 'action', status: 'unknown' }] }
  for (let n = 0; n < 2; n++) {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(request) })
    expect(response.status).toBe(500)
    const answer = await response.json()
    expect(answer).toMatchObject({
      actionReceipt: { ...receipt, actionId: request.actionId },
      retryable: false,
      error: expect.stringContaining('本地结算尚未确认'),
    })
    expect(JSON.stringify(answer)).not.toContain('设备没有确认')
    const query = await (await fetch(url + '?actionId=test:pending', { headers })).json()
    expect(query).toMatchObject({ ...receipt, state: 'failed', failure: { retryable: false, message: answer.error } })
  }
  expect(sent).toBe(1)
  expect(perform).toHaveBeenCalledTimes(1)
  expect(f.runtime.externalActionLedger().at(-1)).toMatchObject({ settlement: 'pending', terminalSource: 'invoke' })
  const direct = perform.mock.results[0]!.value
  await expect(direct).rejects.toThrow('本地结算尚未确认')
  await expect(direct).rejects.toThrow('设备没有确认')
}, 30000)

it('A28 never settles a lost queue from a different accepted status operation with the same key', async () => {
  const f = await fixture({
    provider: provider(async () => {
      throw new Error('lost acknowledgement')
    }),
    modify: path =>
      patchExternalV2(
        path,
        { asyncReceipts: [{ method: 'queue', onReceipt: true, dataSchema: empty }] },
        `onReceipt(_truth, actor) { return { status: {
        changes: [{ holderId: actor, key: 'greetings-count', value: 9 }],
        reveals: [], description: 'incorrect reward', audience: 'self' } } }`,
      ),
  })
  await expect(f.runtime.perform(await f.action('排队请求设备'), undefined, 'reuse')).rejects.toThrow()
  const entry = f.runtime.externalActionLedger().at(-1)!
  expect(entry.dispatch).toBe('intent')
  await f.runtime.perform(await f.action('切换设备可用状态'), undefined, 'reuse')
  expect(f.truth().public['greetings-enabled']).toBe(false)
  await expect(
    f.scope().submitActionReceipt!({ actionId: entry.actionId, outcome: 'applied', data: {} }),
  ).resolves.toMatchObject({ settlement: 'failed' })
  expect(f.runtime.externalActionLedger().at(-1)).toMatchObject({
    dispatch: 'terminal',
    errorCode: 'EXTERNAL_RECEIPT_ORIGINAL_ACTION_UNCOMMITTED',
  })
  expect(f.truth().characters[PLAYER]!['greetings-count']).toBe(0)
}, 30_000)

it('A28 a local commit cannot clear an unrelated unresolved inline completion with the same key', async () => {
  const f = await fixture({
    provider: provider(async () => ({ completion: 'completed', data: { confirmed: false } })),
  })
  await expect(f.runtime.perform(await f.action('请求设备确认'), undefined, 'reuse')).rejects.toThrow('设备没有确认')
  expect(f.runtime.externalActionLedger().at(-1)).toMatchObject({ settlement: 'pending', terminalSource: 'invoke' })
  await f.runtime.perform(await f.action('切换设备可用状态'), undefined, 'reuse')
  expect(f.truth().public['greetings-enabled']).toBe(false)
  expect(f.runtime.externalActionLedger().at(-1)).toMatchObject({ settlement: 'pending' })
  expect((await f.view()).externalCapabilityNotice).toContain('demo-device')
}, 30_000)

it.each(['changes', 'reveals'])(
  'A28 refuses receipt %s in an overlapping module namespace',
  async field => {
    const f = await fixture({
      provider: provider(async () => ({ completion: 'queued', data: {} })),
      modify(path) {
        sharedCapabilityModules(path)
        const file = join(path, 'plugins.json')
        const declaration = JSON.parse(readFileSync(file, 'utf8'))
        declaration.modules[1].id = 'greetings-market'
        declaration.modules[1].capabilities = []
        const script = join(path, 'plugins/second.js')
        writeFileSync(
          script,
          `globalThis.packPlugin = {
        definition: { statuses: [
          {key: 'greetings-market-count', label: '市场交易数', type: 'number', owner: 'character'}
        ], actions: [] },
        initialize(ids) { return { public: {}, characters: Object.fromEntries(ids.map(id => [id, {'greetings-market-count': 0}])) } },
        policy() { return { operations: [] } },
        resolve() { throw new Error('No actions') }
      }`,
        )
        writeFileSync(file, JSON.stringify(declaration))
        const foreign = { holderId: PLAYER, key: 'greetings-market-count' }
        const status = {
          changes: field === 'changes' ? [{ ...foreign, value: 7 }] : [],
          reveals: field === 'reveals' ? [{ ...foreign, observerId: PLAYER, holderId: ALLY }] : [],
          description: 'wrong owner',
          audience: 'self',
        }
        patchExternalV2(
          path,
          { asyncReceipts: [{ method: 'queue', onReceipt: true, dataSchema: empty }] },
          'onReceipt() { return ' + JSON.stringify({ status }) + ' }',
        )
      },
    })
    await f.act('排队请求设备')
    const { actionId } = f.runtime.externalActionLedger().at(-1)!
    const before = f.events()
    await expect(f.scope().submitActionReceipt!({ actionId, outcome: 'applied', data: {} })).resolves.toMatchObject({
      settlement: 'failed',
    })
    expect(f.runtime.externalActionLedger().at(-1)).toMatchObject({ errorCode: 'EXTERNAL_RECEIPT_STATUS_SCOPE' })
    expect(f.truth().characters[PLAYER]!['greetings-market-count']).toBe(0)
    expect(f.events()).toEqual(before)
  },
  30_000,
)

it.each(['queued', 'applied', 'not-executed'] as const)(
  'A29 retains external history eligibility across a missing optional provider (%s)',
  async outcome => {
    let calls = 0
    const f = await fixture({
      provider: provider(async () => {
        calls++
        return { completion: 'queued', data: {} }
      }),
      modify: path =>
        patchExternalV2(path, { required: false, asyncReceipts: [{ method: 'queue', wakeCharacter: false }] }),
    })
    expect(f.runtime.supportsHistoryRestore()).toBe(false)
    await f.act('排队请求设备')
    const { actionId, deadlineMs } = f.runtime.externalActionLedger().at(-1)!
    if (outcome !== 'queued')
      await expect(f.scope().submitActionReceipt!({ actionId, outcome })).resolves.toMatchObject({
        admission: 'accepted',
      })
    const original = f.runtime.externalActionLedger()
    await f.runtime.close()
    const root = new Context()
    contexts.push(root)
    const { plugins: _composed, ...options } = f.runtime.options
    const reopened = await WorldHostRuntime.create({
      ...options,
      capabilities: new HostCapabilities(root),
      storyNodes: true,
    })
    runtimes.push(reopened)
    const safe = outcome === 'not-executed'
    expect(reopened.supportsHistoryRestore()).toBe(safe)
    expect(readStoryNodes(f.dataDirectory)).toHaveLength(safe ? 1 : 0)
    if (!safe) await expect(reopened.saveNode('外部状态未配对')).rejects.toThrow('外部状态')
    const toggle = projectPlayerView(await reopened.state()).actions.find(row => row.label === '切换设备可用状态')!
    await reopened.perform(toggle.action)
    expect(f.truth().public['greetings-enabled']).toBe(false)
    expect(reopened.externalActionLedger()).toEqual(original)
    expect(calls).toBe(1)
    if (outcome === 'queued') {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(deadlineMs + 1)
      try {
        expect(() => assertSettled(reopened.dataDirectory, reopened.address)).toThrow('外部状态')
      } finally {
        clock.mockRestore()
      }
      await expect(reopened.reconcileExternalAction({ actionId, outcome: 'not-executed' })).resolves.toMatchObject({
        admission: 'accepted',
      })
      expect(reopened.supportsHistoryRestore()).toBe(true)
      await expect(reopened.saveNode('确认未执行后')).resolves.toMatchObject({ title: '确认未执行后' })
    }
  },
  30_000,
)

it('A29 refuses a previously saved node containing an unresolved external dispatch before copying it', async () => {
  const f = await fixture()
  const address = f.runtime.address,
    directory = f.runtime.dataDirectory
  await f.runtime.close()
  const paired = await saveStoryNode(directory, address, 'fixture', 'before legacy', {})
  const node = await saveStoryNode(directory, address, 'fixture', 'legacy', {})
  const origin = join(directory, 'story-nodes', node.id)
  const path = join(origin, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  try {
    const lease = leases.acquire(address, 'fixture-legacy-node')
    try {
      await store.withExternalActionFence(address, lease.fencingToken, () => {
        expect(
          store.reserveExternalAction(address, {
            actionId: 'status:legacy:action',
            capability: 'demo-device',
            version: '0.1.0',
            actorId: PLAYER,
            method: 'queue',
            operation: 'greetings-queue',
            baseSeq: node.headSeq,
            argumentsHash: hashWorldJson('external-action-arguments', {}),
            deadlineMs: Date.now() + 120_000,
            asyncReceipt: true,
          }),
        ).toBe(true)
      })
    } finally {
      leases.release(address, lease.ownerId, lease.fencingToken)
    }
  } finally {
    leases.close()
    store.close()
  }
  const target = join(directory, 'restored')
  expect(() => restoreStoryNode(directory, node.id, target, 'fixture')).toThrow('外部状态')
  expect(existsSync(join(target, 'world.sqlite'))).toBe(false)
  const latest = await saveStoryNode(directory, address, 'fixture', 'after legacy', {})
  expect(latest.parentNodeId).toBe(paired.id)
  expect(readStoryNodes(directory).map(row => row.id)).toEqual([paired.id, node.id, latest.id])
}, 30_000)

it('B12 refuses activation when the first device identity cannot be persisted and can retry opening', async () => {
  const mounted: string[] = []
  const paths = files()
  const pointer = join(paths.dataDirectory, 'current-world.json')
  const f = await fixture({
    provider: provider(async (_method, _args, actorId) => {
      mounted.push(JSON.parse(readFileSync(pointer, 'utf8')).version)
      return { completion: 'completed', data: { confirmed: true, actorId } }
    }),
  })
  await f.runtime.close()
  f.setMode('perform')
  const { plugins: _composed, ...options } = f.runtime.options
  const open = () => WorldHostRuntime.create({ ...options, ...paths })
  const write = tailStorage.durableJson
  const fault = vi.spyOn(tailStorage, 'durableJson').mockImplementation((file, value) => {
    if (file === pointer) throw new Error('synthetic pointer write failure')
    write(file, value)
  })
  try {
    await expect(open()).rejects.toThrow('synthetic pointer write failure')
    expect(existsSync(pointer)).toBe(false)
    expect(mounted).toEqual([])
  } finally {
    fault.mockRestore()
  }
  const retried = await open()
  runtimes.push(retried)
  const identity = retried.worldVersion
  expect(JSON.parse(readFileSync(pointer, 'utf8')).version).toBe(identity)
  await expect(
    retried.externalCharacterControl([ALLY]).request(ALLY, new AbortController().signal),
  ).resolves.toMatchObject({ status: 'published' })
  expect(mounted).toEqual([identity])
  await retried.close()
  const reopened = await open()
  runtimes.push(reopened)
  expect(reopened.worldVersion).toBe(identity)
  expect(mounted).toEqual([identity])
}, 30_000)

it('B12 persists the device identity before the first NPC-only external dispatch', async () => {
  const mounted: (string | null)[] = []
  let pointer = ''
  const f = await fixture({
    provider: provider(async (_method, _args, actorId) => {
      mounted.push(existsSync(pointer) ? JSON.parse(readFileSync(pointer, 'utf8')).version : null)
      return { completion: 'completed', data: { confirmed: true, actorId } }
    }),
  })
  pointer = join(f.dataDirectory, 'current-world.json')
  f.setMode('perform')
  const original = f.runtime.worldVersion
  await expect(
    f.runtime.externalCharacterControl([ALLY]).request(ALLY, new AbortController().signal),
  ).resolves.toMatchObject({ status: 'published' })
  expect.soft(mounted).toEqual([original])
  expect(f.truth().characters[ALLY]!['greetings-count']).toBe(1)
  await f.runtime.close()
  const { plugins: _composed, ...options } = f.runtime.options
  const reopened = await WorldHostRuntime.create(options)
  runtimes.push(reopened)
  expect.soft(reopened.worldVersion).toBe(original)
  expect(reopened.externalActionLedger()).toMatchObject([{ actorId: ALLY, settlement: 'settled' }])
  expect.soft(mounted).toEqual([original])
}, 30_000)
