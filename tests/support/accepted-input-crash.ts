import { writeSync } from 'node:fs'
import { PlayerInputJobs, SessionDeliveryAdapter, WorldOutbox, WorldStore } from '@perspectra/core/store'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels } from './fake-provider.ts'

const config = JSON.parse(process.argv[2]!) as {
  phase: 'received' | 'committed' | 'outbox-claim' | 'session-applied'
  dataDirectory: string
  packPath: string
  endpoint: string
  key: string
  text: string
}
const host = await WorldHostRuntime.create({
  dataDirectory: config.dataDirectory,
  packPath: config.packPath,
  models: fakeModels(config.endpoint),
})
function pauseForTermination(): never {
  writeSync(1, 'CRASH_POINT ' + config.phase + '\n')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  throw new Error('worker unexpectedly resumed')
}
// Install only after a normal Host mount. Never replace the real transaction or run cleanup.
if (config.phase === 'received') {
  const receive = PlayerInputJobs.prototype.receive
  PlayerInputJobs.prototype.receive = function (...args) {
    const job = receive.apply(this, args)
    if (job.idempotencyKey === config.key) pauseForTermination()
    return job
  }
} else if (config.phase === 'committed') {
  const commit = WorldStore.prototype.commitRound
  WorldStore.prototype.commitRound = async function (...args) {
    const result = await commit.apply(this, args)
    if (args[0].admissionProof) pauseForTermination()
    return result
  }
} else if (config.phase === 'outbox-claim') {
  const claim = WorldOutbox.prototype.claimNext
  WorldOutbox.prototype.claimNext = function (...args) {
    const delivery = claim.apply(this, args)
    if (delivery?.critical) pauseForTermination()
    return delivery
  }
} else {
  const apply = SessionDeliveryAdapter.prototype.appendIfAbsent
  SessionDeliveryAdapter.prototype.appendIfAbsent = async function (...args) {
    const result = await apply.apply(this, args)
    if (result.status === 'applied') pauseForTermination()
    return result
  }
}
await host.submit(config.text, config.key)
throw new Error('Host submission missed the required cut')
