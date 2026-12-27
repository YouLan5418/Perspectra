import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { loadPackWeb } from '../../apps/host/src/runtime/pack-frontend.ts'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'
import { packFixture } from '../support/pack-fixture.ts'

it.each([
  'shutdown',
  'startup-error',
  'close-error',
  'close-timeout',
  'shutdown-during-bind',
  'signal-during-trusted-bind',
] as const)('cleans up Web Host on %s', async scenario => {
  const pack = packFixture('hand-in-hand')
  const directory = resolve(pack, '..', 'web-shutdown', scenario)
  const plugin = resolve(directory, 'fixture.mjs')
  const inFlight = scenario === 'shutdown'
  const timeout = scenario === 'close-timeout'
  await mkdir(directory, { recursive: true })
  await writeFile(
    plugin,
    `import { appendFile } from 'node:fs/promises'
import { appendFileSync } from 'node:fs'
const events = new URL('./events.log', import.meta.url)
export const hostApi = '2.8'
export default function(ctx) {
  let available = true
  let requested = false
  ctx.effect(() => () => {
    available = false
    appendFileSync(events, 'host-closed\\n')
  })
  ctx.effect(() => ctx.llm.registerTransport({
    id: 'shutdown-fixture', version: '1.0.0',
    open: async () => ({
      model: 'fixture', schemaMode: 'native',
      async send(_id, _call, signal) {
        if (${inFlight} && !requested) {
          requested = true
          return new Promise((_, reject) => {
            signal.addEventListener('abort', () => {
              appendFileSync(events, 'model-cancelled: ' + available + '\\n')
              reject(signal.reason)
            }, { once: true })
            process.send({ type: 'fixture-model-started' })
          })
        }
        return { value: { decision: 'abstain' } }
      },
      async close() {
        await appendFile(events, 'world-close: ' + available + '\\n')
        if (${timeout}) await new Promise(() => {})
        await appendFile(events, 'world-closed: ' + available + '\\n')
      },
    }),
  }))
}`,
  )
  await writeFile(
    resolve(directory, 'fixture.plugin.json'),
    JSON.stringify({ id: 'shutdown-fixture', name: 'Shutdown fixture', version: '1.0.0', services: ['llm'] }),
  )

  const failStartup = scenario === 'startup-error'
  const failClose = scenario === 'close-error'
  const signalDuringBind = scenario === 'signal-during-trusted-bind'
  const stopDuringBind = signalDuringBind || scenario === 'shutdown-during-bind'
  const preload = resolve(directory, 'preload.mjs')
  let approvedFrontend: string | undefined
  if (signalDuringBind) {
    const frontend = resolve(pack, 'frontend')
    await mkdir(frontend, { recursive: true })
    await writeFile(resolve(frontend, 'theme.css'), 'body { color: inherit }')
    approvedFrontend = (await loadPackWeb(pack))!.digest
  }
  if (failClose) {
    const runtime = pathToFileURL(resolve('apps/host/src/runtime/tail-runtime.ts')).href
    await writeFile(
      preload,
      `import { TailRoundRuntime } from ${JSON.stringify(runtime)}
const close = TailRoundRuntime.prototype.close
TailRoundRuntime.prototype.close = async function() {
  await close.call(this)
  throw new Error('fixture world close failure')
}
`,
    )
  } else if (stopDuringBind) {
    await writeFile(
      preload,
      `import { Server } from 'node:http'
const bind = Server.prototype.listen
const servers = new Set()
Server.prototype.listen = function(...args) {
  const pending = !servers.has(this) && servers.size === ${signalDuringBind ? 1 : 0}
  servers.add(this)
  if (!pending) return bind.apply(this, args)
  const release = message => {
    if (message?.type !== 'fixture-release-bind') return
    process.off('message', release)
    if (${signalDuringBind}) process.emit('SIGTERM')
    bind.apply(this, args)
  }
  process.on('message', release)
  process.send({ type: 'fixture-binding' })
  return this
}
`,
    )
  }
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      ...(failClose || stopDuringBind ? ['--import', pathToFileURL(preload).href] : []),
      'apps/host/src/runtime/web-entry.ts',
      '--memory-none',
      '--pack',
      pack,
      '--data-dir',
      directory,
    ],
    {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('PERSPECTRA_'))),
        PERSPECTRA_MODEL_ENDPOINT: 'http://127.0.0.1:9/v1/chat/completions',
        PERSPECTRA_MODEL: 'fixture',
        PERSPECTRA_FRONTEND_APPROVED_SHA256: approvedFrontend,
        PERSPECTRA_HOST_PLUGINS: JSON.stringify([
          { id: 'shutdown-fixture', path: plugin, nativeAllowed: true, enabled: true },
        ]),
        ...(failStartup && {
          PERSPECTRA_EXTERNAL_TOKEN: randomBytes(32).toString('hex'),
          PERSPECTRA_EXTERNAL_SCOPE: JSON.stringify({
            characterIds: ['character:nonexistent'],
            operations: ['request-character'],
          }),
        }),
      },
    },
  )
  const closed = once(child, 'close')
  let stderr = ''
  child.stderr?.on('data', chunk => (stderr += String(chunk)))
  const messages: string[] = []
  let startupError: unknown
  let submitState = 'not sent'
  child.on('message', message => {
    if (!message || typeof message !== 'object' || !('type' in message) || typeof message.type !== 'string') return
    messages.push(message.type)
    if (message.type === 'startup-error' && 'message' in message) startupError = message.message
    if (message.type === 'fixture-binding') {
      if (!signalDuringBind) child.send({ type: 'shutdown' })
      child.send({ type: 'fixture-release-bind' })
    } else if (message.type === 'ready' && inFlight) {
      if (
        !('port' in message) ||
        typeof message.port !== 'number' ||
        !('token' in message) ||
        typeof message.token !== 'string'
      )
        return
      submitState = 'in flight'
      void fetch(`http://127.0.0.1:${message.port}/api/submit`, {
        method: 'POST',
        headers: { 'x-playtest-token': message.token, 'content-type': 'application/json' },
        body: JSON.stringify({ text: '你好。' }),
      }).then(
        response => (submitState = String(response.status)),
        (error: unknown) => (submitState = String(error instanceof Error ? error.cause : error)),
      )
    } else if (message.type === 'ready' || message.type === 'fixture-model-started') {
      child.send({ type: 'shutdown' })
      child.send({ type: 'shutdown' })
    }
  })

  try {
    const [exitCode] = await once(child, 'close', { signal: AbortSignal.timeout(25_000) }).catch((error: unknown) => {
      throw new Error(`Web Host exit deadline, IPC ${messages.join(', ')}, submit ${submitState}\n${stderr}`, {
        cause: error,
      })
    })
    expect
      .soft(messages, stderr)
      .toEqual(
        stopDuringBind
          ? ['fixture-binding']
          : inFlight
            ? ['ready', 'fixture-model-started']
            : [failStartup ? 'startup-error' : 'ready'],
      )
    expect.soft(exitCode, stderr).toBe(failStartup || failClose ? 1 : 0)
    if (failStartup) expect(startupError).toBe('External interface scope must name declared model-controlled NPCs')
    if (failClose) expect(stderr).toContain('本机试玩页关闭失败： fixture world close failure')
    if (timeout) expect(stderr).toMatch(/\[世界实例\] 资源 .+ 清理超时。/)
    expect((await readFile(resolve(directory, 'events.log'), 'utf8')).trim().split('\n')).toEqual([
      ...(inFlight ? ['model-cancelled: true'] : []),
      'world-close: true',
      ...(timeout ? [] : ['world-closed: true']),
      'host-closed',
    ])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  }
})

