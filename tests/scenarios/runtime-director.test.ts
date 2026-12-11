import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { makeGreenhouseDemoPack, greenhouse } from '../../examples/runtime-creation/greenhouse.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { startStubModel } from '../support/stub-model.ts'

const npc = 'character:director-greenhouse'
const site = 'location:director-greenhouse'
const key = 'director-greenhouse'

it('publishes an actual four-part director addition and keeps its knowledge, schedule and restoration branch-local', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-director-e2e-'))
  const packPath = join(root, 'pack')
  makeGreenhouseDemoPack(packPath)
  const original = readFileSync(join(packPath, 'worldpack.source.json'), 'utf8')
  const dataDirectory = join(root, 'game')
  const model = await startStubModel()
  const calls: { id: string; input: WorldJsonObject }[] = []
  model.decide = (id, input) => {
    calls.push({ id, input })
    return id === npc
      ? { decision: 'publish', segments: [{ type: 'speech', text: '欢迎来温室。' }] }
      : { decision: 'abstain' }
  }
  const cleanup: (() => Promise<void>)[] = []
  async function open(directory: string, runtimeCreation = true) {
    const runtime = await WorldHostRuntime.create({
      packPath,
      dataDirectory: directory,
      runtimeCreation,
      storyNodes: true,
      models: model.models,
    })
    const token = randomBytes(32).toString('hex')
    const server = createHostServer(runtime, token)
    const origin = 'http://127.0.0.1:' + (await listenOnSafePort(server))
    const close = async () => {
      if (server.listening) {
        server.closeAllConnections()
        await new Promise<void>(done => server.close(() => done()))
      }
      await runtime.close()
    }
    cleanup.push(close)
    const call = async (url: string, body?: object) => {
      const response = await fetch(origin + url, {
        headers: { 'x-playtest-token': token, 'content-type': 'application/json' },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      })
      const result = await response.json()
      expect(response.ok, url + ' ' + JSON.stringify(result).slice(0, 440)).toBe(true)
      return result
    }
    return {
      runtime,
      close,
      origin,
      call,
      view: () => call('/frontend-api/v1/view'),
      perform: async (label: string) => {
        const state = await call('/frontend-api/v1/view')
        const action = state.actions.find((row: { label: string }) => row.label === label)
        expect(action, label).toBeDefined()
        return call('/api/perform', action.action)
      },
      move: (loc: string) => call('/api/perform', { actionType: 'move', parameters: { locationId: loc } }),
      activity: (id: string | null, revision: number, operation: string) =>
        call('/api/activity', {
          activityKey: key,
          activityId: id,
          revision,
          operation,
          parameters: {},
          requestId: randomUUID(),
        }),
    }
  }
  try {
    const f = await open(dataDirectory)
    expect((await fetch(f.origin + '/')).status).toBe(200)
    const read = <T>(dir: string, fn: (store: WorldStore) => T) => {
      const store = new WorldStore(join(dir, 'world.sqlite'))
      try {
        return fn(store)
      } finally {
        store.close()
      }
    }
    const head = () => read(dataDirectory, store => store.head(f.runtime.address))
    const manifest = () => read(dataDirectory, store => store.readManifest(f.runtime.address)!)
    const occurrences = (dir: string) =>
      read(dir, store =>
        store.readEvents(f.runtime.address).flatMap(event => {
          if (event.eventType !== 'world.tick-advanced') return []
          const authority = store.readRoundAuthority(f.runtime.address, event.transactionId)?.authority
          return (
            (authority?.occurrences as { ruleId: string }[] | undefined)?.filter(
              row => row.ruleId === 'director.greenhouse',
            ) ?? []
          )
        }),
      )
    const before = head()
    const baseManifest = manifest()
    const pre = await f.runtime.saveNode('创作之前')
    expect(f.runtime.director.inspect().templates).toContain('encounter-quest/v1')
    expect(() => f.runtime.director.prepare({ ...greenhouse, role: 'player' })).toThrow()
    expect(() => f.runtime.director.prepare({ ...greenhouse, day: 0 })).toThrow()
    const draft = f.runtime.director.prepare(greenhouse)
    await expect(f.runtime.confirmDirector(draft.ticket!)).rejects.toThrow()
    f.runtime.director.propose(draft.ticket!)
    expect(head()).toEqual(before)
    expect(manifest()).toEqual(baseManifest)
    expect(await f.view()).not.toMatchObject({ world: { currentScene: { locationId: site } } })
    await f.runtime.confirmDirector(draft.ticket!)
    expect(head().headSeq - before.headSeq).toBe(4)
    expect(f.runtime.director.prepare(greenhouse).alreadyCommitted).toBe(true)
    expect(() => f.runtime.director.prepare({ ...greenhouse, characterName: '改写' })).toThrow()
    expect(() => f.runtime.director.prepare({ ...greenhouse, id: 'new-request' })).toThrow()
    expect(JSON.stringify(manifest())).toContain(npc)
    expect(read(dataDirectory, store => store.readManifest(f.runtime.address, before.headSeq))).toEqual(baseManifest)
    read(dataDirectory, store => {
      const child = { ...f.runtime.address, branchId: brandId('branch:bad-mid-cut', 'BranchId') }
      expect(() => store.forkBranch(f.runtime.address, child, before.headSeq + 1)).toThrow(/inside a runtime content/)
    })
    const waiting = await f.runtime.saveNode('新增之后，开放之前')
    const stale = f.runtime.director.prepare({ ...greenhouse, id: 'new-ticket', key: 'second', day: 6 })
    f.runtime.director.propose(stale.ticket!)
    await f.move(site)
    await expect(f.runtime.confirmDirector(stale.ticket!)).rejects.toThrow(/重新预检/)
    // The actual game's direct-speech entry runs the new character, not a director-authored reply.
    await f.call('/api/submit', {
      text:
        '/act speak ' +
        JSON.stringify({
          text: '你好，新来的学姐。',
          scope: 'direct',
          addresseeIds: [npc],
        }),
    })
    expect(calls.map(c => c.id)).toContain(npc)
    expect(JSON.stringify(calls.find(c => c.id === npc)!.input)).not.toContain(greenhouse.announcement)
    expect(JSON.stringify(await f.view())).toContain('欢迎来温室。')
    expect(JSON.stringify((await f.view()).actions)).not.toContain(key)
    expect(occurrences(dataDirectory)).toHaveLength(0)
    await expect(f.activity(null, 0, 'start')).rejects.toThrow()
    expect((await f.runtime.state()).activity).toMatchObject({ id: null, manualStart: false })
    const callsBefore = calls.length
    await f.perform('快进到两天后的深夜')
    expect(calls).toHaveLength(callsBefore)
    expect(occurrences(dataDirectory)).toHaveLength(1)
    expect(JSON.stringify(await f.view())).toContain(greenhouse.announcement)
    expect(((await f.runtime.state()).activity?.game as WorldJsonObject | undefined)?.active).not.toBe(true)
    const wasDue = await f.runtime.saveNode('开放之后')
    const pending = f.runtime.director.prepare({ ...greenhouse, id: 'while-active', key: 'during', day: 6 })
    f.runtime.director.propose(pending.ticket!)
    const begun = await f.activity(null, 0, 'start')
    expect(begun.activity.game.active).toBe(true)
    await expect(f.runtime.confirmDirector(pending.ticket!)).rejects.toThrow(/活动结束/)
    expect(read(dataDirectory, store => store.runtimeContent(f.runtime.address))).toHaveLength(1)
    for (const operation of ['draw', 'accept', 'claim', 'leave']) {
      const state = await f.runtime.state()
      await f.activity(String(state.activity!.id), Number(state.activity!.revision), operation)
    }
    expect(((await f.runtime.state()).activity?.game as WorldJsonObject | undefined)?.active).not.toBe(true)
    expect(readFileSync(join(packPath, 'worldpack.source.json'), 'utf8')).toBe(original)
    await f.close()
    const reopened = await open(dataDirectory, false)
    expect(() => reopened.runtime.director).toThrow()
    await reopened.perform('快进到两天后的深夜')
    expect(occurrences(dataDirectory)).toHaveLength(1)
    await reopened.close()

    // Formal StoryNodes select the branch prefix, not the latest parent world.
    const old = join(root, 'branch-before')
    restoreStoryNode(dataDirectory, pre.id, old, pre.packHash)
    const oldHost = await open(old)
    await expect(oldHost.runtime.confirmDirector(stale.ticket!)).rejects.toThrow(/提案/)
    expect(read(old, store => store.runtimeContent(oldHost.runtime.address))).toEqual([])
    await oldHost.perform('快进到两天后的深夜')
    expect(occurrences(old)).toHaveLength(0)
    const sibling = join(root, 'branch-waiting')
    restoreStoryNode(dataDirectory, waiting.id, sibling, pre.packHash)
    const siblingHost = await open(sibling)
    expect(read(sibling, store => store.runtimeContent(siblingHost.runtime.address))).toHaveLength(1)
    await siblingHost.perform('快进到两天后的深夜')
    expect(occurrences(sibling)).toHaveLength(1)
    expect(JSON.stringify(await siblingHost.view())).not.toContain(greenhouse.announcement)
    await siblingHost.move(site)
    expect(JSON.stringify((await siblingHost.view()).actions)).toContain('开始 温室开放日')
    const after = join(root, 'branch-after')
    restoreStoryNode(dataDirectory, wasDue.id, after, pre.packHash)
    const afterHost = await open(after)
    await afterHost.perform('快进到两天后的深夜')
    expect(occurrences(after)).toHaveLength(1)
    expect(occurrences(dataDirectory)).toHaveLength(1)

    // A genuine overlay remains tied to the original pack, even when the owner mode is off.
    await afterHost.close()
    const directorFile = join(packPath, 'director.json')
    const lockedDirector = readFileSync(directorFile, 'utf8')
    writeFileSync(directorFile, lockedDirector + '\n')
    try {
      await expect(open(after, false)).rejects.toThrow(/已有运行时创作内容.*原世界包/)
      expect(read(after, store => store.runtimeContent(afterHost.runtime.address))).toHaveLength(1)
    } finally {
      writeFileSync(directorFile, lockedDirector)
    }
    const originalPack = await open(after, false)
    expect(originalPack.runtime.address).toEqual(afterHost.runtime.address)
    expect(occurrences(after)).toHaveLength(1)
  } finally {
    for (const close of cleanup.reverse()) await close()
    await model.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
}, 120_000)
