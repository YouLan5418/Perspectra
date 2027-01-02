import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import { ExternalResultUnknownError } from '../../apps/host/src/host-capabilities.ts'
import { startCarrierGateway } from '../../apps/host/src/runtime/carrier-gateway.ts'
import { carrierClient } from '../support/carrier-client.ts'
import { excerptRoundStarts } from '../../apps/host/src/story-excerpt.ts'
import { pacingHistory } from '../../apps/host/src/gameplay/pacing-state.ts'
import { playerRoundNumber, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { WorldStore } from '@perspectra/core/store'
import { frontendActionRequest, playerViewPatch } from '@perspectra/frontend'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import * as inputKeys from '../../apps/host/src/runtime/player-input.ts'
import { playerInputKey, quickActivityKeys } from '../../apps/host/src/runtime/player-input.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { WorldHostRuntime, type WorldHostOptions } from '../../apps/host/src/runtime/world-runtime.ts'
import { createRoleplayCore } from '../support/roleplay-runtime.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { fakeModels } from '../support/fake-provider.ts'

const dispose: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of dispose.splice(0).reverse()) await close()
})

const speech = { kind: 'speech', status: 'committed' }
const action = { kind: 'action', status: 'committed' }
const line = { text: '我要买一个。', scope: 'scene_public', addresseeIds: [] }

async function fixture(
  mode: 'normal' | 'throw' | 'quick' | 'quick-ok' | 'wait-hook' | 'memo' = 'normal',
  noHook = false,
  alternatives = false,
) {
  const root = mkdtempSync(join(tmpdir(), 'action-receipts-'))
  dispose.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const packPath = join(root, 'pack')
  const dataDirectory = join(root, 'data')
  writeFixture(packPath, 'prototype-g1')
  mkdirSync(join(packPath, 'scripts'), { recursive: true })
  const source = join(packPath, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(source, 'utf8'))
  delete manifest.scripts
  manifest.assetFiles = ['scripts/status.js']
  const script = readFileSync('tests/fixtures/status-market.js', 'utf8')
  const market =
    mode === 'memo'
      ? script.replace('properties: { price:', "properties: { memo: { type: 'string' }, price:")
      : noHook
        ? script.slice(0, script.indexOf('  onRoundEnd(')) + '}'
        : script
  writeFileSync(
    join(packPath, 'scripts/status.js'),
    mode === 'throw'
      ? market.replace(
          "if (operationId === 'buy') {",
          "if (operationId === 'buy') { throw new Error('purchase failed')",
        )
      : mode === 'wait-hook'
        ? market.replace('onRoundEnd(truth) {', "onRoundEnd(truth) { throw new Error('wait failure')")
        : market,
  )
  if (mode === 'quick' || mode === 'quick-ok') {
    const script = readFileSync('tests/fixtures/status-duel.js', 'utf8')
      .replace("npcIds: ['character:companion']", 'npcIds: []')
      .replace("id: 'yield', label: '认输'", "id: 'yield', label: '认输', quick: true")
      .replace('private: { [playerId]: {}, [npcIds[0]]: {} }', 'private: { [playerId]: {} }')
      .replace(
        "if (operation === 'yield') {",
        mode === 'quick'
          ? "if (operation === 'yield') { throw new Error('operation failed')"
          : "if (operation === 'yield') {",
      )
    writeFileSync(
      join(packPath, 'scripts/activity.js'),
      alternatives
        ? script
            .replace("id: 'attack', label: '攻击'", "id: 'attack', label: '攻击', quick: true")
            .replace("if (operation === 'yield') {", "if (operation === 'yield' || operation === 'attack') {")
        : script,
    )
    manifest.assetFiles.push('scripts/activity.js')
  }
  writeFileSync(source, JSON.stringify(manifest))
  const send = vi.fn(async () => ({ decision: 'abstain' as const }))
  const options = {
    packPath,
    dataDirectory,
    models: fakeModels('http://127.0.0.1:1/api/chat', 'openai', 'unused'),
    plugins: {
      llm: { id: 'silent', version: '1', open: async () => ({ send }) },
    },
  } satisfies WorldHostOptions
  const runtime = await WorldHostRuntime.create(options)
  dispose.push(() => runtime.close())
  const ui = new FrontendActions(runtime)
  const view = await ui.view()
  const option = (label: string) => {
    const entry = view.actions.find(row => row.label === label)
    expect(entry, label).toBeDefined()
    return entry!.id
  }
  const buy = (price: unknown, order: 'before' | 'after' = 'before') =>
    frontendActionRequest({
      requestId: 'req:buy',
      actionId: 'act:buy',
      operation: 'perform',
      payload: { optionId: option('购买'), arguments: { price }, say: line, order },
    })
  function events() {
    const store = new WorldStore(join(dataDirectory, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address)
    } finally {
      store.close()
    }
  }
  return { runtime, options, ui, view, option, buy, events, send }
}

