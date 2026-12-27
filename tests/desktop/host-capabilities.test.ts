import { Context } from '@deepseek-ai/cordis'
import Ajv from 'ajv'
import {
  checkedActionReceipt,
  externalReceiptFingerprint,
} from '../../apps/host/src/runtime/external-action-receipts.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import type { HostState } from '../../apps/host/src/runtime/http-server.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { brandId } from '@perspectra/sdk/contracts'
import {
  HostCapabilities,
  type CapabilityProvider,
  type CapabilityWorld,
} from '../../apps/host/src/host-capabilities.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})
const schema = { type: 'object', additionalProperties: false, properties: {} }
const requirement = { id: 'fixture', version: '1', required: true, config: {}, characters: ['character:companion'] }
function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  return new HostCapabilities(ctx)
}
function world(id: string, called: string[] = []): CapabilityWorld {
  return {
    address: {
      tenantId: brandId('tenant:test', 'TenantId'),
      worldId: brandId(id, 'WorldId'),
      branchId: brandId('branch:main', 'BranchId'),
    },
    worldVersion: id,
    requestCharacter: async characterId => {
      called.push(characterId)
      return { status: 'completed' }
    },
  }
}

it('opens separate world services, validates schemas and binds role callbacks to declared characters and lifetime', async () => {
  const catalog = fixture(),
    scopes: CapabilityWorld[] = [],
    calls: string[] = []
  let closes = 0
  catalog.register({
    id: 'fixture',
    version: '1',
    methods: { inspect: { arguments: schema, result: { type: 'string' }, effect: 'read' } },
    open: async scope => {
      scopes.push(scope)
      return {
        invoke: async () => ({ completion: 'completed', data: scope.worldVersion }),
        close: async () => {
          closes++
        },
      }
    },
  })
  const first = await catalog.attach(world('world:first', calls), [requirement]),
    second = await catalog.attach(world('world:second'), [requirement])
  expect(await first.invoke('fixture', 'inspect', {}, 'character:companion')).toEqual({
    completion: 'completed',
    data: 'world:first',
  })
  expect(await second.invoke('fixture', 'inspect', {}, 'character:companion')).toEqual({
    completion: 'completed',
    data: 'world:second',
  })
  await expect(first.invoke('fixture', 'inspect', { unexpected: true }, 'character:companion')).rejects.toThrow(
    'schema',
  )
  await expect(scopes[0]!.requestCharacter('character:other')).rejects.toThrow('not bound')
  await scopes[0]!.requestCharacter('character:companion')
  expect(calls).toEqual(['character:companion'])
  const metadata = catalog.list()
  expect(Object.keys(metadata[0]!).sort()).toEqual(['id', 'methods', 'version'])
  ;(metadata[0]!.methods.inspect!.arguments as { type: string }).type = 'string'
  expect(catalog.list()[0]!.methods.inspect!.arguments.type).toBe('object')
  await first.close()
  expect(first.creatorBindings()).toEqual([])
  await expect(scopes[0]!.requestCharacter('character:companion')).rejects.toThrow('closed')
  expect(second.has('fixture', 'inspect')).toBe(true)
  await second.close()
  expect(closes).toBe(2)
})

it('checks actor binding before availability and policy, and never dispatches a rejected capability', async () => {
  const catalog = fixture()
  let online = true,
    permitted = false
  const availability = vi.fn((): 'online' | 'offline' => (online ? 'online' : 'offline'))
  const permitsActor = vi.fn(() => permitted)
  const invoke = vi.fn(async () => ({ completion: 'completed' as const, data: {} }))
  const beforeDispatch = vi.fn(() => true)
  catalog.register({
    id: 'fixture',
    version: '1',
    methods: { run: { arguments: schema, result: schema, effect: 'external' } },
    open: async () => ({ availability, permitsActor, invoke, close: async () => {} }),
  })
  const session = await catalog.attach(world('world:test'), [requirement])
  availability.mockClear()
  expect(session.creatorBindings()).toEqual([{ id: 'fixture', version: '1' }])
  online = false
  const bound = () => session.invoke('fixture', 'run', {}, 'character:companion', undefined, undefined, beforeDispatch)
  const unbound = session.invoke('fixture', 'run', {}, 'character:other', undefined, undefined, beforeDispatch)
  await expect(unbound).rejects.toThrow(TypeError)
  await expect(unbound).rejects.toThrow('Actor is not bound to this capability session')
  expect(availability).not.toHaveBeenCalled()
  expect(permitsActor).not.toHaveBeenCalled()

  await expect(bound()).resolves.toEqual({ completion: 'rejected', data: null })
  expect(permitsActor).not.toHaveBeenCalled()
  online = true
  await expect(bound()).resolves.toEqual({ completion: 'rejected', data: null })
  expect(permitsActor).toHaveBeenCalledExactlyOnceWith('run', 'character:companion')
  expect(beforeDispatch).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()

  permitted = true
  await expect(bound()).resolves.toEqual({ completion: 'completed', data: {} })
  expect(beforeDispatch).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenCalledOnce()
  await session.close()
})

