import { CommunicationPolicy } from '@perspectra/providers/communication'
import { guardedCommunication } from '../../apps/host/src/runtime/gameplay-services.ts'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { createWorldInstanceScope } from '@perspectra/core/runtime'
import { composeDecisions, CORE_MEMORY_ID } from '../../apps/host/src/official-bundle.ts'
import { guardedDecision, guardedMemory } from '../../apps/host/src/runtime/character-decision.ts'
import type { DecisionInstance, MemoryRequest } from '@perspectra/sdk'
import {
  callPluginAsync,
  callPluginSync,
  createPluginCallContext,
  hostCallback,
} from '../../apps/host/src/runtime/plugin-runtime.ts'
const scopes: Awaited<ReturnType<typeof createWorldInstanceScope>>[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const scope of scopes.splice(0)) await scope.close()
})
async function context() {
  const scope = await createWorldInstanceScope(new Context())
  scopes.push(scope)
  return createPluginCallContext(scope)
}
it('isolates memory and decision replacements that use official IDs and mutate both sides of the call', async () => {
  const ctx = await context()
  const [official] = composeDecisions([])
  const retained = { nested: { text: 'returned' } }
  const mutate = async <T extends MemoryRequest>(request: T) => {
    Object.assign(request.context.character!, { name: 'mutated input' })
    return { ...request, context: { ...request.context, evidence: retained } }
  }
  const instance: DecisionInstance = { context: mutate }
  const replacement = { ...official!, open: async () => instance }
  const decision = guardedDecision(instance, replacement, ctx, vi.fn())
  const memory = guardedMemory({ project: mutate }, CORE_MEMORY_ID, ctx, vi.fn())
  for (const project of [decision.context!, memory.project]) {
    retained.nested.text = 'returned'
    const request = { context: { character: { characterId: 'character:a', name: 'original' } } }
    const projected: MemoryRequest = await project(request, ctx.scope.signal)
    retained.nested.text = 'mutated after return'
    expect(request.context.character.name).toBe('original')
    expect(projected.context.evidence).toEqual({ nested: { text: 'returned' } })
  }
})

it('keeps an observed plugin fault when the plugin aborts and fails in the same call', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const ctx = await context(),
    controller = new AbortController()
  const pending = callPluginAsync(ctx, 'test', 'run', controller.signal, async () => {
    controller.abort()
    throw new TypeError('PRIVATE_NATIVE_CONTEXT')
  })
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(ctx.diagnostics).toHaveLength(1)
  expect(ctx.diagnostics[0]).toMatchObject({ pluginId: 'test', operation: 'run' })
  expect(JSON.stringify(ctx.diagnostics)).not.toContain('PRIVATE_NATIVE_CONTEXT')
  expect(log.mock.calls.flat().join(' ')).not.toContain('PRIVATE_NATIVE_CONTEXT')
})
it('records a late plugin rejection after ending the cancelled wait', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const ctx = await context(),
    controller = new AbortController()
  let reject!: (error: unknown) => void, entered!: () => void
  const ready = new Promise<void>(resolve => {
    entered = resolve
  })
  const pending = callPluginAsync(ctx, 'late', 'run', controller.signal, () => {
    entered()
    return new Promise((_resolve, fail) => {
      reject = fail
    })
  })
  await ready
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  reject(new Error('PRIVATE_LATE_CONTEXT'))
  await vi.waitFor(() => expect(ctx.diagnostics).toHaveLength(1))
})
it('does not diagnose ordinary cancellation or classify a host failure as a plugin fault', async () => {
  const ctx = await context(),
    controller = new AbortController()
  const pending = callPluginAsync(ctx, 'cancel', 'run', controller.signal, async signal => {
    controller.abort()
    throw signal.reason
  })
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(ctx.diagnostics).toEqual([])
  const core = new Error('core storage')
  expect(() =>
    callPluginSync(ctx, 'test', 'run', () =>
      hostCallback(ctx.callbacks, () => {
        throw core
      }),
    ),
  ).toThrow(core)
  expect(ctx.diagnostics).toEqual([])
})

it('attributes malformed message options to the provider before core admission', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const ctx = await context()
  const instance = new CommunicationPolicy({ config: { medium: 'SMS', contacts: { p: ['n'] } } })
  instance.options = () => [{ targetRef: { kind: 'character', id: 'n' } }] as never
  const report = vi.fn()
  const guarded = guardedCommunication(instance, true, 'broken-message', ctx, report)
  expect(() => guarded.options({ actorId: 'p', recipientIds: ['n'], publicationCharacters: 100 })).toThrow(
    'broken-message',
  )
  expect(ctx.diagnostics).toMatchObject([{ pluginId: 'broken-message', operation: 'options', invalidResult: true }])
  expect(report).toHaveBeenCalledOnce()
})

it('bounds the retained plugin diagnostics without losing live error propagation or logging nested faults twice', async () => {
  const ctx = await context()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  let last: unknown
  for (let n = 0; n < 2000; ++n) {
    try {
      callPluginSync(ctx, 'outer', 'forward', () =>
        callPluginSync(ctx, 'inner', 'work-' + n, () => {
          throw new Error('private context')
        }),
      )
    } catch (error) {
      last = error
    }
  }
  expect(log).toHaveBeenCalledTimes(2000)
  expect(ctx.diagnostics.at(-1)).toBe(last)
  expect(last).toMatchObject({ pluginId: 'inner', operation: 'work-1999' })
  expect(ctx.diagnostics.length).toBeLessThanOrEqual(128)
  expect(JSON.stringify(ctx.diagnostics)).not.toContain('private context')
})

it.each(['same detail', 0, null, new Error('same instance')])(
  'confines callback provenance to the throwing plugin chain (%s)',
  async value => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ctx = await context()
    const fail = () => {
      throw value
    }
    const pass = () => hostCallback(ctx.callbacks, fail)
    let caught: unknown
    try {
      callPluginSync(ctx, 'outer', 'forward', () => callPluginSync(ctx, 'inner', 'callback', pass))
    } catch (error) {
      caught = error
    }
    expect(caught).toBe(value)
    expect(ctx.diagnostics).toHaveLength(0)
    await expect(callPluginAsync(ctx, 'new', 'unrelated', undefined, fail)).rejects.toMatchObject({
      pluginId: 'new',
      operation: 'unrelated',
    })
    expect(ctx.diagnostics).toHaveLength(1)
  },
)

it('does not attribute an unrelated concurrent primitive throw to a suspended host callback', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const ctx = await context()
  const ready = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const first = callPluginAsync(ctx, 'first', 'reply', undefined, async () => {
    try {
      hostCallback(ctx.callbacks, () => {
        throw 'busy'
      })
    } catch (error) {
      ready.resolve()
      await finish.promise
      throw error
    }
  })
  await ready.promise
  try {
    await expect(
      callPluginAsync(ctx, 'second', 'reply', undefined, () => {
        throw 'busy'
      }),
    ).rejects.toMatchObject({ pluginId: 'second' })
  } finally {
    finish.resolve()
    await expect(first).rejects.toBe('busy')
  }
  expect(ctx.diagnostics).toMatchObject([{ pluginId: 'second' }])
})