it('validates the same live activity entries before committing in the core and the tail host', async () => {
  const { runtime, options } = await fixture('quick-ok')
  const core = await createRoleplayCore({ ...options, dataDirectory: options.dataDirectory + '-core' })
  dispose.push(() => core.close())
  for (const host of [core, runtime]) {
    const opening = await host.state()
    const quick = {
      definitionRef: { id: 'host:activity-quick', version: 1 },
      activityKey: 'default',
      operation: 'yield',
    }
    const start = { definitionRef: { id: 'host:activity-start', version: 1 }, previousId: null, previousRevision: 0 }
    const perform = (parameters: WorldJsonObject) =>
      host.perform({ actionType: 'interact', parameters }, undefined, 'entry')
    await expect(perform({ ...quick, activityKey: 'missing' })).rejects.toThrow('活动入口已失效')
    await expect(perform({ ...quick, operation: 'attack' })).rejects.toThrow('活动入口已失效')
    await expect(perform({ ...start, previousRevision: 1 })).rejects.toThrow('活动入口已失效')
    await expect(perform({ ...start, startParameters: [] })).rejects.toThrow('开始参数无效')
    expect((await host.state()).debug.headSeq).toBe(opening.debug.headSeq)

    const committed = await perform(quick)
    expect(committed.activity?.game).toMatchObject({ active: false, phase: 'finished' })
    await expect(perform(start)).rejects.toThrow('活动入口已失效')
    expect((await perform(quick)).debug.headSeq).toBe(committed.debug.headSeq)
  }
})

it('withholds retries when an external failure reaches the HTTP route without a progress callback', async () => {
  const { runtime, ui, option } = await fixture()
  const call = vi
    .spyOn(runtime, 'perform')
    .mockRejectedValue(new ExternalResultUnknownError(new Error('private failure')))
  const req = frontendActionRequest({
    requestId: 'req:lost',
    actionId: 'act:lost',
    operation: 'perform',
    payload: { optionId: option('购买'), arguments: { price: 5 } },
  })
  const server = createHostServer(runtime, 'b'.repeat(64), undefined, undefined, { frontendActions: ui })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  dispose.push(async () => {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  })
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/frontend-api/v1/action'
  const headers = { 'x-playtest-token': 'b'.repeat(64), 'content-type': 'application/json' }
  const receipt = { committed: false, steps: [{ kind: 'action', status: 'unknown' }] }
  for (let i = 0; i < 2; i++) {
    const response = await fetch(url, { headers, method: 'POST', body: JSON.stringify(req) })
    expect(response.status).toBe(500)
    const body = await response.json()
    expect(body).toMatchObject({ retryable: false, actionReceipt: { ...receipt, actionId: req.actionId } })
    expect(JSON.stringify(body)).not.toContain('private failure')
    expect(await (await fetch(url + '?actionId=act:lost', { headers })).json()).toMatchObject({
      ...receipt,
      state: 'failed',
      failure: { retryable: false },
    })
  }
  expect(call).toHaveBeenCalledTimes(1)
  const plain = await fetch(new URL('/api/perform', url), {
    method: 'POST',
    headers,
    body: JSON.stringify({ actionType: 'interact', parameters: {} }),
  })
  expect(plain.status).toBe(500)
  expect(await plain.json()).toMatchObject({
    retryable: false,
    error: expect.stringContaining('EXTERNAL_RESULT_UNKNOWN'),
  })
})

