import { packFixture } from '../support/pack-fixture.ts'
import { WorldStore } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, it, vi } from 'vitest'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { startDecisionStub } from '../support/decision-inputs.ts'

const ally = 'character:companion',
  friend = 'character:friend'
const wait = { actionType: 'interact', parameters: { definitionRef: { id: 'host:wait', version: 1 } } } as const
interface Inspect {
  pid: number
  appliedCount: number
  queueRequests: number
  jobs: { actionId: string; phase: string; executions: number; deliveries: string[] }[]
}

it('settles async actions from a standalone external process without asking it to act twice', async () => {
  const cleanup: (() => void | Promise<void>)[] = []
  try {
    const root = mkdtempSync(join(tmpdir(), 'external-receipt-process-'))
    cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
    const packPath = join(root, 'pack')
    cpSync(packFixture('plugin-capabilities-demo'), packPath, { recursive: true })
    const declarationPath = join(packPath, 'plugins.json')
    const declaration = JSON.parse(readFileSync(declarationPath, 'utf8'))
    const module = declaration.modules[0]
    module.characters.push(friend)
    module.capabilities[0] = {
      id: 'receipt-lab',
      version: '0.1.0',
      required: true,
      config: {},
      asyncReceipts: [{ method: 'queue', wakeCharacter: true }],
    }
    writeFileSync(declarationPath, JSON.stringify(declaration))
    const script = join(packPath, 'plugins/greetings.js')
    writeFileSync(
      script,
      readFileSync(script, 'utf8')
        .replaceAll("capability: 'demo-device'", "capability: 'receipt-lab'")
        .replace("method: 'confirm'", "method: 'queue'"),
    )
    const token = randomBytes(32).toString('hex')
    const child = spawn(process.execPath, [resolve('examples/host-plugins/receipt-lab/program.mjs')], {
      env: {
        SystemRoot: process.env.SystemRoot,
        PERSPECTRA_RECEIPT_LAB_TOKEN: token,
        PERSPECTRA_RECEIPT_LAB_PORT: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stderr = ''
    child.stderr.on('data', chunk => {
      stderr += String(chunk)
    })
    const exited = new Promise<void>(done => child.once('close', () => done()))
    cleanup.push(async () => {
      child.kill()
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          exited,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Device did not exit after termination')), 5000)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    })
    const ready = await new Promise<{ port: number; pid: number }>((done, reject) => {
      const lines = createInterface({ input: child.stdout })
      const timer = setTimeout(() => {
        lines.close()
        reject(new Error('Device startup timed out'))
      }, 5000)
      const fail = (error: Error) => {
        clearTimeout(timer)
        lines.close()
        reject(error)
      }
      child.once('error', fail)
      child.once('exit', code => fail(new Error('Device exited ' + code + ': ' + stderr.slice(-500))))
      lines.once('line', line => {
        clearTimeout(timer)
        lines.close()
        try {
          done(JSON.parse(line))
        } catch (error) {
          reject(error)
        }
      })
    })
    expect(ready.pid).toBe(child.pid)
    let sequence = 0
    const command = <T>(method: string, fields: WorldJsonObject = {}) =>
      new Promise<T>((done, reject) => {
        const socket = createConnection({ host: '127.0.0.1', port: ready.port })
        const lines = createInterface({ input: socket })
        const id = ++sequence
        const finish = () => {
          lines.close()
          socket.destroy()
        }
        socket.setTimeout(5000, () => {
          finish()
          reject(new Error('Operator call timed out: ' + method))
        })
        socket.on('error', error => {
          finish()
          reject(error)
        })
        socket.once('end', () => reject(new Error('Device disconnected: ' + method)))
        socket.once('connect', () => socket.write(JSON.stringify({ id, token, method, ...fields }) + '\n'))
        lines.once('line', line => {
          finish()
          try {
            const response = JSON.parse(line)
            expect(response).toMatchObject({ id, ok: true })
            done(response.data)
          } catch (error) {
            reject(error)
          }
        })
      })
    const inspect = () => command<Inspect>('inspect')
    const delivered = (actionId: string, deliveries: string[]) =>
      vi.waitFor(
        async () => {
          expect((await inspect()).jobs.find(job => job.actionId === actionId)?.deliveries).toEqual(deliveries)
        },
        { timeout: 5000, interval: 50 },
      )
    vi.stubEnv('PERSPECTRA_RECEIPT_LAB_TOKEN', token)
    vi.stubEnv('PERSPECTRA_RECEIPT_LAB_PORT', String(ready.port))
    cleanup.push(() => {
      vi.unstubAllEnvs()
    })
    const model = await startDecisionStub()
    cleanup.push(() => model.close())
    const calls: { actor: string; context: WorldJsonObject }[] = []
    let queue = false
    model.decide = (actor, input) => {
      calls.push({ actor, context: input.context as WorldJsonObject })
      if (!queue || actor !== ally) return { decision: 'abstain' }
      queue = false
      return {
        decision: 'perform',
        actionType: 'interact',
        parameters: {
          targetRef: { kind: 'character', id: ally },
          bindingId: 'status',
          definitionRef: { id: 'status:greetings-queue', version: 1 },
          arguments: {},
        },
      }
    }
    const dataDirectory = join(root, 'data')
    async function open() {
      const plugins = await loadHostPlugins([
        {
          id: 'receipt-lab',
          enabled: true,
          nativeAllowed: true,
          path: resolve('examples/host-plugins/receipt-lab.mjs'),
        },
      ])
      cleanup.push(() => plugins.close())
      expect(plugins.skipped).toEqual([])
      const runtime = await WorldHostRuntime.create({
        packPath,
        dataDirectory,
        capabilities: plugins.capabilities,
        models: model.models,
      })
      cleanup.push(() => runtime.close())
      return {
        runtime,
        close: async () => {
          await runtime.close()
          await plugins.close()
        },
      }
    }
    const say = (runtime: WorldHostRuntime, actor: string, msg: string) =>
      runtime.submit('/act speak ' + JSON.stringify({ text: msg, scope: 'direct', addresseeIds: [actor] }))
    const first = await open()
    queue = true
    await say(first.runtime, ally, 'Queue this first device action.')
    queue = true
    await say(first.runtime, ally, 'Queue this second device action.')
    const queued = await inspect()
    expect(queued).toMatchObject({ pid: ready.pid, queueRequests: 2, appliedCount: 0 })
    expect(queued.jobs.map(job => job.phase)).toEqual(['queued', 'queued'])
    const applied = queued.jobs[0]!.actionId,
      skipped = queued.jobs[1]!.actionId
    expect(applied).not.toBe(skipped)
    let before = calls.length
    await command('settle', { actionId: applied, outcome: 'applied', wakeCharacter: true })
    await delivered(applied, ['accepted'])
    expect(calls).toHaveLength(before)
    await first.runtime.perform(wait)
    expect(calls.slice(before).map(call => call.actor)).toEqual([ally])
    expect(calls.at(-1)!.context.stimulus).toEqual([
      {
        content: {
          eventNotice: expect.stringContaining('Receipt lab pulse applied.'),
          externalObservationType: 'perspectra.action-receipt@1',
        },
      },
    ])
    expect(JSON.stringify(calls.at(-1)!.context.history)).toContain('Receipt lab pulse applied.')
    await first.close()
    await command('settle', { actionId: skipped, outcome: 'not-executed' })
    expect((await inspect()).jobs.find(job => job.actionId === skipped)).toMatchObject({
      phase: 'not-executed',
      executions: 0,
      deliveries: [],
    })
    const reopened = await open()
    before = calls.length
    await command('replay', { actionId: applied })
    await delivered(applied, ['accepted', 'duplicate'])
    await command('replay', { actionId: skipped })
    await delivered(skipped, ['accepted'])
    await reopened.runtime.perform(wait)
    expect(calls).toHaveLength(before)
    await say(reopened.runtime, friend, 'Can you tell me what happened?')
    expect(calls.at(-1)?.actor).toBe(friend)
    expect(JSON.stringify(calls.at(-1)?.context)).not.toMatch(
      /Receipt lab pulse applied|Receipt lab pulse did not execute|perspectra\.action-receipt@1/,
    )
    const final = await inspect()
    expect(final).toMatchObject({
      pid: ready.pid,
      queueRequests: 2,
      appliedCount: 1,
      jobs: [
        { actionId: applied, phase: 'applied', executions: 1, deliveries: ['accepted', 'duplicate'] },
        { actionId: skipped, phase: 'not-executed', executions: 0, deliveries: ['accepted'] },
      ],
    })
    const store = new WorldStore(join(reopened.runtime.dataDirectory, 'world.sqlite'))
    try {
      const outcomes = store.readEvents(reopened.runtime.address).flatMap(event => {
        if (event.eventType !== 'observation.upsert') return []
        const value = (event.data as WorldJsonObject).value as WorldJsonObject
        const content = value.content as WorldJsonObject
        return content.externalObservationType === 'perspectra.action-receipt@1'
          ? [{ actor: value.observerId, text: content.eventNotice }]
          : []
      })
      expect(outcomes).toEqual([
        { actor: ally, text: expect.stringContaining('Receipt lab pulse applied.') },
        { actor: ally, text: expect.stringContaining('Receipt lab pulse did not execute.') },
      ])
    } finally {
      store.close()
    }
  } finally {
    const errors: unknown[] = []
    for (const close of cleanup.reverse()) {
      try {
        await close()
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length) throw new AggregateError(errors, 'External receipt test cleanup failed')
  }
}, 60_000)
