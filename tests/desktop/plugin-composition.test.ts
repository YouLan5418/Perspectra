import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { loadHostPlugins, type HostPlugins } from '../../apps/host/src/host-plugins.ts'
import { composeWorldSeams } from '../../apps/host/src/official-bundle.ts'

const roots: string[] = [],
  sessions: HostPlugins[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const session of sessions.splice(0)) await session.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function writePlugins(sources: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'plugin-composition-'))
  roots.push(root)
  return sources.map((source, i) => {
    const path = join(root, `plugin-${i}.mjs`)
    writeFileSync(path, `export const hostApi='2.4';\n${source}`)
    writeFileSync(
      path.replace(/\.mjs$/u, '.plugin.json'),
      JSON.stringify({
        id: `plugin-${i}`,
        name: `plugin-${i}`,
        version: '1.0.0',
        services: source.includes('ctx.scheduler') ? ['scheduler'] : [],
      }),
    )
    return { id: `plugin-${i}`, path, nativeAllowed: true, enabled: true }
  })
}

async function load(sources: string[]) {
  const session = await loadHostPlugins(writePlugins(sources))
  sessions.push(session)
  return session
}

it('activates an earlier consumer after a later plugin supplies its Cordis service', async () => {
  const session = await load([
    `export default { inject:['later'], apply(ctx) { ctx.effect(()=>ctx.scheduler.register({id:ctx.later.name,version:'1.0.0',open:async()=>({run:async()=>({})})})) } }`,
    `import {Service} from '@deepseek-ai/cordis'; export default class Later extends Service {constructor(ctx){super(ctx,'later');this.name='from-later'}}`,
  ])
  expect(session.skipped).toEqual([])
  expect(session.seams.scheduler.id).toBe('from-later')
})

it('keeps a late-provided service available through its earlier consumer cleanup', async () => {
  const settings = writePlugins([
    `import { events, cleanupStarted, cleanupGate } from './plugin-1.mjs'
    export default {
      inject: ['later'],
      apply(ctx) {
        events.push('consumer ready: ' + ctx.later.read())
        ctx.effect(() => async () => {
          events.push('consumer closing')
          cleanupStarted.resolve()
          await cleanupGate.promise
          events.push('consumer closed: ' + ctx.later.read())
        })
      },
    }`,
    `export const events = []
    export const cleanupStarted = Promise.withResolvers()
    export const cleanupGate = Promise.withResolvers()
    export default async function (ctx) {
      events.push('provider starting')
      await Promise.resolve()
      let active = true
      ctx.provide('later', {
        read() {
          if (!active) throw new Error('provider has closed')
          return 'available'
        },
      })
      ctx.effect(() => () => {
        active = false
        events.push('provider closed')
      })
    }`,
  ])
  const probe = (await import(pathToFileURL(settings[1]!.path).href)) as {
    events: string[]
    cleanupStarted: PromiseWithResolvers<void>
    cleanupGate: PromiseWithResolvers<void>
  }
  const session = await loadHostPlugins(settings)
  sessions.push(session)
  expect(session.skipped).toEqual([])
  expect(session.installed.map(entry => [entry.id, entry.enabled])).toEqual([
    ['plugin-0', true],
    ['plugin-1', true],
  ])
  expect(probe.events).toEqual(['provider starting', 'consumer ready: available'])

  const closing = session.close()
  try {
    await Promise.race([
      probe.cleanupStarted.promise,
      closing.then(() => {
        throw new Error('host closed before the consumer cleanup started')
      }),
    ])
    expect(probe.events).toEqual(['provider starting', 'consumer ready: available', 'consumer closing'])
  } finally {
    probe.cleanupGate.resolve()
    await closing
  }

  await session.close()
  expect(probe.events).toEqual([
    'provider starting',
    'consumer ready: available',
    'consumer closing',
    'consumer closed: available',
    'provider closed',
  ])
})

it('fails closed when a plugin with an unknown dependency need cannot start', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await expect(load([`export default {inject:['absent'], apply(){throw new Error('must not run')}}`])).rejects.toThrow(
    '插件 plugin-0 初始化失败',
  )
})

it('diagnoses mutually waiting services without inventing a dependency ordering', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await expect(
    load([
      `import {Service} from '@deepseek-ai/cordis'; export default class A extends Service {static inject=['b'];constructor(ctx){super(ctx,'a')}}`,
      `import {Service} from '@deepseek-ai/cordis'; export default class B extends Service {static inject=['a'];constructor(ctx){super(ctx,'b')}}`,
    ]),
  ).rejects.toThrow(/缺少服务或存在循环依赖/)
})

it('registers official context defaults through the public registry and respects explicit omission', async () => {
  const session = await load([])
  expect(session.seams.decisions).toHaveLength(5)
  expect(composeWorldSeams({ ...session.seams, decisionOrder: [] }).decisions).toEqual([])
  expect(composeWorldSeams().memory.id).toBe('official-memory-none')
})

it('keeps settings priority when the first plugin registers after asynchronous setup', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const code = (id: string, delay: number) =>
    `export default async ctx => { await new Promise(done=>setTimeout(done,${delay})); ctx.effect(()=>ctx.scheduler.register({id:'${id}',version:'1.0.0',open:async()=>({})})) }`
  await expect(load([code('first', 20), code('second', 0)])).rejects.toThrow('插件 plugin-1 初始化失败')
})
