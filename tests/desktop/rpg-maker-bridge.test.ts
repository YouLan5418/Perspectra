import { packFixture } from '../support/pack-fixture.ts'
import { Context } from '@deepseek-ai/cordis'
import { createConnection, type Socket } from 'node:net'
import { once } from 'node:events'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createContext, Script } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { brandId } from '@perspectra/sdk/contracts'
import { HostCapabilities } from '../../apps/host/src/host-capabilities.ts'

import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { startStubModel } from '../support/stub-model.ts'

interface Bridge {
  port: number
  connected: boolean
  observe(actorId: number): Promise<unknown>
  queueCommonEvent(actorId: number, eventId: number): Promise<unknown>
  bindCharacterRequester(callback: (actor: number, signal: AbortSignal) => Promise<unknown>): () => void
  close(): Promise<void>
}
interface EnginePlugin {
  status: string
  connect(): Promise<void>
  disconnect(): void
  requestCharacter(actorId: number): Promise<unknown>
}
const roots: Context[] = [],
  bridges: Bridge[] = [],
  engines: EnginePlugin[] = [],
  sockets: Socket[] = []
const token = 'a'.repeat(64)
const moduleUrl = (path: string) => pathToFileURL(resolve(path)).href
const createBridge = (await import(moduleUrl('examples/host-plugins/rpg-maker/transport.mjs')))
  .createRpgMakerBridge as (options: { token: string; port?: number; timeoutMs?: number }) => Promise<Bridge>
const plugin = (await import(moduleUrl('examples/host-plugins/rpg-maker-bridge.mjs'))).default
const nodeRequire = createRequire(import.meta.url)

afterEach(async () => {
  for (const engine of engines.splice(0)) engine.disconnect()
  for (const socket of sockets.splice(0)) socket.destroy()
  for (const ctx of roots.splice(0)) await ctx.fiber.dispose()
  for (const bridge of bridges.splice(0)) await bridge.close()
  vi.unstubAllEnvs()
})

async function cordis() {
  vi.stubEnv('PERSPECTRA_RPG_MAKER_TOKEN', token)
  vi.stubEnv('PERSPECTRA_RPG_MAKER_PORT', '0')
  const ctx = new Context()
  roots.push(ctx)
  const capabilities = new HostCapabilities(ctx)
  const owner = ctx.plugin(plugin)
  await owner
  return { ctx, owner, capabilities, bridge: ctx.get('rpgMaker') as Bridge }
}

function engine(bridge: Bridge, secret = token, afterReserve?: () => void) {
  let inBattle = true,
    running = false,
    reserved = 0
  const commands = new Map<string, () => void>()
  // These are small interface doubles, not RPG Maker engine code or proof of engine compatibility.
  const world = createContext({
    Buffer,
    setTimeout,
    clearTimeout,
    console,
    require: (name: string) => {
      if (name !== 'net') throw new Error('Unexpected module')
      return nodeRequire(name)
    },
    process: { env: { PERSPECTRA_RPG_MAKER_TOKEN: secret, PERSPECTRA_RPG_MAKER_PORT: String(bridge.port) } },
    PluginManager: {
      parameters: () => ({ CommonEvents: '["2"]' }),
      registerCommand: (_name: string, command: string, handler: () => void) => commands.set(command, handler),
    },
    $gameParty: {
      members: () => [
        { actorId: () => 1, name: () => '冒险者', hp: 34, mp: 7 },
        { actorId: () => 2, name: () => '澄', hp: 12, mp: 5 },
      ],
      inBattle: () => inBattle,
    },
    $gameMap: { mapId: () => 7, isEventRunning: () => running },
    $gameTroop: {
      members: () => [
        { name: () => '守卫', isAppeared: () => true, isAlive: () => true, hp: 'PRIVATE_ENEMY_HP' },
        { name: () => 'HIDDEN_BOSS', isAppeared: () => false, isAlive: () => true },
      ],
    },
    $gameVariables: {
      value: () => {
        throw new Error('Private variables must not be read')
      },
    },
    $dataCommonEvents: [null, { name: 'PRIVATE_EVENT' }, { name: '同伴招呼' }],
    $gameTemp: {
      isCommonEventReserved: () => reserved !== 0,
      reserveCommonEvent: (id: number) => {
        reserved = id
        afterReserve?.()
      },
    },
  })
  new Script(readFileSync(resolve('examples/rpg-maker/PerspectraBridge.js'), 'utf8')).runInContext(world)
  const client = world.PerspectraBridge as EnginePlugin
  engines.push(client)
  return {
    client,
    commands,
    reserved: () => reserved,
    consume: () => {
      reserved = 0
    },
    map: () => {
      inBattle = false
    },
    busy: () => {
      running = true
    },
  }
}

