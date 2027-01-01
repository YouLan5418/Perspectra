import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { ScriptedModel } from '@perspectra/providers/scripted-model'
import { makeUnityLabPack, queueDecision } from './pack.mjs'

const executable = process.argv[2] ?? join(tmpdir(), 'PerspectraUnityBridgeLab', 'UnityBridgeLab.exe')
if (process.platform !== 'win32' || process.argv.length > 3)
  throw new Error('Usage: node --import tsx examples/unity-bridge-lab/run-demo.ts [Windows Unity Player exe]')

const root = mkdtempSync(join(tmpdir(), 'perspectra-unity-demo-'))
const cleanup: (() => void | Promise<void>)[] = [
  () => rmSync(root, { recursive: true, force: true, maxRetries: 4 }),
]
let stopping = false
let resolveStop!: () => void
const stopped = new Promise<void>(done => { resolveStop = done })
const stop = () => { stopping = true; resolveStop() }
process.once('SIGINT', stop)
process.once('SIGTERM', stop)

async function readPort(child: ChildProcess, log: string): Promise<number> {
  let spawnError: Error | undefined
  child.on('error', err => { spawnError = err })
  for (let i = 0; i < 200 && !stopping; i++) {
    if (spawnError) throw spawnError
    if (child.exitCode !== null) throw new Error('Unity Player exited before its listener started: ' + child.exitCode)
    let raw
    try { raw = readFileSync(log, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const ready = raw?.match(/PERSPECTRA_UNITY_LAB_READY (\{[^\r\n]+\})/)?.[1]
    if (ready) {
      const { port, pid } = JSON.parse(ready)
      if (pid !== child.pid || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Unity readiness notice')
      return port
    }
    await delay(100)
  }
  throw new Error('Unity Player did not start its loopback listener')
}

try {
  const packPath = join(root, 'pack'), dataDirectory = join(root, 'data')
  makeUnityLabPack(packPath)
  const token = randomBytes(32).toString('hex')
  const log = join(root, 'unity.log')
  const child = spawn(resolve(executable), ['-logFile', log, '-screen-fullscreen', '0', '-screen-width', '900', '-screen-height', '640'], {
    env: {
      SystemRoot: process.env.SystemRoot,
      PATH: process.env.PATH,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      USERPROFILE: process.env.USERPROFILE,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      PERSPECTRA_UNITY_LAB_PORT: '0',
      PERSPECTRA_UNITY_LAB_TOKEN: token,
    },
    stdio: 'ignore',
  })
  const closed = new Promise<void>(done => child.once('close', () => { stop(); done() }))
  cleanup.push(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await closed })
  process.env.PERSPECTRA_UNITY_LAB_PORT = String(await readPort(child, log))
  process.env.PERSPECTRA_UNITY_LAB_TOKEN = token

  const model = new ScriptedModel(false)
  model.decide = (actor, input) => {
    if (actor !== 'character:companion' || input.continuation === true) return { decision: 'abstain' }
    const context = input.context as WorldJsonObject | undefined
    const stimulus = JSON.stringify(context?.stimulus ?? [])
    if (input.canPerform && stimulus.includes('请 Unity 闪一次灯')) return queueDecision as WorldJsonObject
    if (stimulus.includes('externalObservationType'))
      return { decision: 'publish', segments: [{ type: 'speech', text: '收到 Unity 的消息。' }] }
    return { decision: 'abstain' }
  }

  const plugins = await loadHostPlugins([{
    id: 'unity-bridge-lab', enabled: true, nativeAllowed: true,
    path: resolve('examples/host-plugins/unity-bridge-lab.mjs'),
  }])
  cleanup.push(() => plugins.close())
  const runtime = await WorldHostRuntime.create({ packPath, dataDirectory, models: model.models, capabilities: plugins.capabilities, plugins: { llmTransport: model.provider } })
  cleanup.push(() => runtime.close())
  const hostToken = randomBytes(32).toString('hex')
  const server = createHostServer(runtime, hostToken)
  const gamePort = await listenOnSafePort(server)
  cleanup.push(() => new Promise<void>(done => { server.close(() => done()); server.closeAllConnections() }))
  console.log('打开本机试玩页（仅本次会话）：http://127.0.0.1:' + gamePort + '/#token=' + hostToken)
  console.log('在试玩页向「澄」发送：请 Unity 闪一次灯。再去 Unity 点 Apply pending lamp command。')
  console.log('也可直接点 Unity 的 Send console observation。请求唤醒时，请在试玩页点一次等待。')
  console.log('这里使用桩模型和临时存档。关闭 Unity 或按 Ctrl+C 结束。')
  await stopped
} finally {
  for (const close of cleanup.reverse()) {
    try { await close() } catch (error) {
      console.error('Unity lab cleanup failed:', error instanceof Error ? error.message : error)
      process.exitCode = 1
    }
  }
}
