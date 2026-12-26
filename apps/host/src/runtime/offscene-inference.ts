import { createHash } from 'node:crypto'
import type { ChatCall } from '@perspectra/providers/chat'
import type { WorldJsonValue } from '@perspectra/sdk/contracts'
import { dispatchBudget, dispatchGuard } from './character-decision.ts'

interface Input {
  interrupted: boolean
}
interface Flight {
  owner: Input
  readonly id: string
  readonly digest: string
  readonly stop: AbortController
  readonly deadline: AbortSignal
  readonly response: Promise<WorldJsonValue>
  check: (() => void) | undefined
  spend: (() => void) | undefined
}

/** One mounted Host, private to successive player inputs. Only a model response can
 * travel across the interruption, never a turn, writer, tool, or prepared action. */
export class OffsceneInference {
  // The official scheduler has one off-scene slot. A parked request still occupies it.
  #flight: Flight | undefined
  #input: Input | undefined

  beginInput() {
    const input: Input = { interrupted: false }
    this.#input = input
    return () => {
      if (this.#input !== input) return
      this.#input = undefined
      // An unclaimed opportunity cannot leak into later system work or replay.
      if (!input.interrupted) this.clear()
    }
  }

  interrupt() {
    if (!this.#input) return
    this.#input.interrupted = true
    if (this.#flight) {
      this.#flight.check = undefined
      this.#flight.spend = undefined
    }
  }

  clear() {
    this.#flight?.stop.abort()
    this.#flight = undefined
  }

  /** Do not let an older request compete with a different off-scene actor. */
  select(id: string, present: boolean, reusable: boolean) {
    const previous = this.#flight
    if (previous && (previous.id === id ? !reusable : !previous.check && !present)) this.clear()
  }

  /** A returned response may still be queued behind another decision. It can
   * survive an interruption only until that activation has made its first write. */
  track(id: string) {
    const owner = this.#input
    return (interruptedBeforeWrite: boolean) => {
      // Plugin unwinding can finish after the next input has already adopted
      // this response. Late cleanup may only release its own reader.
      if (this.#flight?.id !== id || this.#flight.owner !== owner) return
      if (!(owner.interrupted && interruptedBeforeWrite)) this.clear()
    }
  }

  pending(id: string) {
    const flight = this.#flight
    return !!this.#input && !this.#input.interrupted && flight?.id === id && !flight.check && !flight.deadline.aborted
  }

  async send(
    id: string,
    view: string,
    call: ChatCall,
    signal: AbortSignal,
    timeoutMs: number,
    check: () => void,
    dispatch: (signal: AbortSignal) => Promise<WorldJsonValue>,
  ) {
    signal.throwIfAborted()
    // Never detach tool conversations or format repairs from their owning activation.
    if (call.toolProtocolMode || call.formatRepair) {
      if (this.#flight?.id === id) this.clear()
      return dispatch(signal)
    }
    const owner = this.#input
    if (!owner || owner.interrupted || this.#flight?.check) return dispatch(signal)
    check()
    // Compare both the full authorized view (including evidence identities) and
    // the prepared model input. Inspection-only IDs and the global seq can differ.
    const { inspection: _inspection, ...wire } = call
    const digest = createHash('sha256').update(view).update(JSON.stringify(wire)).digest('hex')
    let flight = this.#flight
    if (flight && (flight.id !== id || flight.digest !== digest || flight.deadline.aborted)) {
      this.clear()
      flight = undefined
    }
    if (!flight) {
      const stop = new AbortController()
      const deadline = AbortSignal.any([stop.signal, AbortSignal.timeout(timeoutMs)])
      const entry: Flight = {
        owner,
        id,
        digest,
        stop,
        deadline,
        check,
        spend: dispatchBudget.getStore(),
        response: Promise.resolve()
          .then(() =>
            dispatchGuard.run(
              () => {
                // A retry is a fresh send. It always requires a currently authorized observer.
                deadline.throwIfAborted()
                if (!entry.check) throw new Error('off-scene decision has no active reader')
                entry.check()
              },
              () =>
                dispatchBudget.run(
                  () => entry.spend?.(),
                  () => dispatch(deadline),
                ),
            ),
          )
          .catch(error => {
            // A failed send is never a reusable answer. A live reader still
            // receives the original error and handles it through the normal path.
            if (this.#flight === entry && !entry.check) this.clear()
            throw error
          }),
      }
      this.#flight = flight = entry
    }
    flight.owner = owner
    flight.check = check
    flight.spend = dispatchBudget.getStore()
    const interrupted = Promise.withResolvers<never>()
    const cancel = () => interrupted.reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    let answered = false
    try {
      const value = await Promise.race([flight.response, interrupted.promise])
      signal.throwIfAborted()
      flight.deadline.throwIfAborted()
      check()
      answered = true
      return value
    } finally {
      signal.removeEventListener('abort', cancel)
      if (!answered && this.#flight === flight && flight.owner === owner && !(owner.interrupted && signal.aborted))
        this.clear()
    }
  }
}
