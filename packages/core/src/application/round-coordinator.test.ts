import { hashWorldJson } from '@perspectra/sdk/contracts'
import { FrozenInteractionRulebook, WorldBootstrap, createCoreRulebookRegistry } from '@perspectra/core/kernel'
import { CharacterRuntimeAvailabilityService, RoundInbox, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { writerHeartbeat } from '../store/writer-lease.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../../../../tests/fixtures/frozen-interaction-world.ts'
import { RoundCoordinator, parsePlayerRoundResult, type RoundExecutionLane } from './round-coordinator.ts'

it('commits a player action in a world with no NPC bindings', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'hcw-responsive-no-bindings-'))
  const path = join(directory, 'world.sqlite')
  const world = frozenInteractionWorld('responsive/v1')
  const store = new WorldStore(path)
  const inbox = new RoundInbox(path)
  let now = Date.now()
  const leases = new WriterLeaseService(path, () => now)
  const availability = new CharacterRuntimeAvailabilityService(path)
  let coordinator: RoundCoordinator | undefined
  try {
    new WorldBootstrap(store, false, new FrozenInteractionRulebook([basicInteractionPackage])).activate(world)
    availability.initialize(
      world.manifest.address,
      world.manifest.characters.map(character => ({
        characterId: character.characterId,
        state: 'ready',
      })),
    )
    const runtimeLane: RoundExecutionLane = {
      address: world.manifest.address,
      manifestHash: world.manifestHash,
      enqueueRound<T>(work: () => Promise<T>): Promise<T> {
        return Promise.resolve().then(work)
      },
    }
    coordinator = new RoundCoordinator({
      store,
      inbox,
      leases,
      availability,
      runtimeLane,
      ownerId: 'coordinator:no-bindings',
      rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
    })
    const initialLease = coordinator.writerLease
    const acquire = vi.spyOn(leases, 'acquire')
    const heartbeat = vi.spyOn(leases, writerHeartbeat)
    now += 14_999
    coordinator.refreshWriterLease()
    expect(acquire).not.toHaveBeenCalled()
    expect(heartbeat).not.toHaveBeenCalled()
    expect(coordinator.writerLease).toEqual(initialLease)
    now++
    coordinator.refreshWriterLease()
    expect(acquire).not.toHaveBeenCalled()
    expect(heartbeat).toHaveBeenCalledTimes(1)
    expect(coordinator.writerLease.expiresAtMs).toBe(now + 30_000)
    now += 30_000
    coordinator.refreshWriterLease()
    expect(acquire).toHaveBeenCalledTimes(1)
    expect(heartbeat).toHaveBeenCalledTimes(1)
    expect(coordinator.writerLease.fencingToken).toBeGreaterThan(initialLease.fencingToken)
    heartbeat.mockRestore()
    acquire.mockRestore()
    coordinator.yieldWriter()
    const external = leases.acquire(world.manifest.address, 'temporary-external-writer')
    expect(leases.release(world.manifest.address, external.ownerId, external.fencingToken)).toBe(true)
    coordinator.resumeWriter()
    expect(coordinator.writerLease.fencingToken).toBeGreaterThan(initialLease.fencingToken)
    expect(coordinator.writerLease.fencingToken).toBeGreaterThan(external.fencingToken)
    await expect(
      coordinator.submit({
        idempotencyKey: 'responsive:no-bindings',
        principalId: 'principal:player',
        action: { actionType: 'speak', parameters: { text: 'no bindings' } },
        correlationId: 'responsive:no-bindings',
      }),
    ).resolves.toMatchObject({ status: 'accepted' })
    const playerTurnId = hashWorldJson('player-turn/v1', ['test', 2])
    const original = {
      idempotencyKey: 'responsive:no-bindings',
      principalId: 'principal:player',
      action: { actionType: 'speak', parameters: { text: 'no bindings' } },
      correlationId: 'replay',
      playerTurnId,
    }
    const count = () => store.readEvents(world.manifest.address).filter(e => e.eventType === 'action.resolved')
    const before = count()
    await expect(coordinator.submit(original)).resolves.toMatchObject({ status: 'accepted' })
    expect(count()).toEqual(before)
    const grouped = { ...original, idempotencyKey: 'grouped:step' }
    const accepted = await coordinator.submit(grouped)
    expect(count().at(-1)?.data).toMatchObject({ playerTurnId })
    await expect(coordinator.submit(grouped)).resolves.toEqual(accepted)
    expect(count()).toHaveLength(before.length + 1)
    const bad = { ...grouped, playerTurnId: 'sha256:broken' as const, idempotencyKey: 'invalid-turn' }
    expect(() => coordinator!.accept(bad)).toThrow(/playerTurnId/u)
    expect(inbox.readStatus(world.manifest.address, { idempotencyKey: bad.idempotencyKey })).toBeUndefined()
  } finally {
    coordinator?.close()
    availability.close()
    leases.close()
    inbox.close()
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('strictly parses durable completed Round results', () => {
  const valid = {
    status: 'accepted',
    reason: null,
    headSeq: 1,
    tick: 1,
    bundleHash: `sha256:${'a'.repeat(64)}`,
  } as const
  expect(parsePlayerRoundResult(valid)).toEqual(valid)
  const rejected = {
    ...valid,
    status: 'rejected',
    rejection: { code: 'LOCKED', message: '等待。', details: { why: 'locked' } },
  }
  expect(parsePlayerRoundResult(rejected)).toEqual(rejected)
  for (const invalid of [
    null,
    [],
    'result',
    { ...valid, extra: true },
    { ...valid, rejection: rejected.rejection },
    { ...rejected, rejection: { message: 'missing code' } },
    { ...rejected, rejection: { ...rejected.rejection, details: [] } },
    { ...valid, status: 'committed' },
    { ...valid, reason: 1 },
    { ...valid, headSeq: 1.5 },
    { ...valid, headSeq: -1 },
    { ...valid, tick: 1.5 },
    { ...valid, tick: -1 },
    { ...valid, bundleHash: null },
    { ...valid, bundleHash: 'sha256:short' },
  ])
    expect(() => parsePlayerRoundResult(invalid as never)).toThrow(TypeError)
})
