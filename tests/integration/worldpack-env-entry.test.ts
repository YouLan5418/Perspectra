import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { isJsonObject } from '@perspectra/sdk/contracts'
import { startEditorServer } from '../../apps/host/src/editor/server.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { digest, exportDigest } from '../../apps/host/src/simulation/acceptance-identity.ts'
import { environmentPath } from '../../apps/host/src/simulation/environment/local-link.ts'
import type {
  EnvironmentCreate,
  EnvironmentMethod,
  EnvironmentParams,
  EnvironmentResponse,
  EnvironmentResult,
  EnvironmentStatus,
} from '../../apps/host/src/simulation/environment/protocol.ts'
import { sweepStaleLensCopies } from '../../apps/host/src/simulation/simulation.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { fakeModels } from '../support/fake-provider.ts'

const hello = { requestId: 'hello', method: 'describe', params: {} }
const determinism = {
  clock: { mode: 'virtual', epochUtc: '2030-01-01T00:00:00Z', tickMs: 1 },
  seed: '0000000000002026',
  generator: 'splitmix64/v1',
  profile: 'recorded',
} as const
type Link = { port: number; secret: string }
const url = (port: number, path: string) => 'http://127.0.0.1:' + port + path

function sandbox() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'wp-env-')))
  const project = join(home, 'pack')
  const temp = join(home, 'tmp')
  const directory = join(home, '.perspectra-env')
  const children = new Set<ReturnType<typeof run>>()
  onTestFinished(async () => {
    await Promise.all([...children].map(child => child.kill()))
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  mkdirSync(temp)
  writeFixture(project, 'investigation')

  function run(args: string[], input = '', extra: NodeJS.ProcessEnv = {}) {
    const preload = args[1] === 'serve' ? ['--import', './tests/fixtures/environment-process-control.ts'] : []
    const child = spawn(
      process.execPath,
      ['--no-warnings', '--import', 'tsx', ...preload, 'apps/host/src/cli/worldpack.ts', ...args],
      {
        stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
        env: { ...process.env, HOME: home, USERPROFILE: home, TMP: temp, TEMP: temp, TMPDIR: temp, ...extra },
      },
    )
    let stdout = ''
    let stderr = ''
    const firstLine = Promise.withResolvers<string>()
    child.stdout!.setEncoding('utf8').on('data', chunk => {
      stdout += chunk
      if (stdout.includes('\n')) firstLine.resolve(stdout.split('\n')[0]!)
    })
    child.stderr!.setEncoding('utf8').on('data', chunk => {
      stderr += chunk
    })
    const closed = once(child, 'close').then(([code]) => {
      children.delete(proc)
      return { code: code as number | null, stdout, stderr }
    })
    const proc = {
      child,
      closed,
      async ready() {
        const line = await Promise.race([firstLine.promise, closed])
        if (typeof line !== 'string') throw new Error('CLI failed to start (' + line.code + '): ' + line.stderr)
        return JSON.parse(line)
      },
      async kill() {
        child.kill('SIGKILL')
        await closed
      },
      async shutdown() {
        if (process.platform === 'win32') child.send('shutdown')
        else child.kill('SIGTERM')
        expect((await closed).code).toBe(0)
      },
      leaked(secret: string) {
        return stdout.includes(secret) || stderr.includes(secret)
      },
    }
    children.add(proc)
    child.stdin!.end(input)
    return proc
  }

  function start(service: string, settings?: string, extra?: NodeJS.ProcessEnv) {
    const plugins = settings ? ['--plugins', settings] : []
    return run(['env', 'serve', '--project', project, '--service', service, ...plugins], '', extra)
  }

  async function serve(service: string, settings?: string, extra?: NodeJS.ProcessEnv) {
    const proc = start(service, settings, extra)
    const banner = await proc.ready()
    const file = join(directory, service + '.json')
    const link: Link & { pid: number } = JSON.parse(readFileSync(file, 'utf8'))
    expect(link.pid).toBe(proc.child.pid)
    expect(proc.leaked(link.secret)).toBe(false)
    expect(banner).toEqual({ command: 'env.serve', service, port: link.port, linkFile: file })
    const api = await client(link)
    return { ...proc, ...api, file, link }
  }
  return { home, directory, temp, project, run, start, serve }
}

function post(port: number, path: string, headers: Record<string, string>, body: object = hello) {
  return fetch(url(port, path), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  })
}

