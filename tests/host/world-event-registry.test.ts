import { once } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import { installWorldEventRegistry } from '../../apps/host/src/world-event-registry.ts'

async function subscribe() {
  const root = new Context()
  const bind = installWorldEventRegistry(root)
  let unsubscribe!: () => void
  const owner = root.plugin(ctx => {
    unsubscribe = ctx.worldEvents.subscribe({ type: 'power.outage@1', mode: 'live', open: () => () => {} })
  })
  await owner
  const consumer = bind(new Map([[owner.uid!, { id: 'stage-cue', allowed: true }]]))[0]!
  return { root, owner, consumer, unsubscribe }
}

it('cancels a world event subscription without unloading its plugin', async () => {
  const { root, owner, consumer, unsubscribe } = await subscribe()
  try {
    expect(consumer.active()).toBe(true)
    unsubscribe()
    expect(consumer.signal.aborted).toBe(true)
    expect(consumer.active()).toBe(false)
    expect(owner.signal.aborted).toBe(false)
  } finally {
    await root.fiber.dispose()
  }
})

it('cancels world event subscriptions before Cordis waits for the owning plugin tasks', async () => {
  const { root, owner, consumer, unsubscribe } = await subscribe()
  const unloading = once(owner.signal, 'abort')
  const task = owner.task(() => once(consumer.signal, 'abort'))
  const disposal = owner.dispose()
  try {
    await unloading
    expect(consumer.signal.aborted).toBe(true)
    expect(consumer.active()).toBe(false)
  } finally {
    // Release the task even if cancellation regresses, so the failed assertion cannot hang teardown.
    unsubscribe()
    await task
    await disposal
    await root.fiber.dispose()
  }
})

it('binds a replacement subscription while a cancelled child is still draining its tasks', async () => {
  const root = new Context()
  const bind = installWorldEventRegistry(root)
  const owner = root.plugin(() => {})
  await owner
  const child = owner.ctx.plugin(ctx => {
    ctx.worldEvents.subscribe({ type: 'power.outage@1', mode: 'live', open: () => () => {} })
  })
  await child
  const gate = Promise.withResolvers<void>()
  const task = child.task(() => gate.promise)
  const unloading = once(child.signal, 'abort')
  const disposal = child.dispose()
  try {
    await unloading
    const remove = owner.ctx.worldEvents.subscribe({ type: 'power.outage@1', mode: 'live', open: () => () => {} })
    const consumers = bind(new Map([[owner.uid!, { id: 'stage-cue', allowed: true }]]))
    expect(consumers).toHaveLength(1)
    expect(consumers[0]!.active()).toBe(true)
    remove()
    expect(consumers[0]!.active()).toBe(false)
  } finally {
    gate.resolve()
    await task
    await disposal
    await root.fiber.dispose()
  }
})
