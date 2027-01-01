import { packFixture } from '../support/pack-fixture.ts'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { build } from 'esbuild'
import { backendBundleOptions } from '../../scripts/build/backend-bundle-options.ts'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import { brandId, type WorldAddress } from '@perspectra/sdk/contracts'
import { startExternalInterface } from '../../apps/host/src/runtime/external-interface.ts'
import { startStubModel, stubRoleModels } from '../support/stub-model.ts'

const exec = promisify(execFile)
const rootPath = '/external/v1'
const requestPath = rootPath + '/characters/requests'
const capsPath = rootPath + '/capabilities'
const ally = 'character:companion'
const friend = 'character:friend'
const publicText = '这是玩家可见的新对白。'
const privateText = '这是只给澄的秘密。'
const program = resolve('apps/host/src/runtime/web-entry.ts')
const client = resolve('scripts/external-interface.mjs')
const pack = packFixture('plugin-capabilities-demo')
const callEnv = {
  SystemRoot: process.env.SystemRoot,
  PATH: process.env.PATH,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  USERPROFILE: process.env.USERPROFILE,
  LOCALAPPDATA: process.env.LOCALAPPDATA,
}
interface Ready {
  type: 'ready'
  port: number
  token: string
  externalInterface?: { port: number; instanceId: string }
}
function waitReady(child: ChildProcess) {
  return new Promise<Ready>((done, fail) => {
    let diagnostics = ''
    child.stderr?.on('data', chunk => {
      diagnostics = (diagnostics + String(chunk)).slice(-1200)
    })
    const timeout = setTimeout(() => fail(new Error('Host did not report ready: ' + diagnostics)), 25_000)
    function ready(message: unknown) {
      const data = message as Ready | { type: 'startup-error'; message: string }
      if (data.type === 'ready') {
        clearTimeout(timeout)
        done(data)
      } else if (data.type === 'startup-error') {
        clearTimeout(timeout)
        fail(new Error(data.message))
      }
    }
    child.on('message', ready)
    child.once('error', error => {
      clearTimeout(timeout)
      fail(error)
    })
    child.once('exit', () => {
      clearTimeout(timeout)
      fail(new Error('Host exited before ready: ' + diagnostics))
    })
  })
}

