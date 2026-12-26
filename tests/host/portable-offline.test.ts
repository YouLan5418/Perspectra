import { spawnSync } from 'node:child_process'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

// Run the release CLI's real connection setup and smoke-report logic without a full
// graphical payload. This test checks routing only. entry-layout tests the real binaries.
it.runIf(process.platform === 'win32' && process.arch === 'x64')(
  'saves a monitored local connection in offline portable checks and counts requests until stop',
  async () => {
    const { outputFiles } = await build({
      entryPoints: ['scripts/release/verify-portable.mjs'],
      write: false,
      bundle: true,
      format: 'esm',
      platform: 'node',
      plugins: [
        {
          name: 'synthetic-portable',
          setup(api) {
            api.onResolve({ filter: /^(node:child_process|esbuild|node:fs\/promises)$/ }, () => ({
              path: 'payload',
              namespace: 'fixture',
            }))
            api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
              contents: `
        import {EventEmitter} from 'node:events'
        import {PassThrough,Writable} from 'node:stream'
        const assets="export const DEFAULT_PAGE='',DEFAULT_SCRIPT='',DEFAULT_STYLE='',HOST_ACTIVITY_PAGE=''"
        export const build=()=>({outputFiles:[{contents:Buffer.from(assets)}]}),transform=()=>({code:''})
        export const access=file=>{if(file.endsWith('python')||file.endsWith('python.exe'))throw Object.assign(Error('absent'),{code:'ENOENT'})}
        export const mkdir=()=>{},readdir=()=>[],execFileSync=()=>'{}'
        export const readFile=file=>{
          if(file.endsWith('index.html'))return ''
          if(file.endsWith('build-info.json'))return JSON.stringify({includesDemoPacks:false,memoryRuntime:'Node worker',onnxruntimeNode:'1'})
          if(file.endsWith('e5-assets.json'))return '{"files":{}}'
          return JSON.stringify({version:'1',type:file.includes('cjs')?'commonjs':'module'})
        }
        export const writeFile=(file,value)=>{if(file.endsWith('smoke-result.json'))console.log(value)}
        const fetchModel=globalThis.fetch
        globalThis.fetch=async()=>new Response('')
        export function spawn(_node,_args,options) {
          const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),exitCode:null})
          let loaded=false,endpoint
          child.stdin=new Writable({
            async write(bytes,_encoding,done){
              const request=JSON.parse(bytes)
              const op=request.operation
              if(op==='connection-save'){
                endpoint=new URL(request.connection.endpoint)
                if(endpoint.hostname!=='127.0.0.1'||endpoint.port==='8046') throw Error('offline check configured an unmonitored gateway')
                if(!options.env.TMP||options.env.TMP!==options.env.TEMP) throw Error('missing private SQLite scratch directory')
              }
              if(op==='test-model')throw Error('unexpected online probe')
              if(op==='load')loaded=true
              if(op==='stop'&&process.env.ATTEMPT==='yes')await fetchModel(endpoint,{method:'POST',body:'{}'})
              const result={packs:loaded?[{id:'fixture'}]:[],instances:[{id:'sample'}],core:{state:'running'},url:'http://127.0.0.1/'}
              child.stdout.write(JSON.stringify({ok:true,result})+String.fromCharCode(10))
              done()
            },
            final(done){child.exitCode=process.env.ATTEMPT==='exit'?7:0;child.emit('exit',child.exitCode);done()}
          })
          return child
        }
      `,
            }))
          },
        },
      ],
    })
    function run(attempt: string) {
      const result = spawnSync(
        process.execPath,
        ['--input-type=module', '-', 'fixture-root', 'fresh-data', 'generated-pack', 'offline'],
        {
          input: outputFiles[0]!.text,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 12000,
          env: { ATTEMPT: attempt },
        },
      )
      if (result.error) throw result.error
      return result
    }
    const quiet = run('no')
    expect(quiet.status, quiet.stderr).toBe(0)
    expect(quiet.stdout).toMatch(/"modelRequests":\s*0/)
    const failedExit = run('exit')
    expect.soft(failedExit.status).toBe(1)
    expect.soft(failedExit.stderr).toMatch(/Launcher.*exit.*7/i)
    expect.soft(failedExit.stdout).not.toContain('smoke passed')
    const noisy = run('yes')
    expect(noisy.status).toBe(1)
    expect(noisy.stderr).toMatch(/unexpected model requests?: 1/i)
    expect(noisy.stdout).not.toContain('smoke passed')
  },
)
