import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { WorldApplication } from '@perspectra/core'
import type { WorldStore } from '@perspectra/core/store'
import type { WorldAddress } from '@perspectra/sdk/contracts'
import { readTailSelection } from '../tail-storage.ts'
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
