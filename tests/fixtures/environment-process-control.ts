import { homedir, tmpdir } from 'node:os'
import { mock } from 'node:test'

// Loaded before the real CLI registers its timers. Only the idle test changes time.
if (homedir() !== process.env.USERPROFILE || tmpdir() !== process.env.TMPDIR)
  throw new Error('The CLI must run with a private home and temporary directory')
if (process.env.TEST_ENV_IDLE) mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.now() })

process.on('message', message => {
  if (message === 'idle') {
    const before = Date.now()
    mock.timers.tick(62 * 60_000)
    const elapsed = Date.now() - before
    // WorldStore captures Date.now on open. Keep all stores and later lease
    // writers on the same clock until this single-purpose process exits.
    setImmediate(() => process.send?.({ elapsed }))
  }
  // On Windows child.kill('SIGTERM') would bypass Node's signal handlers.
  if (message === 'shutdown') process.emit('SIGTERM', 'SIGTERM')
})
// IPC must not keep an otherwise finished service alive.
process.channel?.unref()