it('unregister cancels pending work, closes bound services and cannot remove a replacement provider', async () => {
  const catalog = fixture()
  let finish!: (value: { completion: 'completed'; data: string }) => void,
    closed = 0,
    cancelled = false
  const provider: CapabilityProvider = {
    id: 'fixture',
    version: '1',
    methods: { run: { arguments: schema, result: { type: 'string' }, effect: 'external' } },
    open: async () => ({
      invoke: async (_method, _args, _actor, signal) => {
        signal.addEventListener('abort', () => {
          cancelled = true
        })
        return new Promise(done => {
          finish = done
        })
      },
      close: async () => {
        closed++
      },
    }),
  }
  const unregister = catalog.register(provider),
    session = await catalog.attach(world('world:test'), [requirement])
  const pending = expect(session.invoke('fixture', 'run', {}, 'character:companion')).rejects.toThrow(
    'EXTERNAL_RESULT_UNKNOWN',
  )
  await unregister()
  expect(session.creatorBindings()).toEqual([])
  await pending
  finish({ completion: 'completed', data: 'late' })
  expect(cancelled).toBe(true)
  expect(closed).toBe(1)
  catalog.register(provider)
  await unregister()
  expect(catalog.list()).toHaveLength(1)
})

it('rejects required version mismatch and closes earlier services when a later attachment fails', async () => {
  const catalog = fixture()
  let closed = 0
  catalog.register({
    id: 'fixture',
    version: '1',
    methods: { read: { arguments: schema, result: schema, effect: 'read' } },
    open: async () => ({
      invoke: async () => ({ completion: 'completed', data: {} }),
      close: async () => {
        closed++
      },
    }),
  })
  await expect(catalog.attach(world('world:test'), [{ ...requirement, version: '2' }])).rejects.toThrow(
    'Required capability unavailable',
  )
  const optional = await catalog.attach(world('world:test'), [{ ...requirement, version: '2', required: false }])
  expect(optional.has('fixture', 'read')).toBe(false)
  await optional.close()
  await expect(catalog.attach(world('world:test'), [requirement, { ...requirement, id: 'missing' }])).rejects.toThrow(
    'missing',
  )
  expect(closed).toBe(1)
})

type TestService = Awaited<ReturnType<CapabilityProvider['open']>>
const companion = { ...requirement, id: 'companion' }
function readProvider(id: string, open: CapabilityProvider['open']): CapabilityProvider {
  return { id, version: '1', methods: { read: { arguments: schema, result: schema, effect: 'read' } }, open }
}
function readService(close = async () => {}): TestService {
  return { invoke: async () => ({ completion: 'completed', data: {} }), close }
}

it('owns the service before probing availability, revoking its callbacks even if the probe throws', async () => {
  const catalog = fixture()
  const close = vi.fn(async () => {})
  let bound!: CapabilityWorld
  catalog.register(
    readProvider('fixture', async scope => {
      bound = scope
      return {
        ...readService(close),
        availability() {
          throw new TypeError('probe failed')
        },
      }
    }),
  )
  const activity = { id: 'active', epoch: 1, participants: requirement.characters }
  const contexts = [{ key: 'menu', scope: 'public' as const, characters: [], maxAgeMs: 1000, schema }]
  await expect(
    catalog.attach({ ...world('world:test'), contextActivity: () => activity }, [{ ...requirement, contexts }]),
  ).rejects.toThrow()
  expect(close).toHaveBeenCalledOnce()
  expect(bound.contextActivity!()).toBeUndefined()
  await expect(bound.requestCharacter('character:companion')).rejects.toThrow('closed')
})

it('attempts every close and forgets all bindings even if one close throws synchronously', async () => {
  const catalog = fixture()
  const first = vi.fn(() => {
    throw new Error('synchronous close failure')
  })
  const second = vi.fn(async () => {})
  catalog.register(readProvider('fixture', async () => readService(first)))
  catalog.register(readProvider('companion', async () => readService(second)))
  const session = await catalog.attach(world('world:test'), [requirement, companion])
  await expect(session.close()).rejects.toThrow()
  expect(first).toHaveBeenCalledOnce()
  expect(second).toHaveBeenCalledOnce()
  expect(session.operatorMethods()).toEqual([])
})