it('accepts Chinese arguments at the frontend JSON limit over the real action endpoint', async () => {
  const { runtime, ui, option } = await fixture('memo')
  const make = (n: number) => ({
    requestId: 'req:memo',
    actionId: 'act:memo',
    operation: 'perform',
    payload: { optionId: option('购买'), arguments: { price: 1, memo: '字'.repeat(n) } },
  })
  const allowance = 16384 - JSON.stringify(make(0).payload.arguments).length
  const valid = frontendActionRequest(make(allowance))
  expect(JSON.stringify(valid.payload.arguments)).toHaveLength(16384)
  expect(() => frontendActionRequest(make(allowance + 1))).toThrow('行动参数过长')
  const server = createHostServer(runtime, 'a'.repeat(64), undefined, undefined, { frontendActions: ui })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  dispose.push(async () => {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  })
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/frontend-api/v1/action'
  const headers = { 'x-playtest-token': 'a'.repeat(64), 'content-type': 'application/json' }
  const post = (v: unknown) => fetch(url, { headers, method: 'POST', body: JSON.stringify(v) })
  const bad = await post(make(allowance + 1))
  expect(bad.status).toBe(400)
  expect.soft(await bad.json()).toMatchObject({ error: '行动参数过长' })
  const result = await post(valid)
  expect(result.status, JSON.stringify(await result.json())).toBe(200)
  expect(ui.actionResult('act:memo')).toMatchObject({ committed: true, steps: [action] })
})

it('returns the same partial receipt over HTTP, result lookup and same-id retry after a later plugin exception', async () => {
  const { runtime, ui, buy, events } = await fixture('throw')
  const request = buy(5)
  const server = createHostServer(runtime, 'a'.repeat(64), undefined, undefined, { frontendActions: ui })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  dispose.push(async () => {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  })
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/frontend-api/v1/action'
  const headers = { 'x-playtest-token': 'a'.repeat(64), 'content-type': 'application/json' }
  const submit = async () => {
    const response = await fetch(url, { headers, method: 'POST', body: JSON.stringify(request) })
    expect(response.status).toBe(500)
    return response.json()
  }
  const result = await submit()
  const steps = [speech, { kind: 'action', status: 'unknown' }]
  const status = await (await fetch(url + '?actionId=act:buy', { headers })).json()
  expect(events().filter(e => e.eventType === 'character.speak')).toHaveLength(1)
  expect(status).toMatchObject({ state: 'failed', committed: true, steps, failure: { retryable: false } })
  expect(result).toMatchObject({
    actionReceipt: { actionId: request.actionId, committed: true, steps },
    retryable: false,
  })
  expect(JSON.stringify(result)).not.toContain('purchase failed')
  expect((await runtime.state()).notice).not.toContain('没有被世界受理')
  expect(await submit()).toEqual(result)
  expect(events().filter(e => e.eventType === 'character.speak')).toHaveLength(1)
})

it('reports a partial action identically on Carrier result and query without retaining private input', async () => {
  const { runtime, ui, buy, events } = await fixture('throw')
  const token = randomBytes(32).toString('hex')
  const gateway = await startCarrierGateway(
    { token, permissions: ['view', 'player-input'] },
    () => ({ ...runtime.address, playerId: runtime.playerId }),
    ui,
  )
  dispose.push(() => gateway.close())
  const peer = (await carrierClient(gateway, token))!
  await peer.wait('view.snapshot')
  const payload = buy(5).payload
  peer.send({ type: 'player.input', id: 'first', inputId: 'buy', kind: 'perform', payload })
  expect(await peer.wait('player.ack')).toMatchObject({ status: 'received' })
  const result = await peer.wait('player.result')
  peer.send({ type: 'player.query', id: 'lookup', inputId: 'buy' })
  const status = await peer.wait('player.status')
  const expected = {
    state: 'failed',
    committed: true,
    steps: [speech, { kind: 'action', status: 'unknown' }],
    failure: { retryable: false },
  }
  expect(events().filter(e => e.eventType === 'character.speak')).toHaveLength(1)
  expect(result).toMatchObject(expected)
  expect(status).toMatchObject(expected)
  expect(JSON.stringify([result, status])).not.toMatch(/purchase failed|我要买一个/)
}, 15000)

