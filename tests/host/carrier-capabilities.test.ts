import { randomBytes } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import type { CapabilityListing } from '@perspectra/sdk'
import { brandId, type WorldAddress } from '@perspectra/sdk/contracts'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import { MissingCapabilityError, type CapabilityHostWorld } from '../../apps/host/src/host-capabilities.ts'
import { CarrierDevices, type CarrierDeviceScope } from '../../apps/host/src/runtime/carrier-capabilities.ts'
import { startCarrierGateway, takeCarrierSettings } from '../../apps/host/src/runtime/carrier-gateway.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import type { HostRuntime } from '../../apps/host/src/runtime/http-server.ts'
import { carrierClient } from '../support/carrier-client.ts'

const token = randomBytes(32).toString('hex')
const actor = 'character:bound'
const address: WorldAddress = {
  tenantId: brandId('tenant:fixture', 'TenantId'),
  worldId: brandId('world:fixture', 'WorldId'),
  branchId: brandId('branch:fixture', 'BranchId'),
}
const original: CarrierDeviceScope = { ...address, worldVersion: 'original-save' }
const empty = { type: 'object', properties: {}, additionalProperties: false }
const definition: CapabilityListing = {
  id: 'fixture-device',
  version: '1.0.0',
  methods: { queue: { effect: 'external', timeoutMs: 4000, arguments: empty, result: empty } },
}
const pair = definition.id + '@' + definition.version
const settlement = { admission: 'accepted', processing: 'recorded', settlement: 'settled' } as const
const authorObservation = {
  type: 'fixture.notice@1',
  location: 'location:here',
  witnesses: ['global'] as const,
  wakeCharacters: [actor],
  idleWake: true,
}
const requirements = [
  {
    id: definition.id,
    version: definition.version,
    required: true,
    config: {},
    characters: [actor],
    asyncReceipts: [{ method: 'queue', wakeCharacter: false }],
    observations: [authorObservation],
  },
]
const noViews = () =>
  new FrontendActions({
    state: () => {
      throw new Error('device has no view grant')
    },
  } as unknown as HostRuntime)
const headers = (deviceScope: unknown) => ({ capabilityId: definition.id, version: definition.version, deviceScope })

it('registrations are operator-provided data and are not native plugin identities', async () => {
  const settings = (value: object) =>
    takeCarrierSettings({ PERSPECTRA_CARRIER_TOKEN: token, PERSPECTRA_CARRIER_SCOPE: JSON.stringify(value) })
  expect(() => settings({ permissions: ['capabilities'] })).toThrow('Invalid Carrier')
  expect(() => settings({ permissions: ['view'], capabilities: [definition] })).toThrow('Invalid Carrier')
  expect(() =>
    settings({ permissions: ['capabilities', 'capability-context-v9'], capabilities: [definition] }),
  ).toThrow('Invalid Carrier')
  expect(() =>
    settings({ permissions: ['capabilities'], capabilities: [definition, { ...definition, version: '2.0.0' }] }),
  ).toThrow('Invalid Carrier')
  const parsed = settings({ permissions: ['capabilities'], capabilities: [definition] })!
  const devices = new CarrierDevices(parsed.capabilities!)
  const plugins = await loadHostPlugins([], {}, {}, { builtinCapabilityProviders: devices.providers() })
  try {
    expect(plugins.installed).toEqual([])
    expect(plugins.capabilities.list()).toMatchObject([definition])
    await expect(
      plugins.capabilities.attach(
        { address, worldVersion: original.worldVersion, requestCharacter: async () => ({}) },
        [{ ...requirements[0]!, version: '2.0.0' }],
      ),
    ).rejects.toThrow(MissingCapabilityError)
  } finally {
    await plugins.close()
  }
})

