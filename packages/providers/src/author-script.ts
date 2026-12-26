import { Script, type Context } from 'node:vm'

// Set VM intrinsics before evaluating author code, preserving its own 'use strict' directive.
// Initialization gets the Core's recorded draw, other hooks must use explicit rule inputs.
const primitives = new Script(`
  delete globalThis.Date
  Math.random = globalThis.__initialRandom ?? (() => { throw new Error('Use a recorded random draw') })
`)

export function prepareAuthorScript(context: Context) {
  primitives.runInContext(context)
}