it('connects the real Cordis and MZ bridge scripts over loopback and exposes only an actor-scoped view', async () => {
  const { bridge } = await cordis(),
    rm = engine(bridge)
  expect(rm.commands.has('connect')).toBe(true)
  await rm.client.connect()
  expect(bridge.connected).toBe(true)
  expect(rm.client.status).toBe('ready')
  expect(await bridge.observe(2)).toEqual({
    engine: 'RPG Maker MZ',
    actor: { id: 2, name: '澄', hp: 12, mp: 5 },
    mapId: 7,
    battle: true,
    opponents: [{ index: 0, name: '守卫', alive: true }],
    commonEvents: [{ id: 2, name: '同伴招呼' }],
  })
  await expect(bridge.observe(3)).rejects.toThrow('ACTOR_NOT_IN_PARTY')
  await expect(bridge.queueCommonEvent(2, 2)).rejects.toThrow('GAME_BUSY')
  expect(rm.reserved()).toBe(0)
  rm.map()
  await expect(bridge.queueCommonEvent(2, 1)).rejects.toThrow('EVENT_NOT_ALLOWED')
  expect(await bridge.queueCommonEvent(2, 2)).toEqual({ queued: true, eventId: 2 })
  expect(rm.reserved()).toBe(2)
  await expect(bridge.queueCommonEvent(2, 2)).rejects.toThrow('GAME_BUSY')
})

it('rejects a wrong session token without exposing a connected game', async () => {
  const { bridge } = await cordis(),
    bad = engine(bridge, 'b'.repeat(64))
  await expect(bad.client.connect()).rejects.toThrow('BRIDGE_DISCONNECTED')
  expect(bridge.connected).toBe(false)
  const good = engine(bridge)
  await good.client.connect()
  expect(await bridge.observe(1)).toEqual(expect.objectContaining({ actor: { id: 1, name: '冒险者', hp: 34, mp: 7 } }))
})

it('binds native capabilities to a world and routes MZ requests through the scoped character callback', async () => {
  const { bridge, capabilities } = await cordis(),
    rm = engine(bridge)
  await rm.client.connect()
  const requested: string[] = []
  const session = await capabilities.attach(
    {
      address: {
        tenantId: brandId('tenant:test', 'TenantId'),
        worldId: brandId('world:bridge', 'WorldId'),
        branchId: brandId('branch:main', 'BranchId'),
      },
      worldVersion: 'fixture',
      requestCharacter: async characterId => {
        requested.push(characterId)
        return { status: 'completed', expressions: [] }
      },
    },
    [
      {
        id: 'rpg-maker',
        version: '0.1.0',
        required: true,
        config: { actors: { 'character:companion': 2 } },
        characters: ['character:companion'],
      },
    ],
  )
  try {
    expect(await session.invoke('rpg-maker', 'observe', {}, 'character:companion')).toMatchObject({
      completion: 'completed',
      data: { actor: { id: 2 } },
    })
    await expect(session.invoke('rpg-maker', 'observe', {}, 'character:stranger')).rejects.toThrow('not bound')
    expect(await rm.client.requestCharacter(2)).toEqual({ status: 'completed', expressions: [] })
    expect(requested).toEqual(['character:companion'])
    await expect(rm.client.requestCharacter(1)).rejects.toThrow('CHARACTER_REQUEST_FAILED')
    expect(requested).toHaveLength(1)
    expect(await session.invoke('rpg-maker', 'queue-common-event', { eventId: 2 }, 'character:companion')).toEqual({
      completion: 'rejected',
      data: null,
    })
    rm.map()
    expect(await session.invoke('rpg-maker', 'queue-common-event', { eventId: 2 }, 'character:companion')).toEqual({
      completion: 'queued',
      data: { queued: true, eventId: 2 },
    })
  } finally {
    await session.close()
  }
  await expect(rm.client.requestCharacter(2)).rejects.toThrow('CHARACTER_REQUEST_FAILED')
})