it('routes same-socket results, invalidates the old connection at takeover, and scopes device replays to the mounted save', async () => {
  const devices = new CarrierDevices([definition])
  const plugins = await loadHostPlugins([], {}, {}, { builtinCapabilityProviders: devices.providers() })
  let mounted = original
  const receipt = vi.fn(async () => settlement)
  const observation = vi.fn(async () => ({ admission: 'accepted', processing: 'recorded' }) as const)
  const queuedCheck = vi.fn(() => false)
  const world: CapabilityHostWorld = {
    address,
    worldVersion: original.worldVersion,
    requestCharacter: async () => {
      throw new Error('not an ingress frame')
    },
    submitExternalActionReceipt: receipt,
    submitExternalObservation: observation,
    isCommittedExternalAction: queuedCheck,
  }
  const initial = await plugins.capabilities.attach(world, requirements)
  const gateway = await startCarrierGateway(
    { token, permissions: ['capabilities'], capabilities: [definition] },
    () => ({ ...mounted, playerId: 'character:player' }),
    noViews(),
    devices,
  )
  try {
    // Registered but offline is a definite rejection, including the original strict V2 action id.
    await expect(initial.invoke(definition.id, 'queue', {}, actor, undefined, 'never-sent')).resolves.toEqual({
      completion: 'rejected',
      data: null,
    })
    await carrierClient(gateway, token, {
      hello: { capabilities: [definition.id + '@other'] },
      expectHelloDenied: true,
    })
    const first = (await carrierClient(gateway, token, { hello: { capabilities: [pair] } }))!
    const offered = (await first.wait('session.ready')).capabilities as { deviceScope: string; online: boolean }[]
    expect(offered[0]).toMatchObject({ id: definition.id, version: definition.version, online: true })
    const sameScope = offered[0]!.deviceScope
    expect(typeof sameScope).toBe('string')

    const attempt = initial.invoke(definition.id, 'queue', {}, actor, undefined, 'official-id')
    const invoke = await first.wait('capability.invoke')
    expect(invoke).toMatchObject({ actionId: 'official-id', actorId: actor, ...headers(sameScope) })
    first.send({
      type: 'capability.queued_check',
      id: 'precommit',
      ...headers(sameScope),
      actionId: 'official-id',
      method: 'queue',
      activityId: 'activity:bound',
    })
    expect(await first.wait('capability.queued_result')).toMatchObject({ queued: false })
    queuedCheck.mockReturnValue(true)
    first.send({ type: 'capability.result', id: invoke.id, ...headers(sameScope), completion: 'queued', data: {} })
    await expect(attempt).resolves.toEqual({ completion: 'queued', data: {} })
    first.send({
      type: 'capability.queued_check',
      id: 'committed',
      ...headers(sameScope),
      actionId: 'official-id',
      method: 'queue',
      activityId: 'activity:bound',
    })
    expect(await first.wait('capability.queued_result', row => row.id === 'committed')).toMatchObject({ queued: true })
    expect(queuedCheck).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: definition.id, version: definition.version }),
      'official-id',
      'activity:bound',
    )

    const sent = initial.invoke(definition.id, 'queue', {}, actor, undefined, 'lost-in-flight').catch(error => error)
    const oldInvoke = await first.wait('capability.invoke', row => row.actionId === 'lost-in-flight')
    const second = (await carrierClient(gateway, token, { hello: { capabilities: [pair] } }))!
    expect((await second.wait('session.ready')).capabilities).toEqual(offered)
    await first.close
    expect(await sent).toBeInstanceOf(Error)
    second.send({ type: 'capability.result', id: oldInvoke.id, ...headers(sameScope), completion: 'queued', data: {} })
    const terminal = { actionId: 'official-id', outcome: 'applied', text: 'device report' }
    second.send({ type: 'capability.receipt', id: 'receipt', ...headers(sameScope), receipt: terminal })
    expect(await second.wait('capability.receipt_ack')).toMatchObject(settlement)
    expect(receipt).toHaveBeenCalledOnce()
    expect(receipt).toHaveBeenCalledWith(
      expect.objectContaining({ id: definition.id, version: definition.version }),
      terminal,
      expect.any(AbortSignal),
    )
    second.send({
      type: 'world.observe',
      id: 'notice',
      ...headers(sameScope),
      observation: {
        id: 'author-notice',
        type: authorObservation.type,
        text: 'authorized',
        stimulateCharacterIds: [actor],
      },
    })
    expect(await second.wait('world.observe_ack')).toMatchObject({ admission: 'accepted' })
    expect(observation).toHaveBeenCalledWith(
      expect.objectContaining({ id: definition.id }),
      authorObservation,
      expect.any(Object),
      expect.any(AbortSignal),
    )
    // Wrong observation types and raw field access never call the bound authority.
    second.send({
      type: 'world.observe',
      id: 'unlisted',
      ...headers(sameScope),
      observation: { id: 'unlisted', type: 'fixture.unlisted@1', text: 'not granted' },
    })
    expect(await second.wait('world.observe_ack', row => row.id === 'unlisted')).toMatchObject({
      admission: 'unavailable',
    })
    expect(observation).toHaveBeenCalledOnce()
    expect(second.frames.some(row => row.type === 'view.snapshot' || row.type === 'view.patch')).toBe(false)

    mounted = { ...original, worldVersion: 'separate-save-from-same-pack' }
    await plugins.capabilities.attach({ ...world, worldVersion: mounted.worldVersion }, requirements)
    await second.close
    await carrierClient(gateway, token, { expectDenied: true })
    const reauthorized = await startCarrierGateway(
      { token, permissions: ['capabilities'], capabilities: [definition] },
      () => ({ ...mounted, playerId: 'character:player' }),
      noViews(),
      devices,
    )
    try {
      const third = (await carrierClient(reauthorized, token, { hello: { capabilities: [pair] } }))!
      expect(JSON.stringify((await third.wait('session.ready')).capabilities)).not.toContain(sameScope)
      third.send({ type: 'capability.receipt', id: 'other-save', ...headers(sameScope), receipt: terminal })
      expect(await third.wait('protocol.error', row => row.id === 'other-save')).toMatchObject({
        code: 'device-not-bound',
      })
      expect(receipt).toHaveBeenCalledOnce()
      expect(third.frames.some(row => row.type === 'capability.invoke')).toBe(false)
    } finally {
      await reauthorized.close()
    }
  } finally {
    await gateway.close()
    await plugins.close()
  }
}, 12000)

