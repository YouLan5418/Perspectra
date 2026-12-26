import type { Context } from '@deepseek-ai/cordis'

// Cordis waits for tasks before disposing effects, including child plugins. The host must
// withdraw a skipped plugin's registrations before it can return the remaining services.
const startup = Symbol('peripheral startup')
type Disposer = () => void | Promise<void>
type Caller = Context & { [startup]?: { skipped: boolean; disposers: Set<Disposer> } }

export function peripheralContext(root: Context): Context {
  return root.extend({ [startup]: { skipped: false, disposers: new Set<Disposer>() } })
}

export function revokePeripheral(ctx: Caller) {
  const owner = ctx[startup]
  if (!owner) return
  owner.skipped = true
  return Promise.all([...owner.disposers].map(dispose => dispose()))
}

export function assertRegistrationAllowed(ctx: Caller) {
  if (ctx[startup]?.skipped) throw new Error('插件已跳过。')
}

/** Read the caller at service access time, so a destructured method keeps its original owner. */
export function peripheralRegistration<T, R extends void | Promise<void>>(ctx: Caller, install: (input: T) => () => R) {
  const owner = ctx[startup]
  if (!owner) return install
  return (input: T) => {
    assertRegistrationAllowed(ctx)
    const remove = install(input)
    let result: R
    const dispose = () => {
      if (owner.disposers.delete(dispose)) result = remove()
      return result
    }
    owner.disposers.add(dispose)
    return dispose
  }
}