it('returns a durable speech result without activating the cast again in a fresh front-end session', async () => {
  const { runtime, ui, events, send } = await fixture()
  const request = frontendActionRequest({
    requestId: 'req:retry',
    actionId: 'act:replay',
    operation: 'speak',
    payload: line,
  })
  await ui.perform(request)
  const before = send.mock.calls.length
  expect(before).toBeGreaterThan(0)
  const fresh = new FrontendActions(runtime)
  const reply = await fresh.perform(request)
  expect(events().filter(e => e.eventType === 'character.speak')).toHaveLength(1)
  expect(send.mock.calls.length).toBe(before)
  expect(reply).toMatchObject({ actionReceipt: { committed: true, steps: [speech] } })
})

it('reports a completed move followed by a normally refused whisper as separate outcomes', async () => {
  const { ui, view, events } = await fixture()
  const move = view.actions.find(row => row.kind === 'move')!
  const recipient = view.scene!.recipients[0]!.id
  const request = frontendActionRequest({
    requestId: 'req:move',
    actionId: 'act:move',
    operation: 'perform',
    payload: {
      optionId: move.id,
      say: { text: '别告诉其他人。', scope: 'private', addresseeIds: [recipient] },
      order: 'after',
    },
  })
  const reply = await ui.perform(request)
  expect(reply.scene?.locationId).toBe(move.action.parameters.locationId)
  expect(events().filter(e => e.eventType === 'character.speak')).toHaveLength(0)
  const steps = [action, { kind: 'speech', status: 'rejected' }]
  expect(ui.actionResult(request.actionId)).toMatchObject({ state: 'complete', committed: true, steps })
  expect(reply).toMatchObject({ actionReceipt: { actionId: request.actionId, committed: true, steps } })
})

it('keeps an unattempted line out of a rejected operation and preserves successful input order', async () => {
  const { ui, buy, events } = await fixture()
  const refused = buy('x', 'after')
  await expect(ui.perform(refused)).rejects.toThrow('操作缺少有效的必要信息')
  expect(events().filter(e => e.eventType === 'character.speak')).toHaveLength(0)
  expect(ui.actionResult(refused.actionId)).toMatchObject({
    state: 'failed',
    committed: false,
    steps: [
      { kind: 'action', status: 'rejected' },
      { kind: 'speech', status: 'not_attempted' },
    ],
  })
  const valid = { ...buy(5, 'after'), actionId: 'act:ok' }
  const result = await ui.perform(valid)
  expect(result).toMatchObject({
    actionReceipt: { actionId: valid.actionId, committed: true, steps: [action, speech] },
  })
  expect(ui.actionResult(valid.actionId)).toMatchObject({ state: 'complete', committed: true, steps: [action, speech] })
  expect(await ui.perform(valid)).toMatchObject({
    actionReceipt: { actionId: valid.actionId, steps: [action, speech] },
  })
  expect(events().filter(e => e.eventType === 'character.speak')).toHaveLength(1)
})

it('reports a committed speech even when SQLite commits before the caller sees an exception', async () => {
  const { ui, runtime, events } = await fixture()
  const commit = WorldStore.prototype.commitRound
  let injected = false
  vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementation(async function (this: WorldStore, ...args) {
    const result = await commit.apply(this, args)
    if (!injected && args[0].events.some(event => event.eventType === 'character.speak')) {
      injected = true
      throw new Error('lost result after commit')
    }
    return result
  })
  const request = frontendActionRequest({
    requestId: 'req:lost',
    actionId: 'act:lost',
    operation: 'speak',
    payload: line,
  })
  await expect(ui.perform(request)).rejects.toThrow()
  expect(injected).toBe(true)
  expect(events().filter(e => e.eventType === 'character.speak')).toHaveLength(1)
  expect(ui.actionResult(request.actionId)).toMatchObject({
    state: 'failed',
    committed: true,
    steps: [speech],
    failure: { retryable: false },
  })
  expect((await runtime.state()).notice).not.toContain('没有被世界受理')
})