it('rejects delayed menus before updating the high-water mark across activity changes and rebinds', async () => {
  const devices = new CarrierDevices([definition])
  const plugins = await loadHostPlugins([], {}, {}, { builtinCapabilityProviders: devices.providers() })
  const menu = { key: 'combat', scope: 'character' as const, characters: [actor], maxAgeMs: 60_000, schema: empty }
  let current: { id: string; epoch: number } | undefined = { id: 'activity:a', epoch: 1 }
  const session = await plugins.capabilities.attach(
    {
      address,
      worldVersion: original.worldVersion,
      contextActivity: () => current && { ...current, participants: [actor] },
      requestCharacter: async () => ({}),
    },
    [{ ...requirements[0]!, contexts: [menu] }],
  )
  const gateway = await startCarrierGateway(
    { token, permissions: ['capability-context'], capabilities: [definition] },
    () => ({ ...original, playerId: 'character:player' }),
    noViews(),
    devices,
  )
  const connect = async () => {
    const client = (await carrierClient(gateway, token, { hello: { capabilities: [pair] } }))!
    const ready = await client.wait('session.ready')
    const device = (ready.capabilities as { deviceScope: string; contextGeneration?: string }[])[0]!
    let serial = 0
    const changes = new Set<unknown>()
    return {
      client,
      initial: device.contextGeneration,
      async publish(contextGeneration: unknown, revision: number, expectedActivityId?: string) {
        const id = 'menu-' + ++serial
        client.send({
          type: 'capability.context',
          id,
          ...headers(device.deviceScope),
          contextGeneration,
          expectedActivityId,
          key: 'combat',
          characterId: actor,
          revision,
          value: {},
        })
        return (await client.wait('capability.context_ack', row => row.id === id)).admission
      },
      async changed(previous: unknown) {
        const notice = await client.wait('capability.context_scope', row => !changes.has(row.id))
        expect(notice.contextGeneration).not.toBe(previous)
        expect(notice).toMatchObject(headers(device.deviceScope))
        expect(notice).not.toHaveProperty('activityId')
        expect(notice).not.toHaveProperty('participants')
        changes.add(notice.id)
        return notice.contextGeneration
      },
    }
  }
  try {
    const first = await connect()
    const a = first.initial
    expect(await first.publish(a, 1)).toBe('accepted')
    current = { id: 'activity:b', epoch: 2 }
    expect(await first.publish(a, 900)).toBe('stale')
    expect(session.readContext(definition.id, 'combat', actor, current.id)).toBeUndefined()
    const b = await first.changed(a)
    expect(b).toEqual(expect.any(String))
    expect(await first.publish(undefined, 900)).toBe('unavailable')
    expect(await first.publish(b, 900, 'activity:a')).toBe('stale')
    expect(await first.publish(b, 1, current.id)).toBe('accepted')
    expect(await first.publish(a, 901)).toBe('stale')
    expect(session.readContext(definition.id, 'combat', actor, current.id)?.proof.revision).toBe(1)
    expect(await first.publish(b, 2)).toBe('accepted')
    current = { id: 'activity:a', epoch: 3 }
    const resumed = await first.changed(b)
    expect(resumed).not.toBe(a)
    expect(await first.publish(a, 999)).toBe('stale')
    expect(await first.publish(resumed, 1)).toBe('accepted')
    current = { ...current, epoch: 5 }
    const remounted = await first.changed(resumed)
    expect(await first.publish(resumed, 999)).toBe('stale')
    expect(await first.publish(remounted, 1)).toBe('accepted')
    current = undefined
    expect(await first.changed(remounted)).toBeNull()
    expect(await first.publish(remounted, 2)).toBe('unavailable')
    current = { id: 'activity:a', epoch: 7 }
    const restored = await first.changed(null)
    const next = await connect()
    await first.client.close
    expect(next.initial).not.toBe(restored)
    expect(await next.publish(restored, 999)).toBe('stale')
    expect(await next.publish(next.initial, 1)).toBe('accepted')
    expect(next.client.frames.some(row => row.type === 'view.snapshot')).toBe(false)
  } finally {
    await gateway.close()
    await plugins.close()
  }
})

