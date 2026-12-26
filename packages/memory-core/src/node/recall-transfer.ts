import { hashWorldJson, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'

export const recallSlots = 2

// An evidence probe must match this exact authorized query. Keep only its
// digest on disk, including for non-worker runners that return the full query.
export function queryProvenance(value: WorldJsonValue | undefined) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const query = value as WorldJsonObject
  const originalHash =
    typeof query.originalText === 'string' ? hashWorldJson('core-memory/query', query.originalText) : query.originalHash
  if (
    typeof originalHash !== 'string' ||
    !/^sha256:[0-9a-f]{64}$/.test(originalHash) ||
    (query.mode !== 'skip' && query.mode !== 'search' && query.mode !== 'entity')
  )
    return undefined
  return { mode: query.mode, originalHash }
}

// Only requests constructed by the adapter from its validated immutable file
// may share a transfer. Direct runners and custom worker entries still get full inputs.
const snapshots = new WeakMap<WorldJsonObject, WorldJsonObject>()
export function recallInput(file: WorldJsonObject, fields: WorldJsonObject): WorldJsonObject {
  const input = { ...fields, operation: 'recall', archive: file.archive!, index: file.index! }
  snapshots.set(input, file)
  return input
}

export function recallSnapshot(input: WorldJsonObject) {
  const file = snapshots.get(input)
  return file && file.archive === input.archive && file.index === input.index && input.operation === 'recall'
    ? file
    : undefined
}