async function client({ port, secret }: Link) {
  let projectId: string | undefined
  async function request<M extends EnvironmentMethod>(method: M, params: EnvironmentParams<M>, project = projectId) {
    const requestId = randomUUID()
    const res = await post(
      port,
      environmentPath,
      { 'x-env-session': secret },
      { method, params, requestId, projectId: project },
    )
    expect(res.status).toBe(200)
    const response = (await res.json()) as EnvironmentResponse<M>
    expect(response.requestId).toBe(requestId)
    expect(response.method).toBe(method)
    return response
  }
  async function send<M extends EnvironmentMethod>(
    method: M,
    params: EnvironmentParams<M>,
  ): Promise<EnvironmentResult<M>> {
    const reply = await request(method, params)
    if (!reply.ok) throw new Error(method + ' failed: ' + JSON.stringify(reply.error))
    return reply.result
  }
  const info = await send('describe', {})
  expect(info).toMatchObject({ mode: 'environment', quotas: 'external', nextCreateSeq: 1 })
  projectId = info.projectId
  const initial: EnvironmentCreate = { createSeq: info.nextCreateSeq, pack: info.pack, determinism, start: {} }
  return { info, initial, request, send }
}

type Client = Awaited<ReturnType<typeof client>>

async function search({ send }: Client, start: EnvironmentStatus) {
  expect(start.canSubmitPlayer).toBe(true)
  const { candidates } = await send('options', { handle: start.handle, actorId: start.playerId })
  const input = candidates.find(
    c => 'interact' in c.selector && c.selector.interact === 'investigation:search',
  )?.selector
  if (!input || !('interact' in input) || !start.nextStepId) throw new Error('Missing search opportunity')
  let { status } = await send('submit', {
    expected: start.handle,
    proposal: { kind: 'player', id: start.nextStepId, input },
  })
  for (let i = 0; i < 10; i++) {
    const advanced = await send('advance', { expected: status.handle, to: { unit: 'round' } })
    status = advanced.status
    if (advanced.goalReached) {
      expect(status).toMatchObject({ drained: true, canSnapshot: true, pending: [] })
      expect(status.handle.headSeq).toBeGreaterThan(start.handle.headSeq)
      return status
    }
    expect(advanced.stopped, JSON.stringify(advanced.diagnostics)).toBe('needs-input')
    expect(status.pending.length).toBeGreaterThan(0)
    for (const pending of status.pending) {
      const { policyInput } = await send('tools', {
        handle: status.handle,
        actorId: pending.at.actorId,
        pointRef: pending.pointRef,
      })
      const reply = { mode: 'structured', protocol: policyInput.protocol, abstain: true } as const
      status = (await send('submit', { expected: status.handle, proposal: { kind: 'stub', pending, reply } })).status
    }
  }
  throw new Error('Search did not settle')
}

async function stop({ send }: Client, { handle: { instance, generation, headSeq } }: EnvironmentStatus) {
  const result = await send('stop', { target: { instance, generation } })
  expect(result.committedThroughSeq).toBe(headSeq)
  expect(result.cleanup.every(stage => stage.ok)).toBe(true)
}

it('E01 keeps the normal player and standalone Studio HTTP surfaces closed to environment control', async () => {
  const { home, project } = sandbox()
  const runtime = await WorldHostRuntime.create({
    packPath: project,
    dataDirectory: join(home, 'game'),
    models: fakeModels('http://127.0.0.1:1/v1/chat/completions'),
  })
  const token = randomBytes(32).toString('hex')
  const game = createHostServer(runtime, token)
  try {
    const port = await listenOnSafePort(game)
    const headers = { 'x-playtest-token': token }
    const state = await fetch(url(port, '/api/state'), { headers })
    expect(state.status).toBe(200)
    await state.json()
    expect((await post(port, environmentPath, headers)).status).toBe(404)
    const studio = await startEditorServer(project)
    try {
      const editor = new URL(studio.url)
      expect(
        (await post(Number(editor.port), environmentPath, { 'x-editor-token': editor.hash.slice(7) })).status,
      ).toBe(404)
    } finally {
      await studio.close()
    }
  } finally {
    game.closeAllConnections()
    await new Promise<void>(resolve => game.close(() => resolve()))
    await runtime.close()
  }
}, 60_000)

