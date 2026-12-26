import { packFixture } from '../support/pack-fixture.ts'
import { build } from 'esbuild'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { backendBundleOptions } from '../../scripts/build/backend-bundle-options.ts'

it('boots the built backend from a source checkout and an isolated installed layout', async () => {
  await mkdir('.tmp', { recursive: true })
  const directory = await mkdtemp(resolve('.tmp/host-entry-'))
  // SQLite migrations can need temporary files even before the first character acts.
  // Keep them alongside this test's fresh data, including when using the copied executable.
  const temp = join(directory, 'scratch')
  await mkdir(temp)
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(?:SystemRoot|WINDIR|ComSpec|TEMP|TMP|PATH|PATHEXT|LANG)$/i.test(key),
    ),
  )
  environment.TMP = environment.TEMP = temp
  const entry = join(directory, 'backend.mjs'),
    runtime = join(directory, 'runtime')
  try {
    await build({
      entryPoints: ['apps/host/src/runtime/web-entry.ts'],
      outfile: entry,
      ...backendBundleOptions,
      logLevel: 'silent',
    })
    await cp('packages/frontend/assets', join(directory, 'frontend-assets'), { recursive: true })
    // Exercise the same payload copier used by the bundled backend and portable release builds.
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const {copyMemoryRuntime}=await import(${JSON.stringify(pathToFileURL(resolve('scripts/build/copy-memory-runtime.mjs')).href)});await copyMemoryRuntime(${JSON.stringify(runtime)})`,
      ],
      { windowsHide: true },
    )
    await cp(entry, join(runtime, 'playtest.mjs'))
    await cp('packages/frontend/assets', join(runtime, 'frontend-assets'), { recursive: true })
    const executable = join(runtime, process.platform === 'win32' ? 'node.exe' : 'node')
    await cp(process.execPath, executable)
    // Load the copied CPU binding and exercise the real Core worker. No E5 assets or model data required.
    const probe = execFileSync(executable, ['--no-global-search-paths', '--input-type=module', '-'], {
      cwd: runtime,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 20000,
      env: { ...environment, PERSPECTRA_RUNTIME_ROOT: runtime, PATH: '' },
      input: `
        import assert from 'node:assert/strict'
        import { createRequire } from 'node:module'
        import { once } from 'node:events'
        import { resolve, relative } from 'node:path'
        import { Worker } from 'node:worker_threads'
        const load = createRequire(resolve('playtest.mjs'))
        const ort = load('onnxruntime-node')
        assert(!relative(resolve('node_modules/onnxruntime-node'),load.resolve('onnxruntime-node')).startsWith('..'))
        assert(ort.listSupportedBackends().some(backend => backend.name==='cpu' && backend.bundled))
        const core=new Worker(resolve('memory-core/node/core-worker.mjs'), {
          execArgv:[],env:{},workerData:{runtimeConfig:{assetDirectory:resolve('models/e5-small')}}
        })
        try {
          const scope={worldAddress:{tenantId:'layout',worldId:'layout',branchId:'main'},characterId:'character:layout',asOfWorldSeq:0}
          const reply=once(core,'message')
          core.postMessage({type:'run',id:1,input:{operation:'reproject',archive:{scope,sources:[],facts:[],episodes:[],observations:[]}}})
          const [message]=await reply
          assert.equal(message.id,1)
          assert.deepEqual(message.result?.archive.scope,scope)
          process.stdout.write('cpu + core')
        } finally { await core.terminate() }
      `,
    })
    expect(probe).toBe('cpu + core')
    for (const layout of ['typescript', 'built-source', 'installed']) {
      const installed = layout === 'installed'
      const command =
        layout === 'typescript'
          ? ['--import', 'tsx', resolve('apps/host/src/runtime/web-entry.ts')]
          : [installed ? join(runtime, 'playtest.mjs') : entry]
      const child = spawn(
        installed ? executable : process.execPath,
        [
          ...command,
          '--memory-none',
          '--pack',
          packFixture('prototype-g1'),
          '--data-dir',
          join(directory, layout + '-world'),
        ],
        {
          cwd: installed ? runtime : resolve('.'),
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
          env: {
            ...environment,
            ...(installed ? { PATH: '' } : {}),
            PERSPECTRA_RUNTIME_ROOT: installed ? runtime : undefined,
            PERSPECTRA_ROLE_MODELS: undefined,
            PERSPECTRA_MODEL_ENDPOINT: 'http://127.0.0.1:9/v1/chat/completions',
            PERSPECTRA_MODEL: 'fixture',
          },
        },
      )
      let errors = ''
      child.stderr!.on('data', chunk => {
        errors += String(chunk)
      })
      try {
        const ready = await new Promise<{ port: number; token: string }>((done, reject) => {
          const timer = setTimeout(() => reject(new Error('Backend startup timed out: ' + errors.slice(-1000))), 30_000)
          child.once('error', error => {
            clearTimeout(timer)
            reject(error)
          })
          child.once('exit', () => {
            clearTimeout(timer)
            reject(new Error('Backend exited before ready: ' + errors.slice(-1000)))
          })
          child.on('message', value => {
            const message = value as { type: string; port: number; token: string; message?: string }
            if (message.type === 'ready') {
              clearTimeout(timer)
              done(message)
            } else if (message.type === 'startup-error') {
              clearTimeout(timer)
              reject(new Error(layout + ' startup failed: ' + message.message + ' ' + errors.slice(-1000)))
            }
          })
        })
        const response = await fetch(`http://127.0.0.1:${ready.port}/api/state`, {
          headers: { 'x-playtest-token': ready.token },
          signal: AbortSignal.timeout(10_000),
        })
        expect(response.status).toBe(200)
        expect(((await response.json()) as { debug: { memoryMode: string } }).debug.memoryMode).toBe('none')
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = once(child, 'exit')
          child.send({ type: 'shutdown' })
          await exited
        }
      }
    }
    await build({
      entryPoints: ['apps/launcher/backend/entry.ts'],
      outfile: join(runtime, 'launcher.mjs'),
      ...backendBundleOptions,
      logLevel: 'silent',
    })
    const release = (file: string) => import(/* @vite-ignore */ pathToFileURL(resolve('scripts/release', file)).href)
    const { verifyOffline, releaseEnvironment } = await release('offline-model.mjs')
    const { withPortableLauncher, openPortableGame } = await release('portable-launcher.mjs')
    const result = await verifyOffline((endpoint: string) =>
      withPortableLauncher(
        runtime,
        directory,
        { ...releaseEnvironment(temp), PATH: '', PERSPECTRA_RUNTIME_ROOT: runtime },
        async (request: (message: Record<string, unknown>) => Promise<unknown>) => {
          // The full release verifier keeps default Core + E5. The isolated checkout
          // test uses the player's light mode so it runs without downloaded assets.
          await request({ operation: 'preferences', theme: 'system', largeText: false, memoryNone: true })
          const { origin } = await openPortableGame(request, resolve('examples/public-world'), endpoint)
          const page = await fetch(origin + '/frontend/default.html', { signal: AbortSignal.timeout(10000) })
          expect(page.status).toBe(200)
          expect((await page.text()).length).toBeGreaterThan(0)
          await request({ operation: 'stop' })
          return { stopped: true }
        },
      ),
    )
    expect(result).toEqual({ stopped: true, modelRequests: 0 })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 60_000)
