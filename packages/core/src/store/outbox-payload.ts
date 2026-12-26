import { failWorld, hashWorldJson, type WorldAddress, type WorldHash } from '@perspectra/sdk/contracts'
import { parseWorldJson } from './sqlite.ts'

/** The Round binds payload hashes. Check the bytes before accepting the ledger or handing off to a Session. */
export function readOutboxPayload(
  row: { readonly payload_json: string; readonly payload_hash: WorldHash },
  address: WorldAddress,
  correlationId: string,
  message = 'World Outbox payload or delivery receipt is divergent',
) {
  const payload = parseWorldJson(row.payload_json)
  if (hashWorldJson('world-outbox-payload', payload) !== row.payload_hash) {
    failWorld({
      errorCode: 'BUNDLE_HASH_MISMATCH',
      category: 'integrity',
      message,
      retryable: false,
      correlationId,
      address,
    })
  }
  return payload
}
