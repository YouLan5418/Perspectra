import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { ScriptedModel } from '@perspectra/providers/scripted-model'
// @ts-expect-error Shared plain ESM example.
import { makeUnityObservatoryPack, sealDecision } from './pack.mjs'

export const companion = 'character:companion'
export const player = 'character:player'
export const windowsPlayer = join(tmpdir(), 'PerspectraUnityActivityLab', 'UnityActivityLab.exe')
export const askCompanion = '/act speak ' + JSON.stringify({
  text: '请扣稳中继', scope: 'direct', addresseeIds: [companion],
})
export const waitTurn = { actionType: 'interact', parameters: { definitionRef: { id: 'host:wait', version: 1 } } }
export const playerOperation = (operation: 'align' | 'verify') => ({
  actionType: 'interact',
  parameters: {
    bindingId: 'status', targetRef: { kind: 'character', id: player },
    definitionRef: { id: 'status:observatory-' + operation, version: 1 }, arguments: {},
  },
})

async function ready(child: ChildProcess, log: string) {
  let failure: Error | undefined
  child.on('error', error => { failure = error })
  for (let i = 0; i < 200; i++) {
    if (failure) throw failure
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Unity Player stopped before listening')
    let raw = ''
    try { raw = readFileSync(log, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const match = /PERSPECTRA_UNITY_ACTIVITY_READY (\{[^\r\n]+\})/.exec(raw)
    if (match) {
      const { port, pid } = JSON.parse(match[1]!) as { port: number; pid: number }
      if (pid === child.pid && Number.isInteger(port) && port > 0 && port < 65536) return port
      throw new Error('Invalid Unity Player ready record')
    }
    await wait(100)
  }
  throw new Error('Unity Player listener did not start')
}

export async function startObservatoryLab(executable = windowsPlayer, v2 = false, modifyPack?: (path: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'perspectra-observatory-'))
  const packPath = join(root, 'pack')
  const dataDirectory = join(root, 'data')
  const token = randomBytes(32).toString('hex')
  const log = join(root, 'unity.log')
  const cleanup: (() => void | Promise<void>)[] = [() => rmSync(root, { recursive: true, force: true, maxRetries: 5 })]
  const close = async () => {
    const errors: unknown[] = []
    for (const fn of cleanup.splice(0).reverse()) try { await fn() } catch (error) { errors.push(error) }
    if (errors.length) throw new AggregateError(errors, 'Observatory cleanup failed')
  }
  try {
    makeUnityObservatoryPack(packPath, v2)
    modifyPack?.(packPath)
    const unity = spawn(resolve(executable), ['-logFile', log, '-screen-fullscreen', '0', '-screen-width', '900', '-screen-height', '620'], {
      stdio: 'ignore',
      env: {
        SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP,
        USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA,
        PERSPECTRA_UNITY_ACTIVITY_PORT: '0', PERSPECTRA_UNITY_ACTIVITY_TOKEN: token,
      },
    })
    const exited = new Promise(done => unity.once('close', done))
    cleanup.push(async () => {
      if (unity.exitCode === null && unity.signalCode === null) unity.kill()
      await exited
    })
    const port = await ready(unity, log)
    const oldPort = process.env.PERSPECTRA_UNITY_ACTIVITY_PORT
    const oldToken = process.env.PERSPECTRA_UNITY_ACTIVITY_TOKEN
    process.env.PERSPECTRA_UNITY_ACTIVITY_PORT = String(port)
    process.env.PERSPECTRA_UNITY_ACTIVITY_TOKEN = token
    cleanup.push(() => {
      if (oldPort === undefined) delete process.env.PERSPECTRA_UNITY_ACTIVITY_PORT
      else process.env.PERSPECTRA_UNITY_ACTIVITY_PORT = oldPort
      if (oldToken === undefined) delete process.env.PERSPECTRA_UNITY_ACTIVITY_TOKEN
      else process.env.PERSPECTRA_UNITY_ACTIVITY_TOKEN = oldToken
    })
    const model = new ScriptedModel(false)
    const calls: { actor: string; context: WorldJsonObject }[] = []
    let npcReserved = false
    model.decide = (actor, input) => {
      const context = (input.context ?? {}) as WorldJsonObject
      calls.push({ actor, context })
      if (actor !== companion || input.continuation === true) return { decision: 'abstain' }
      const stimulus = JSON.stringify(context.stimulus ?? [])
      if (!npcReserved && input.canPerform && stimulus.includes('请扣稳中继')) {
        npcReserved = true
        return sealDecision as WorldJsonObject
      }
      if (stimulus.includes('The relay is sealed.') && JSON.stringify(context.history ?? []).includes('The relay is sealed.'))
        return { decision: 'publish', segments: [{ type: 'speech', text: '暮宁确认了中继已经锁稳。' }] }
      return { decision: 'abstain' }
    }
    function control<T>(method: string, fields: WorldJsonObject = {}): Promise<T> {
      return new Promise((done, fail) => {
        const socket = createConnection({ host: '127.0.0.1', port })
        const lines = createInterface({ input: socket })
        const end = () => { lines.close(); socket.destroy() }
        socket.once('error', error => { end(); fail(error) })
        socket.once('close', () => fail(new Error('Unity control closed before response')))
        socket.setTimeout(4000, () => { end(); fail(new Error('Unity control timed out')) })
        socket.once('connect', () => socket.write(JSON.stringify({ ...fields, id: 1, token, method }) + '\n'))
        lines.once('line', line => {
          end()
          try {
            const response = JSON.parse(line)
            if (!response.ok) throw new Error('Unity refused ' + method)
            done(response.data as T)
          } catch (error) { fail(error) }
        })
      })
    }
    async function open(data = dataDirectory) {
      const plugins = await loadHostPlugins([{
        id: 'unity-observatory', enabled: true, nativeAllowed: true,
        path: resolve('examples/host-plugins/unity-observatory.mjs'),
      }])
      cleanup.push(() => plugins.close())
      const runtime = await WorldHostRuntime.create({ packPath, dataDirectory: data, models: model.models, capabilities: plugins.capabilities, plugins: { llmTransport: model.provider } })
      cleanup.push(() => runtime.close())
      const hostToken = randomBytes(32).toString('hex')
      const server = createHostServer(runtime, hostToken)
      const web = 'http://127.0.0.1:' + await listenOnSafePort(server)
      let closed = false
      const shutdown = async () => {
        if (closed) return
        closed = true
        const stopped = once(server, 'close')
        server.close()
        server.closeAllConnections()
        await stopped
        try { await runtime.close() } finally { await plugins.close() }
      }
      cleanup.push(shutdown)
      const call = async (route: string, body?: object) => {
        const response = await fetch(web + route, {
          headers: { 'x-playtest-token': hostToken, 'content-type': 'application/json' },
          ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(30000),
        })
        return { code: response.status, body: await response.json() }
      }
      return {
        runtime, url: web + '/#token=' + hostToken, close: shutdown, call,
        start: () => call('/api/activity', {
          activityKey: 'observatory', activityId: null, revision: 0, operation: 'start', parameters: {}, requestId: randomUUID(),
        }),
        act: (operation: 'align' | 'verify') => call('/api/perform', playerOperation(operation)),
        ask: () => call('/api/submit', { text: askCompanion }),
        wait: () => call('/api/perform', waitTurn),
      }
    }
    return { close, root, dataDirectory, control, open, calls, pid: unity.pid, exited }
  } catch (error) { await close(); throw error }
}
