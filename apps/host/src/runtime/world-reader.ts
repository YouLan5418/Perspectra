import type { CharacterId, WorldAddress, WorldJsonObject } from '@perspectra/sdk/contracts'
import type { WorldReader } from '@perspectra/sdk'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { CharacterViewBuilder, WorldStore } from '@perspectra/core/store'
import { dirname, join } from 'node:path'

/** The read access plugins get. Each call opens its own handle, so none outlives the call. */
export function createWorldReader(worldPath: string, address: WorldAddress) {
  const withStore = <T>(read: (store: WorldStore) => T): T => {
    const store = new WorldStore(worldPath)
    try {
      return read(store)
    } finally {
      store.close()
    }
  }
  const reader: WorldReader = {
    readEvents: (afterSeq, throughSeq, types) =>
      withStore(store =>
        store.readEventsRange(address, afterSeq, throughSeq, types === undefined ? undefined : [...types]),
      ) as unknown as readonly WorldJsonObject[],
    characterObservations: (characterId, throughSeq) =>
      withStore(store => {
        const revoked = store.revokedSources(address)
        return new CharacterViewBuilder(store)
          .readFieldsAt(address, characterId, throughSeq)
          .observations.filter(observation => !revoked.has(observation.sourceSeq))
          .map(observation => observation.value as WorldJsonObject)
      }),
    head: () =>
      withStore(store => {
        const { headSeq, tick } = store.head(address)
        return { headSeq, tick }
      }),
    eventTicks: throughSeq => withStore(store => store.readEventTicks(address, throughSeq)),
    authorizedSources: (characterId, throughSeq, options) =>
      withStore(store => {
        const sources = new AuthorizedSourceStore(join(dirname(worldPath), 'memory.sqlite'), store)
        try {
          if (options?.catchUp !== false) sources.synchronize(address, characterId, throughSeq, 'authorized-sources')
          return sources.sources(address, characterId, throughSeq)
        } finally {
          sources.close()
        }
      }),
  }

  // Private Host/Core optimization. SDK readers keep their original full-prefix contract.
  function sourceDelta(actor: CharacterId, through: number, after: number, epoch: number) {
    return withStore(store => {
      const memory = new AuthorizedSourceStore(join(dirname(worldPath), 'memory.sqlite'), store)
      try {
        memory.synchronize(address, actor, through, 'authorized-sources')
        const current = memory.watermark(address, actor)!
        const start = current.memoryEpoch === epoch && after <= through ? after : 0
        const sources = memory.sources(address, actor, through, start)
        const ticks = sources.length ? store.readEventTicks(address, through, start) : []
        return { start, epoch: current.memoryEpoch, sources, ticks }
      } finally {
        memory.close()
      }
    })
  }
  function sourceStatus(through?: number) {
    return withStore(store => {
      const head = store.head(address)
      const epoch = store.runtimeEpoch(address)
      const hash =
        through === undefined || through === head.headSeq
          ? head.eventHash
          : through === 0
            ? 'genesis'
            : store.readEventsRange(address, through - 1, through)[0]?.eventHash
      return { epoch, hash, revoked: [...store.revokedSources(address)] }
    })
  }
  return { ...reader, sourceDelta, sourceStatus }
}
