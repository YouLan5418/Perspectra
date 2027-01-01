import { fork, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startStubModel, stubRoleModels, type StubModel } from '../../tests/support/stub-model.ts'
import type { PlayerView } from '@perspectra/frontend'

const root = fileURLToPath(new URL('../../', import.meta.url))
export const defaultPlayer = join(tmpdir(), 'PerspectraUnityCarrierBridge', 'UnityCarrierBridge.exe')
type Ready = {
  type: 'ready'
  port: number
  token: string
  carrierBridge: { port: number; instanceId: string; worldId: string; branchId: string; playerId: string }
}

function cleanEnvironment() {
  return Object.fromEntries(
    ['SystemRoot', 'PATH', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramData'].flatMap(key =>
      process.env[key] === undefined ? [] : [[key, process.env[key]]],
    ),
  )
}

export async function startCarrierLab(
  options: {
    createPack?: (path: string) => Promise<void>
    decide?: StubModel['decide']
    device?: boolean
    menu?: boolean
    model?: StubModel
    scope?: object
  } = {},
) {
  const folder = await mkdtemp(join(tmpdir(), 'perspectra-carrier-'))
  const token = randomBytes(32).toString('hex')
  const model = options.model ?? (await startStubModel())
  let pack = join(root, 'examples/world-packs/multiple-activities')
  try {
    if (options.createPack) {
      pack = join(folder, 'pack')
      await options.createPack(pack)
    }
    if (options.decide) model.decide = options.decide
  } catch (error) {
    await model.close()
    await rm(folder, { recursive: true, force: true })
    throw error
  }
  const host = fork(
    join(root, 'apps/host/src/runtime/web-entry.ts'),
    ['--pack', pack, '--data-dir', join(folder, 'save'), '--memory-none'],
    {
      cwd: root,
      execArgv: ['--import', 'tsx'],
      env: {
        ...cleanEnvironment(),
        PERSPECTRA_ROLE_MODELS: JSON.stringify(options.decide ? stubRoleModels(model, 'character:companion') : model.models),
        PERSPECTRA_CARRIER_TOKEN: token,
        PERSPECTRA_CARRIER_SCOPE: JSON.stringify(options.scope ?? { permissions: ['view', 'player-input'] }),
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  )
  host.stdout?.resume() // The existing Host prints the browser credential; do not relay it.
  let stderr = ''
  host.stderr?.on('data', chunk => {
    stderr = (stderr + String(chunk)).slice(-3500)
  })
  const hostExit = new Promise<void>(done => host.once('close', () => done()))
  let player: ChildProcess | undefined
  async function close() {
    if (player && player.exitCode === null && player.signalCode === null) player.kill()
    if (host.connected) host.send({ type: 'shutdown' }, () => {})
    const forced = setTimeout(() => host.kill(), 5000)
    try {
      await hostExit
    } finally {
      clearTimeout(forced)
    }
    await model.close()
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  }

  try {
    const ready = await new Promise<Ready>((done, reject) => {
      const timer = setTimeout(() => reject(new Error('Carrier Host startup timeout: ' + stderr)), 25000)
      host.once('error', error => {
        clearTimeout(timer)
        reject(error)
      })
      host.once('exit', () => {
        clearTimeout(timer)
        reject(new Error('Carrier Host exited: ' + stderr))
      })
      host.on('message', message => {
        const frame = message as Ready | { type: 'startup-error'; message: string }
        if (frame.type === 'ready') {
          clearTimeout(timer)
          if (frame.carrierBridge) done(frame)
          else reject(new Error('Carrier opt-in did not open'))
        } else if (frame.type === 'startup-error') {
          clearTimeout(timer)
          reject(new Error(frame.message))
        }
      })
    })
    const grant = ready.carrierBridge
    return {
      close,
      grant,
      async speakThroughHost(actionId: string, text: string, addresseeId: string) {
        const response = await fetch('http://127.0.0.1:' + ready.port + '/frontend-api/v1/action', {
          method: 'POST',
          headers: { 'x-playtest-token': ready.token, 'content-type': 'application/json' },
          body: JSON.stringify({
            requestId: 'public-demo-' + actionId,
            actionId,
            operation: 'speak',
            payload: { text, scope: 'direct', addresseeIds: [addresseeId] },
          }),
          signal: AbortSignal.timeout(65_000),
        })
        if (!response.ok) throw new Error('Public demo follow-up not completed: ' + response.status)
      },
      carrierToken: token,
      databasePath: join(folder, 'save', 'world.sqlite'),
      async carrierInputDiagnostic(inputId: string) {
        const query = new URLSearchParams({ actionId: 'c:' + grant.instanceId + ':' + inputId })
        const response = await fetch('http://127.0.0.1:' + ready.port + '/frontend-api/v1/action?' + query, {
          headers: { 'x-playtest-token': ready.token },
          signal: AbortSignal.timeout(6000),
        })
        return await response.json()
      },
      async playerView(): Promise<PlayerView> {
        const response = await fetch('http://127.0.0.1:' + ready.port + '/frontend-api/v1/view', {
          headers: { 'x-playtest-token': ready.token },
          signal: AbortSignal.timeout(6000),
        })
        if (!response.ok) throw new Error('Player projection unavailable')
        return (await response.json()) as PlayerView
      },
      async launch(executable = defaultPlayer, steps?: readonly object[]) {
        const script = join(folder, 'exercise.json')
        const trace = join(folder, 'trace.jsonl')
        const log = join(folder, 'unity.log')
        if (steps) await writeFile(script, JSON.stringify({ steps }))
        player = spawn(
          resolve(executable),
          [
            '-logFile',
            log,
            '-screen-fullscreen',
            '0',
            '-screen-width',
            '1000',
            '-screen-height',
            '720',
            ...(steps ? ['-batchmode', '-nographics'] : []),
          ],
          {
            stdio: 'ignore',
            env: {
              ...cleanEnvironment(),
              PERSPECTRA_CARRIER_URL: 'ws://127.0.0.1:' + grant.port + '/carrier/v1',
              PERSPECTRA_CARRIER_TOKEN: token,
              PERSPECTRA_CARRIER_INSTANCE: grant.instanceId,
              PERSPECTRA_CARRIER_WORLD: grant.worldId,
              PERSPECTRA_CARRIER_BRANCH: grant.branchId,
              PERSPECTRA_CARRIER_PLAYER: grant.playerId,
              ...(options.device ? { PERSPECTRA_CARRIER_OBSERVATORY: '1' } : {}),
              ...(options.menu ? { PERSPECTRA_CARRIER_MENU: '1' } : {}),
              ...(steps ? { PERSPECTRA_CARRIER_SCRIPT: script, PERSPECTRA_CARRIER_TRACE: trace } : {}),
            },
          },
        )
        const exit = new Promise<number | null>((done, reject) => {
          player!.once('error', reject)
          player!.once('close', done)
        })
        return { exit, trace, log }
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = await startCarrierLab()
  try {
    const player = await demo.launch(process.argv[2])
    console.log(
      'Unity Carrier started with the public Multiple Activities pack and a local model stub. Close Unity to stop the demo.',
    )
    process.exitCode = (await player.exit) ?? 1
  } finally {
    await demo.close()
  }
}