it.each(['hook', 'ack', 'normal'] as const)(
  'records the exact wait receipt even after a committed failure (%s)',
  async mode => {
    const { runtime, ui, option, events } = await fixture(mode === 'hook' ? 'wait-hook' : 'normal')
    const request = frontendActionRequest({
      requestId: 'request:pause',
      actionId: 'pause:one',
      operation: 'perform',
      payload: { optionId: option('静观') },
    })
    if (mode === 'ack') {
      const commit = WorldStore.prototype.commitRound
      vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementation(async function (this: WorldStore, ...args) {
        const result = await commit.apply(this, args)
        if (args[0].transactionId.startsWith('status-round:')) throw new Error('wait acknowledgement dropped')
        return result
      })
    }
    if (mode === 'normal')
      await expect(ui.perform(request)).resolves.toMatchObject({ actionReceipt: { committed: true, steps: [action] } })
    else await expect(ui.perform(request)).rejects.toThrow()
    const state = mode === 'normal' ? { state: 'complete' } : { state: 'failed', failure: { retryable: false } }
    const facts = () =>
      events().filter(e =>
        e.eventType === 'player-turn.recorded'
          ? (e.data as WorldJsonObject).pause === true
          : e.eventType === 'status.updated' && (e.data as { source?: { pause?: boolean } }).source?.pause,
      )
    expect(facts()).toHaveLength(1)
    expect(facts()[0]?.eventType).toBe(mode === 'hook' ? 'player-turn.recorded' : 'status.updated')
    expect(ui.actionResult(request.actionId)).toMatchObject({ ...state, committed: true, steps: [action] })
    if (mode === 'normal') await ui.perform(request)
    else await expect(ui.perform(request)).rejects.toThrow()
    const head = events().length
    // A fresh adapter has no in-memory cache. It must still reuse the durable pause.
    const fresh = new FrontendActions(runtime)
    await expect(fresh.perform(request)).resolves.toMatchObject({ actionReceipt: { committed: true, steps: [action] } })
    expect(facts()).toHaveLength(1)
    expect(events()).toHaveLength(head)
  },
)

it.each([
  ['job', 'job:start'],
  ['job:start', 'job'],
])('keeps the quick request %s distinct from %s and replays both without a new start', async (a, b) => {
  const { ui, runtime, events } = await fixture('quick-ok')
  const submit = async (client: FrontendActions, id: string) => {
    const entry = (await client.view()).actions.find(row => row.label === '认输')
    expect(entry).toBeDefined()
    return client.perform(
      frontendActionRequest({
        requestId: 'quick:' + id,
        actionId: id,
        operation: 'perform',
        payload: { optionId: entry!.id },
      }),
    )
  }
  for (const id of [a, b])
    await expect(submit(ui, id)).resolves.toMatchObject({
      actionReceipt: { actionId: id, committed: true, steps: [action, action] },
    })
  const updates = events()
    .filter(e => e.eventType === 'activity.updated')
    .map(e => e.data as { operation: string; requestId: string })
  expect(updates.map(row => row.operation)).toEqual(['start', 'yield', 'start', 'yield'])
  expect(new Set(updates.map(row => row.requestId)).size).toBe(4)
  const head = events().length
  const tail = (await runtime.state()).tailRound
  expect(tail).toBeTruthy()
  for (const id of [a, b]) {
    await expect(submit(new FrontendActions(runtime), id)).resolves.toMatchObject({
      actionReceipt: { actionId: id, committed: true, steps: [action, action] },
    })
    expect(events()).toHaveLength(head)
    expect((await runtime.state()).tailRound).toEqual(tail)
  }
})

