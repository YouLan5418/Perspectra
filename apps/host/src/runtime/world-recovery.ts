import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import type { WorldApplication } from '@perspectra/core'
import type { WorldStore } from '@perspectra/core/store'
import type { MemoryInstance } from '@perspectra/sdk'
import type { CharacterId, WorldAddress, WorldJsonObject } from '@perspectra/sdk/contracts'
import { CORE_MEMORY_ID } from '../official-bundle.ts'
import { readRevisionHead, readTailSelection } from '../tail-storage.ts'
import type { WorldHostOptions } from './world-runtime.ts'

/** Run only at mount, once gameplay is registered and before the first projection or tail snapshot.
 * Only the selected timeline may resume work. A new player turn clears its previous tail before admission.
 */
export async function recoverAcceptedPlayerWork(
  options: WorldHostOptions,
  application: WorldApplication,
  address: WorldAddress,
  store: WorldStore,
) {
  if (options.candidate || existsSync(resolve(options.dataDirectory, 'rebuild-memory.json'))) return
  const accepted = store.hasAcceptedPlayerWork(address)
  if (!accepted && !store.hasPendingCriticalDelivery(address)) return
  const root = options.logicalDirectory ?? options.dataDirectory
  const selection = readTailSelection(root)
  if (
    selection?.tail ||
    resolve(root, selection?.directory ?? '.') !== resolve(options.dataDirectory) ||
    (selection && options.worldVersion !== undefined && selection.version !== options.worldVersion)
  )
    return
  try {
    if (accepted) await application.processAcceptedRounds(address, 'host:recover-input')
    await application.deliver(address, 'host:recover-delivery')
  } finally {
    await application.yieldWriter(address)
  }
}

/** Rebuild derived memory only for the provider that wrote this exact story prefix. */
export async function restoreStoryMemory(
  directory: string,
  application: WorldApplication,
  address: WorldAddress,
  {
    packHash,
    memory,
    memoryId,
    characterIds,
  }: {
    packHash: string
    memory: MemoryInstance | undefined
    memoryId: string
    characterIds: readonly CharacterId[]
  },
) {
  const rebuildPath = resolve(directory, 'rebuild-memory.json')
  if (!existsSync(rebuildPath)) return
  const rebuild = JSON.parse(readFileSync(rebuildPath, 'utf8')) as {
    headSeq: number
    packHash: string
    manifestHash?: string
    memoryProvider?: string
  }
  if (rebuild.packHash !== packHash) throw new Error('故事线记忆恢复需要原游戏包。')
  if (
    rebuild.manifestHash !== undefined &&
    rebuild.manifestHash !== readRevisionHead(directory, address).activeManifestHash
  )
    throw new Error('故事线记忆恢复与快照的生效清单不一致。')
  const head = await application.head(address)
  if (head.headSeq !== rebuild.headSeq) throw new Error('故事节点的世界前缀不一致。')
  // Restoring derived archives must not hold a world writer across file installation.
  await application.yieldWriter(address)
  if (memory?.restoreArchives) {
    const memoryPath = resolve(directory, 'core-memory.json')
    // Archives only mean something to the memory that wrote them; another one starts without them.
    const written = (rebuild.memoryProvider ?? CORE_MEMORY_ID) === memoryId
    const archives =
      written && existsSync(memoryPath) ? (JSON.parse(readFileSync(memoryPath, 'utf8')) as WorldJsonObject) : {}
    if (!archives || typeof archives !== 'object' || Array.isArray(archives)) throw new Error('故事节点记忆快照损坏。')
    memory.restoreArchives(archives, characterIds)
    memory.snapshotAliases?.(characterIds)
  }
  unlinkSync(rebuildPath)
}
