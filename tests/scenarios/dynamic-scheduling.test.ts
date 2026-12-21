import { packFixture } from '../support/pack-fixture.ts'
import { movementAttention, watchMovement } from '../support/watch-movement.ts'
import { type Server } from 'node:http'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { currentLocation } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { runActivations } from '../support/run-activations.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { readTailSelection } from '../../apps/host/src/tail-storage.ts'
import { FrontendActions, projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { statusMarketWithoutRoundHook } from '../fixtures/status-market-no-hook.ts'
import { DEFAULT_PLAY_SETTINGS } from '../../apps/host/src/play-settings.ts'
import { createChatServer, fakeModels } from '../support/fake-provider.ts'

const roots: string[] = [],
  servers: Server[] = [],
  runtimes: WorldHostRuntime[] = [],
  releases: (() => void)[] = []
afterEach(async () => {
  for (const release of releases.splice(0)) release()
  for (const runtime of runtimes.splice(0)) await runtime.close()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})
const object = (value: unknown) => value as WorldJsonObject
const actor = (input: WorldJsonObject) => String(object(object(input.context).character).characterId)
const publish = (text: string) => ({ decision: 'publish', segments: [{ type: 'speech', text }] })
const move = (locationId: string) => ({ decision: 'perform', actionType: 'move', parameters: { locationId } })
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => {
    resolve = done
  })
  releases.push(resolve)
  return { promise, resolve }
}
async function fixture(
  witness = false,
  serialScheduling = false,
  continueAfterPublish: boolean | 'play setting' = false,
  status = false,
) {
  const root = mkdtempSync(join(tmpdir(), 'dynamic-scheduling-'))
  roots.push(root)
  const pack = join(root, 'pack'),
    data = join(root, 'data')
  cpSync(packFixture('prototype-g1'), pack, { recursive: true })
  const characters = JSON.parse(readFileSync(join(pack, 'characters.json'), 'utf8'))
  for (const character of characters.characters)
    character.initialLocationId =
      character.characterId === 'character:companion' ? 'location:front-room' : 'location:back-room'
  if (witness) {
    const file = join(pack, 'cognition.json')
    const cognition = JSON.parse(readFileSync(file, 'utf8'))
    cognition.characters.push({
      characterId: 'character:witness',
      observations: [
        {
          key: 'observation:witness-door',
          content: '我在前室门口。',
          epistemicKind: 'direct_observation',
          saliencePermille: 400,
        },
      ],
      goals: [],
    })
    writeFileSync(file, JSON.stringify(cognition))
    characters.characters.push({
      ...characters.characters[1],
      characterId: 'character:witness',
      displayName: '目击者',
      interactionBindings: [],
    })
  }
  writeFileSync(join(pack, 'characters.json'), JSON.stringify(characters))
  const scenes = JSON.parse(readFileSync(join(pack, 'scenes.json'), 'utf8'))
  scenes.scenes[0].participantIds = ['character:companion', ...(witness ? ['character:witness'] : [])]
  scenes.scenes[1].lifecycle = 'active'
  scenes.scenes[1].participantIds = ['character:player', 'character:friend']
  writeFileSync(join(pack, 'scenes.json'), JSON.stringify(scenes))
  if (status) {
    mkdirSync(join(pack, 'scripts'), { recursive: true })
    writeFileSync(join(pack, 'scripts/status.js'), statusMarketWithoutRoundHook())
    const source = JSON.parse(readFileSync(join(pack, 'worldpack.source.json'), 'utf8'))
    source.assetFiles = ['scripts/status.js']
    delete source.scripts
    writeFileSync(join(pack, 'worldpack.source.json'), JSON.stringify(source))
  }
  let decide: (input: WorldJsonObject) => unknown | Promise<unknown> = () => ({ decision: 'abstain' })
  const requests: WorldJsonObject[] = []
  const server = createChatServer((request, response) => {
    let body = ''
    request.on('data', chunk => {
      body += String(chunk)
    })
    request.on('end', () => {
      void (async () => {
        const wire = JSON.parse(body),
          input = JSON.parse(
            wire.messages.findLast((message: { role: string }) => message.role === 'user').content,
          ) as WorldJsonObject
        requests.push(input)
        try {
          const output = await decide(input)
          if (!response.destroyed) {
            response.writeHead(200, { 'content-type': 'application/json' })
            response.end(JSON.stringify({ message: { content: JSON.stringify(output) } }))
          }
        } catch {
          if (!response.destroyed) {
            response.writeHead(503)
            response.end('fixture unavailable')
          }
        }
      })()
    })
  })
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const runtime = await WorldHostRuntime.create({
    attention: movementAttention,
    dataDirectory: data,
    packPath: pack,
    models: fakeModels(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/chat`, 'openai', 'fixture'),
    timeoutMs: 10000,
    serialScheduling,
    // The Launcher turns it on through the player's play settings; experiments pass the host option.
    playSettings: {
      ...DEFAULT_PLAY_SETTINGS,
      // Door watchers share the autonomous budget, including simultaneous decisions in both rooms.
      autonomyNpcCalls: 12,
      ...(continueAfterPublish === 'play setting' ? { continueAfterPublish: 1 } : {}),
    },
    ...(continueAfterPublish === 'play setting' ? {} : { continueAfterPublish }),
    tuning: {
      maximumWaves: 3,
      maximumNpcCalls: 12,
      maximumCallsPerCharacter: 2,
      reactionDeadlineSeconds: 30,
      recentObservations: 16,
      recentSelfObservations: 8,
    },
  })
  runtimes.push(runtime)
  await watchMovement(runtime, ['character:companion', 'character:friend', ...(witness ? ['character:witness'] : [])])
  const events = () => {
    const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address)
    } finally {
      store.close()
    }
  }
  return {
    root,
    data,
    runtime,
    requests,
    events,
    setDecision: (fn: typeof decide) => {
      decide = fn
    },
  }
}
const enterFront = '/act move {"locationId":"location:front-room"}'

it.each([true, 'play setting'] as const)(
  'continues the same host activation after speaking, refreshes its scene and counts every HTTP call (%s)',
  async source => {
    const f = await fixture(false, false, source)
    let started = false
    f.setDecision(input => {
      if (actor(input) !== 'character:companion') return { decision: 'abstain' }
      if (!started) {
        started = true
        return publish('我去后室看看。')
      }
      if (input.afterPublication) return move('location:back-room')
      return { decision: 'abstain' }
    })
    const state = await f.runtime.submit(enterFront)
    expect(state.error).toBe(false)
    expect(currentLocation(f.events(), 'character:companion')).toBe('location:back-room')
    expect(f.requests.some(input => input.afterPublication === true)).toBe(true)
    expect(object(state.debug.activationCycle).calls).toBe(0)
    const cycle = object(state.debug.autonomy)
    expect(Number(cycle.autonomousCalls) + Number(cycle.reactionCalls)).toBe(f.requests.length)
    expect(f.requests.length).toBeLessThanOrEqual(12)
  },
)

it('keeps the speaking turn closed when the play setting is left at its default', async () => {
  const f = await fixture()
  let started = false
  f.setDecision(input => {
    if (actor(input) !== 'character:companion') return { decision: 'abstain' }
    if (!started) {
      started = true
      return publish('我去后室看看。')
    }
    return input.afterPublication ? move('location:back-room') : { decision: 'abstain' }
  })
  await f.runtime.submit(enterFront)
  expect(f.requests.some(input => input.afterPublication === true)).toBe(false)
  expect(currentLocation(f.events(), 'character:companion')).not.toBe('location:back-room')
})

it.each([false, true])('repairs a normal role through the host with counted calls (serial=%s)', async serial => {
  const f = await fixture(false, serial)
  let companionCalls = 0
  f.setDecision(input =>
    actor(input) === 'character:companion'
      ? ++companionCalls === 1
        ? { ...publish('非法受众不应发表'), scope: 'direct' }
        : companionCalls === 2
          ? publish('正常修正的回复')
          : { decision: 'abstain' }
      : { decision: 'abstain' },
  )
  const state = await f.runtime.submit(enterFront)
  expect(state.error).toBe(false)
  expect(state.transcript.some(line => line.text.includes('正常修正的回复'))).toBe(true)
  expect(state.transcript.some(line => line.text.includes('非法受众不应发表'))).toBe(false)
  expect(object(state.debug.activationCycle).calls).toBe(0)
  const cycle = object(state.debug.autonomy)
  expect(Number(cycle.autonomousCalls) + Number(cycle.reactionCalls)).toBe(f.requests.length)
  expect(f.requests.length).toBeLessThanOrEqual(12)
})

it('dispatches a new foreground reaction before a slow off-scene decision finishes, without exposing its reply', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  const f = await fixture(true),
    slow = deferred(),
    entered = deferred(),
    foreground = deferred()
  let companionCalls = 0,
    witnessSawReply = false
  f.setDecision(async input => {
    if (actor(input) === 'character:friend') {
      entered.resolve()
      await slow.promise
      return publish('后室私密回复紫竹')
    }
    if (actor(input) === 'character:companion')
      return ++companionCalls === 1 ? publish('前台第一句') : { decision: 'abstain' }
    witnessSawReply = JSON.stringify(input).includes('前台第一句')
    foreground.resolve()
    return { decision: 'abstain' }
  })
  const turn = f.runtime.submit(enterFront)
  await entered.promise
  await foreground.promise
  expect(witnessSawReply).toBe(true)
  const interim = await f.runtime.state()
  expect(interim.busy).toBe(true)
  expect(interim.canInterrupt).toBe(true)
  expect(interim.transcript.some(line => line.text.includes('前台第一句'))).toBe(true)
  slow.resolve()
  const result = await turn
  expect(result.error).toBe(false)
  expect(f.requests.filter(input => actor(input) === 'character:friend')).toHaveLength(1)
  expect(JSON.stringify(result)).not.toContain('后室私密回复紫竹')
  expect(
    f
      .events()
      .filter(event => event.eventType === 'character.speak' && object(event.data).characterId === 'character:friend'),
  ).toHaveLength(1)
}, 60000)

it('discards and replans a background answer when another character enters its scene', async () => {
  const f = await fixture(),
    entered = deferred(),
    slow = deferred()
  let friendCalls = 0,
    companionCalls = 0
  f.setDecision(async input => {
    if (actor(input) === 'character:friend') {
      if (++friendCalls === 1) {
        entered.resolve()
        await slow.promise
        return publish('过期的后室答复')
      }
      expect(JSON.stringify(input)).toContain('同行者')
      return publish('更新后的后室答复')
    }
    if (input.continuation) return publish('我已来到后室')
    if (++companionCalls > 1) return { decision: 'abstain' }
    await entered.promise
    return move('location:back-room')
  })
  const turn = f.runtime.submit(enterFront)
  await entered.promise
  await vi.waitFor(() => expect(currentLocation(f.events(), 'character:companion')).toBe('location:back-room'), {
    timeout: 10000,
  })
  await vi.waitFor(
    () =>
      expect(
        f
          .events()
          .some(event => event.eventType === 'character.speak' && JSON.stringify(event.data).includes('我已来到后室')),
      ).toBe(true),
    { timeout: 10000 },
  )
  slow.resolve()
  const result = await turn
  expect(friendCalls).toBe(2)
  expect(result.error).toBe(false)
  expect(f.events().some(event => JSON.stringify(event.data).includes('过期的后室答复'))).toBe(false)
  expect(f.events().some(event => JSON.stringify(event.data).includes('更新后的后室答复'))).toBe(true)
}, 60000)

it('accepts a new player input through the frontend before the off-scene model returns, then settles both tail boundaries', async () => {
  const f = await fixture(),
    entered = deferred(),
    slow = deferred()
  f.setDecision(async input => {
    if (actor(input) === 'character:friend') {
      entered.resolve()
      await slow.promise
      return publish('不能迟到提交的回复')
    }
    return { decision: 'abstain' }
  })
  const actions = new FrontendActions(f.runtime)
  const first = actions.perform({
    operation: 'speak',
    payload: { text: '先在后室说一句' },
    actionId: 'first',
    requestId: 'first',
  })
  await entered.promise
  expect(projectPlayerView(await f.runtime.state()).canInterrupt).toBe(true)
  expect((await actions.view()).inputProgress).toEqual({ actionId: 'first', committed: true })
  f.setDecision(() => ({ decision: 'abstain' }))
  const second = actions.perform({
    operation: 'speak',
    payload: { text: '现在听我这句' },
    actionId: 'second',
    requestId: 'second',
  })
  await vi.waitFor(
    async () =>
      expect((await f.runtime.state()).transcript.some(line => line.player && line.text === '现在听我这句')).toBe(true),
    { timeout: 10000 },
  )
  await second
  await first
  expect((await actions.view()).inputProgress).toBeUndefined()
  const selection = readTailSelection(f.data)!
  expect(selection.tail?.input).toEqual({ text: '现在听我这句' })
  expect(f.events().some(event => JSON.stringify(event.data).includes('不能迟到提交的回复'))).toBe(false)
  slow.resolve()
  const view = await f.runtime.state()
  expect(view.busy).toBe(false)
  expect(view.transcript.filter(line => line.player && line.text === '现在听我这句')).toHaveLength(1)
  const regenerated = await f.runtime.regenerate(view.tailRound!.id!, 'regen-after-interrupt')
  expect(regenerated.tailRound?.candidateIds).toHaveLength(2)
  expect(regenerated.transcript.filter(line => line.player && line.text === '现在听我这句')).toHaveLength(1)
}, 60000)

it.each([false, true])(
  'acknowledges a move before off-scene work finishes and lets the next move cancel it (with speech=%s)',
  async withSpeech => {
    const f = await fixture(),
      entered = deferred(),
      slow = deferred()
    f.setDecision(async input => {
      if (actor(input) === 'character:friend') {
        entered.resolve()
        await slow.promise
        return publish('玩家走后的场外嘀咕')
      }
      return { decision: 'abstain' }
    })
    const actions = new FrontendActions(f.runtime)
    const first = actions.perform({
      operation: 'perform',
      payload: { optionId: 'move:location:front-room', ...(withSpeech ? { say: { text: '我去前室。' } } : {}) },
      actionId: 'move:first',
      requestId: 'move:first',
    })
    await entered.promise
    await vi.waitFor(async () => expect((await f.runtime.state()).background).toBe(true), { timeout: 10000 })
    const state = await f.runtime.state()
    expect(state.busy).toBe(true)
    expect(state.responders).toEqual([])
    const view = await actions.view()
    expect(view.status).toBe('ready')
    expect(view.canInterrupt).toBeUndefined()
    expect(view.responders).toBeUndefined()
    expect(view.inputProgress).toEqual({ actionId: 'move:first', committed: true })
    expect(currentLocation(f.events(), 'character:player')).toBe('location:front-room')
    expect(JSON.stringify(view)).not.toContain('留守者 正在')
    f.setDecision(() => ({ decision: 'abstain' }))
    const second = await actions.perform({
      operation: 'perform',
      payload: { optionId: 'move:location:back-room' },
      actionId: 'move:second',
      requestId: 'move:second',
    })
    await first
    expect(second.status).toBe('ready')
    expect((await actions.view()).inputProgress).toBeUndefined()
    expect(currentLocation(f.events(), 'character:player')).toBe('location:back-room')
    expect(f.events().some(event => JSON.stringify(event.data).includes('玩家走后的场外嘀咕'))).toBe(false)
  },
  60000,
)

it('names only in-scene roles that are forming a response', async () => {
  const f = await fixture(),
    entered = deferred(),
    slow = deferred()
  f.setDecision(async input => {
    if (actor(input) === 'character:friend') {
      entered.resolve()
      await slow.promise
    }
    return { decision: 'abstain' }
  })
  const turn = f.runtime.submit('先在后室说一句')
  await entered.promise
  const state = await f.runtime.state()
  expect(state.background).toBe(false)
  expect(state.responders).toEqual(['留守者'])
  expect(projectPlayerView(state)).toMatchObject({ status: 'busy', responders: ['留守者'] })
  slow.resolve()
  await turn
  expect((await f.runtime.state()).responders).toEqual([])
}, 60000)

it('replans the second move when two in-flight roles choose to exchange rooms', async () => {
  const f = await fixture(),
    started = deferred(),
    release = deferred()
  let friendDecisions = 0,
    companionDecisions = 0
  f.setDecision(async input => {
    if (input.continuation) return { decision: 'abstain' }
    if (actor(input) === 'character:friend') {
      if (++friendDecisions === 1) {
        started.resolve()
        await release.promise
      } else expect(JSON.stringify(input)).toContain('同行者')
      return move('location:front-room')
    }
    if (++companionDecisions > 1) return { decision: 'abstain' }
    await started.promise
    return move('location:back-room')
  })
  const done = f.runtime.submit(enterFront)
  await started.promise
  await vi.waitFor(() => expect(currentLocation(f.events(), 'character:companion')).toBe('location:back-room'), {
    timeout: 10000,
  })
  expect(currentLocation(f.events(), 'character:friend')).toBe('location:back-room')
  release.resolve()
  const state = await done
  expect(state.error).toBe(false)
  expect(friendDecisions).toBe(2)
  expect(currentLocation(f.events(), 'character:friend')).toBe('location:front-room')
  const moved = f
    .events()
    .filter(event => event.eventType === 'character.moved' && object(event.data).characterId !== 'character:player')
  expect(moved.map(event => object(event.data).characterId)).toEqual(['character:companion', 'character:friend'])
  expect(f.requests.filter(input => actor(input) === 'character:friend' && input.continuation)).toHaveLength(1)
  expect(object(state.debug.execution).status).toBe('completed')
}, 60000)

it('preserves a committed move when its result-aware continuation is interrupted', async () => {
  const f = await fixture(),
    continuation = deferred(),
    slow = deferred()
  f.setDecision(async input => {
    if (actor(input) !== 'character:friend') return { decision: 'abstain' }
    if (!input.continuation) return move('location:front-room')
    continuation.resolve()
    await slow.promise
    return publish('未完成的行动续写')
  })
  const first = f.runtime.submit('请处理一下自己的安排')
  await continuation.promise
  expect(currentLocation(f.events(), 'character:friend')).toBe('location:front-room')
  f.setDecision(() => ({ decision: 'abstain' }))
  const second = await f.runtime.submit('我已经看到你过去了')
  await first
  slow.resolve()
  expect(second.busy).toBe(false)
  expect(currentLocation(f.events(), 'character:friend')).toBe('location:front-room')
  expect(
    f
      .events()
      .filter(event => event.eventType === 'character.moved' && object(event.data).characterId === 'character:friend'),
  ).toHaveLength(1)
  expect(f.events().some(event => JSON.stringify(event.data).includes('未完成的行动续写'))).toBe(false)
}, 60000)

it('keeps the serial comparison path and does not overlap same-scene requests', async () => {
  const f = await fixture(true, true)
  let active = 0,
    peak = 0
  f.setDecision(async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise<void>(done => setTimeout(done, 5))
    active--
    return { decision: 'abstain' }
  })
  await f.runtime.submit(enterFront)
  expect(peak).toBe(1)
}, 60000)

it('still runs both scenes concurrently in a pack with a status script', async () => {
  const f = await fixture(false, false, false, true),
    friend = deferred(),
    companion = deferred()
  let active = 0,
    peak = 0
  // Each first decision waits for the other role's to arrive: only concurrent dispatch can finish this round.
  f.setDecision(async input => {
    if (input.continuation) return { decision: 'abstain' }
    active++
    peak = Math.max(peak, active)
    if (actor(input) === 'character:friend') {
      friend.resolve()
      await companion.promise
    } else if (actor(input) === 'character:companion') {
      companion.resolve()
      await friend.promise
    }
    active--
    return { decision: 'abstain' }
  })
  const state = await f.runtime.submit(enterFront)
  expect(state.error).toBe(false)
  expect(peak).toBe(2)
  const activated = f.runtime
    .creatorInspection()
    .characters.filter(character => character.processing.lastActivation !== null)
    .map(character => character.id)
  expect(activated).toEqual(expect.arrayContaining(['character:companion', 'character:friend']))
}, 60000)

it('bounds repeated stale replanning for one character', async () => {
  const actorId = 'character:stale' as never
  const event = {
    seq: 1,
    eventType: 'observation.upsert',
    data: { id: 'stale', value: { observerId: actorId, content: { actorId: 'character:other', status: 'accepted' } } },
  }
  const store = {
    head: () => ({ headSeq: 1 }),
    readEventsRange: (_address: unknown, after: number, head: number) =>
      [event].filter(event => event.seq > after && event.seq <= head),
  } as never
  let attempts = 0
  const turn = {
    run: async () => {
      attempts++
      return { status: 'stale', calls: 1, asOfWorldSeq: 1 }
    },
  } as never
  const result = await runActivations({
    store,
    address: {} as never,
    turn,
    afterSeq: 0,
    characterIds: [actorId],
    signal: new AbortController().signal,
    locationId: () => 'location:room',
    limits: { maximumWaves: 3, maximumNpcCalls: 8, maximumCallsPerCharacter: 1, reactionDeadlineSeconds: 5 },
  })
  expect(attempts).toBe(2)
  expect(result.calls).toBe(2)
  expect(result.terminalReason).toBe('character_limit')
}, 10000)

it('keeps the deepest causal depth when observations for one actor arrive at different depths', async () => {
  const deepRoot = 'character:deep-root',
    shallowRoot = 'character:shallow-root',
    middle = 'character:middle'
  const target = 'character:target',
    tail = 'character:tail'
  const event = (seq: number, observerId: string) => ({
    seq,
    eventType: 'observation.upsert',
    data: { id: String(seq), value: { observerId, content: { actorId: 'character:source', status: 'accepted' } } },
  })
  const events = [event(1, deepRoot), event(2, shallowRoot)]
  const store = {
    head: () => ({ headSeq: events.at(-1)!.seq }),
    readEventsRange: (_address: unknown, after: number, head: number) =>
      events.filter(event => event.seq > after && event.seq <= head),
  } as never
  const deepCommitted = deferred(),
    calls: string[] = []
  const turn = {
    run: async (id: string, options: { readonly onCommitted?: (asOf: number, head: number) => void }) => {
      calls.push(id)
      const asOf = events.at(-1)!.seq
      const commit = (observerId: string) => {
        const next = events.at(-1)!.seq + 1
        events.push(event(next, observerId))
        options.onCommitted?.(asOf, next)
      }
      if (id === deepRoot) commit(middle)
      else if (id === middle) {
        commit(target)
        deepCommitted.resolve()
      } else if (id === shallowRoot) {
        await deepCommitted.promise
        commit(target)
      } else if (id === target) commit(tail)
      return { status: 'published', calls: 1, asOfWorldSeq: asOf }
    },
  } as never
  const locations = new Map([
    [deepRoot, 'location:deep'],
    [middle, 'location:middle'],
    [shallowRoot, 'location:target'],
    [target, 'location:target'],
    [tail, 'location:tail'],
  ])
  const result = await runActivations({
    store,
    address: {} as never,
    turn,
    afterSeq: 0,
    characterIds: [deepRoot, shallowRoot, middle, target, tail] as never,
    signal: new AbortController().signal,
    locationId: id => locations.get(String(id))!,
    maximumConcurrent: 2,
    limits: { maximumWaves: 3, maximumNpcCalls: 12, maximumCallsPerCharacter: 1, reactionDeadlineSeconds: 5 },
  })
  expect(calls.filter(id => id === target)).toHaveLength(1)
  expect(calls).not.toContain(tail)
  expect(result.terminalReason).toBe('wave_limit')
}, 10000)

it('continues a foreground response after an independent door watcher fails', async () => {
  const f = await fixture(),
    failed = deferred()
  f.setDecision(async input => {
    if (actor(input) === 'character:friend') {
      failed.resolve()
      throw new Error('fixture provider failure')
    }
    if (actor(input) === 'character:companion') {
      await failed.promise
      return publish('前台仍然完成回应')
    }
    return { decision: 'abstain' }
  })
  const result = await f.runtime.submit(enterFront)
  expect(
    f
      .events()
      .some(
        event =>
          event.eventType === 'character.speak' &&
          object(event.data).characterId === 'character:companion' &&
          JSON.stringify(event.data).includes('前台仍然完成回应'),
      ),
  ).toBe(true)
  expect(result.error).toBe(true)
  expect(result.notice).toContain('自主处理失败或超时，未完成的机会已丢弃')
}, 60000)

it('charges new autonomous observations to their reaction budget after older ordinary observations are consumed', async () => {
  const foreground = 'character:foreground',
    other = 'character:other',
    autonomous = 'character:autonomous'
  const event = (seq: number, observerId: string) => ({
    seq,
    eventType: 'observation.upsert',
    data: {
      id: String(seq),
      value: { observerId, content: { actorId: 'character:source', status: 'accepted', marker: seq } },
    },
  })
  const events = [event(1, foreground), event(2, other)]
  const store = {
    head: () => ({ headSeq: events.at(-1)!.seq }),
    readEventsRange: (_address: unknown, after: number, head: number) =>
      events.filter(event => event.seq > after && event.seq <= head),
  } as never
  const foregroundStarted = deferred(),
    ordinaryCommitted = deferred(),
    autonomousCommitted = deferred()
  let foregroundCalls = 0
  const turn = {
    run: async (
      id: string,
      options: { stimulus: WorldJsonObject[]; onCommitted: (through: number, head: number) => void },
    ) => {
      if (id === autonomous) {
        events.push(event(4, foreground))
        options.onCommitted(3, 4)
        autonomousCommitted.resolve()
        return { status: 'abstained', calls: 1, asOfWorldSeq: 3 }
      }
      if (id === other) {
        await foregroundStarted.promise
        events.push(event(3, foreground))
        options.onCommitted(2, 3)
        ordinaryCommitted.resolve()
      } else if (++foregroundCalls === 1) {
        foregroundStarted.resolve()
        await ordinaryCommitted.promise
        await autonomousCommitted.promise
        return { status: 'abstained', calls: 1, asOfWorldSeq: 3 }
      } else expect(options.stimulus.map(value => object(value.content).marker)).toEqual([4])
      return { status: 'abstained', calls: 1, asOfWorldSeq: events.at(-1)!.seq }
    },
  } as never
  const result = await runActivations({
    store,
    address: {} as never,
    turn,
    afterSeq: 0,
    characterIds: [foreground, other, autonomous] as never,
    presentCharacterIds: () => [foreground, other] as never,
    signal: new AbortController().signal,
    locationId: id => String(id),
    limits: { maximumWaves: 3, maximumNpcCalls: 6, maximumCallsPerCharacter: 2, reactionDeadlineSeconds: 2 },
    wakeupSources: [
      {
        id: 'policy:extra',
        nominate: () => [{ characterId: autonomous as never, stimulusSeqs: [], opportunities: 1 }],
      },
    ],
    opportunityLimits: {
      maximumNpcCalls: 2,
      deadlineSeconds: 2,
      reactionLimits: { maximumWaves: 1, maximumNpcCalls: 2, maximumCallsPerCharacter: 2 },
    },
  })
  expect(result.calls).toBe(2)
  expect({ foregroundCalls, result }).toMatchObject({
    foregroundCalls: 2,
    result: { autonomy: { autonomousCalls: 1, reactionCalls: 1, terminalReason: 'quiescent' } },
  })
  expect(foregroundCalls).toBe(2)
}, 10000)

it.each(['ordinary', 'autonomous'])(
  'keeps the %s deadline separate from the other dispatch budget',
  async expiring => {
    const foreground = 'character:foreground',
      autonomous = 'character:autonomous',
      expired = deferred()
    const events = [
      {
        seq: 1,
        eventType: 'observation.upsert',
        data: {
          id: 'foreground',
          value: { observerId: foreground, content: { actorId: 'character:player', status: 'accepted' } },
        },
      },
    ]
    const store = {
      head: () => ({ headSeq: 1 }),
      readEventsRange: (_address: unknown, after: number, head: number) =>
        events.filter(event => event.seq > after && event.seq <= head),
    } as never
    const run = (kind: string) => async (_id: string, options: { signal: AbortSignal }) => {
      if (kind === expiring) {
        if (!options.signal.aborted)
          await new Promise<void>(done => options.signal.addEventListener('abort', () => done(), { once: true }))
        expired.resolve()
        return { status: 'interrupted', calls: 1, asOfWorldSeq: 1 }
      }
      await expired.promise
      expect(options.signal.aborted).toBe(false)
      return { status: 'abstained', calls: 1, asOfWorldSeq: 1 }
    }
    const controller = new AbortController()
    const result = await runActivations({
      store,
      address: {} as never,
      turn: {
        run: (id: string, options: unknown) => run(id === autonomous ? 'autonomous' : 'ordinary')(id, options as never),
      } as never,
      afterSeq: 0,
      characterIds: [foreground, autonomous] as never,
      signal: controller.signal,
      locationId: id => String(id),
      limits: {
        maximumWaves: 1,
        maximumNpcCalls: 2,
        maximumCallsPerCharacter: 1,
        reactionDeadlineSeconds: expiring === 'ordinary' ? 0.05 : 1,
      },
      wakeupSources: [
        {
          id: 'policy:extra',
          nominate: () => [{ characterId: autonomous as never, stimulusSeqs: [], opportunities: 1 }],
        },
      ],
      opportunityLimits: {
        maximumNpcCalls: 2,
        deadlineSeconds: expiring === 'autonomous' ? 0.05 : 1,
        reactionLimits: { maximumWaves: 1, maximumNpcCalls: 2, maximumCallsPerCharacter: 1 },
      },
    })
    expect(controller.signal.aborted).toBe(false)
    // The other dispatch finishes, but either deadline stops the common cycle's settlement.
    expect(result.terminalReason).toBe('interrupted')
    expect(result.activations[0]?.result.status).toBe(expiring === 'ordinary' ? 'interrupted' : 'abstained')
    expect(result.autonomy?.activations[0]?.result.status).toBe(expiring === 'autonomous' ? 'interrupted' : 'abstained')
    expect(result.autonomy?.terminalReason).toBe(expiring === 'autonomous' ? 'interrupted' : 'quiescent')
  },
  10000,
)