it.each([1, 2])('recovers exactly %i quick commits after a lost acknowledgement', async count => {
  const { ui, option, events } = await fixture('quick-ok')
  const request = frontendActionRequest({
    requestId: 'req:quick',
    actionId: 'batch:start',
    operation: 'perform',
    payload: { optionId: option('认输') },
  })
  const commit = WorldStore.prototype.commitRound
  let remaining = count
  vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementation(async function (this: WorldStore, ...args) {
    const result = await commit.apply(this, args)
    if (args[0].events.some(e => e.eventType === 'activity.updated') && --remaining === 0)
      throw new Error('quick acknowledgement dropped')
    return result
  })
  await expect(ui.perform(request)).rejects.toThrow('quick acknowledgement dropped')
  const updates = events().filter(e => e.eventType === 'activity.updated')
  expect(updates).toHaveLength(count)
  expect(ui.actionResult(request.actionId)).toMatchObject({
    state: 'failed',
    committed: true,
    steps: [action, count === 2 ? action : { kind: 'action', status: 'not_attempted' }],
    failure: { retryable: false },
  })
  // Neither submitted ID from a second legitimate quick request may be occupied.
  const ids = updates.map(e => (e.data as { requestId: string }).requestId)
  expect(ids).not.toContain(request.actionId)
  expect(ids).not.toContain(request.actionId + ':start')
})

it.each(['complete', 'interrupted'])('continues an old %s quick request without a second start', async mode => {
  const { runtime, events } = await fixture('quick-ok')
  const request = {
    requestId: 'legacy',
    activityKey: 'default',
    activityId: null,
    revision: 0,
    operation: 'yield',
    parameters: {},
  }
  // Fixture uses only the previous two keys. The Host still writes and verifies both real transactions.
  const keys = vi
    .spyOn(inputKeys, 'quickActivityKeys')
    .mockImplementation(operation => ({ operation, start: operation + ':start' }))
  if (mode === 'interrupted') {
    const commit = WorldStore.prototype.commitRound
    const cut = vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementation(async function (
      this: WorldStore,
      ...args
    ) {
      const result = await commit.apply(this, args)
      if (args[0].events.some(e => e.eventType === 'activity.updated'))
        throw new Error('interrupted legacy quick operation')
      return result
    })
    await expect(runtime.activityAction(request)).rejects.toThrow('interrupted legacy quick operation')
    cut.mockRestore()
  } else await runtime.activityAction(request)
  keys.mockRestore()
  const recorded = () =>
    events()
      .filter(e => e.eventType === 'activity.updated')
      .map(e => (e.data as { requestId: string }).requestId)
  expect(recorded()).toEqual(mode === 'complete' ? ['legacy:start', 'legacy'] : ['legacy:start'])
  await runtime.activityAction(request)
  expect(recorded()).toEqual(['legacy:start', 'legacy'])
  await runtime.activityAction({ ...request, requestId: 'legacy:start' })
  expect(recorded()).toHaveLength(4)
  expect(new Set(recorded()).size).toBe(4)
})

it('never folds two manual player requests into a quick pair just because of their suffix', async () => {
  const { runtime, events } = await fixture('quick-ok', true)
  const start = {
    requestId: 'same:start',
    activityKey: 'default',
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
  }
  await runtime.activityAction(start)
  const opened = events().find(e => e.eventType === 'activity.updated')!.data as {
    state: { id: string; revision: number }
  }
  await runtime.activityAction({
    ...start,
    activityId: opened.state.id,
    revision: opened.state.revision,
    operation: 'yield',
    requestId: 'same',
  })
  const rows = events()
  const through = rows.at(-1)!.seq
  expect(rows.filter(e => e.eventType === 'activity.updated')).toHaveLength(2)
  expect.soft(playerRoundNumber(rows, through, false).round).toBe(2)
  expect
    .soft(pacingHistory(rows, through, { managedActivities: [], progress: { statuses: [], activities: [] } }).round)
    .toBe(2)
  expect.soft(excerptRoundStarts(rows)).toHaveLength(2)
  // This independently requested manual start must not be mistaken for a legacy quiet start.
  await expect(runtime.activityAction({ ...start, requestId: 'same', operation: 'yield' })).rejects.toThrow('同一请求')
  expect(events()).toHaveLength(rows.length)
  await runtime.activityAction({ ...start, requestId: 'fresh', operation: 'yield' })
  const repeated = events()
  expect(repeated.filter(e => e.eventType === 'activity.updated')).toHaveLength(4)
  expect(playerRoundNumber(repeated, repeated.at(-1)!.seq, false).round).toBe(3)
})