it.each(['capabilities', 'capability-context'] as const)(
  'enforces separate %s permission without smuggling observations or device execution',
  async permission => {
    const devices = new CarrierDevices([definition])
    const plugins = await loadHostPlugins([], {}, {}, { builtinCapabilityProviders: devices.providers() })
    const author = [
      {
        ...requirements[0]!,
        contexts: [{ key: 'combat', scope: 'character' as const, characters: [actor], maxAgeMs: 1000, schema: empty }],
      },
    ]
    const session = await plugins.capabilities.attach(
      {
        address,
        worldVersion: original.worldVersion,
        contextActivity: () => ({ id: 'activity:only', epoch: 1, participants: [actor] }),
        requestCharacter: async () => ({}),
      },
      author,
    )
    const gateway = await startCarrierGateway(
      { token, permissions: [permission], capabilities: [definition] },
      () => ({ ...original, playerId: 'character:player' }),
      noViews(),
      devices,
    )
    try {
      const client = (await carrierClient(gateway, token, { hello: { capabilities: [pair] } }))!
      const ready = await client.wait('session.ready')
      const device = (ready.capabilities as { deviceScope: string; contextGeneration?: string }[])[0]!
      const bound = headers(device.deviceScope)
      const permitted = permission === 'capability-context'
      if (!permitted) expect(device).not.toHaveProperty('contextGeneration')
      client.send({
        type: 'capability.context',
        id: 'menu',
        ...bound,
        contextGeneration: device.contextGeneration,
        key: 'combat',
        characterId: actor,
        revision: 1,
        value: {},
      })
      expect(await client.wait('capability.context_ack')).toMatchObject({
        admission: permitted ? 'accepted' : 'unavailable',
      })
      const snapshot = session.readContext(definition.id, 'combat', actor, 'activity:only')
      expect(!!snapshot).toBe(permitted)
      if (permitted) {
        client.send({
          type: 'world.observe',
          id: 'outside-grant',
          ...bound,
          observation: { id: 'none', type: 'fixture.notice@1', text: 'not granted' },
        })
        expect(await client.wait('protocol.error', row => row.id === 'outside-grant')).toMatchObject({
          code: 'permission',
        })
        await expect(session.invoke(definition.id, 'queue', {}, actor, undefined, 'never-sent')).resolves.toMatchObject(
          { completion: 'rejected' },
        )
      }
      expect(client.frames.some(frame => frame.type === 'view.snapshot')).toBe(false)
    } finally {
      await gateway.close()
      await plugins.close()
    }
  },
)
