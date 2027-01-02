import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { executeWorldRound } from '@perspectra/core'
import { FrozenInteractionRulebook, WorldBootstrap } from '@perspectra/core/kernel'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { playerRoundNumber, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { originCommitted, receiptTarget } from '../../apps/host/src/runtime/external-action-receipts.ts'
import { pacingHistory } from '../../apps/host/src/gameplay/pacing-state.ts'
import { excerptRoundStarts } from '../../apps/host/src/story-excerpt.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../fixtures/frozen-interaction-world.ts'

it('reconciles legacy queue and completion stamps and requires the original accepted action in the same commit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm1-records-'))
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  try {
    const compiled = frozenInteractionWorld()
    new WorldBootstrap(store, false, new FrozenInteractionRulebook([basicInteractionPackage])).activate(compiled)
    const { address } = compiled.manifest
    const actorId = 'character:npc'
    const operation = 'send'
    const stamp = {
      actionId: 'dispatch',
      branchId: address.branchId,
      capability: 'phone',
      method: 'send',
      version: '1',
      activityId: 'call',
    }
    const record = { ...stamp, actorId, operation, kind: 'queued', allowWake: true }
    const action = { actorId, actionId: stamp.actionId, accepted: true, actionType: 'interact' }
    const resolved = (data: WorldJsonObject): WorldEventDraft => ({
      eventType: 'action.resolved',
      eventVersion: 1,
      data,
    })
    const queued = (data: WorldJsonObject): WorldEventDraft => ({
      eventType: 'external-action.recorded',
      eventVersion: 1,
      data,
    })
    const legacy = (extra: WorldJsonObject): WorldEventDraft => ({
      eventType: 'status.updated',
      eventVersion: 1,
      data: { source: { kind: 'operation', actorId, operation }, changes: [], reveals: [], ...extra },
    })
    const run = (owner: string) => ({ store, leases, address, owner })
    const intent = {
      ...stamp,
      actorId,
      operation,
      baseSeq: store.head(address).headSeq,
      asyncReceipt: true,
      deadlineMs: Date.now() + 60000,
      argumentsHash: 'args',
    }
    await executeWorldRound(run('reserve'), () => {
      expect(store.reserveExternalAction(address, intent)).toBe(true)
      return { events: [resolved(action)], authority: {} }
    })
    await executeWorldRound(run('missing-acceptance'), () => ({
      events: [
        queued(record),
        resolved({ ...action, accepted: false }),
        resolved({ ...action, actionType: 'move' }),
        resolved({ ...action, actorId: 'other' }),
      ],
      authority: {},
    }))
    await executeWorldRound(run('wrong-fields'), () => ({
      events: [
        resolved(action),
        legacy({ externalQueue: { ...stamp, kind: 'host.queued-external-action/v1', allowWake: true } }),
        ...Object.keys(stamp)
          .concat('operation', 'actorId')
          .map(key => queued({ ...record, [key]: 'wrong' })),
      ],
      authority: {},
    }))
    expect(store.externalAction(address, stamp.actionId)?.dispatch).toBe('intent')
    const original = 'legacy-queue'
    await executeWorldRound(run(original), () => ({
      events: [
        legacy({ externalQueue: { ...stamp, kind: 'host.queued-external-action/v1', allowWake: true } }),
        resolved(action),
      ],
      authority: {},
    }))
    const entry = store.externalAction(address, stamp.actionId)!
    expect(entry.dispatch).toBe('queued')
    const source = {
      id: stamp.capability,
      version: stamp.version,
      characters: [actorId],
      methods: new Map([[stamp.method, { method: stamp.method, wakeCharacter: true }]]),
    }
    const snapshot = {
      ...compiled,
      head: store.head(address),
      prior: undefined,
      events: store.readEvents(address).filter(e => e.transactionId === original),
    }
    expect(originCommitted(snapshot, entry)).toBe(true)
    expect(receiptTarget(snapshot, address, source, stamp.actionId)).toEqual({
      actorId,
      method: stamp.method,
      activityId: stamp.activityId,
      allowWake: true,
    })
    const inlineId = 'inline'
    await executeWorldRound(run('legacy-completion'), ({ head }) => {
      expect(
        store.reserveExternalAction(address, {
          ...intent,
          actionId: inlineId,
          baseSeq: head.headSeq,
          asyncReceipt: false,
        }),
      ).toBe(true)
      store.acceptExternalTerminal(address, inlineId, { outcome: 'applied' }, 'inline-result', 'invoke', 'pending')
      return {
        events: [
          resolved({ ...action, actionId: inlineId }),
          legacy({ externalCompletion: { ...stamp, actionId: inlineId, kind: 'host.completed-external-action/v1' } }),
        ],
        authority: {},
      }
    })
    expect(store.externalAction(address, inlineId)?.settlement).toBe('settled')
  } finally {
    leases.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it.each(['legacy', 'current'])('replays %s compound and pause markers before a real status hook', format => {
  const marker = (round: number, pause = false) => {
    const data = { round, ...(pause && { pause: true }) }
    return format === 'legacy'
      ? { eventType: 'status.updated', data: { source: { kind: 'round', ...data }, changes: [], reveals: [] } }
      : { eventType: 'player-turn.recorded', data }
  }
  const player = { eventType: 'action.resolved', data: { sourceRole: 'player' } }
  const events = [
    player,
    player,
    marker(1),
    marker(2, true),
    player,
    {
      eventType: 'status.updated',
      data: { source: { kind: 'round', round: 3 }, changes: [{ key: 'time', holderId: null, value: 3 }], reveals: [] },
    },
  ].map((event, i) => ({ ...event, seq: i + 1, transactionId: String(i) }))
  expect(playerRoundNumber(events, 6, false)).toEqual({ round: 3, turnCommits: 0 })
  expect(excerptRoundStarts(events)).toEqual([1, 4, 5])
  const scope = { managedActivities: [], progress: { statuses: ['time'], activities: [] } }
  expect(pacingHistory(events, 6, scope)).toMatchObject({ round: 3, lastProgressRound: 3 })
  expect(playerRoundNumber(events.slice(0, 4), 4, false).round).toBe(2)
  expect(pacingHistory(events.slice(0, 4), 4, scope).round).toBe(2)
})

it.each([{ round: -1 }, { round: 1.5 }, { round: Number.MAX_SAFE_INTEGER + 1 }, { round: 1, pause: false }])(
  'rejects a corrupt turn marker %j',
  data => {
    const events = [{ eventType: 'player-turn.recorded', seq: 1, transactionId: 'tx', data }]
    expect(() => playerRoundNumber(events, 1, false)).toThrow(TypeError)
    expect(() =>
      pacingHistory(events, 1, { managedActivities: [], progress: { statuses: [], activities: [] } }),
    ).toThrow(TypeError)
  },
)