it('lets Launcher finish world and host cleanup after two world providers time out', async () => {
  const pack = packFixture('hand-in-hand')
  const directory = resolve(pack, '..', 'launcher-stop-timeouts')
  const plugin = resolve(directory, 'fixture.mjs')
  await mkdir(directory, { recursive: true })
  await writeFile(
    plugin,
    `import { appendFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
const events = new URL('./events.log', import.meta.url)
const record = step => appendFileSync(events, step + '\\n')
const hang = step => {
  record(step)
  return new Promise(() => {})
}
const version = '1.0.0'
export const hostApi = '2.8'
export default function(ctx) {
  ctx.effect(() => () => record('host-closed'))
  ctx.effect(() => ctx.scheduler.register({
    id: 'fixture-scheduler', version,
    open: async () => ({
      run: async () => ({calls: 0, wave: 0, terminalReason: 'quiescent', activations: []}),
      close: () => hang('scheduler-close'),
    }),
  }))
  ctx.effect(() => ctx.knowledge.register({
    id: 'fixture-knowledge', version,
    open: async () => ({select: () => undefined, close: () => hang('knowledge-close')}),
  }))
  ctx.effect(() => ctx.llm.registerTransport({
    id: 'fixture-transport', version,
    open: async () => ({
      model: 'fixture', schemaMode: 'native', send: async () => ({value: {decision: 'abstain'}}),
      async close() {
        // Simulate a bounded transport flush after the later providers have timed out.
        record('transport-flushing')
        await delay(1_000)
        record('transport-closed')
      },
    }),
  }))
}`,
  )
  await writeFile(
    resolve(directory, 'fixture.plugin.json'),
    JSON.stringify({
      id: 'launcher-stop-fixture',
      name: 'Launcher stop fixture',
      version: '1.0.0',
      services: ['llm', 'knowledge', 'scheduler'],
    }),
  )

  vi.stubEnv('PERSPECTRA_RUNTIME_ROOT', undefined)
  const launcher = new LauncherCore(resolve('.'), resolve(directory, 'launcher'))
  try {
    await launcher.initialize()
    const connection = {
      id: randomUUID(),
      name: 'Fixture',
      protocol: 'openai',
      endpoint: 'http://127.0.0.1:9/v1/chat/completions',
    }
    await launcher.handle({ operation: 'connection-save', connection })
    await launcher.handle({ operation: 'load', path: pack })
    await launcher.handle({
      operation: 'create',
      packageId: launcher.snapshot().packs[0]!.id,
      name: 'Fixture',
      models: { decision: { connectionId: connection.id, model: 'fixture' } },
    })
    await launcher.handle({
      operation: 'preferences',
      theme: 'system',
      largeText: false,
      memoryNone: true,
      hostPlugins: [{ id: 'launcher-stop-fixture', path: plugin, nativeAllowed: true, enabled: true }],
    })
    await launcher.handle({ operation: 'start', instanceId: launcher.snapshot().instances[0]!.id })
    expect(launcher.snapshot().core.state).toBe('running')
    await launcher.handle({ operation: 'stop' })
    expect(launcher.snapshot().core.state).toBe('idle')
    expect((await readFile(resolve(directory, 'events.log'), 'utf8')).trim().split('\n')).toEqual([
      'scheduler-close',
      'knowledge-close',
      'transport-flushing',
      'transport-closed',
      'host-closed',
    ])
  } finally {
    vi.unstubAllEnvs()
    await launcher.close()
  }
}, 45_000)
