import { writeSync } from 'node:fs'
import { PlayerInputJobs, SessionDeliveryAdapter, WorldOutbox, WorldStore } from '@perspectra/core/store'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels } from './fake-provider.ts'

const config = JSON.parse(process.argv[2]!) as {
  phase: 'received' | 'committed' | 'second-commit' | 'outbox-claim' | 'session-applied'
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
} else if (config.phase === 'committed' || config.phase === 'second-commit') {
  let remaining = config.phase === 'second-commit' ? 2 : 1
  const commit = WorldStore.prototype.commitRound
  WorldStore.prototype.commitRound = async function (...args) {
    const result = await commit.apply(this, args)
    const matches =
      config.phase === 'committed'
        ? args[0].admissionProof
        : args[0].events.some(
            event =>
              event.eventType === 'action.resolved' && (event.data as { sourceRole?: string }).sourceRole === 'player',
          )
    if (matches && --remaining === 0) pauseForTermination()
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
if (config.phase === 'second-commit') {
  await host.perform(
    { actionType: 'move', parameters: { locationId: 'location:front-room' } },
    { speech: { text: config.text, scope: 'scene_public', addresseeIds: [] }, order: 'before' },
    config.key,
  )
} else await host.submit(config.text, config.key)
throw new Error('Host submission missed the required cut')
