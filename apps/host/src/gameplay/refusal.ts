import type { RulebookResolution } from '@perspectra/sdk/contracts'

// An immediate action may have no world transaction. Preserve the actual rule layer
// without changing a plugin's return value, the player message or stored events.
const settlements = new WeakSet<RulebookResolution>()
export function settlementRefusal(result: RulebookResolution) {
  settlements.add(result)
  return result
}
export class ActionRefusal extends TypeError {
  readonly layer: 'adjudication' | 'settlement'
  readonly code: string | undefined
  constructor(message: string, result: RulebookResolution) {
    super(message)
    this.layer = settlements.has(result) ? 'settlement' : 'adjudication'
    this.code = result.rejection?.code
  }
}