it('E01 isolates same-name debug and environment services and forwards JSON lines without re-encoding', async () => {
  const { home, project, run, serve } = sandbox()
  const debug = run(['debug', 'serve', '--service', 'study', '--project', project])
  expect(await debug.ready()).toMatchObject({ command: 'debug.serve', service: 'study' })
  const normal: Link = JSON.parse(readFileSync(join(home, '.perspectra-debug', 'study.json'), 'utf8'))
  const env = await serve('study')
  const { port, secret } = env.link
  expect(port).not.toBe(normal.port)
  const debugHello = { ...hello, apiVersion: 'perspectra/debug/v1' }
  const described = await post(normal.port, '/api/debug', { 'x-debug-session': normal.secret }, debugHello)
  expect(await described.json()).toMatchObject({
    ok: true,
    result: { project: { pack: { id: 'pack:investigation' } } },
  })
  expect((await post(normal.port, environmentPath, { 'x-env-session': secret })).status).toBe(404)
  expect((await post(normal.port, '/api/debug', { 'x-debug-session': secret }, debugHello)).status).toBe(401)
  for (const path of ['/api/debug', '/api/editor', '/api/submit', '/frontend-api/v1/view'])
    expect((await post(port, path, { 'x-env-session': secret })).status).toBe(404)
  for (const value of ['', normal.secret])
    expect((await post(port, environmentPath, { 'x-env-session': value })).status).toBe(401)

  const duplicate = '{"requestId":"first","requestId":"second","method":"describe","params":{}}'
  const text = [JSON.stringify(hello), duplicate, JSON.stringify({ ...hello, requestId: 'last' })].join('\r\n') + '\n'
  const cli = run(['env', 'request', '--service', 'study', '--json'], text)
  const result = await cli.closed
  expect(cli.leaked(secret)).toBe(false)
  expect(result.code).toBe(0)
  expect(
    result.stdout
      .trim()
      .split('\n')
      .map(line => JSON.parse(line)),
  ).toMatchObject([
    { ok: true, requestId: 'hello', result: env.info },
    { ok: false, error: { code: 'INVALID_JSON' } },
    { ok: true, requestId: 'last', result: env.info },
  ])
  await env.shutdown()
  expect(existsSync(env.file)).toBe(false)
  expect(env.leaked(secret)).toBe(false)
  await debug.shutdown()
}, 90_000)

it('E01 refuses a live owner, takes over a killed process and invalidates its credentials and project', async () => {
  const { serve, start } = sandbox()
  const old = await serve('study')
  const duplicate = start('study')
  expect((await duplicate.closed).code).toBe(1)
  expect(duplicate.leaked(old.link.secret)).toBe(false)
  expect(JSON.parse(readFileSync(old.file, 'utf8')).pid).toBe(old.child.pid)
  expect(await old.send('describe', {})).toEqual(old.info)
  await old.kill()
  expect(existsSync(old.file)).toBe(true)
  const fresh = await serve('study')
  expect(fresh.link.secret === old.link.secret).toBe(false)
  expect(fresh.info.projectId).not.toBe(old.info.projectId)
  expect((await post(fresh.link.port, environmentPath, { 'x-env-session': old.link.secret })).status).toBe(401)
  expect(await fresh.request('list', {}, old.info.projectId)).toMatchObject({
    ok: false,
    error: { code: 'PROJECT_MISMATCH' },
  })
  await fresh.shutdown()
  expect(existsSync(old.file)).toBe(false)
}, 90_000)

