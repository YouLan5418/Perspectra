import { spawn } from 'node:child_process'
import { openSync, closeSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startCarrierLab } from '../unity-carrier-bridge/run-demo.ts'
import { startCarrierObservatory } from '../unity-carrier-bridge/observatory-demo.ts'

type Lab = Pick<Awaited<ReturnType<typeof startCarrierLab>>, 'grant' | 'carrierToken'>
const project = fileURLToPath(new URL('./godot/', import.meta.url))

function grant(lab: Lab) {
  return {
    url: 'ws://127.0.0.1:' + lab.grant.port + '/carrier/v1',
    token: lab.carrierToken,
    instanceId: lab.grant.instanceId,
    worldId: lab.grant.worldId,
    branchId: lab.grant.branchId,
    playerId: lab.grant.playerId,
  }
}

export async function launchGodot(executable: string, lab: Lab, options: {
  steps?: readonly object[]
  observatory?: boolean
  directorPresentation?: boolean
  alternate?: Lab
} = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'perspectra-godot-carrier-'))
  const data = join(folder, 'data'), source = join(folder, 'game')
  const log = join(folder, 'godot.log'), script = join(folder, 'steps.json')
  try {
    await mkdir(data)
    await cp(project, source, { recursive: true, filter: path => !path.split(/[\\/]/).includes('.godot') })
    if (options.steps) await writeFile(script, JSON.stringify({ steps: options.steps }))
    const binding = grant(lab)
    const sys = Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE'].map(key => [key, process.env[key]]))
    const io = options.steps ? openSync(join(folder, 'console.log'), 'a') : undefined
    const runtime = spawn(resolve(executable), [
      '--path', source, '--log-file', log, '--disable-crash-handler', ...(options.steps ? ['--headless'] : []),
    ], {
      cwd: source,
      stdio: io === undefined ? 'ignore' : ['ignore', io, io],
      windowsHide: options.steps !== undefined,
      env: {
        ...sys, APPDATA: data, LOCALAPPDATA: data,
        PERSPECTRA_CARRIER_URL: binding.url,
        PERSPECTRA_CARRIER_TOKEN: binding.token,
        PERSPECTRA_CARRIER_INSTANCE: binding.instanceId,
        PERSPECTRA_CARRIER_WORLD: binding.worldId,
        PERSPECTRA_CARRIER_BRANCH: binding.branchId,
        PERSPECTRA_CARRIER_PLAYER: binding.playerId,
        ...(options.steps ? { PERSPECTRA_CARRIER_SCRIPT: script } : {}),
        ...(options.observatory ? { PERSPECTRA_CARRIER_OBSERVATORY: '1' } : {}),
        ...(options.directorPresentation ? { PERSPECTRA_CARRIER_DIRECTOR_PRESENTATION: '1' } : {}),
        ...(options.alternate ? { PERSPECTRA_CARRIER_ALT_GRANT: JSON.stringify(grant(options.alternate)) } : {}),
      },
    })
    if (io !== undefined) closeSync(io)
    const exit = new Promise<number | null>((done, reject) => {
      runtime.once('error', reject)
      runtime.once('close', done)
    })
    const timeout = options.steps ? setTimeout(() => runtime.kill(), 100_000) : undefined
    void exit.finally(() => clearTimeout(timeout)).catch(() => {})
    return {
      exit, log, consoleLog: join(folder, 'console.log'),
      async close() {
        if (runtime.exitCode === null && runtime.signalCode === null) runtime.kill()
        await exit.catch(() => {})
        await rm(folder, { recursive: true, force: true, maxRetries: 3 })
      },
    }
  } catch (error) {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
    throw error
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const executable = process.argv[2] ?? process.env.PERSPECTRA_GODOT_EXE
  if (!executable) throw new Error('Pass the path to the native Godot 4 executable')
  const observatory = process.argv.includes('--observatory')
  const lab = await (observatory ? startCarrierObservatory() : startCarrierLab())
  try {
    const native = await launchGodot(executable, lab, { observatory })
    try {
      console.log('Native Godot demo opened with a public pack and local model stub. Close the window to stop.')
      process.exitCode = (await native.exit) ?? 1
    } finally {
      await native.close()
    }
  } finally {
    await lab.close()
  }
}
