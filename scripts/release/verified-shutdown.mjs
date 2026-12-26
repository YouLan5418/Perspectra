import { once } from 'node:events'

/** A final IPC success is provisional until the verified process has actually exited cleanly. */
export async function verifyShutdown(child, label, stop) {
  if (child.exitCode !== null || child.signalCode != null)
    throw new Error(`${label} exited before shutdown (${child.signalCode ?? child.exitCode})`)
  const exited = once(child, 'exit')
  const timer = setTimeout(() => child.kill(), 45_000)
  try {
    stop()
    const [code, signal] = await exited
    if (code !== 0) throw new Error(`${label} exited with ${signal ?? code}`)
  } finally {
    clearTimeout(timer)
  }
}