it('E12 expires the debug control but still advances a day-old environment after the Lens sweep in another process', async () => {
  const { project, run, serve, temp, home } = sandbox()
  const clock = { TEST_ENV_IDLE: '1' }
  const debug = run(['debug', 'serve', '--service', 'control', '--project', project], '', clock)
  await debug.ready()
  debug.child.send('idle')
  expect((await debug.closed).code).toBe(0)
  expect(existsSync(join(home, '.perspectra-debug', 'control.json'))).toBe(false)

  const env = await serve('study', undefined, clock)
  const { status } = await env.send('create', env.initial)
  const copies = readdirSync(temp).filter(name => existsSync(join(temp, name, 'data', 'world.sqlite')))
  expect(copies).toHaveLength(1)
  expect(copies[0]).not.toMatch(/^perspectra-lens-/u)
  const copy = join(temp, copies[0]!)
  const stale = mkdtempSync(join(temp, 'perspectra-lens-'))
  const yesterday = new Date(Date.now() - 25 * 3_600_000)
  for (const path of [copy, stale]) utimesSync(path, yesterday, yesterday)
  sweepStaleLensCopies(temp)
  expect(existsSync(stale)).toBe(false)
  expect(existsSync(join(copy, 'pack', 'worldpack.source.json'))).toBe(true)
  const ticked = once(env.child, 'message')
  env.child.send('idle')
  expect((await ticked)[0]).toEqual({ elapsed: 62 * 60_000 })
  await stop(env, await search(env, status))
  expect(existsSync(copy)).toBe(false)
  await env.shutdown()
}, 90_000)

type Workspace = ReturnType<typeof sandbox>
type Service = Awaited<ReturnType<Workspace['serve']>>

// Cordis installs this approved plugin between prepareRestore and the actual copy.
// The parent can hold a real reader without replacing any filesystem or Host API.
function installProbe({ home, project }: Workspace) {
  const manifest = join(project, 'worldpack.source.json')
  const pack = JSON.parse(readFileSync(manifest, 'utf8'))
  pack.plugins.probe = { version: '1' }
  writeFileSync(manifest, JSON.stringify(pack))
  const path = join(home, 'probe.mjs')
  writeFileSync(
    join(home, 'probe.plugin.json'),
    JSON.stringify({
      id: 'probe',
      version: '1',
      name: 'Probe',
      services: ['rules'],
      config: { level: { type: 'integer', title: '等级' } },
    }),
  )
  writeFileSync(
    path,
    `
    export const hostApi = '2.0'
    export const packPlugin = { id: 'probe', version: '1' }
    let gated = process.env.TEST_ENV_READER
    export default async function apply() {
      if (!gated) return
      gated = false
      await new Promise(resolve => {
        process.once('message', resolve)
        process.send('reader')
      })
    }
  `,
  )
  const file = join(home, 'settings.json')
  function configure(level: number) {
    writeFileSync(file, JSON.stringify([{ id: 'probe', enabled: true, nativeAllowed: true, path, config: { level } }]))
  }
  configure(1)
  return { file, configure, manifest }
}

async function gatedRestore(service: Service, start: EnvironmentCreate['start']) {
  const ready = once(service.child, 'message')
  const opened = service.send('create', { ...service.initial, start })
  const first = await Promise.race([ready, opened])
  if (!Array.isArray(first) || first[0] !== 'reader') throw new Error('Restore missed plugin barrier')
  return async () => {
    service.child.send('release')
    return (await opened).status
  }
}

async function view({ send }: Client, { handle, playerId }: EnvironmentStatus) {
  const menu = await send('options', { handle, actorId: playerId })
  const baseline = async (perspective: string) => {
    const page = await send('observe', { handle, perspective, after: 0, limit: 500 })
    expect(page).toMatchObject({ deliveries: [], more: false, observedThroughEntry: 0 })
    return page.baseline
  }
  return { menu, player: await baseline(playerId), witness: await baseline('character:cheng') }
}

async function secondSearch(service: Service, from: EnvironmentStatus) {
  const end = await search(service, from)
  const { changes, events, more } = await service.send('diff', {
    handle: end.handle,
    afterFrame: from.lastFrame,
    throughFrame: end.lastFrame,
    limit: 500,
  })
  expect(more).toBe(false)
  expect(changes).toContainEqual(
    expect.objectContaining({
      ref: { scope: 'character', key: 'energy', holderId: 'character:player' },
      before: { availability: 'captured', value: 1 },
      after: { availability: 'captured', value: 0 },
    }),
  )
  expect(events.some(e => e.eventType === 'action.resolved')).toBe(true)
  await stop(service, end)
  return {
    changes,
    events: events.map(({ seq, eventType }) => ({ seq, eventType })),
    headSeq: end.handle.headSeq,
    nextStepId: end.nextStepId,
    virtualMs: end.virtualMs,
  }
}

