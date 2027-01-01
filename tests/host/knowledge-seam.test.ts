import { useDecisionInputs } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { brandId, isJsonObject } from '@perspectra/sdk/contracts'
import type { KnowledgeInstance, SeamProvider } from '@perspectra/sdk'
import { CharacterViewBuilder } from '@perspectra/core/store'
import { loadHostPlugins, type HostPlugins } from '../../apps/host/src/host-plugins.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { startFakeProvider, fakeModels } from '../support/fake-provider.ts'

const inputFor = useDecisionInputs()
const roots: string[] = [],
  sessions: HostPlugins[] = [],
  runtimes: WorldHostRuntime[] = [],
  servers: Awaited<ReturnType<typeof startFakeProvider>>[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const r of runtimes.splice(0)) await r.close()
  for (const s of sessions.splice(0)) await s.close()
  for (const s of servers.splice(0)) await s.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function fresh() {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-seam-'))
  roots.push(root)
  return root
}
async function start(knowledge: SeamProvider<KnowledgeInstance>) {
  const server = await startFakeProvider('openai', () => ({ tool: { decision: 'abstain' } }))
  servers.push(server)
  const root = fresh()
  const runtime = await WorldHostRuntime.create({
    dataDirectory: root,
    packPath: packFixture('prototype-g1'),
    models: fakeModels(server.endpoint),
    plugins: { knowledge },
    serialScheduling: true,
  })
  runtimes.push(runtime)
  return { runtime, calls: server.calls, root }
}

it('loads an external knowledge service and uses it through the official context step', async () => {
  const path = join(fresh(), 'knowledge.mjs')
  writeFileSync(
    path,
    `export const hostApi='2.5'; export default ctx=>ctx.effect(()=>ctx.knowledge.register({id:'external-knowledge',version:'1.0.0',open:async()=>({select:context=>({source:'author_setting',entries:[{documentId:'marker',content:'knowledge-marker:'+context.character.characterId}]})})}))`,
  )
  const session = await loadHostPlugins([{ id: 'knowledge', path, enabled: true, nativeAllowed: true }])
  sessions.push(session)
  expect(session.skipped).toEqual([])
  const { runtime, calls } = await start(session.seams.knowledge!)
  await runtime.submit('你好')
  expect(calls.length).toBeGreaterThan(0)
  for (const call of calls) {
    const request = inputFor(call) as {
      context: { knowledge: { entries: [{ content: string }] }; character: { characterId: string } }
    }
    expect(call.userText).toContain(request.context.knowledge.entries[0].content)
    expect(request.context.knowledge.entries[0].content).toBe(
      'knowledge-marker:' + request.context.character.characterId,
    )
  }
})

it('fails opening instead of silently replacing a broken knowledge mechanism', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await expect(
    start({
      id: 'broken-knowledge',
      version: '1.0.0',
      open: async () => {
        throw new Error('cannot parse')
      },
    }),
  ).rejects.toThrow('插件 broken-knowledge 的 open 操作失败。')
})

it('attributes selection errors to the mechanism and preserves the player input', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { runtime, calls } = await start({
    id: 'broken-selection',
    version: '1.0.0',
    open: async () => ({
      select: () => {
        throw new TypeError('PRIVATE_MARKER')
      },
    }),
  })
  const state = await runtime.submit('你好')
  expect(state.notice).toContain('broken-selection')
  expect(state.transcript.some(line => line.player)).toBe(true)
  expect(calls).toHaveLength(0)
  const publicState = JSON.stringify(state)
  const logged = log.mock.calls.flat().map(String).join(' ')
  expect(publicState).not.toContain('PRIVATE_MARKER')
  expect(logged).toContain('broken-selection')
  expect(logged).not.toContain('PRIVATE_MARKER')
})

it('preserves the original storage error thrown through a Host callback from select', async () => {
  let hostFailure: unknown
  let rebuildCalls = 0
  const exactFailure = new Error('PRIVATE_CORE_MARKER')
  const { runtime } = await start({
    id: 'storage-knowledge',
    version: '1.0.0',
    open: async world => ({
      select: context => {
        const character = context.character
        if (!isJsonObject(character) || typeof character.characterId !== 'string')
          throw new TypeError('missing character')
        const throughSeq = world.world.head().headSeq
        const rebuild = vi.spyOn(CharacterViewBuilder.prototype, 'readFieldsAt').mockImplementationOnce(() => {
          rebuildCalls++
          throw exactFailure
        })
        try {
          world.world.characterObservations(brandId(character.characterId, 'CharacterId'), throughSeq)
        } catch (error) {
          hostFailure = error
          throw error
        } finally {
          rebuild.mockRestore()
        }
        return undefined
      },
    }),
  })
  const failure = await runtime.submit('你好').then(
    () => undefined,
    error => error,
  )
  expect(rebuildCalls).toBe(1)
  expect(hostFailure).toBe(exactFailure)
  expect(failure).toBe(exactFailure)
})

it('opens independent candidate instances, closes each one, and compares public identity', async () => {
  const instances: { closed: boolean }[] = []
  const identity = { mode: 1 }
  const { runtime } = await start({
    id: 'counted-knowledge',
    version: '1.0.0',
    identity,
    open: async () => {
      const instance = { closed: false }
      instances.push(instance)
      return {
        select: () => undefined,
        close: () => {
          instance.closed = true
        },
      }
    },
  })
  const first = await runtime.submit('你好')
  const before = instances.length
  await runtime.regenerate(first.tailRound!.id!, 'knowledge-regenerate')
  expect(instances.length).toBeGreaterThan(before)
  const current = await runtime.state()
  identity.mode = 2
  await expect(runtime.regenerate(current.tailRound!.id!, 'knowledge-changed')).rejects.toThrow('环境已改变')
  await runtime.close()
  expect(instances.every(instance => instance.closed)).toBe(true)
})

it.each(['open', 'reopen', 'detach'])('rejects a changed provider identity during candidate %s', async stage => {
  const identity = { mode: 1 }
  let liveCloses = 0
  const { runtime, root, calls } = await start({
    id: 'reopening-knowledge',
    version: '1.0.0',
    identity,
    open: async world => {
      if (world.candidate && stage === 'open') identity.mode = 2
      return {
        select: () => undefined,
        close: () => {
          if (!world.candidate) liveCloses++
          if (world.candidate ? stage === 'reopen' : stage === 'detach') identity.mode = 2
        },
      }
    },
  })
  const first = await runtime.submit('你好')
  const before = readFileSync(join(root, 'current-world.json'), 'utf8')
  const originalCalls = calls.length
  await expect(runtime.regenerate(first.tailRound!.id!, 'knowledge-' + stage)).rejects.toThrow('环境已改变')
  expect(identity.mode).toBe(2)
  if (stage === 'open') expect(calls).toHaveLength(originalCalls)
  if (stage !== 'detach') expect(liveCloses).toBe(0)
  expect(readFileSync(join(root, 'current-world.json'), 'utf8')).toBe(before)
  expect((await runtime.state()).tailRound!.id).toBe(first.tailRound!.id)
})