it('uses a distinct host-scoped grant and lets an independent native client query one turn without replay', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'perspectra-external-api-'))
  const model = await startStubModel()
  const children: ChildProcess[] = []
  let bundleDirectory: string | undefined
  const calls: string[] = []
  let modelUnavailable = false
  model.decide = actor => {
    calls.push(actor)
    if (modelUnavailable) throw new Error('fixture model unavailable')
    if (actor === friend)
      return {
        decision: 'publish',
        scope: 'direct',
        addresseeIds: [ally],
        segments: [{ type: 'speech', text: privateText }],
      }
    return { decision: 'publish', segments: [{ type: 'speech', text: publicText }] }
  }
  const sameStoryData = join(directory, 'active')
  async function launch(dataDir: string, config?: { token: string; operations: string[] }, bundledEntry?: string) {
    const child = spawn(
      process.execPath,
      [
        ...(bundledEntry ? [bundledEntry] : ['--import', 'tsx', program]),
        '--memory-none',
        '--pack',
        pack,
        '--data-dir',
        dataDir,
      ],
      {
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        windowsHide: true,
        env: {
          ...callEnv,
          PERSPECTRA_ROLE_MODELS: JSON.stringify(stubRoleModels(model, ally, friend)),
          PERSPECTRA_HOST_PLUGINS: JSON.stringify([
            {
              id: 'demo-device',
              enabled: true,
              nativeAllowed: true,
              path: resolve('examples/host-plugins/demo-device.mjs'),
            },
          ]),
          ...(config
            ? {
                PERSPECTRA_EXTERNAL_TOKEN: config.token,
                PERSPECTRA_EXTERNAL_SCOPE: JSON.stringify({
                  characterIds: [ally, friend],
                  operations: config.operations,
                }),
              }
            : {}),
        },
      },
    )
    children.push(child)
    return { child, ready: await waitReady(child) }
  }
  async function stop(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    const safeguard = setTimeout(() => child.kill(), 10000)
    try {
      if (child.connected) child.send({ type: 'shutdown' }, () => {})
      await exited
    } finally {
      clearTimeout(safeguard)
    }
  }
  const base = (port: number) => `http://127.0.0.1:${port}`
  const requestHeaders = (token: string, instanceId: string) => ({
    authorization: 'Bearer ' + token,
    'x-perspectra-instance': instanceId,
    'content-type': 'application/json',
  })
  function direct(url: string, headers: Record<string, string>, path: string, body?: object) {
    return fetch(url + path, {
      headers,
      signal: AbortSignal.timeout(5000),
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
  }
  function cli(url: string, token: string, ...args: string[]) {
    return exec(process.execPath, [client, ...args], {
      windowsHide: true,
      timeout: 7000,
      env: { ...callEnv, PERSPECTRA_EXTERNAL_URL: url, PERSPECTRA_EXTERNAL_TOKEN: token },
    }).then(result => JSON.parse(result.stdout))
  }
  try {
    const off = await launch(join(directory, 'disabled'))
    expect(off.ready.externalInterface).toBeUndefined()
    const notExposed = await direct(base(off.ready.port), { 'x-playtest-token': off.ready.token }, capsPath)
    expect(notExposed.status).toBe(404)
    expect(calls).toEqual([])
    await stop(off.child)

    const token = randomBytes(32).toString('hex')
    const host = await launch(sameStoryData, {
      token,
      operations: ['capabilities', 'request-character', 'read-result'],
    })
    expect(host.ready.externalInterface?.port).not.toBe(host.ready.port)
    const { port, instanceId } = host.ready.externalInterface!
    const url = base(port)
    const headers = requestHeaders(token, instanceId)
    const caps = await cli(url, token, 'capabilities', instanceId)
    expect(caps).toMatchObject({
      version: 1,
      instanceId,
      characterIds: [ally, friend],
      requestCharacter: { available: true },
    })
    expect(await direct(url, requestHeaders(host.ready.token, instanceId), capsPath).then(r => r.status)).toBe(401)
    expect(
      await direct(url, headers, requestPath, { requestId: 'player', characterId: 'character:player' }).then(
        r => r.status,
      ),
    ).toBe(403)
    expect(
      await direct(url, headers, requestPath, {
        requestId: 'extra-field',
        characterId: ally,
        text: 'not supported',
      }).then(r => r.status),
    ).toBe(400)
    expect(
      await direct(url, requestHeaders(token, 'another-instance'), requestPath, {
        requestId: 'cross',
        characterId: ally,
      }).then(r => r.status),
    ).toBe(410)
    expect(calls).toEqual([])

    // Simulate a native caller that loses the acknowledgement on the accepted request.
    await new Promise<void>((done, fail) => {
      const outgoing = request(url + requestPath, { method: 'POST', headers, timeout: 5000 }, response => {
        response.destroy() // Intentionally discard the response; only the later CLI polls.
        done()
      })
      outgoing.once('error', fail)
      outgoing.once('timeout', () => outgoing.destroy(new Error('request timed out')))
      outgoing.end(JSON.stringify({ requestId: 'one-turn', characterId: ally }))
    })
    expect(await cli(url, token, 'request', instanceId, 'one-turn', ally)).toEqual({
      requestId: 'one-turn',
      receipt: 'duplicate',
    })
    await vi.waitFor(
      async () => {
        expect(await cli(url, token, 'result', instanceId, 'one-turn')).toEqual({
          requestId: 'one-turn',
          state: 'completed',
          result: {
            status: 'published',
            calls: 1,
            expressions: [{ speaker: '澄', speakerId: ally, text: publicText }],
          },
        })
      },
      { timeout: 8000, interval: 125 },
    )
    expect(calls).toEqual([ally])
    expect(
      await direct(url, headers, requestPath, { requestId: 'one-turn', characterId: friend }).then(r => r.status),
    ).toBe(409)
    const game = base(host.ready.port)
    const gameHeaders = { 'x-playtest-token': host.ready.token, 'content-type': 'application/json' }
    const view = () => direct(game, gameHeaders, '/frontend-api/v1/view').then(r => r.json())
    expect(JSON.stringify(await view())).toContain(publicText)

    expect((await cli(url, token, 'request', instanceId, 'private-turn', friend)).receipt).toBe('accepted')
    await vi.waitFor(
      async () => {
        expect(await cli(url, token, 'result', instanceId, 'private-turn')).toMatchObject({
          state: 'completed',
          result: { status: 'published', expressions: [] },
        })
      },
      { timeout: 8000, interval: 125 },
    )
    expect(JSON.stringify(await view())).not.toContain(privateText)
    const world = new WorldStore(join(sameStoryData, 'world.sqlite'))
    try {
      // It really became an action/observation in the world; the public API did not merely suppress the model turn.
      expect(JSON.stringify(world.readEvents(caps.world as WorldAddress))).toContain(privateText)
    } finally {
      world.close()
    }
    expect(calls).toEqual([ally, friend])
    expect(await direct(game, gameHeaders, '/api/pause', {}).then(r => r.status)).toBe(200)
    expect((await cli(url, token, 'capabilities', instanceId)).requestCharacter).toEqual({
      available: false,
      reason: 'host-busy',
    })
    await cli(url, token, 'request', instanceId, 'pause-turn', ally)
    await vi.waitFor(
      async () => {
        expect(await cli(url, token, 'result', instanceId, 'pause-turn')).toMatchObject({
          state: 'not-admitted',
          reason: 'host-busy',
        })
      },
      { timeout: 7000, interval: 125 },
    )
    expect(calls).toEqual([ally, friend])
    expect(await direct(game, gameHeaders, '/api/resume', {}).then(r => r.status)).toBe(200)
    const beforeUnknown = calls.length
    modelUnavailable = true
    await cli(url, token, 'request', instanceId, 'unconfirmed-turn', ally)
    await vi.waitFor(
      async () => {
        expect(await cli(url, token, 'result', instanceId, 'unconfirmed-turn')).toEqual({
          requestId: 'unconfirmed-turn',
          state: 'unknown',
        })
      },
      { timeout: 12000, interval: 175 },
    )
    expect(calls.length).toBeGreaterThan(beforeUnknown)
    const afterUnknown = calls.length
    modelUnavailable = false
    expect((await cli(url, token, 'request', instanceId, 'unconfirmed-turn', ally)).receipt).toBe('duplicate')
    expect((await cli(url, token, 'result', instanceId, 'unconfirmed-turn')).state).toBe('unknown')
    expect(calls).toHaveLength(afterUnknown)
    await stop(host.child)
    await expect(cli(url, token, 'result', instanceId, 'one-turn')).rejects.toThrow()
    const nextKey = randomBytes(32).toString('hex')
    const next = await launch(sameStoryData, {
      token: nextKey,
      operations: ['capabilities', 'request-character', 'read-result'],
    })
    const nextOrigin = base(next.ready.externalInterface!.port)
    const nextCaps = await cli(nextOrigin, nextKey, 'capabilities', next.ready.externalInterface!.instanceId)
    expect(nextCaps.instanceId).not.toBe(instanceId)
    expect(nextCaps.world).toEqual(caps.world)
    expect(await direct(nextOrigin, requestHeaders(nextKey, instanceId), capsPath).then(r => r.status)).toBe(410)
    expect(
      await direct(nextOrigin, requestHeaders(nextKey, instanceId), requestPath + '/one-turn').then(r => r.status),
    ).toBe(410)
    expect(
      await direct(nextOrigin, requestHeaders(nextKey, instanceId), requestPath, {
        requestId: 'one-turn',
        characterId: ally,
      }).then(r => r.status),
    ).toBe(410)
    expect(await direct(nextOrigin, requestHeaders(token, nextCaps.instanceId), capsPath).then(r => r.status)).toBe(401)
    await stop(next.child)

    // Like the existing production bundle test, the fixture can resolve installed JS dependencies from the repo.
    await mkdir('.tmp', { recursive: true })
    bundleDirectory = await mkdtemp(resolve('.tmp/external-api-bundle-'))
    const bundledEntry = join(bundleDirectory, 'backend.mjs')
    const bundle = await build({
      entryPoints: [program],
      outfile: bundledEntry,
      write: false,
      ...backendBundleOptions,
      logLevel: 'silent',
    })
    // The privileged test process owns its temp path; esbuild's native worker need not write there.
    await writeFile(bundledEntry, bundle.outputFiles[0]!.contents)
    await cp('packages/frontend/assets', join(bundleDirectory, 'frontend-assets'), { recursive: true })
    const readOnly = await launch(
      join(directory, 'read-only'),
      { token: nextKey, operations: ['capabilities', 'read-result'] },
      bundledEntry,
    )
    const readOrigin = base(readOnly.ready.externalInterface!.port)
    const readCaps = await cli(readOrigin, nextKey, 'capabilities', readOnly.ready.externalInterface!.instanceId)
    expect(readCaps.requestCharacter).toEqual({ available: false, reason: 'not-granted' })
    expect(
      await direct(readOrigin, requestHeaders(nextKey, readCaps.instanceId), requestPath, {
        requestId: 'one-turn',
        characterId: ally,
      }).then(r => r.status),
    ).toBe(403)
    expect(calls).toHaveLength(afterUnknown)
  } finally {
    await Promise.all(children.map(stop))
    await model.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 4 })
    if (bundleDirectory) await rm(bundleDirectory, { recursive: true, force: true, maxRetries: 4 })
  }
}, 90_000)