it('binds an interrupted quick start to its original operation', async () => {
  const { runtime, events } = await fixture('quick-ok', true, true)
  const request = {
    requestId: 'two-options',
    activityKey: 'default',
    activityId: null,
    revision: 0,
    operation: 'yield',
    parameters: {},
  }
  const commit = WorldStore.prototype.commitRound
  const cut = vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementation(async function (
    this: WorldStore,
    ...args
  ) {
    const result = await commit.apply(this, args)
    if (args[0].events.some(e => e.eventType === 'activity.updated')) throw new Error('lost opening ack')
    return result
  })
  await expect(runtime.activityAction(request)).rejects.toThrow('lost opening ack')
  cut.mockRestore()
  const rows = events()
  await expect(runtime.activityAction({ ...request, operation: 'attack' })).rejects.toThrow('同一请求')
  expect(events()).toHaveLength(rows.length)
  await runtime.activityAction(request)
  expect(
    events()
      .filter(e => e.eventType === 'activity.updated')
      .map(e => (e.data as { operation: string }).operation),
  ).toEqual(['start', 'yield'])
})

it('distinguishes the quiet start of a quick activity from its failing operation', async () => {
  const { ui, option, events, runtime } = await fixture('quick')
  const request = frontendActionRequest({
    requestId: 'req:quick',
    actionId: 'act:quick',
    operation: 'perform',
    payload: { optionId: option('认输') },
  })
  await expect(ui.perform(request)).rejects.toThrow()
  expect(events().filter(e => e.eventType === 'activity.updated')).toHaveLength(1)
  expect(ui.actionResult(request.actionId)).toMatchObject({
    state: 'failed',
    committed: true,
    steps: [action, { kind: 'action', status: 'unknown' }],
    failure: { retryable: false },
  })
  expect(events().find(e => e.eventType === 'activity.updated')!.data).toMatchObject({
    requestId: quickActivityKeys('act:quick').start,
    operation: 'start',
    input: { actorId: runtime.playerId },
  })
})

it('publishes ordered progress to the player view without replaying private text', async () => {
  const { ui, buy, runtime, view } = await fixture()
  const state = runtime.state.bind(runtime)
  const request = buy(5)
  const transactionId = 'status:' + playerInputKey(request.actionId, 1, 2)
  let resume!: () => void
  const gate = new Promise<void>(done => {
    resume = done
  })
  const settle = WorldStore.prototype.commitRound
  let committed = false
  vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementation(async function (this: WorldStore, ...args) {
    if (args[0].transactionId === transactionId) {
      committed = true
      await gate
    }
    return settle.apply(this, args)
  })
  const result = ui.perform(request)
  try {
    await vi.waitFor(() => expect(committed).toBe(true), { timeout: 10000 })
    const steps = [speech, { kind: 'action', status: 'unknown' }]
    expect(ui.actionResult(request.actionId)).toMatchObject({ state: 'pending', committed: true, steps })
    const progress = playerViewPatch(view, await ui.view())
    expect(progress).toMatchObject({ actionReceipt: { actionId: request.actionId, committed: true, steps } })
    expect(JSON.stringify(progress!.actionReceipt)).not.toContain(line.text)
    expect((await state()).canInterrupt).toBeFalsy()
  } finally {
    resume()
    await result
  }
  expect(ui.actionResult(request.actionId)).toMatchObject({
    state: 'complete',
    committed: true,
    steps: [speech, action],
  })
  expect(await ui.view()).not.toHaveProperty('actionReceipt')
})