it('does not publish a session when a required provider was unloaded while opening the next one', async () => {
  const catalog = fixture()
  const first = vi.fn(async () => {})
  const second = vi.fn(async () => {})
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<TestService>()
  const unregister = catalog.register(readProvider('fixture', async () => readService(first)))
  catalog.register(
    readProvider('companion', () => {
      started.resolve()
      return pending.promise
    }),
  )
  const attached = expect(catalog.attach(world('world:test'), [requirement, companion])).rejects.toThrow()
  await started.promise
  await unregister()
  pending.resolve(readService(second))
  await attached
  expect(first).toHaveBeenCalledOnce()
  expect(second).toHaveBeenCalledOnce()
})

it.each(['unregister', 'dispose', 'timeout'])(
  'interrupts a pending open on %s, revokes access immediately and closes a late service once',
  async reason => {
    vi.useFakeTimers()
    const ctx = new Context()
    const catalog = new HostCapabilities(ctx)
    const close = vi.fn(async () => {})
    const pending = Promise.withResolvers<TestService>()
    const started = Promise.withResolvers<CapabilityWorld>()
    const unregister = catalog.register(
      readProvider('fixture', scope => {
        started.resolve(scope)
        return pending.promise
      }),
    )
    const states: string[] = []
    const attached = catalog.attach(world('world:test'), [requirement]).then(
      () => states.push('opened'),
      () => states.push('failed'),
    )
    try {
      const scope = await started.promise
      if (reason === 'unregister') await unregister()
      if (reason === 'dispose') await ctx.fiber.dispose()
      await vi.advanceTimersByTimeAsync(reason === 'timeout' ? 10_001 : 0)
      expect(states).toEqual(['failed'])
      await expect(scope.requestCharacter('character:companion')).rejects.toThrow('closed')
    } finally {
      pending.resolve(readService(close))
      await attached
      await vi.advanceTimersByTimeAsync(0)
      vi.useRealTimers()
      if (reason !== 'dispose') await ctx.fiber.dispose()
    }
    expect(close).toHaveBeenCalledOnce()
  },
)

it.each(['close', 'unregister'])('bounds a stalled %s without closing the same service twice', async reason => {
  const catalog = fixture()
  const pending = Promise.withResolvers<void>()
  const close = vi.fn(() => pending.promise)
  const otherClose = vi.fn(async () => {})
  const unregister = catalog.register(readProvider('fixture', async () => readService(close)))
  catalog.register(readProvider('companion', async () => readService(otherClose)))
  const session = await catalog.attach(world('world:test'), [requirement, companion])
  vi.useFakeTimers()
  try {
    const errors: unknown[] = []
    const closing = (reason === 'unregister' ? [unregister()] : [session.close(), session.close()]).map(work =>
      work.catch(error => errors.push(error)),
    )
    await vi.advanceTimersByTimeAsync(2_001)
    expect(errors).toHaveLength(closing.length)
    for (const error of errors) expect(error).toBeInstanceOf(Error)
    expect(close).toHaveBeenCalledOnce()
    expect(session.has('fixture', 'read')).toBe(false)
    if (reason === 'unregister') {
      await expect(session.invoke('companion', 'read', {}, 'character:companion')).resolves.toMatchObject({
        completion: 'completed',
      })
      await session.close()
    }
    expect(otherClose).toHaveBeenCalledOnce()
    await Promise.all(closing)
  } finally {
    pending.resolve()
    vi.useRealTimers()
  }
})

const actor = 'character:companion'
const writeMethod = { arguments: schema, result: schema, effect: 'external' as const }

