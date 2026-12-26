import { packFixture } from '../support/pack-fixture.ts'
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { createChatServer } from '../support/fake-provider.ts'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { PlayerView } from '@perspectra/frontend'
import { expect, it } from 'vitest'
import { carrierClient, type CarrierGrant } from '../support/carrier-client.ts'

it('loads capability plugins through both source and bundled host entries and exposes real player actions', async () => {
  const carrierToken = randomBytes(32).toString('hex')
  const pack = 'plugin-capabilities-demo',
    plugin = 'demo-device'
  await mkdir('.tmp', { recursive: true })
  const directory = await mkdtemp(resolve('.tmp/capability-plugin-entry-'))
  // Outside the repository, where a bare import finds no node_modules; it fails to apply on a second Cordis.
  const outside = await mkdtemp(join(tmpdir(), 'perspectra-plugin-entry-'))
  const outsidePlugin = join(outside, 'host-cordis.mjs')
  const shutdownMarker = join(outside, 'shutdown.log')
  await writeFile(
    outsidePlugin,
    `import { Context, Service } from '@deepseek-ai/cordis'
import { appendFileSync } from 'node:fs'
export const hostApi = '2.0'
class Marker extends Service { constructor(ctx) { super(ctx, 'marker') } }
export default async function (ctx) {
  if (!(ctx instanceof Context)) throw new Error('plugin received a second copy of Cordis')
  const root = ctx[Context.root]
  if (!(root instanceof Context) || root === ctx || root[Context.root] !== root)
    throw new Error('plugin could not resolve its host root')
  const signal = ctx.fiber.signal
  if (!(signal instanceof AbortSignal) || signal.aborted)
    throw new Error('plugin did not receive a live Fiber signal')
  const result = await ctx.fiber.task(() => Promise.resolve('ready'))
  if (result !== 'ready') throw new Error('plugin Fiber task did not complete')
  ctx.effect(() => () => {
    appendFileSync(new URL('./shutdown.log', import.meta.url), (signal.aborted ? 'aborted' : 'active') + '\\n')
  })
  new Marker(ctx)
}
`,
  )
  await writeFile(
    join(outside, 'host-cordis.plugin.json'),
    JSON.stringify({
      id: 'host-cordis',
      name: 'Cordis identity fixture',
      version: '1.0.0',
      services: [],
    }),
  )
  const model = createChatServer((request, response) => {
    request.resume()
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ message: { content: '{"decision":"abstain"}' } }))
    })
  })
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  try {
    const entry = join(directory, 'backend.mjs')
    await build({
      entryPoints: ['apps/host/src/runtime/web-entry.ts'],
      outfile: entry,
      bundle: true,
      platform: 'node',
      target: 'node24',
      format: 'esm',
      banner: {
        js: 'import { createRequire as __backendRequire } from "node:module"; const require = __backendRequire(import.meta.url);',
      },
      logLevel: 'silent',
    })
    await cp('packages/frontend/assets', join(directory, 'frontend-assets'), { recursive: true })
    for (const layout of ['source', 'built']) {
      const child = spawn(
        process.execPath,
        [
          ...(layout === 'source' ? ['--import', 'tsx', resolve('apps/host/src/runtime/web-entry.ts')] : [entry]),
          '--memory-none',
          '--pack',
          packFixture(pack),
          '--data-dir',
          join(directory, layout),
        ],
        {
          cwd: resolve('.'),
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
          env: {
            ...process.env,
            PERSPECTRA_ROLE_MODELS: undefined,
            PERSPECTRA_CARRIER_TOKEN: layout === 'built' ? carrierToken : undefined,
            PERSPECTRA_CARRIER_SCOPE:
              layout === 'built'
                ? JSON.stringify({
                    permissions: ['view', 'capabilities'],
                    capabilities: [
                      {
                        id: 'additional-device',
                        version: '1.0.0',
                        methods: {
                          query: { effect: 'read', arguments: { type: 'object' }, result: { type: 'object' } },
                        },
                      },
                    ],
                  })
                : undefined,
            PERSPECTRA_MODEL_KEYS: undefined,
            PERSPECTRA_PRESET_ROOT: undefined,
            PERSPECTRA_MODEL_ENDPOINT:
              'http://127.0.0.1:' + (model.address() as AddressInfo).port + '/v1/chat/completions',
            PERSPECTRA_MODEL: 'fixture',
            PERSPECTRA_HOST_PLUGINS: JSON.stringify([
              {
                id: plugin,
                enabled: true,
                nativeAllowed: true,
                path: resolve('examples/host-plugins/' + plugin + '.mjs'),
              },
              { id: 'host-cordis', enabled: true, nativeAllowed: true, path: outsidePlugin },
            ]),
          },
        },
      )
      let errors = ''
      child.stderr!.on('data', chunk => {
        errors += String(chunk)
      })
      try {
        const ready = await new Promise<{
          port: number
          token: string
          skippedPlugins: unknown
          carrierBridge?: CarrierGrant
        }>((done, reject) => {
          const timer = setTimeout(() => reject(new Error('Host startup timed out: ' + errors.slice(-1000))), 30_000)
          child.once('error', error => {
            clearTimeout(timer)
            reject(error)
          })
          child.once('exit', () => {
            clearTimeout(timer)
            reject(new Error('Host exited before ready: ' + errors.slice(-1000)))
          })
          child.on('message', value => {
            const message = value as {
              type: string
              port: number
              token: string
              message?: string
              skippedPlugins: unknown
              carrierBridge?: CarrierGrant
            }
            if (message.type === 'ready') {
              clearTimeout(timer)
              done(message)
            }
            if (message.type === 'startup-error') {
              clearTimeout(timer)
              reject(new Error(message.message))
            }
          })
        })
        expect(ready.skippedPlugins).toEqual([])
        if (layout === 'source') expect(ready.carrierBridge).toBeUndefined()
        else {
          expect(ready.carrierBridge).toBeDefined()
          const peer = (await carrierClient(ready.carrierBridge!, carrierToken, {
            hello: { capabilities: ['additional-device@1.0.0'] },
          }))!
          try {
            expect((await peer.wait('session.ready')).capabilities).toEqual([
              { id: 'additional-device', version: '1.0.0', registered: true, online: false },
            ])
            expect(await peer.wait('view.snapshot')).toMatchObject({ version: 1, view: { status: 'ready' } })
          } finally {
            peer.socket.terminate()
            await peer.close
          }
        }
        const url = 'http://127.0.0.1:' + ready.port
        const headers = { 'x-playtest-token': ready.token, 'content-type': 'application/json' }
        const view = async () => {
          const response = await fetch(url + '/frontend-api/v1/view', { headers, signal: AbortSignal.timeout(10000) })
          expect(response.status).toBe(200)
          return (await response.json()) as PlayerView
        }
        const initial = await view()
        const init = await fetch(url + '/frontend-api/v1/init', { headers }).then(r => r.json())
        expect(init.canSave).toBe(false)
        expect(init.capabilities).not.toContain('regenerate')
        const option = initial.actions.find(a => a.label === '请求设备确认')!
        expect(option).toBeDefined()
        const performed = await fetch(url + '/api/perform', {
          method: 'POST',
          headers,
          body: JSON.stringify(option.action),
          signal: AbortSignal.timeout(20000),
        })
        expect(performed.status).toBe(200)
        const next = await view()
        expect(JSON.stringify(next)).toContain('设备已确认你的招呼')
        expect(JSON.stringify(next)).not.toContain('character:friend 的确认次数')
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = once(child, 'exit')
          if (child.connected) child.send({ type: 'shutdown' }, () => {})
          await exited
        }
      }
      expect(child.exitCode, errors).toBe(0)
      expect(await readFile(shutdownMarker, 'utf8')).toBe(layout === 'source' ? 'aborted\n' : 'aborted\naborted\n')
    }
  } finally {
    model.closeAllConnections()
    await new Promise<void>(done => model.close(() => done()))
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    await rm(outside, { recursive: true, force: true })
  }
}, 90_000)