it.each(['ids', 'capacity'])(
  'B10 external request journal: %s',
  async mode => {
    const token = randomBytes(32).toString('hex')
    const execute = vi.fn(async () => ({ status: 'abstained', calls: 1, expressions: [] }))
    const service = await startExternalInterface(
      { token, operations: ['capabilities', 'read-result', 'request-character'], characterIds: [ally] },
      {
        address: {
          tenantId: brandId('tenant:test', 'TenantId'),
          worldId: brandId('world:test', 'WorldId'),
          branchId: brandId('branch:main', 'BranchId'),
        },
        live: () => true,
        inspect: () => ({ characterIds: [ally], blocked: null }),
        request: execute,
      },
    )
    const root = 'http://127.0.0.1:' + service.port
    const headers = {
      authorization: 'Bearer ' + token,
      'x-perspectra-instance': service.instanceId,
      'content-type': 'application/json',
    }
    const post = (requestId: string) =>
      fetch(root + requestPath, { method: 'POST', headers, body: JSON.stringify({ requestId, characterId: ally }) })
    try {
      if (mode === 'ids') {
        for (const id of ['.', '..']) {
          for (const args of [
            ['request', service.instanceId, id, ally],
            ['result', service.instanceId, id],
          ]) {
            const code = await exec(process.execPath, [client, ...args], {
              windowsHide: true,
              timeout: 7000,
              env: { ...callEnv, PERSPECTRA_EXTERNAL_URL: root, PERSPECTRA_EXTERNAL_TOKEN: token },
            }).then(
              () => 0,
              (e: { code: number }) => e.code,
            )
            expect.soft(code).toBe(2)
          }
          expect.soft((await post(id)).status).toBe(400)
        }
        expect.soft(execute).not.toHaveBeenCalled()
        expect((await post('.valid..')).status).toBe(202)
        expect(await (await fetch(root + requestPath + '/.valid..', { headers })).json()).toMatchObject({
          state: 'completed',
        })
        return
      }
      for (let i = 0; i < 512; i++) {
        const receipt = await (await post('turn.' + i)).json()
        expect(receipt).toMatchObject({ receipt: 'accepted' })
      }
      expect(await (await fetch(root + capsPath, { headers })).json()).toMatchObject({
        requestCharacter: { available: false, reason: 'session-request-limit' },
      })
      expect((await post('new')).status).toBe(429)
      expect(await (await post('turn.1')).json()).toMatchObject({ receipt: 'duplicate' })
      expect(await (await fetch(root + requestPath + '/turn.1', { headers })).json()).toMatchObject({
        state: 'completed',
      })
      expect(execute).toHaveBeenCalledTimes(512)
    } finally {
      await service.close()
    }
  },
  30000,
)
