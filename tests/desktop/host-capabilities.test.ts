import { Context } from '@deepseek-ai/cordis'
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
