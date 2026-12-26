import { createHash } from 'node:crypto'
import type { WorldHash } from '@perspectra/sdk/contracts'

/** Assets are locked by their original bytes. Text readers must preserve that identity. */
export function rawHash(bytes: Uint8Array | string): WorldHash {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}
