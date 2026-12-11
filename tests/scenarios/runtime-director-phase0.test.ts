import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import type { CapabilityListing } from '@perspectra/sdk'
import { isJsonObject } from '@perspectra/sdk/contracts'
import { greenhouse, makeGreenhouseDemoPack } from '../../examples/runtime-creation/greenhouse.ts'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { CarrierDevices } from '../../apps/host/src/runtime/carrier-capabilities.ts'
import { startCarrierGateway } from '../../apps/host/src/runtime/carrier-gateway.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { TailRoundRuntime } from '../../apps/host/src/runtime/tail-runtime.ts'
import { WorldHostCore, WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { carrierClient } from '../support/carrier-client.ts'
import { startStubModel } from '../support/stub-model.ts'

const empty = { type: 'object', additionalProperties: false, properties: {} }
const device: CapabilityListing = {
  id: 'director-beacon',
  version: '1.0.0',
  methods: {
    pulse: { effect: 'external', arguments: empty, result: empty, timeoutMs: 4000 },
    check: { effect: 'read', arguments: empty, result: empty },
  },
}
const identity = device.id + '@' + device.version
const pulse = '发送温室信号',
  check = '读取温室信号'
const receiptText = '公开夹具：温室信号已经执行。'

function packWithBeacon(pack: string, write: boolean) {
  makeGreenhouseDemoPack(pack)
  mkdirSync(join(pack, 'plugins'))
  const source = join(pack, 'worldpack.source.json')
  const definition = JSON.parse(readFileSync(source, 'utf8'))
  definition.assetFiles.push('plugins.json', 'plugins/director-beacon.js')
  writeFileSync(source, JSON.stringify(definition))
  writeFileSync(
    join(pack, 'plugins.json'),
    JSON.stringify({
      modules: [
        {
          id: 'beacon',
          entry: 'plugins/director-beacon.js',
          characters: ['character:player'],
          capabilities: [
            {
              id: device.id,
              version: device.version,
              config: {},
              required: true,
              ...(write ? { asyncReceipts: [{ method: 'pulse', onReceipt: true, dataSchema: empty }] } : {}),
            },
          ],
        },
      ],
    }),
  )
  const actions = (write ? ['pulse', 'check'] : ['check']).map(method => ({
    id: method,
    method,
    label: method === 'pulse' ? pulse : check,
    schema: empty,
    capability: device.id,
  }))
  writeFileSync(
    join(pack, 'plugins/director-beacon.js'),
    [
      'globalThis.packPlugin = {',
      '  definition: ' +
        JSON.stringify({
          actions,
          statuses: [
            { key: 'beacon-paid', label: '信号章', type: 'number', owner: 'public', alwaysKnown: true, bar: true },
          ],
        }) +
        ',',
      '  initialize() { return { public: { "beacon-paid": 0 }, characters: {} }; },',
      '  policy() { return { operations: ' + JSON.stringify(actions.map(row => row.id)) + ' }; },',
      '  prepare() { return {}; },',
      '  resolve() { return { changes: [], reveals: [], audience: "self", description: "只读取信号。" }; },',
      '  onReceipt(truth, _actor, operation, receipt) {',
      '    if (operation !== "pulse" || receipt.outcome !== "applied") return null;',
      '    return { status: { changes: [{ holderId: null, key: "beacon-paid", value: truth.public["beacon-paid"] + 1 }],',
      '      reveals: [], audience: "self", description: "裁定完成：仅颁发一枚信号章。" } };',
      '  }',
      '};',
    ].join('\n'),
  )
}

function current(runtime: TailRoundRuntime) {
  return {
    ...runtime.address,
    playerId: runtime.playerId,
    worldVersion: runtime.worldVersion,
    generation: runtime.presentationGeneration,
    available: runtime.carrierAvailable,
  }
}
function read<T>(runtime: TailRoundRuntime, fn: (store: WorldStore) => T): T {
  const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
  try {
    return fn(store)
  } finally {
    store.close()
  }
}
function propose(runtime: TailRoundRuntime, data = greenhouse): string {
  const { ticket } = runtime.director.prepare(data)
  expect(ticket).not.toBeNull()
  runtime.director.propose(ticket!)
  return ticket!
}
const credentials = (deviceScope: unknown) => ({ capabilityId: device.id, version: device.version, deviceScope })
type Peer = NonNullable<Awaited<ReturnType<typeof carrierClient>>>
async function scopeOf(peer: Peer) {
  return ((await peer.wait('session.ready')).capabilities as { deviceScope: string; online: boolean }[]).at(0)!
}
async function operate(peer: Peer, id: string, label: string, reply?: 'queued' | 'completed') {
  const options = ((await peer.wait('view.snapshot')).view as { actions: { id: string; label: string }[] }).actions
  const optionId = options.find(row => row.label === label)?.id
  expect(optionId, label).toBeDefined()
  peer.send({ type: 'player.input', id, inputId: id, kind: 'perform', payload: { optionId } })
  const call = await peer.wait('capability.invoke', row => row.method === (label === pulse ? 'pulse' : 'check'))
  if (reply) {
    peer.send({ type: 'capability.result', id: call.id, ...credentials(call.deviceScope), completion: reply, data: {} })
    expect(await peer.wait('player.result', row => row.inputId === id)).toMatchObject({
      state: 'complete',
      committed: true,
    })
  }
  return call
}

async function harness(readOnly = false) {
  const root = mkdtempSync(join(tmpdir(), 'director-phase0-device-')),
    packPath = join(root, 'pack')
  packWithBeacon(packPath, !readOnly)
  const definition = readOnly ? { ...device, methods: { check: device.methods.check! } } : device
  const model = await startStubModel()
  const devices = new CarrierDevices([definition])
  const plugins = await loadHostPlugins([], {}, {}, { builtinCapabilityProviders: devices.providers() })
  const cleanup: Array<() => Promise<void>> = [() => model.close(), () => plugins.close()]
  let selected: TailRoundRuntime | undefined
  return {
    select: (runtime: TailRoundRuntime) => {
      selected = runtime
    },
    async open(name = 'world') {
      const runtime = await WorldHostRuntime.create({
        packPath,
        dataDirectory: join(root, name),
        models: model.models,
        capabilities: plugins.capabilities,
        runtimeCreation: true,
      })
      cleanup.push(() => runtime.close())
      return runtime
    },
    async listen(runtime: TailRoundRuntime) {
      const token = randomBytes(32).toString('hex')
      const gateway = await startCarrierGateway(
        {
          token,
          permissions: ['view', 'player-input', 'capabilities'],
          capabilities: [definition],
        },
        () => current(selected ?? runtime),
        new FrontendActions(runtime),
        devices,
      )
      cleanup.push(() => gateway.close())
      return {
        gateway,
        token,
        peer: async () => (await carrierClient(gateway, token, { hello: { capabilities: [identity] } }))!,
      }
    },
    async close() {
      for (const close of cleanup.reverse()) await close()
      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    },
  }
}

it('blocks on a real queued action, reconciles on same-save reopen, remounts and deduplicates the original terminal', async () => {
  const f = await harness()
  let deviceEffects = 0
  try {
    const runtime = await f.open()
    const first = await f.listen(runtime)
    const initial = await first.peer()
    const scope = await scopeOf(initial)
    expect(scope.online).toBe(true)
    const invoke = await operate(initial, 'pulse-one', pulse, 'queued')
    expect(runtime.externalActionLedger()).toMatchObject([{ actionId: invoke.actionId, dispatch: 'queued' }])
    // The simulated device applies only after seeing its formal player's queued commitment.
    deviceEffects++
    const terminal = Object.freeze({ actionId: invoke.actionId, outcome: 'applied', text: receiptText, data: {} })
    initial.socket.terminate()
    await initial.close
    const version = runtime.worldVersion
    const head = read(runtime, db => db.head(runtime.address))
    expect(runtime.director.inspect().externalReviewRequired).toBe(true)
    await expect(runtime.confirmDirector(propose(runtime))).rejects.toThrow(/外部动作或结算待核对/)
    expect(runtime.directorPublicationStatus(greenhouse.id)).toBeUndefined()
    expect(read(runtime, db => db.head(runtime.address))).toEqual(head)
    await expect(runtime.saveNode('外部副作用不可倒回')).rejects.toThrow(/外部状态配对/)
    await first.gateway.close()
    await runtime.close()

    const reopened = await f.open()
    expect(reopened.worldVersion).toBe(version)
    expect(reopened.externalActionLedger()).toMatchObject([{ actionId: terminal.actionId, dispatch: 'queued' }])
    const sameSave = await f.listen(reopened)
    await carrierClient(sameSave.gateway, sameSave.token, {
      headers: { 'X-Perspectra-Instance': first.gateway.instanceId },
      expectDenied: true,
    })
    const recovery = await sameSave.peer()
    expect((await scopeOf(recovery)).deviceScope).toBe(scope.deviceScope)
    const previous = await recovery.wait('view.snapshot')
    recovery.send({ type: 'capability.receipt', id: 'recover', ...credentials(scope.deviceScope), receipt: terminal })
    expect(await recovery.wait('capability.receipt_ack', row => row.id === 'recover')).toMatchObject({
      admission: 'accepted',
      settlement: 'settled',
    })
    expect(reopened.director.inspect().externalReviewRequired).toBe(false)
    const generation = reopened.presentationGeneration
    const result = await reopened.confirmDirector(propose(reopened))
    expect(result).toMatchObject({ status: 'loaded', requestId: greenhouse.id })
    expect(reopened.worldVersion).toBe(version)
    expect(reopened.presentationGeneration).not.toBe(generation)
    await recovery.close

    const remounted = await sameSave.peer()
    expect((await scopeOf(remounted)).deviceScope).toBe(scope.deviceScope)
    const snapshot = await remounted.wait('view.snapshot')
    expect(snapshot.viewEpoch).not.toBe(previous.viewEpoch)
    expect(JSON.stringify(snapshot.view)).toContain('前往 旧温室')
    expect(JSON.stringify(snapshot.view)).not.toContain('proposalHash')
    expect(reopened.director.prepare(greenhouse)).toMatchObject({ ticket: null, publication: result })
    remounted.send({ type: 'capability.receipt', id: 'repeat', ...credentials(scope.deviceScope), receipt: terminal })
    expect(await remounted.wait('capability.receipt_ack', row => row.id === 'repeat')).toMatchObject({
      admission: 'duplicate',
      settlement: 'settled',
    })
    expect(reopened.externalActionLedger()).toMatchObject([
      { actionId: terminal.actionId, settlement: 'settled', attempt: 1 },
    ])
    const awards = read(reopened, db =>
      db
        .readEvents(reopened.address)
        .filter(
          event =>
            event.eventType === 'status.updated' &&
            isJsonObject(event.data) &&
            Array.isArray(event.data.changes) &&
            event.data.changes.some(
              change => isJsonObject(change) && change.key === 'beacon-paid' && change.value === 1,
            ),
        ),
    )
    expect(awards).toHaveLength(1)
    expect(deviceEffects).toBe(1)
    expect([...recovery.frames, ...remounted.frames].filter(row => row.type === 'capability.invoke')).toEqual([])
    expect(reopened.supportsHistoryRestore()).toBe(false)
    expect((await reopened.state()).tailRound?.canRegenerate).toBe(false)

    const anotherSave = await f.open('other-save')
    f.select(anotherSave)
    expect(anotherSave.worldVersion).not.toBe(version)
    await remounted.close
    await carrierClient(sameSave.gateway, sameSave.token, { expectDenied: true })
    const other = await (await f.listen(anotherSave)).peer()
    expect((await scopeOf(other)).deviceScope).not.toBe(scope.deviceScope)
    expect(anotherSave.externalActionLedger()).toEqual([])
    expect(anotherSave.directorPublicationStatus(greenhouse.id)).toBeUndefined()
  } finally {
    await f.close()
  }
}, 60_000)

it('keeps a sent-but-unconfirmed action unknown and will not remount merely because the device went away', async () => {
  const f = await harness()
  try {
    const runtime = await f.open()
    const connected = await f.listen(runtime)
    const peer = await connected.peer()
    const invoke = await operate(peer, 'lost-ack', pulse)
    peer.socket.terminate()
    await peer.close
    await vi.waitFor(async () => expect((await runtime.state()).busy).toBe(false))
    const entry = runtime.externalActionLedger()[0]!
    expect(entry).toMatchObject({ actionId: invoke.actionId, dispatch: 'intent', settlement: 'none' })
    const head = read(runtime, db => db.head(runtime.address))
    await expect(runtime.confirmDirector(propose(runtime))).rejects.toThrow(/待核对/)
    expect(read(runtime, db => db.head(runtime.address))).toEqual(head)
    expect(runtime.directorPublicationStatus(greenhouse.id)).toBeUndefined()
    const peerNew = await connected.peer()
    await peerNew.wait('view.snapshot')
    expect(peerNew.frames.some(row => row.type === 'capability.invoke')).toBe(false)
    expect(runtime.externalActionLedger()).toEqual([entry])
  } finally {
    await f.close()
  }
}, 60_000)

it('permits read-only capabilities and preserves normal story-node snapshots', async () => {
  const f = await harness(true)
  try {
    const world = await f.open()
    const peer = await (await f.listen(world)).peer()
    await operate(peer, 'read', check, 'completed')
    expect(world.externalActionLedger()).toEqual([])
    expect(world.supportsHistoryRestore()).toBe(true)
    await expect(world.confirmDirector(propose(world))).resolves.toMatchObject({ status: 'loaded' })
    await expect(world.saveNode('保留已有节点还原')).resolves.toMatchObject({ title: '保留已有节点还原' })
  } finally {
    await f.close()
  }
}, 60_000)

it('distinguishes committed and loaded, then recovers from authority without duplicate initialization and refreshes Web SSE', async () => {
  const root = mkdtempSync(join(tmpdir(), 'director-phase0-recovery-'))
  const dataDirectory = join(root, 'world'),
    packPath = join(root, 'pack')
  makeGreenhouseDemoPack(packPath)
  const model = await startStubModel()
  const composition = assembleRoleplay()
  const cleanup: Array<() => Promise<void>> = [() => model.close()]
  const header = { 'x-playtest-token': randomBytes(32).toString('hex') }
  const browsers = new AbortController()
  const options = { packPath, dataDirectory, composition, models: model.models, runtimeCreation: true }
  let mounts = 0
  let unblock!: () => void
  const remountGate = new Promise<void>(resolve => {
    unblock = resolve
  })
  async function observe(runtime: TailRoundRuntime) {
    const server = createHostServer(runtime, header['x-playtest-token'])
    const origin = 'http://127.0.0.1:' + (await listenOnSafePort(server))
    cleanup.push(async () => {
      server.closeAllConnections()
      await new Promise<void>(done => server.close(() => done()))
    })
    return origin
  }
  try {
    const runtime = await TailRoundRuntime.open(options, async opts => {
      if (++mounts === 2) {
        await remountGate
        throw new Error('controlled loader failure after Core committed')
      }
      return WorldHostCore.create({ ...opts, composition })
    })
    cleanup.push(() => runtime.close())
    const initial = read(runtime, db => db.head(runtime.address))
    const origin = await observe(runtime)
    const view = () => fetch(origin + '/frontend-api/v1/view', { headers: header }).then(response => response.json())
    expect(JSON.stringify(await view())).not.toContain('前往 旧温室')
    expect((await fetch(origin + '/frontend-api/v1/director', { headers: header })).status).toBe(404)
    const cancelled = propose(runtime)
    expect(runtime.withdrawDirector(cancelled)).toBe(true)
    await expect(runtime.confirmDirector(cancelled)).rejects.toThrow(/提案/)
    const expiring = propose(runtime)
    const time = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60 * 1000)
    try {
      await expect(runtime.confirmDirector(expiring)).rejects.toThrow(/失效/)
    } finally {
      time.mockRestore()
    }
    expect(read(runtime, db => db.head(runtime.address))).toEqual(initial)

    const pending = runtime.confirmDirector(propose(runtime))
    await vi.waitFor(() =>
      expect(runtime.directorPublicationStatus(greenhouse.id)?.status).toBe('committed-pending-load'),
    )
    expect(mounts).toBe(2)
    expect(await view()).toMatchObject({ status: 'busy', actions: [] })
    const player = await fetch(origin + '/api/submit', {
      method: 'POST',
      headers: { ...header, 'content-type': 'application/json' },
      body: JSON.stringify({ text: '不要执行' }),
    })
    expect(player.status).toBe(409)
    const atCommit = read(runtime, db => db.head(runtime.address))
    expect(atCommit.headSeq - initial.headSeq).toBe(4)
    unblock()
    const failed = await pending
    expect(failed).toMatchObject({ status: 'load-failed', requestId: greenhouse.id, headSeq: atCommit.headSeq })
    expect(JSON.stringify(await view())).toContain('待重新打开同一存档恢复')
    expect(runtime.directorPublicationStatus(greenhouse.id)).toEqual(failed)
    const save = runtime.worldVersion
    await runtime.close()

    const reopened = await WorldHostRuntime.create({
      packPath,
      dataDirectory,
      models: model.models,
      runtimeCreation: true,
    })
    cleanup.push(() => reopened.close())
    expect(reopened.worldVersion).toBe(save)
    expect(reopened.directorPublicationStatus(greenhouse.id)).toEqual({ ...failed, status: 'loaded' })
    expect(read(reopened, db => db.head(reopened.address))).toEqual(atCommit)
    expect(
      read(reopened, db =>
        db
          .readEvents(reopened.address)
          .filter(
            event =>
              event.eventType === 'character.created' &&
              isJsonObject(event.data) &&
              event.data.characterId === 'character:director-greenhouse',
          ),
      ),
    ).toHaveLength(1)
    expect(() => reopened.director.prepare({ ...greenhouse, characterName: '换一个' })).toThrow(/同一提案/)
    const secondOrigin = await observe(reopened)
    const sse = await fetch(secondOrigin + '/frontend-api/v1/events', { headers: header, signal: browsers.signal })
    const reader = sse.body!.getReader(),
      decode = new TextDecoder()
    let buffer = ''
    async function nextSnapshot() {
      for (;;) {
        const boundary = buffer.indexOf('\n\n')
        if (boundary >= 0) {
          const frame = JSON.parse(buffer.slice('data: '.length, boundary))
          buffer = buffer.slice(boundary + 2)
          if (frame.type === 'snapshot') return frame
          continue
        }
        const part = await reader.read()
        if (part.done) throw new Error('Web did not receive the next snapshot')
        buffer += decode.decode(part.value, { stream: true })
      }
    }
    expect(JSON.stringify(await nextSnapshot())).toContain('前往 旧温室')
    const next = { ...greenhouse, id: 'phase0-next-request', key: 'second-greenhouse', locationName: '新玻璃房' }
    await expect(reopened.confirmDirector(propose(reopened, next))).resolves.toMatchObject({ status: 'loaded' })
    expect(JSON.stringify(await nextSnapshot())).toContain('前往 新玻璃房')
    expect(read(reopened, db => db.runtimeContent(reopened.address))).toHaveLength(2)
    expect(reopened.directorPublicationStatus(greenhouse.id)).toEqual({ ...failed, status: 'loaded' })
  } finally {
    unblock()
    browsers.abort()
    for (const close of cleanup.reverse()) await close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
}, 60_000)

it('does not enable publication for packs with character-owned status declarations', async () => {
  const root = mkdtempSync(join(tmpdir(), 'director-phase0-private-'))
  const packPath = join(root, 'pack')
  makeGreenhouseDemoPack(packPath)
  const path = join(packPath, 'scripts/status.js')
  const script = readFileSync(path, 'utf8')
  writeFileSync(
    path,
    script
      .replace(
        '    statuses: [',
        `    statuses: [
      { key: 'private-favor', label: '私有好感', owner: 'character', type: 'number' },`,
      )
      .replace('[id, {}]', "[id, { 'private-favor': 0 }]"),
  )
  const model = await startStubModel()
  try {
    const world = await WorldHostRuntime.create({
      packPath,
      dataDirectory: join(root, 'world'),
      models: model.models,
      runtimeCreation: true,
    })
    try {
      expect((await world.state()).world.currentScene?.locationId).toBe('location:front-room')
      expect(() => world.director.prepare(greenhouse)).toThrow(/角色私有数值/)
      expect(read(world, db => db.runtimeContent(world.address))).toEqual([])
    } finally {
      await world.close()
    }
  } finally {
    await model.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
}, 30_000)
