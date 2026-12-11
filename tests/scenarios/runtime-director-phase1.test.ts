import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { committedStatusTruth, SceneDecisionService } from '@perspectra/core'
import { currentEntityState } from '@perspectra/core/kernel'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { CharacterRuntimeAvailabilityService, WorldStore } from '@perspectra/core/store'
import { brandId, isJsonObject, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { startCarrierGateway } from '../../apps/host/src/runtime/carrier-gateway.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { carrierClient } from '../support/carrier-client.ts'
import { startStubModel } from '../support/stub-model.ts'
import {
  greenhouseBatch,
  greenhouseKeyItem,
  greenhouseLocation,
  greenhouseNpc,
  makeGreenhousePhase1Pack,
} from '../../examples/runtime-creation/greenhouse.ts'

const companion = 'character:companion',
  player = 'character:player'
const key = 'director-greenhouse-quest',
  point = 'greenhouse-water-restored'
const isClaim = (row: { eventType: string; data: unknown }) =>
  row.eventType === 'activity.updated' &&
  isJsonObject(row.data) &&
  row.data.operation === 'claim' &&
  JSON.stringify(row.data).includes(point)
const announcement = '温室开放了，找到水阀钥匙就可以帮忙。'
const secret = '旧聊只给澄：纸船坐标 S-923 是私有的。'

it('publishes an ordered batch through the Host, updates old Carrier, and plays and settles the keyed commission once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'director-phase1-'))
  const pack = join(root, 'pack'),
    saved = join(root, 'save')
  makeGreenhousePhase1Pack(pack)
  const lockedFiles = ['director.json', 'worldpack.source.json', 'entities.json', 'scripts/status.js']
  const original = lockedFiles.map(name => readFileSync(join(pack, name), 'utf8'))
  const model = await startStubModel()
  const calls: { actor: string; request: WorldJsonObject }[] = []
  model.decide = (actor, request) => {
    calls.push({ actor, request })
    return actor === greenhouseNpc
      ? { decision: 'publish', segments: [{ type: 'speech', text: '你好，钥匙应该还在后室。' }] }
      : { decision: 'abstain' }
  }
  const cleanup: Array<() => Promise<void>> = [() => model.close()]
  async function open(data = saved) {
    const runtime = await WorldHostRuntime.create({
      packPath: pack,
      dataDirectory: data,
      models: model.models,
      runtimeCreation: true,
    })
    cleanup.push(() => runtime.close())
    const token = randomBytes(32).toString('hex')
    const frontend = new FrontendActions(runtime)
    const server = createHostServer(runtime, token, undefined, undefined, { frontendActions: frontend })
    const origin = 'http://127.0.0.1:' + (await listenOnSafePort(server))
    cleanup.push(async () => {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    })
    const response = (path: string, body?: object) =>
      fetch(origin + path, {
        headers: { 'x-playtest-token': token, 'content-type': 'application/json' },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      })
    const call = async (path: string, body?: object) => {
      const result = await response(path, body),
        value = await result.json()
      expect(result.ok, path + ': ' + JSON.stringify(value).slice(0, 420)).toBe(true)
      return value
    }
    const view = () => call('/frontend-api/v1/view') as Promise<Awaited<ReturnType<FrontendActions['view']>>>
    const perform = async (label: string) => {
      const offer = (await view()).actions.find(row => row.label === label)
      expect(offer, label).toBeDefined()
      await call('/api/perform', offer!.action)
    }
    const speech = (text: string, actor: string, scope = 'direct') =>
      call('/api/submit', {
        text: '/act speak ' + JSON.stringify({ text, scope, addresseeIds: [actor] }),
      })
    const activity = (operation: string, activityId: string | null, revision: number, requestId = randomUUID()) => ({
      activityKey: key,
      activityId,
      revision,
      operation,
      parameters: {},
      requestId,
    })
    const read = <T>(fn: (store: WorldStore) => T) => {
      const store = new WorldStore(join(data, 'world.sqlite'))
      try {
        return fn(store)
      } finally {
        store.close()
      }
    }
    const facts = () => read(store => store.readEvents(runtime.address))
    const status = () => committedStatusTruth(facts())
    const sources = (actor: string, through: number) =>
      read(store => {
        const memory = new AuthorizedSourceStore(join(data, 'memory.sqlite'), store)
        try {
          return memory.sources(runtime.address, brandId(actor, 'CharacterId'), through)
        } finally {
          memory.close()
        }
      })
    const prepare = async (proposal = greenhouseBatch) => {
      const draft = runtime.director.prepare(proposal)
      expect(draft.ticket).not.toBeNull()
      runtime.director.propose(draft.ticket!)
      return runtime.confirmDirector(draft.ticket!)
    }
    return {
      runtime,
      response,
      call,
      view,
      perform,
      speech,
      activity,
      facts,
      status,
      sources,
      read,
      prepare,
      carrier: async () => {
        const carrierToken = randomBytes(32).toString('hex')
        const gateway = await startCarrierGateway(
          { token: carrierToken, permissions: ['view'] },
          () => ({
            ...runtime.address,
            playerId: runtime.playerId,
            worldVersion: runtime.worldVersion,
            generation: runtime.presentationGeneration,
            available: runtime.carrierAvailable,
          }),
          frontend,
        )
        cleanup.push(() => gateway.close())
        return async () => (await carrierClient(gateway, carrierToken))!
      },
    }
  }

  try {
    const f = await open()
    await f.speech(secret, companion, 'private')
    const before = f.read(store => store.head(f.runtime.address))
    const savedBefore = await f.runtime.saveNode('创作之前')
    expect(JSON.stringify(f.sources(companion, before.headSeq))).toContain(secret)
    const previousStatus = f.status()
    const connect = await f.carrier()
    const old = await connect()
    const oldView = await old.wait('view.snapshot')
    expect(JSON.stringify(oldView.view)).not.toContain('前往 旧温室')
    expect(() =>
      f.runtime.director.prepare({
        ...greenhouseBatch,
        id: 'bad-last',
        operations: [
          ...greenhouseBatch.operations.slice(0, 3),
          { ...greenhouseBatch.operations[3], resultPoint: 'missing' },
        ],
      }),
    ).toThrow(/结果点/)
    expect(() =>
      f.runtime.director.prepare({
        ...greenhouseBatch,
        id: 'bad-order',
        operations: [greenhouseBatch.operations[1], greenhouseBatch.operations[0]],
      }),
    ).toThrow(/前置操作/)
    expect(f.read(store => store.head(f.runtime.address))).toEqual(before)
    expect(f.read(store => store.runtimeContent(f.runtime.address))).toEqual([])
    expect(f.runtime.director.inspect().resultPoints).toEqual([
      expect.objectContaining({ id: point, keyItemId: greenhouseKeyItem }),
    ])

    const result = await f.prepare()
    expect(result).toMatchObject({ status: 'loaded', requestId: greenhouseBatch.id })
    f.read(store => {
      const split = { ...f.runtime.address, branchId: brandId('branch:director-v2-mid-cut', 'BranchId') }
      expect(() => store.forkBranch(f.runtime.address, split, before.headSeq + 1)).toThrow(/inside a runtime content/)
    })
    await old.close
    const fresh = await connect()
    const freshView = await fresh.wait('view.snapshot')
    expect(freshView.viewEpoch).not.toBe(oldView.viewEpoch)
    expect(JSON.stringify(freshView.view)).toContain('前往 旧温室')
    expect(f.runtime.director.prepare(greenhouseBatch)).toMatchObject({ ticket: null, publication: result })
    const pointReuse = { ...greenhouseBatch.operations[3], key: 'duplicate-point' }
    const published = f.read(store => store.head(f.runtime.address))
    expect(() => f.runtime.director.prepare({ version: 2, id: 'copy-point', operations: [pointReuse] })).toThrow(
      /已使用该委托结果点/,
    )
    expect(f.read(store => store.head(f.runtime.address))).toEqual(published)
    const initialized = f.status()
    const { [greenhouseNpc]: newlyAdded, ...others } = initialized.characters
    expect(others).toEqual(previousStatus.characters)
    expect(initialized.public).toEqual(previousStatus.public)
    expect(newlyAdded).toEqual({ 'private-garden-skill': 7 })
    expect(JSON.stringify(f.sources(greenhouseNpc, result.headSeq))).not.toContain(secret)
    expect((await f.view()).statusBar?.filter(row => row.key === 'private-garden-skill')).toMatchObject([
      { holderId: player, value: 701 },
    ])

    await f.perform('前往 旧温室')
    const scene = (await f.view()).scene
    expect(scene?.locationId).toBe(greenhouseLocation)
    expect(scene?.recipients?.map(row => row.id)).toContain(greenhouseNpc)
    const afterPrivate = calls.length
    await f.speech('学姐，钥匙在哪里？', greenhouseNpc)
    const request = calls.slice(afterPrivate).find(row => row.actor === greenhouseNpc)!.request
    expect(JSON.stringify(request)).not.toContain(secret)
    expect(JSON.stringify(request)).not.toContain('"private-garden-skill":701')
    expect(JSON.stringify(await f.view())).toContain('钥匙应该还在后室')
    const beforeClock = calls.length
    await f.perform('快进到两天后的深夜')
    expect(calls).toHaveLength(beforeClock)
    expect((await f.view()).history.map(row => row.text).join('\n')).toContain(announcement)
    expect((await f.view()).actions.some(row => row.label === '开始 温室委托')).toBe(false)
    expect((await f.response('/api/activity', f.activity('start', null, 0))).ok).toBe(false)

    await f.perform('前往 后室')
    await f.perform('找出水阀钥匙')
    expect(currentEntityState(f.facts(), greenhouseKeyItem)?.holderId).toBe(player)
    await f.perform('前往 旧温室')
    expect((await f.view()).actions.some(row => row.label === '开始 温室委托')).toBe(true)
    const branchBeforeClaim = await f.runtime.saveNode('找到钥匙，委托之前')
    await f.call('/api/activity', f.activity('start', null, 0))
    for (const operation of ['draw', 'accept']) {
      const state = (await f.runtime.state()).activity!
      await f.call('/api/activity', f.activity(operation, String(state.id), Number(state.revision)))
    }
    const state = (await f.runtime.state()).activity!
    const claim = f.activity('claim', String(state.id), Number(state.revision))
    await f.call('/api/activity', claim)
    await f.response('/api/activity', claim)
    expect(f.status().public).toMatchObject({ 'greenhouse-unlocked': true, 'garden-stamps': 1 })
    expect(f.facts().filter(isClaim)).toHaveLength(1)
    const done = (await f.runtime.state()).activity!
    await f.call('/api/activity', f.activity('leave', String(done.id), Number(done.revision)))
    expect((await f.view()).actions.some(row => row.label === '开始 温室委托')).toBe(false)
    const publishedPoint = f.facts().find(isClaim)!
    expect(
      f.facts().filter(row => row.transactionId === publishedPoint.transactionId && row.eventType === 'status.updated'),
    ).toHaveLength(1)
    const realizedSources = JSON.stringify(f.sources(greenhouseNpc, f.facts().at(-1)!.seq))
    expect(realizedSources).toContain('学姐，钥匙在哪里？')
    expect(realizedSources).not.toContain(secret)
    await f.runtime.close()

    const reopened = await open()
    expect(reopened.status().public).toMatchObject({ 'greenhouse-unlocked': true, 'garden-stamps': 1 })
    expect(reopened.status().characters[greenhouseNpc]).toEqual(newlyAdded)
    await reopened.response('/api/activity', claim)
    await reopened.perform('快进到两天后的深夜')
    expect(reopened.status().public['garden-stamps']).toBe(1)
    expect(reopened.facts().filter(isClaim)).toHaveLength(1)
    expect(
      reopened
        .facts()
        .filter(
          row =>
            row.eventType === 'observation.upsert' &&
            isJsonObject(row.data) &&
            isJsonObject(row.data.value) &&
            row.data.value.observerId === greenhouseNpc &&
            JSON.stringify(row.data).includes(announcement),
        ),
    ).toHaveLength(1)

    const siblingPath = join(root, 'before-reward')
    restoreStoryNode(saved, branchBeforeClaim.id, siblingPath, branchBeforeClaim.packHash)
    const sibling = await open(siblingPath)
    expect(sibling.status().public).toMatchObject({ 'greenhouse-unlocked': false, 'garden-stamps': 0 })
    expect(sibling.status().characters[greenhouseNpc]).toEqual(newlyAdded)
    expect((await sibling.view()).actions.some(row => row.label === '开始 温室委托')).toBe(true)
    expect(JSON.stringify(sibling.sources(greenhouseNpc, sibling.facts().at(-1)!.seq))).not.toContain(secret)
    await sibling.call('/api/activity', sibling.activity('start', null, 0))
    for (const operation of ['draw', 'accept', 'claim']) {
      const state = (await sibling.runtime.state()).activity!
      await sibling.call('/api/activity', sibling.activity(operation, String(state.id), Number(state.revision)))
    }
    expect(sibling.status().public).toMatchObject({ 'greenhouse-unlocked': true, 'garden-stamps': 1 })
    expect(sibling.facts().filter(isClaim)).toHaveLength(1)
    expect(reopened.status().public['garden-stamps']).toBe(1)

    const oldPath = join(root, 'before-publish')
    restoreStoryNode(saved, savedBefore.id, oldPath, savedBefore.packHash)
    const beforePublish = await open(oldPath)
    expect(beforePublish.read(store => store.runtimeContent(beforePublish.runtime.address))).toEqual([])
    expect((await beforePublish.view()).actions.some(row => row.label === '前往 旧温室')).toBe(false)
    expect(lockedFiles.map(name => readFileSync(join(pack, name), 'utf8'))).toEqual(original)
  } finally {
    for (const close of cleanup.reverse()) await close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
}, 90_000)

it('adds a character to an existing scene and schedules an event independently of any generated manifest change', async () => {
  const root = mkdtempSync(join(tmpdir(), 'director-phase1-independent-'))
  const packPath = join(root, 'pack'),
    dataDirectory = join(root, 'data')
  makeGreenhousePhase1Pack(packPath)
  const model = await startStubModel()
  let world: WorldHostRuntime | undefined
  try {
    world = await WorldHostRuntime.create({ packPath, dataDirectory, models: model.models, runtimeCreation: true })
    const runtime = world
    const read = <T>(fn: (store: WorldStore) => T) => {
      const store = new WorldStore(join(dataDirectory, 'world.sqlite'))
      try {
        return fn(store)
      } finally {
        store.close()
      }
    }
    const commit = async (id: string, operations: object[]) => {
      const draft = runtime.director.prepare({ id, version: 2, operations })
      runtime.director.propose(draft.ticket!)
      return runtime.confirmDirector(draft.ticket!)
    }
    const newId = 'character:director-gardener'
    await expect(
      commit('npc-only', [
        {
          kind: 'append-character',
          key: 'gardener',
          name: '园丁',
          portrayal: '在原有前室整理工具。',
          locationId: 'location:front-room',
        },
      ]),
    ).resolves.toMatchObject({ status: 'loaded' })
    const originalScene = (await runtime.state()).world.currentScene
    expect(originalScene?.recipients?.map(row => row.id)).toEqual(expect.arrayContaining([newId, companion]))
    const members = read(store => {
      const availability = new CharacterRuntimeAvailabilityService(join(dataDirectory, 'world.sqlite'))
      try {
        return new SceneDecisionService(store, availability).decide(
          runtime.address,
          runtime.playerId,
          store.head(runtime.address).headSeq,
        ).memberIds
      } finally {
        availability.close()
      }
    })
    expect(members.filter(id => id === newId)).toHaveLength(1)
    const manifest = read(store => store.readManifest(runtime.address))!
    const previous = runtime.director.inspect().revision
    const start = await commit('event-only', [
      {
        kind: 'schedule-world-event',
        key: 'bell',
        locationId: 'location:front-room',
        day: 2,
        slot: '午后',
        observation: '前室的钟响了。',
      },
    ])
    expect(start.revision).not.toBe(previous)
    expect(runtime.director.inspect().revision).toBe(start.revision)
    expect(read(store => store.readManifest(runtime.address))).toEqual(manifest)
    await runtime.submit('/status fast-forward {}')
    expect((await runtime.state()).transcript.some(row => row.text.includes('前室的钟响了。'))).toBe(true)
  } finally {
    await world?.close()
    await model.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
}, 60_000)