it('E09/E11 restarts from a shared publication, fences drop during a foreign read and reproduces the next search', async () => {
  const workspace = sandbox()
  const { serve, project, directory } = workspace
  const { file } = installProbe(workspace)
  const original = await exportDigest(project)
  const writer = await serve('study', file)
  const opened = await writer.send('create', writer.initial)
  const first = await search(writer, opened.status)
  expect(first.nextStepId).not.toBe(opened.status.nextStepId)
  const { snapshot, status } = await writer.send('snapshot.save', { expected: first.handle, id: 'letter' })
  const { headSeq, headHash } = status.handle
  const menu = await writer.send('options', { handle: status.handle, actorId: status.playerId })
  const observe = (perspective: string) =>
    writer.send('observe', { handle: status.handle, perspective, after: 0, limit: 500 })
  const shown = (await observe(status.playerId)).deliveries.findLast(d => d.source === 'player-ui')?.content
  if (!isJsonObject(shown) || !shown.panels) throw new Error('Missing player projection at the save point')
  expect(JSON.stringify((await observe('character:cheng')).deliveries)).toContain('翻找')
  const reference = await secondSearch(writer, status)
  await writer.shutdown()

  const publication = join(
    directory,
    'snapshots',
    digest(Buffer.from(realpathSync(project))).slice(7),
    snapshot.publicationId,
  )
  const readers = join(publication, 'readers')
  const restart = (name: string) => serve(name, file, { TEST_ENV_READER: '1' })
  const [a, b] = await Promise.all([restart('study'), restart('peer')])
  expect(a.child.pid).not.toBe(b.child.pid)
  expect(new Set([writer.info.projectId, a.info.projectId, b.info.projectId]).size).toBe(3)
  for (const service of [a, b]) {
    expect(service.info.pack).toEqual(writer.info.pack)
    expect((await service.send('snapshot.list', {})).snapshots).toMatchObject([
      {
        snapshot,
        head: { headSeq, headHash },
        origin: { sourceProjectId: writer.info.projectId, sourceCreateSeq: 1 },
        nextStepCount: 1,
      },
    ])
  }
  const start = { snapshot }
  const [resumeA, resumeB] = await Promise.all([gatedRestore(a, start), gatedRestore(b, start)])
  expect(readdirSync(readers)).toHaveLength(2)
  const left = await resumeA()
  expect(readdirSync(readers)).toHaveLength(1)
  const online = process.platform === 'linux' || process.platform === 'win32'
  expect(await a.request('snapshot.drop', start)).toMatchObject({
    ok: false,
    error: { code: online ? 'SNAPSHOT_BUSY' : 'OFFLINE_ONLY', retryable: online },
  })
  const right = await resumeB()
  expect(readdirSync(readers)).toEqual([])
  expect(right.handle.instance).not.toBe(left.handle.instance)
  for (const restored of [left, right])
    expect(restored).toMatchObject({
      handle: { headSeq, headHash },
      nextStepId: status.nextStepId,
      virtualMs: status.virtualMs,
      lastEntry: 0,
      lastFrame: 0,
      canSubmitPlayer: true,
    })
  const restored = await view(a, left)
  expect(restored.menu).toEqual(menu)
  expect(restored.player).toMatchObject({ panels: shown.panels, actions: shown.actions, scene: shown.scene })
  // A restore gives the player a fresh projection, without replaying the NPC's earlier deliveries (§8.1).
  expect(restored.witness).toBeUndefined()
  expect(await view(b, right)).toEqual(restored)
  expect(await a.request('read', { handle: right.handle })).toMatchObject({
    ok: false,
    error: { code: 'INSTANCE_NOT_FOUND' },
  })

  if (online) {
    expect(await a.send('snapshot.drop', start)).toEqual({ dropped: true })
    expect(existsSync(publication)).toBe(false)
    expect((await b.send('snapshot.list', {})).snapshots).toEqual([])
    expect(await b.request('create', { ...b.initial, start, createSeq: 2 })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_SNAPSHOT' },
    })
  }
  const results = await Promise.all([secondSearch(a, left), secondSearch(b, right)])
  expect(results).toEqual([reference, reference])
  await Promise.all([a.shutdown(), b.shutdown()])
  expect(await exportDigest(project)).toBe(original)
}, 150_000)

