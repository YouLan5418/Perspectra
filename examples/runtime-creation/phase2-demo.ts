
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { startDirectorReview } from '../../apps/host/src/runtime/director-review.ts'
import { startCarrierGateway } from '../../apps/host/src/runtime/carrier-gateway.ts'
import { WorldHostRuntime, type WorldHostOptions } from '../../apps/host/src/runtime/world-runtime.ts'
import type { TailRoundRuntime } from '../../apps/host/src/runtime/tail-runtime.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { startStubModel } from '../../tests/support/stub-model.ts'
import { greenhouseNpc, makeGreenhousePhase1Pack } from './greenhouse.ts'

export async function startDirectorPhase2Lab(
  open: (options: WorldHostOptions) => Promise<TailRoundRuntime> = WorldHostRuntime.create.bind(WorldHostRuntime),
  makePack: (path:string)=>void = path=>makeGreenhousePhase1Pack(path,true),
) {
  const root = mkdtempSync(join(tmpdir(), 'perspectra-director2-'))
  const model = await startStubModel()
  const dataDirectory = join(root, 'save'), packPath = join(root, 'pack')
  const cleanup = [() => model.close()]
  const token = randomBytes(32).toString('hex'), ownerToken = randomBytes(32).toString('hex'),
    carrierToken = randomBytes(32).toString('hex')
  model.decide = actor => actor === greenhouseNpc
    ? { decision: 'publish', segments: [{ type: 'speech', text: '早上好！我在清点今天的园艺工具。' }] }
    : { decision: 'abstain' }
  const close = async () => {
    try { for (const work of cleanup.reverse()) await work() }
    finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }) }
  }
  try {
    makePack(packPath)
    const options = { packPath, dataDirectory, models: model.models, runtimeCreation: true }
    const runtime = await open(options)
    cleanup.push(() => runtime.close())
    const frontend = new FrontendActions(runtime)
    const player = createHostServer(runtime, token, undefined, undefined, { frontendActions: frontend })
    const playerOrigin = 'http://127.0.0.1:' + (await listenOnSafePort(player))
    cleanup.push(() => {
      player.closeAllConnections()
      return new Promise<void>(done => player.close(() => done()))
    })
    const review = await startDirectorReview(ownerToken, runtime)
    cleanup.push(() => review.close())
    const grant = await startCarrierGateway(
      { token: carrierToken, permissions: ['view','player-input'] },
      () => ({ ...runtime.address, playerId: runtime.playerId, worldVersion: runtime.worldVersion,
        generation: runtime.presentationGeneration, available: runtime.carrierAvailable }),
      frontend, undefined, view => runtime.directorPresentation(view),
    )
    cleanup.push(() => grant.close())
    return { root, runtime, frontend, options, playerOrigin, review, grant, token, ownerToken, carrierToken, close }
  } catch (error) {
    await close()
    throw error
  }
}

const phase3 = process.argv.includes('--phase3-demo')
if (phase3 || process.argv.includes('--phase2-demo')) {
  const festival = phase3 ? await import('./greenhouse-festival.ts') : undefined
  const { greenhousePhase2Batch } = await import('./greenhouse.ts')
  const flag = (name: string) => {
    const index = process.argv.indexOf(name)
    if (index === -1) return undefined
    const value = process.argv[index + 1]
    if (!value || value.startsWith('--')) throw new TypeError(name + ' 需要可执行文件路径')
    return value
  }
  const unity = flag('--unity-exe'), godot = flag('--godot-exe')
  if (unity && godot) throw new TypeError('一次只能选择一个原生载体')
  const lab = await startDirectorPhase2Lab(undefined,festival?.makeGreenhousePhase3Pack)
  let native: { exit: Promise<number | null>; close(): Promise<void> } | undefined
  try {
    const preview = lab.runtime.director.prepare(festival?.greenhousePhase3Batch ?? greenhousePhase2Batch)
    lab.runtime.director.propose(preview.ticket!)
    console.log('本机宿主审阅（不要分享）：' + lab.review.origin + '/#owner=' + lab.ownerToken)
    console.log('本机玩家页（可同时打开）：' + lab.playerOrigin + '/#token=' + lab.token)
    if (unity) {
      const { launchDirectorUnity } = await import('./director-native.ts')
      native = await launchDirectorUnity(unity, lab)
    }
    if (godot) {
      const { launchGodot } = await import('../carrier-clients/run-godot-demo.ts')
      native = await launchGodot(godot, lab, { directorPresentation: true })
    }
    console.log('合成温室场景；按 Ctrl+C 结束，删除本次临时存档。')
    const stop = new AbortController()
    const signal = () => stop.abort()
    process.once('SIGINT', signal)
    process.once('SIGTERM', signal)
    const abort = new Promise<void>(done => stop.signal.addEventListener('abort', () => done(), { once: true }))
    if (native) await Promise.race([abort, native.exit])
    else await abort
    process.off('SIGINT', signal)
    process.off('SIGTERM', signal)
  } finally {
    try { await native?.close() } finally { await lab.close() }
  }
}
