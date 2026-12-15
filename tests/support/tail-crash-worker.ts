import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { basename } from 'node:path'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels } from './fake-provider.ts'

const config = JSON.parse(process.argv[2]!) as {
  phase: string
  dataDirectory: string
  packPath: string
  endpoint: string
  tailId: string
  candidateId?: string
}
const originalRename = fs.renameSync,
  originalWriteStream = fs.createWriteStream,
  originalCopy = fs.copyFileSync
function halt(path: string): never {
  fs.writeSync(1, 'CRASH_POINT ' + config.phase + ' ' + path + '\n')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  throw new Error('fault point resumed')
}
const runtime = await WorldHostRuntime.create({
  dataDirectory: config.dataDirectory,
  packPath: config.packPath,
  models: fakeModels(config.endpoint, 'openai', 'fixture'),
  timeoutMs: 5000,
})
function interruptCandidate(path: string) {
  if (config.phase === 'candidate-copy' && path.includes('results') && basename(path) === 'world.sqlite') {
    fs.truncateSync(path, Math.floor(fs.statSync(path).size / 2))
    halt(path)
  }
}
fs.copyFileSync = (...args: Parameters<typeof fs.copyFileSync>) => {
  originalCopy(...args)
  interruptCandidate(String(args[1]))
}
fs.createWriteStream = (...args: Parameters<typeof fs.createWriteStream>) => {
  const stream = originalWriteStream(...args)
  stream.once('close', () => interruptCandidate(String(args[0])))
  return stream
}
fs.renameSync = (...args: Parameters<typeof fs.renameSync>) => {
  const target = String(args[1])
  if (basename(target).startsWith('.retired-')) {
    if (config.phase === 'retire-before') halt(target)
    originalRename(...args)
    if (config.phase === 'retire-after') halt(target)
    return
  }
  if (basename(target) === 'current-world.json') {
    const selection = JSON.parse(fs.readFileSync(args[0], 'utf8'))
    if (
      (selection.directory !== '.' || config.candidateId) &&
      ['switch-before', 'select-before'].includes(config.phase)
    )
      halt(target)
    originalRename(...args)
    if ((selection.directory !== '.' || config.candidateId) && ['switch-after', 'select-after'].includes(config.phase))
      halt(target)
    return
  }
  originalRename(...args)
}
syncBuiltinESMExports()
if (config.phase.startsWith('retire-')) {
  await runtime.submit('继续下一轮青石桥。')
  await new Promise<void>(resolve => setImmediate(resolve))
} else if (config.candidateId) await runtime.selectCandidate(config.tailId, config.candidateId, 'request:crash')
else await runtime.regenerate(config.tailId, 'request:crash')
throw new Error('fault point not reached')