it.each([
  { native: new TypeError('PRIVATE_TYPE_ERROR'), code: 'PRIVATE_UNLISTED_CODE' },
  { native: new RangeError('PRIVATE_RANGE_ERROR'), code: 'ENGINE_REQUEST_FAILED' },
])('keeps native $native.name details out of the immediate and saved player failure', async ({ native, code }) => {
  const catalog = fixture()
  const invoke = vi.fn(async () => {
    throw Object.assign(native, { publicCode: code })
  })
  catalog.register({
    id: 'fixture',
    version: '1',
    methods: { run: writeMethod },
    open: async () => ({ invoke, close: async () => {} }),
  })
  const session = await catalog.attach(world('world:test'), [requirement])
  const state = async (): Promise<HostState> => ({
    busy: false,
    paused: false,
    error: false,
    notice: '',
    phaseLabel: '',
    transcript: [],
    debug: {},
    world: { title: 'test', playerName: 'player', npcNames: [] },
    availableActions: [
      {
        actionType: 'interact',
        actionVersion: 1,
        interactions: [
          {
            targetRef: { kind: 'character', id: actor },
            definitionRef: { id: 'status:fixture-run', version: 1 },
            bindingId: 'status',
          },
        ],
      },
    ],
  })
  const reserve = vi.fn(() => true)
  const actions = new FrontendActions({
    state,
    submit: state,
    pause: state,
    resume: state,
    close: () => session.close(),
    perform: async (_action, _line, id) => {
      await session.invoke('fixture', 'run', {}, actor, undefined, id, reserve)
      return state()
    },
  })
  const optionId = (await actions.view()).actions[0]!.id
  const send = () =>
    actions.perform({ requestId: 'request:test', actionId: 'action:test', operation: 'perform', payload: { optionId } })
  const failure = send()
  await expect(failure).rejects.not.toThrow('PRIVATE_')
  await expect(failure).rejects.toThrow('EXTERNAL_RESULT_UNKNOWN')
  const result = actions.actionResult('action:test')
  expect(result).toMatchObject({ state: 'failed', failure: { retryable: false } })
  expect(JSON.stringify(result)).not.toContain('PRIVATE_')
  if (code === 'ENGINE_REQUEST_FAILED') expect(JSON.stringify(result)).toContain(code)
  await expect(send()).rejects.toThrow('EXTERNAL_RESULT_UNKNOWN')
  expect(reserve).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenCalledOnce()
})

it.each(['availability', 'permitsActor', 'readContext', 'invoke'])(
  'contains native failures from provider %s',
  async operation => {
    const catalog = fixture()
    let armed = false
    const fail = () => {
      throw new RangeError('PRIVATE_PROVIDER_BODY')
    }
    const invoke = vi.fn(async () => fail())
    catalog.register(
      readProvider('fixture', async () => ({
        ...readService(),
        availability: () => (armed && operation === 'availability' ? fail() : 'online'),
        permitsActor: () => (operation === 'permitsActor' ? fail() : true),
        readContext: fail,
        invoke,
      })),
    )
    const session = await catalog.attach(world('world:test'), [requirement])
    armed = true
    const attempt = async () =>
      operation === 'readContext'
        ? session.readContext('fixture', 'menu', actor, 'active')
        : session.invoke('fixture', 'read', {}, actor)
    const result = attempt()
    await expect(result).rejects.toThrow()
    await expect(result).rejects.not.toThrow('PRIVATE_PROVIDER_BODY')
    expect(invoke).toHaveBeenCalledTimes(operation === 'invoke' ? 1 : 0)
  },
)

it.each(['completed', 'queued'] as const)('limits the complete %s envelope to 64 KiB of UTF-8', async completion => {
  const catalog = fixture()
  const room = 65_536 - Buffer.byteLength(JSON.stringify({ completion, data: '' }))
  const exact = '界'.repeat(Math.floor(room / 3)) + 'x'.repeat(room % 3)
  let data = exact
  const invoke = vi.fn(async () => ({ completion, data }))
  catalog.register({
    id: 'fixture',
    version: '1',
    methods: {
      run: { arguments: schema, result: { type: 'string' }, effect: completion === 'queued' ? 'external' : 'read' },
    },
    open: async () => ({ invoke, close: async () => {} }),
  })
  const session = await catalog.attach(world('world:test'), [requirement])
  const run = (id: string) => session.invoke('fixture', 'run', {}, actor, undefined, id)
  expect(Buffer.byteLength(JSON.stringify({ completion, data }))).toBe(65_536)
  await expect(run('exact')).resolves.toEqual({ completion, data: exact })
  data += 'x'
  const oversized = run('too-large').then(result => result.completion)
  await expect(oversized).rejects.toThrow()
  if (completion === 'queued') await expect(oversized).rejects.toThrow('EXTERNAL_RESULT_UNKNOWN')
  expect(invoke).toHaveBeenCalledTimes(2)
})