it.each(['shipped', 'v0.1-observe-only'])(
  'A29 confirms an MZ reservation without resolving event execution (%s)',
  async version => {
    const { bridge, capabilities } = await cordis()
    let writes = 0,
      failAfterWrite = false
    const rm = engine(bridge, token, () => {
      writes++
      if (failAfterWrite) throw new Error('GAME_BUSY') // An engine extension threw after reserving the event.
    })
    const root = mkdtempSync(join(tmpdir(), 'perspectra-mz-receipts-'))
    const model = await startStubModel()
    let runtime: WorldHostRuntime | undefined
    try {
      const packPath = join(root, 'pack')
      cpSync(packFixture('plugin-capabilities-demo'), packPath, { recursive: true })
      const source = readFileSync('examples/rpg-maker/pack-module.js', 'utf8')
      // The resolver distributed with the original 0.1.0 capability has no event-completion branch.
      const originalResolver = `  resolve(_truth, actorId, operation, _args, _world, _target, result) {
    if (operation !== 'observe' || result?.engine !== 'RPG Maker MZ') return { rejectReason: '没有收到可确认的游戏视图。' }
    return { changes: [{ holderId: actorId, key: 'rm-view', value: result }], reveals: [], description: '已确认本人当前可见的外部游戏视图。', audience: 'self' }
  },
}
`
      const module = version === 'shipped' ? source : source.slice(0, source.indexOf('  resolve(')) + originalResolver
      writeFileSync(join(packPath, 'plugins/rpg-maker.js'), module)
      cpSync('examples/rpg-maker/plugins.example.json', join(packPath, 'plugins.json'))
      const file = join(packPath, 'worldpack.source.json')
      const manifest = JSON.parse(readFileSync(file, 'utf8'))
      manifest.assetFiles = ['plugins.json', 'plugins/rpg-maker.js']
      delete manifest.scripts
      writeFileSync(file, JSON.stringify(manifest))
      runtime = await WorldHostRuntime.create({
        packPath,
        dataDirectory: join(root, 'data'),
        capabilities,
        models: model.models,
      })
      const queue = () =>
        runtime!.perform({
          actionType: 'interact',
          parameters: {
            bindingId: 'status',
            definitionRef: { id: 'status:rm-event', version: 1 },
            targetRef: { kind: 'character', id: 'character:player' },
            arguments: { eventId: 2 },
          },
        })
      // A disconnected peer proves no command was sent, so the same world remains playable.
      await expect(queue()).rejects.toThrow('外部程序已拒绝')
      expect(writes).toBe(0)
      await rm.client.connect()
      await expect(queue()).rejects.toThrow('外部程序已拒绝')
      expect(writes).toBe(0)
      rm.map()
      const first = await queue()
      expect(rm.reserved()).toBe(2)
      expect(writes).toBe(1)
      rm.consume()
      // MZ confirms the reservation synchronously. No later event-execution receipt exists.
      const reservation = runtime.externalActionLedger().at(-1)!
      const now = Date.now
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + 121_000)
      try {
        expect(Date.now()).toBeGreaterThan(reservation.deadlineMs)
        await queue()
        expect(writes).toBe(2)
        expect(rm.reserved()).toBe(2)
      } finally {
        clock.mockRestore()
      }
      expect(reservation).toMatchObject({
        dispatch: 'terminal',
        terminal: { outcome: 'applied' },
        settlement: 'settled',
      })
      expect(
        first.transcript.some(line =>
          line.text.includes('外部请求已排队，尚未确认执行；没有提交所请求的世界状态变化。'),
        ),
      ).toBe(true)
      expect(first.transcript.some(line => line.text.includes('已确认本人当前可见的外部游戏视图'))).toBe(false)
      rm.consume()
      failAfterWrite = true
      await expect(queue()).rejects.toThrow('ENGINE_REQUEST_FAILED')
      expect(rm.reserved()).toBe(2)
      expect(writes).toBe(3)
      rm.consume()
      failAfterWrite = false
      await expect(queue()).rejects.toThrow('外部执行结果尚未确认')
      expect(writes).toBe(3)
    } finally {
      try {
        await runtime?.close()
      } finally {
        await model.close()
        rmSync(root, { recursive: true, force: true, maxRetries: 3 })
      }
    }
  },
  60_000,
)

async function peer(bridge: Bridge) {
  const socket = createConnection({ host: '127.0.0.1', port: bridge.port })
  sockets.push(socket)
  await once(socket, 'connect')
  const ready = once(socket, 'data')
  socket.write(JSON.stringify({ type: 'hello', engine: 'RPG Maker MZ', token }) + '\n')
  await ready
  return socket
}

