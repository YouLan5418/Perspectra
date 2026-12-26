import type { WorldJsonObject } from '@perspectra/sdk/contracts'

export const recallSlots = 2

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
