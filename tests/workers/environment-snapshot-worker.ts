import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readPluginSet } from '../../apps/host/src/runtime/plugin-set.ts'
import { EnvironmentFault } from '../../apps/host/src/simulation/environment/validate.ts'
import { EnvironmentSnapshotStore, type PreparedRestore } from '../../apps/host/src/simulation/environment/snapshots.ts'

export type SnapshotCommand =
  | { action: 'prepare'; args: Parameters<EnvironmentSnapshotStore['prepareRestore']> }
  | { action: 'drop'; args: Parameters<EnvironmentSnapshotStore['drop']> }
  | { action: 'copy' }

const home = process.argv[3]!
const store = new EnvironmentSnapshotStore(process.argv[2]!, home)
let reader: PreparedRestore | undefined
process.on('message', async (command: SnapshotCommand) => {
  try {
    if (command.action === 'prepare') {
      assert(!reader)
      reader = store.prepareRestore(...command.args)
      process.send!({ code: 'ACQUIRED' })
    } else if (command.action === 'drop') {
      assert(store.drop(...command.args).dropped)
      process.send!({ code: 'DROPPED' })
    } else {
      assert(reader)
      const target = mkdtempSync(join(home, 'copy-'))
      try {
        await reader.restore(target)
        assert.deepEqual(readPluginSet(target), reader.value.pluginSet)
        const db = new DatabaseSync(join(target, 'world.sqlite'), { readOnly: true })
        try {
          assert.equal(db.prepare('PRAGMA quick_check').get()?.quick_check, 'ok')
          const head = db.prepare('SELECT head_seq AS headSeq, event_hash AS headHash, tick FROM heads').get()
          assert.deepEqual({ ...head }, reader.value.head)
        } finally {
          db.close()
        }
      } finally {
        reader.release()
        reader = undefined
        rmSync(target, { recursive: true, force: true, maxRetries: 5 })
      }
      process.send!({ code: 'RESTORED' })
    }
  } catch (error) {
    if (!(error instanceof EnvironmentFault)) throw error
    process.send!({ code: error.diagnostic.code, errno: (error.cause as NodeJS.ErrnoException | undefined)?.code })
  }
})
process.on('disconnect', () => reader?.release())
process.send!({ code: 'READY' })
