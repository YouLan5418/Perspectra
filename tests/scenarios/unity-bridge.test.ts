import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, it, vi } from 'vitest'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { WorldStore } from '@perspectra/core/store'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { startDecisionStub } from '../support/decision-inputs.ts'
// The same generated package and decision drive the manual browser demo.
// @ts-expect-error The example runner is plain Node ESM.
import { makeUnityLabPack, queueDecision } from '../../examples/unity-bridge-lab/pack.mjs'

const ally = 'character:companion',
  player = 'character:player',
  friend = 'character:friend'
const wait = { actionType: 'interact', parameters: { definitionRef: { id: 'host:wait', version: 1 } } }
const playerExecutable = process.env.PERSPECTRA_UNITY_LAB_PLAYER

interface Inspection {
  unity: boolean
  pid: number
  lampFlashes: number
  queueRequests: number
  jobs: { actionId: string; phase: string; executions: number; deliveries: string[] }[]
  observations: { id: string; deliveries: string[] }[]
}

it.skipIf(!playerExecutable)(
  'runs the two capability directions with a real Unity Windows Player',
  async () => {
    const cleanup: (() => void | Promise<void>)[] = []
    const root = mkdtempSync(join(tmpdir(), 'perspectra-unity-bridge-'))
    cleanup.push(() => rmSync(root, { force: true, recursive: true, maxRetries: 4 }))
    try {
      const packPath = join(root, 'pack')
      makeUnityLabPack(packPath)
      const dataDirectory = join(root, 'data')
      const log = join(root, 'unity.log')
      const token = randomBytes(32).toString('hex')
      const child = spawn(resolve(playerExecutable!), ['-logFile', log], {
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
      const closed = new Promise<void>(done => child.once('close', () => done()))
      let launchError: Error | undefined
      child.on('error', error => {
        launchError = error
      })
      cleanup.push(async () => {
        if (child.exitCode === null) child.kill()
        await closed
      })

      const ready = await vi.waitFor(
        () => {
          if (launchError) throw launchError
          const raw = readFileSync(log, 'utf8').match(/PERSPECTRA_UNITY_LAB_READY (\{[^\r\n]+\})/)?.[1]
          expect(raw, 'Unity Player must announce a loopback port in its own log').toBeDefined()
          return JSON.parse(raw!) as { port: number; pid: number }
        },
        { timeout: 20000, interval: 100 },
      )
      expect(ready.pid).toBe(child.pid)
      let sequence = 0
      function command<T>(method: string, fields: WorldJsonObject = {}): Promise<T> {
        return new Promise((done, reject) => {
          const socket = createConnection({ host: '127.0.0.1', port: ready.port })
          const lines = createInterface({ input: socket })
          const id = ++sequence
          const finish = () => {
            lines.close()
            socket.destroy()
          }
          socket.setTimeout(5000, () => {
            finish()
            reject(new Error('Unity control timed out: ' + method))
          })
          socket.on('error', error => {
            finish()
            reject(error)
          })
          socket.on('close', () => reject(new Error('Unity control disconnected: ' + method)))
          socket.once('connect', () => socket.write(JSON.stringify({ id, token, method, ...fields }) + '\n'))
          lines.once('line', line => {
            finish()
            try {
              const reply = JSON.parse(line)
              expect(reply, method).toMatchObject({ id, ok: true })
              done(reply.data)
            } catch (error) {
              reject(error)
            }
          })
        })
      }
      const inspect = () => command<Inspection>('inspect')
      const delivery = (key: 'jobs' | 'observations', id: string, states: string[]) =>
        vi.waitFor(
          async () => {
            const rows = (await inspect())[key]
            const row = rows.find(row => ('actionId' in row ? row.actionId : row.id) === id)
            expect(row?.deliveries).toEqual(states)
          },
          { timeout: 5000, interval: 75 },
        )

      vi.stubEnv('PERSPECTRA_UNITY_LAB_PORT', String(ready.port))
      vi.stubEnv('PERSPECTRA_UNITY_LAB_TOKEN', token)
      cleanup.push(() => {
        vi.unstubAllEnvs()
      })
      const model = await startDecisionStub()
      cleanup.push(model.close)
      const calls: { actor: string; context: WorldJsonObject }[] = []
      let queue = false
      model.decide = (actor, input) => {
        calls.push({ actor, context: input.context as WorldJsonObject })
        if (!queue || actor !== ally) return { decision: 'abstain' }
        queue = false
        return queueDecision as WorldJsonObject
      }
      async function open() {
        const plugins = await loadHostPlugins([
          {
            id: 'unity-bridge-lab',
            enabled: true,
            nativeAllowed: true,
            path: resolve('examples/host-plugins/unity-bridge-lab.mjs'),
          },
        ])
        const runtime = await WorldHostRuntime.create({
          packPath,
          dataDirectory,
          models: model.models,
          capabilities: plugins.capabilities,
        })
        const httpToken = randomBytes(32).toString('hex')
        const server = createHostServer(runtime, httpToken)
        const close = async () => {
          if (server.listening) {
            const closed = new Promise<void>(done => server.close(() => done()))
            server.closeAllConnections()
            await closed
          }
          await runtime.close()
          await plugins.close()
        }
        cleanup.push(close)
        await new Promise<void>((done, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', done)
        })
        const address = server.address() as { port: number }
        async function call(route: string, body?: Record<string, unknown>) {
          const response = await fetch('http://127.0.0.1:' + address.port + route, {
            method: body ? 'POST' : 'GET',
            signal: AbortSignal.timeout(20000),
            headers: { 'x-playtest-token': httpToken, 'content-type': 'application/json' },
            ...(body ? { body: JSON.stringify(body) } : {}),
          })
          const result = await response.json()
          expect(response.ok, route + ': ' + JSON.stringify(result).slice(0, 800)).toBe(true)
          return result
        }
        return {
          runtime,
          close,
          call,
          wait: () => call('/api/perform', wait),
          say: (id: string, text: string) =>
            call('/api/submit', {
              text: '/act speak ' + JSON.stringify({ text, scope: 'direct', addresseeIds: [id] }),
            }),
        }
      }
      const first = await open()
      const pulseText = 'Unity lamp flashed.'
      const signalText = 'Unity 控制台响了一声。'
      function sources(runtime: WorldHostRuntime, id: string) {
        const store = new WorldStore(join(dataDirectory, 'world.sqlite'))
        const memory = new AuthorizedSourceStore(join(dataDirectory, 'unity-lab-sources.sqlite'), store)
        try {
          const character = brandId(id, 'CharacterId')
          const head = store.head(runtime.address).headSeq
          memory.catchUp(runtime.address, character, head)
          return memory.sources(runtime.address, character, head).map(source => source.text)
        } finally {
          memory.close()
          store.close()
        }
      }

      expect(await inspect()).toMatchObject({ unity: true, pid: ready.pid, queueRequests: 0, lampFlashes: 0 })
      queue = true
      await first.say(ally, '请排队让 Unity 闪一次灯。')
      const queued = await inspect()
      expect(queued).toMatchObject({ queueRequests: 1, lampFlashes: 0, jobs: [{ phase: 'queued', executions: 0 }] })
      const actionId = queued.jobs[0]!.actionId
      const beforeReceipt = calls.length
      await command('settle', { actionId, outcome: 'applied', wakeCharacter: true })
      await delivery('jobs', actionId, ['accepted'])
      expect(await inspect()).toMatchObject({ queueRequests: 1, lampFlashes: 1 })
      expect(calls).toHaveLength(beforeReceipt)
      await first.wait()
      expect(calls.slice(beforeReceipt).map(call => call.actor)).toEqual([ally])
      expect(calls.at(-1)?.context.stimulus).toEqual([
        {
          content: {
            eventNotice: expect.stringContaining(pulseText),
            externalObservationType: 'perspectra.action-receipt@1',
          },
        },
      ])
      expect(sources(first.runtime, ally).filter(text => text.includes(pulseText))).toHaveLength(1)
      expect(sources(first.runtime, player).join('\n')).not.toContain(pulseText)
      expect(sources(first.runtime, friend).join('\n')).not.toContain(pulseText)

      const beforeObservation = calls.length
      await command('send-observation', { observationId: 'unity-quiet', requestWake: false })
      await delivery('observations', 'unity-quiet', ['accepted'])
      await first.wait()
      expect(calls).toHaveLength(beforeObservation)
      expect(sources(first.runtime, ally).filter(text => text.includes(signalText))).toHaveLength(1)
      expect(sources(first.runtime, friend).join('\n')).not.toContain(signalText)

      await command('send-observation', { observationId: 'unity-wake', requestWake: true })
      await delivery('observations', 'unity-wake', ['accepted'])
      expect(calls).toHaveLength(beforeObservation)
      await first.wait()
      expect(calls.slice(beforeObservation).map(call => call.actor)).toEqual([ally])
      expect(calls.at(-1)?.context.stimulus).toEqual([
        { content: { eventNotice: signalText + ' [unity-wake]', externalObservationType: expect.any(String) } },
      ])
      expect(JSON.stringify(calls.at(-1)?.context.history)).toContain(signalText + ' [unity-wake]')
      expect(sources(first.runtime, ally).filter(text => text.includes(signalText))).toHaveLength(2)

      await first.close()
      const reopened = await open()
      const beforeReplay = calls.length
      await command('replay', { actionId })
      await delivery('jobs', actionId, ['accepted', 'duplicate'])
      await command('send-observation', { observationId: 'unity-wake', requestWake: true })
      await delivery('observations', 'unity-wake', ['accepted', 'duplicate'])
      await reopened.wait()
      expect(calls).toHaveLength(beforeReplay)
      expect(await inspect()).toMatchObject({
        pid: ready.pid,
        queueRequests: 1,
        lampFlashes: 1,
        jobs: [{ executions: 1 }],
      })
      expect(sources(reopened.runtime, ally).filter(text => text.includes(pulseText))).toHaveLength(1)
      expect(sources(reopened.runtime, ally).filter(text => text.includes(signalText))).toHaveLength(2)
      expect(sources(reopened.runtime, friend).join('\n')).not.toMatch(/Unity lamp flashed|Unity 控制台响了一声/)
      const final = await inspect()
      console.log('Unity bridge verified', {
        pid: final.pid,
        flashes: final.lampFlashes,
        receiptDeliveries: final.jobs[0]!.deliveries,
        observationDeliveries: final.observations.map(row => row.deliveries),
        receiptWakeCalls: 1,
        observationWakeCalls: 1,
      })
    } finally {
      const errors = []
      for (const close of cleanup.reverse()) {
        try {
          await close()
        } catch (error) {
          errors.push(error)
        }
      }
      if (errors.length) throw new AggregateError(errors, 'Unity bridge cleanup failed')
    }
  },
  120_000,
)
