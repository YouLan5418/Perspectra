import { join } from 'node:path'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { upsertSentinel } from '@perspectra/core'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { observationSource } from '../../packages/core/src/application/deferred-work.ts'
import type { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'

export const movementAttention = {
  e5Directory: false,
  reviewer: {
    decide: async () => {
      throw new Error('Expected a keyword match')
    },
  },
} as const

/** Give the named witnesses an explicit interest before the first player action. */
export async function watchMovement(
  runtime: WorldHostRuntime,
  ids: readonly string[],
  keyword = 'move\ncharacter:player',
) {
  const file = join(runtime.dataDirectory, 'world.sqlite')
  const store = new WorldStore(file)
  const leases = new WriterLeaseService(file)
  try {
    const events = store.readEvents(runtime.address)
    for (const id of ids) {
      const source = events.findLast(
        e =>
          e.eventType === 'observation.upsert' &&
          ((e.data as WorldJsonObject).value as WorldJsonObject).observerId === id,
      )
      if (!source) throw new Error('Missing initial observation for ' + id)
      await upsertSentinel(
        { store, leases, address: runtime.address },
        {
          actorId: brandId(id, 'CharacterId'),
          sentinelId: 'movement',
          version: 1,
          summary: '留意玩家进出房间',
          queryText: '玩家进出',
          keywords: [keyword],
          sourceRefs: [observationSource(source)],
        },
      )
    }
  } finally {
    leases.close()
    store.close()
  }
}
