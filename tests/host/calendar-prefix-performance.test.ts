import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { executeWorldRound } from '@perspectra/core'
import { FrozenInteractionRulebook, WorldBootstrap } from '@perspectra/core/kernel'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import type { EventBook } from '@perspectra/sdk'
import { brandId, type WorldEventDraft } from '@perspectra/sdk/contracts'
import { StatusRuntime } from '../../apps/host/src/runtime/status-runtime.ts'
import { WorldEventRuntime } from '../../apps/host/src/runtime/world-events.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../fixtures/frozen-interaction-world.ts'

it('scans one committed prefix for 32 pack clocks and retains complete crossing transactions and fork windows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'calendar-prefix-'))
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  onTestFinished(() => {
    leases.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const compiled = frozenInteractionWorld()
  new WorldBootstrap(store, false, new FrozenInteractionRulebook([basicInteractionPackage])).activate(compiled)
  const address = compiled.manifest.address
  store.takeControl(address)
  const status = new StatusRuntime(
    {
      definition: {
        statuses: [
          ['day', 'number'],
          ['slot', 'string'],
          ['tide', 'string'],
          ['open', 'boolean'],
        ].map(([key, type]) => ({ key, label: key, owner: 'public', type })),
        operations: [],
      },
      initialize: ids => ({
        public: { day: 1, slot: 'night', tide: 'low', open: true },
        characters: Object.fromEntries(ids.map(id => [id, {}])),
      }),
      hasRoundHook: false,
      moduleDefinitions: [],
      policy: () => ({ operations: [] }),
      resolve: () => undefined,
      endRound: () => undefined,
      prepareModule: () => undefined,
    },
    compiled.manifest.characters.map(c => c.characterId),
    [],
  )
  const book: EventBook = {
    rules: Array.from({ length: 32 }, (_, i) => ({
      id: 'alarm-' + i,
      type: 'clock.ring@1',
      location: 'location:room',
      witnesses: ['scene' as const],
      observation: 'Time.',
      set: { key: 'open', value: false },
      crossesPackTime:
        i === 31
          ? { dayKey: 'day', slotKey: 'tide', slots: ['low', 'high'], at: { day: 2, slot: 'high' } }
          : { dayKey: 'day', slotKey: 'slot', slots: ['morning', 'night'], at: { day: i + 2, slot: 'night' } },
    })),
    grants: [],
  }
  const publish = (owner: string, events: WorldEventDraft[]) =>
    executeWorldRound({ store, address, leases, owner }, () => ({ events, authority: { source: 'test' } }))
  const set = (key: string, value: string | number): WorldEventDraft => ({
    eventType: 'status.updated',
    eventVersion: 1,
    data: { changes: [{ holderId: null, key, value }], reveals: [], source: { kind: 'cycle', cycleId: 'advance' } },
  })
  await publish('clock:init', [
    status.initialEvent(),
    ...Array.from({ length: 512 }, (_, i) => ({
      eventType: 'observation.upsert',
      eventVersion: 1,
      data: { id: 'clock:' + i, value: { observerId: 'character:npc', content: { text: 'unrelated' } } },
    })),
  ])
  // The day changes before the slot in the same transaction. No midnight crossing.
  await publish('clock:rollover', [set('day', 2), set('slot', 'morning')])
  const cutoff = store.head(address).headSeq
  const child = { ...address, branchId: brandId('branch:clock', 'BranchId') }
  store.forkBranch(address, child, cutoff)
  await publish('clock:evening', [set('slot', 'night'), set('tide', 'high')])
  for (const selected of [address, child]) {
    const mounted = new WorldEventRuntime(new WorldStore(path), selected, 'pack:test', book, [], status, new Set())
    try {
      mounted.select()
      await executeWorldRound(
        { store, address: selected, leases, owner: 'clock:scan:' + selected.branchId },
        snapshot => {
          let reads = 0
          const events = snapshot.events.map(event => ({
            ...event,
            get transactionId() {
              reads++
              return event.transactionId
            },
          }))
          const effects = mounted.settle({ ...snapshot, events }, 'calendar', cutoff)
          const due = selected === address
          const occurrences = effects?.authority.occurrences ?? []
          expect(occurrences).toMatchObject(
            due
              ? [
                  { ruleId: 'alarm-0', clockTransaction: 'clock:evening' },
                  { ruleId: 'alarm-31', clockTransaction: 'clock:evening' },
                ]
              : [],
          )
          // One boundary comparison per row, plus the starts of the transactions.
          expect.soft(reads).toBeLessThanOrEqual(events.length * 3)
          expect(mounted.settleCurrentClock(snapshot, 'calendar:soft', snapshot.head.headSeq)).toBeUndefined()
          expect(mounted.inspect(snapshot.head.headSeq)[0]?.lastCheck?.result).toBe(due ? 'clock-window' : 'clock')
          return undefined
        },
      )
    } finally {
      mounted.close()
    }
  }
})