it('keeps a mismatched reservation acknowledgement unknown, even with the correct request ID', async () => {
  const { bridge } = await cordis()
  const socket = await peer(bridge)
  const incoming = once(socket, 'data')
  const outcome = bridge.queueCommonEvent(1, 2).catch(error => error)
  const { id } = JSON.parse(String((await incoming)[0]))
  socket.write(JSON.stringify({ id, ok: true, result: { queued: true, eventId: 3 } }) + '\n')
  const error = await outcome
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).constructor).toBe(Error) // Never a definitive preflight refusal.
})

it('does not acknowledge a reservation when an engine extension silently discards it', async () => {
  const { bridge } = await cordis()
  const rm = engine(bridge, token, () => rm.consume())
  await rm.client.connect()
  rm.map()
  await expect(bridge.queueCommonEvent(1, 2)).rejects.toThrow('ENGINE_REQUEST_FAILED')
  expect(rm.reserved()).toBe(0)
})

it("treats an older peer's unmarked GAME_BUSY as unknown, not a preflight refusal", async () => {
  const bridge = await createBridge({ token })
  bridges.push(bridge)
  const old = await peer(bridge)
  const incoming = once(old, 'data')
  const outcome = bridge.queueCommonEvent(1, 2).catch(error => error)
  const { id } = JSON.parse(String((await incoming)[0]))
  old.write(JSON.stringify({ id, ok: false, error: 'GAME_BUSY' }) + '\n')
  const error = await outcome
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).constructor).toBe(Error)
  expect((error as Error).message).toContain('GAME_BUSY')
})

it('rejects in-flight requests and closes its listener when Cordis unloads the bridge', async () => {
  const { bridge, owner } = await cordis()
  const socket = await peer(bridge),
    closed = once(socket, 'close')
  const request = expect(bridge.observe(1)).rejects.toThrow('connection closed')
  await owner.dispose()
  await request
  await closed
  expect(bridge.connected).toBe(false)
  await expect(bridge.observe(1)).rejects.toThrow('not connected')
})

it("releases only the timed-out peer's character opportunity before a new session is used", async () => {
  const bridge = await createBridge({ token, timeoutMs: 300 })
  bridges.push(bridge)
  const oldStarted = Promise.withResolvers<AbortSignal>()
  const oldResult = Promise.withResolvers<string>()
  const nextStarted = Promise.withResolvers<AbortSignal>()
  const nextResult = Promise.withResolvers<string>()
  const calls: number[] = []
  bridge.bindCharacterRequester(async (actor, signal) => {
    calls.push(actor)
    if (calls.length === 1) {
      oldStarted.resolve(signal)
      return oldResult.promise
    }
    nextStarted.resolve(signal)
    return nextResult.promise
  })
  const old = await peer(bridge)
  const command = once(old, 'data')
  old.write(JSON.stringify({ type: 'request-character', id: 1, actorId: 1 }) + '\n')
  const oldSignal = await oldStarted.promise
  const timeout = expect(bridge.queueCommonEvent(1, 2)).rejects.toThrow('inspect the game before retrying')
  expect(JSON.parse(String((await command)[0]))).toMatchObject({ method: 'common-event' })
  await timeout
  expect(oldSignal.aborted).toBe(true)
  const fresh = await peer(bridge)
  const messages: string[] = []
  fresh.on('data', chunk => messages.push(String(chunk)))
  fresh.write(JSON.stringify({ type: 'request-character', id: 1, actorId: 2 }) + '\n')
  const nextSignal = await nextStarted.promise
  oldResult.resolve('stale')
  await new Promise<void>(done => setImmediate(done))
  expect(nextSignal.aborted).toBe(false)
  const reply = once(fresh, 'data')
  nextResult.resolve('new')
  await reply
  expect(
    messages
      .join('')
      .trim()
      .split('\n')
      .map(s => JSON.parse(s)),
  ).toEqual([{ type: 'character-result', id: 1, ok: true, result: 'new' }])
  expect(calls).toEqual([1, 2])
})

it('times out an unanswered command without retrying a potentially executed game event', async () => {
  const bridge = await createBridge({ token, timeoutMs: 100 })
  bridges.push(bridge)
  const socket = await peer(bridge),
    received: string[] = []
  socket.on('data', data => received.push(String(data)))
  await expect(bridge.queueCommonEvent(1, 2)).rejects.toThrow('inspect the game before retrying')
  expect(received.join('').split('\n').filter(Boolean)).toHaveLength(1)
  expect(bridge.connected).toBe(false)
})