it('E09 rejects changed publications, settings, modes, seed and corrupt snapshot bytes without mutating a live world', async () => {
  const workspace = sandbox()
  const { serve, directory, project, temp } = workspace
  const { file, configure, manifest } = installProbe(workspace)
  const env = await serve('study', file)
  const opened = await env.send('create', env.initial)
  const { snapshot, status } = await env.send('snapshot.save', { expected: opened.status.handle, id: 'clean' })
  const start = { snapshot }
  const publication = join(
    directory,
    'snapshots',
    digest(Buffer.from(realpathSync(project))).slice(7),
    snapshot.publicationId,
  )
  const before = await view(env, status)
  const activeCopies = () =>
    readdirSync(temp).filter(name => existsSync(join(temp, name, 'pack', 'worldpack.source.json')))
  const copies = activeCopies()
  async function rejected(client: Client, code: string, changes: Partial<EnvironmentCreate> = {}) {
    const { nextCreateSeq } = await client.send('describe', {})
    expect(
      await client.request('create', { ...client.initial, start, createSeq: nextCreateSeq, ...changes }),
    ).toMatchObject({
      ok: false,
      error: { code },
    })
    expect(readdirSync(join(publication, 'readers'))).toEqual([])
    expect(activeCopies()).toEqual(copies)
  }
  await rejected(env, 'INCOMPATIBLE_SNAPSHOT', { protocols: { default: 'legacy_single' } })
  await rejected(env, 'INCOMPATIBLE_SNAPSHOT', { protocols: { characters: { 'character:cheng': 'batch_single' } } })
  await rejected(env, 'INCOMPATIBLE_SNAPSHOT', { mind: 'reflect' })
  await rejected(env, 'INCOMPATIBLE_SNAPSHOT', { determinism: { ...determinism, seed: '0000000000002027' } })

  // Use honest describe bindings from a new process, not just a forged create.pack.
  configure(2)
  await rejected(env, 'PLUGINS_CHANGED')
  const settings = await serve('settings', file)
  expect(settings.info.pack.plugins[0]!.configDigest).not.toBe(env.info.pack.plugins[0]!.configDigest)
  await rejected(settings, 'INCOMPATIBLE_SNAPSHOT')
  await settings.shutdown()
  configure(1)
  const bytes = readFileSync(manifest)
  const altered = JSON.parse(bytes.toString('utf8'))
  altered.scripts.gameplay.config.energy = 3
  writeFileSync(manifest, JSON.stringify(altered))
  const changed = await serve('changed', file)
  expect(changed.info.pack.packHash).not.toBe(env.info.pack.packHash)
  await rejected(changed, 'INCOMPATIBLE_SNAPSHOT')
  await changed.shutdown()
  writeFileSync(manifest, bytes)

  for (const path of [join(publication, 'checkpoint.json'), join(publication, 'tail', 'memory-aliases.json')]) {
    const original = readFileSync(path)
    try {
      writeFileSync(path, Buffer.concat([original, Buffer.from(' ')]))
      await rejected(env, 'SNAPSHOT_CORRUPT')
    } finally {
      writeFileSync(path, original)
    }
  }
  expect((await env.send('list', {})).instances.map(row => row.status)).toEqual([status])
  expect(await view(env, status)).toEqual(before)
  const { nextCreateSeq } = await env.send('describe', {})
  const retry = await env.send('create', { ...env.initial, start, createSeq: nextCreateSeq })
  expect(await view(env, retry.status)).toEqual({ ...before, witness: undefined })
  await stop(env, retry.status)
  await stop(env, await search(env, status))
  await env.shutdown()
}, 150_000)
