import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { expect, it, onTestFinished } from 'vitest'

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'perspectra-release-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'packages/frontend/assets'), { recursive: true })
  writeFileSync(join(root, 'packages/frontend/assets/gpt-6.png'), 'synthetic frontend')
  return root
}

it('copies frontend assets without rebuilding the packaged memory workers', () => {
  const root = scratch()
  const runtime = join(root, 'dist/backend')
  const worker = join(runtime, 'memory-core/node/core-worker.mjs')
  mkdirSync(join(runtime, 'memory-core/node'), { recursive: true })
  writeFileSync(worker, 'already built by build-backend')
  const copied = spawnSync(process.execPath, [resolve('scripts/build/copy-frontend-assets.mjs')], {
    cwd: root,
    windowsHide: true,
    encoding: 'utf8',
    timeout: 20000,
  })
  if (copied.error) throw copied.error
  expect(copied.status, copied.stderr).toBe(0)
  expect(readFileSync(join(runtime, 'frontend-assets/gpt-6.png'), 'utf8')).toBe('synthetic frontend')
  expect(readFileSync(worker, 'utf8')).toBe('already built by build-backend')
})

// Exercise the real layout verifier. Stub only asset preparation, E5 encoding and the
// executable being verified. The verifier, IPC, HTTP, shutdown and evidence path are live.
async function layoutProbe(root: string) {
  mkdirSync(join(root, 'packages/memory-core'), { recursive: true })
  writeFileSync(join(root, 'packages/memory-core/e5-assets.json'), JSON.stringify({ revision: 'fixture' }))
  writeFileSync(
    join(root, 'host.mjs'),
    `
    import { createServer } from 'node:http'
    import { once } from 'node:events'
    const http=createServer((_,response)=>response.end(JSON.stringify({debug:{memoryMode:'core'}})))
    http.listen(0,'127.0.0.1')
    await once(http,'listening')
    const endpoint = new URL(process.env.PERSPECTRA_MODEL_ENDPOINT)
    if (endpoint.hostname !== '127.0.0.1') throw Error('probe must be local')
    const attempt = async () => {
      // A caller can recover from an unavailable model. That is still a request.
      await fetch(endpoint,{method:'POST',body:'{}'}).catch(()=>{})
    }
    if(process.env.PROBE_ATTEMPT==='open') await attempt()
    process.on('message',async message=>{
      if(message.type!=='shutdown')return
      if(process.env.PROBE_ATTEMPT==='close') await attempt()
      http.close()
      if(process.env.PROBE_ATTEMPT==='exit')process.exitCode=7
      process.disconnect()
    })
    process.send({type:'ready',port:http.address().port,token:'fixture'})
  `,
  )
  writeFileSync(
    join(root, 'worker.mjs'),
    `
    import {dirname,relative,resolve,sep} from 'node:path'
    import {fileURLToPath} from 'node:url'
    const base=resolve(dirname(fileURLToPath(import.meta.url)),'.tmp')
    if(!process.env.TMP || process.env.TMP!==process.env.TEMP || relative(base,process.env.TMP).split(sep)[0].startsWith('..')) throw Error('probe needs its own scratch directory')
    if(process.env.PROBE_ATTEMPT==='worker'&&process.env.HCW_LOCAL_ENDPOINT){
      const endpoint=new URL(process.env.HCW_LOCAL_ENDPOINT)
      if(endpoint.hostname!=='127.0.0.1') throw Error('probe must be local')
      await fetch(endpoint,{method:'POST',body:'{}',signal:AbortSignal.timeout(1000)}).catch(()=>{})
    }
    console.log('{}')
  `,
  )
  const bundle = await build({
    entryPoints: ['scripts/release/verify-core-layout.mjs'],
    write: false,
    bundle: true,
    format: 'esm',
    platform: 'node',
    plugins: [
      {
        name: 'synthetic-layout',
        setup(api) {
          api.onResolve(
            {
              filter:
                /^(?:node:child_process|esbuild|.*\/(?:world-source|copy-memory-runtime|backend-bundle-options)\.(?:ts|mjs))$/,
            },
            args => ({ path: args.path, namespace: 'fixture' }),
          )
          api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: `
        import { spawn as launch } from 'child_process'
        import { writeFile } from 'node:fs/promises'
        import { resolve } from 'node:path'
        export const backendBundleOptions={}
        export const build=({outfile})=>writeFile(outfile,'')
        export const copyMemoryAssets=()=>{},copyMemoryRuntime=()=>{},writeFixture=()=>{}
        export const spawn=(_node,_args,options)=>launch(process.execPath,[resolve(options.stdio?.includes('ipc')?'host.mjs':'worker.mjs')],
          {...options,env:{...options.env,PROBE_ATTEMPT:process.env.PROBE_ATTEMPT}})
      `,
          }))
        },
      },
    ],
  })
  return (when: string) => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-'], {
      input: bundle.outputFiles[0]!.text,
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
      env: { PROBE_ATTEMPT: when },
    })
    if (result.error) throw result.error
    return result
  }
}

it('counts actual model requests through Host shutdown, even if the Host recovers', async () => {
  const check = await layoutProbe(scratch())
  const idle = check('none')
  expect(idle.status, idle.stderr).toBe(0)
  const report = JSON.parse(idle.stdout)
  expect(report.defaultCoreHttp).toHaveLength(3)
  expect(report.modelRequests).toBe(0)
  const stopped = check('exit')
  expect.soft(stopped.status).toBe(1)
  expect.soft(stopped.stderr).toMatch(/Host.*exit.*7/i)
  expect.soft(stopped.stdout).not.toContain('defaultCoreHttp')
  for (const phase of ['worker', 'open', 'close']) {
    const attempt = check(phase)
    expect.soft(attempt.status, phase + ': ' + attempt.stdout).toBe(1)
    expect.soft(attempt.stderr).toMatch(/unexpected model requests?: 1/i)
  }
})
