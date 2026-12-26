import { join } from 'node:path'
import { executeWorldRound } from '@perspectra/core'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import type { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'

/** Ordinary authorized observations, visible only to the named witness. No provider or transport is replaced. */
export async function seedWakeHistory(host: WorldHostRuntime, observerId: string) {
  const file = join(host.dataDirectory, 'world.sqlite')
  const store = new WorldStore(file)
  const leases = new WriterLeaseService(file)
  try {
    await executeWorldRound({ store, leases, address: host.address, owner: 'fixture:long-history' }, () => ({
      events: Array.from({ length: 8 }, (_, i) => ({
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: { id: 'item:history:' + i, value: { observerId, content: { text: '云'.repeat(1500) + i } } },
      })),
      authority: { source: 'fixture:long-history' },
    }))
  } finally {
    leases.close()
    store.close()
  }
}