it('reuses registration validators across worlds without weakening admission, rejection or result checks', async () => {
  const catalog = fixture()
  const compile = vi.spyOn(Ajv.prototype, 'compile')
  const invoke = vi
    .fn<TestService['invoke']>()
    .mockResolvedValueOnce({ completion: 'rejected', data: null })
    .mockResolvedValueOnce({ completion: 'completed', data: {} })
    .mockResolvedValueOnce({ completion: 'completed', data: { extra: true } })
  const reserve = vi.fn(() => true)
  try {
    catalog.register({
      id: 'fixture',
      version: '1',
      methods: { run: writeMethod },
      open: async () => ({ invoke, close: async () => {} }),
    })
    expect(compile).toHaveBeenCalled()
    compile.mockClear()
    const first = await catalog.attach(world('world:one'), [requirement])
    const second = await catalog.attach(world('world:two'), [requirement])
    await expect(first.invoke('fixture', 'run', {}, 'character:other', undefined, 'unbound', reserve)).rejects.toThrow(
      'not bound',
    )
    await expect(first.invoke('fixture', 'run', { extra: true }, actor, undefined, 'invalid', reserve)).rejects.toThrow(
      'schema',
    )
    const denied = new TypeError('Host reservation declined')
    await expect(
      first.invoke('fixture', 'run', {}, actor, undefined, 'blocked', () => {
        throw denied
      }),
    ).rejects.toBe(denied)
    expect(reserve).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalled()
    await expect(first.invoke('fixture', 'run', {}, actor, undefined, 'refused', reserve)).resolves.toEqual({
      completion: 'rejected',
      data: null,
    })
    await expect(second.invoke('fixture', 'run', {}, actor, undefined, 'ok', reserve)).resolves.toEqual({
      completion: 'completed',
      data: {},
    })
    await expect(second.invoke('fixture', 'run', {}, actor, undefined, 'bad-result', reserve)).rejects.toThrow()
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(reserve).toHaveBeenCalledTimes(3)
    expect(compile).not.toHaveBeenCalled()
  } finally {
    compile.mockRestore()
  }
})

it('B09 reuses the bound async receipt schema and rejects oversized UTF-8 before hashing', async () => {
  const catalog = fixture()
  catalog.register({ id: 'fixture', version: '1', methods: { run: writeMethod }, open: async () => readService() })
  const session = await catalog.attach(world('world:test'), [
    {
      ...requirement,
      asyncReceipts: [
        {
          method: 'run',
          wakeCharacter: false,
          dataSchema: {
            type: 'object',
            required: ['note'],
            additionalProperties: false,
            properties: { note: { type: 'string' } },
          },
        },
      ],
    },
  ])
  const policy = session.receiptPolicy('fixture', 'run')!.policy
  const receipt = (data: Record<string, string>) =>
    checkedActionReceipt({ actionId: 'action:original', outcome: 'applied', data })
  const compile = vi.spyOn(Ajv.prototype, 'compile')
  try {
    const fingerprint = externalReceiptFingerprint(receipt({ note: '通过' }), policy)
    expect(externalReceiptFingerprint(receipt({ note: '通过' }), policy)).toBe(fingerprint)
    expect(() => externalReceiptFingerprint(receipt({ wrong: '额外' }), policy)).toThrow('schema')
    expect(() => externalReceiptFingerprint(receipt({ note: '字'.repeat(24000) }), policy)).toThrow('size')
    expect(compile).not.toHaveBeenCalled()
  } finally {
    compile.mockRestore()
  }
})

it('A29 only external methods may describe a final reservation', () => {
  const method = { ...writeMethod, effect: 'read' as const, reservationOnly: true as const }
  expect(() =>
    fixture().register({ id: 'fixture', version: '1', methods: { run: method }, open: async () => readService() }),
  ).toThrow('Invalid capability method')
})

it('A29 a reservation cannot also enroll for an execution receipt', async () => {
  const catalog = fixture(),
    open = vi.fn(async () => readService())
  catalog.register({ id: 'fixture', version: '1', methods: { run: { ...writeMethod, reservationOnly: true } }, open })
  await expect(
    catalog.attach(world('world:reservation'), [
      { ...requirement, asyncReceipts: [{ method: 'run', wakeCharacter: false }] },
    ]),
  ).rejects.toThrow('reservation')
  expect(open).not.toHaveBeenCalled()
})

it('A29 an unexpected completion for a reservation method stays unknown instead of reaching the resolver', async () => {
  const catalog = fixture()
  catalog.register({
    id: 'fixture',
    version: '1',
    methods: { run: { ...writeMethod, reservationOnly: true } },
    open: async () => readService(),
  })
  const session = await catalog.attach(world('world:reservation'), [requirement])
  try {
    await expect(session.invoke('fixture', 'run', {}, actor)).rejects.toThrow('EXTERNAL_RESULT_UNKNOWN')
  } finally {
    await session.close()
  }
})
