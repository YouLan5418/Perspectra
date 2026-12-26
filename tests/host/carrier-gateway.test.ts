import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { frontendActionRequest, type PlayerView } from '@perspectra/frontend'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import type { HostRuntime, HostState } from '../../apps/host/src/runtime/http-server.ts'
import { startCarrierGateway, takeCarrierSettings } from '../../apps/host/src/runtime/carrier-gateway.ts'
import { carrierClient } from '../support/carrier-client.ts'

const token = randomBytes(32).toString('hex')
const worldId = 'carrier-world'
const branchId = 'the-current-branch'
const playerId = 'character:fixture-player'
const scope = { worldId, branchId, playerId }

function fixture() {
  let state = {
    busy: false,
    paused: false,
    error: false,
    world: { title: 'Carrier fixture', playerName: 'Player', npcNames: [] },
    notice: '',
    debug: { privateModelPrompt: 'fixture-sealed-context' },
    transcript: [{ seq: 3, speaker: 'Player', text: 'player-authorized', player: true }],
    phaseLabel: 'ready',
    canWait: true,
    activity: {
      id: 'activity:fixture',
      activityKey: 'local',
      revision: 1,
      title: 'Practice',
      game: { active: true, phase: 'playing', turn: playerId, public: {}, private: { playerCard: 'own-card' } },
      participants: [playerId],
    },
  } as unknown as HostState
  const perform = vi.fn(async (_action, _line, _key, committed?: () => void) => {
    committed?.()
    return state
  })
  const submit = vi.fn(async (text: string, _key?: string, committed?: () => void) => {
    committed?.()
    if (text.startsWith('/act speak ')) {
      const input = JSON.parse(text.slice('/act speak '.length))
      state = {
        ...state,
        transcript: [...state.transcript, { seq: 4, speaker: 'Player', text: input.text, player: true }],
      }
    }
    return state
  })
  const runtime = {
    state: async () => state,
    close: async () => {},
    submit,
    perform,
    pause: async () => state,
    resume: async () => state,
  } satisfies HostRuntime
  return { frontend: new FrontendActions(runtime), submit, perform, state, runtime }
}

it('removes launch credentials even if malformed, is opt-in, and does not enable future channels', () => {
  expect(takeCarrierSettings({})).toBeUndefined()
  const env = { PERSPECTRA_CARRIER_TOKEN: token, PERSPECTRA_CARRIER_SCOPE: '{"permissions":["view"]}' }
  expect(takeCarrierSettings(env)).toEqual({ token, permissions: ['view'] })
  expect(env).toEqual({})
  const invalid = { PERSPECTRA_CARRIER_TOKEN: token, PERSPECTRA_CARRIER_SCOPE: '{"permissions":["capabilities"]}' }
  expect(() => takeCarrierSettings(invalid)).toThrow('Invalid Carrier Bridge')
  expect(invalid).toEqual({})
})

it('preserves ordinary speech text and the metadata of structured speech', async () => {
  const { frontend, submit } = fixture()
  const plain = { text: '现在听我这句' }
  const enriched = { text: '自言自语', narration: '压低声音', scope: 'self', addresseeIds: [] }
  for (const [index, payload] of [plain, enriched].entries())
    await frontend.perform(
      frontendActionRequest({
        requestId: 'req-' + index,
        actionId: 'speech-' + index,
        operation: 'speak',
        payload,
      }),
    )
  expect(submit.mock.calls.map(call => call[0])).toEqual([plain.text, '/act speak ' + JSON.stringify(enriched)])
})

it('binds the independent native grant and projects only authorized data; view-only cannot enter a turn', async () => {
  const { frontend, submit } = fixture()
  const gateway = await startCarrierGateway({ token, permissions: ['view'] }, () => scope, frontend)
  try {
    await carrierClient(gateway, token, { expectDenied: true, headers: { Origin: 'http://127.0.0.1' } })
    await carrierClient(gateway, token, {
      expectDenied: true,
      headers: { 'X-Perspectra-Instance': 'another-instance' },
    })
    await carrierClient(gateway, '0'.repeat(64), { expectDenied: true })
    await carrierClient(gateway, token, { expectHelloDenied: true, hello: { branchId: 'another-branch' } })
    await carrierClient(gateway, token, { expectHelloDenied: true, hello: { playerId: 'another-player' } })
    const peer = (await carrierClient(gateway, token))!
    const snap = await peer.wait('view.snapshot')
    expect(JSON.stringify(snap)).toContain('player-authorized')
    expect(JSON.stringify(snap)).not.toMatch(/fixture-sealed-context|headSeq|ledger/)
    peer.send({ type: 'player.input', id: 'first', inputId: 'first', kind: 'speak', payload: { text: 'Hi' } })
    expect(await peer.wait('player.ack')).toMatchObject({ status: 'rejected', code: 'permission' })
    expect(submit).not.toHaveBeenCalled()
    gateway.revoke()
    await peer.close
    await carrierClient(gateway, token, { expectDenied: true })
  } finally {
    await gateway.close()
  }
})

it('applies literal speech, scoped recovery and same-Host dedup, and rejects stale/manage options', async () => {
  const { frontend, submit, perform } = fixture()
  let selected = scope
  const gateway = await startCarrierGateway({ token, permissions: ['view', 'player-input'] }, () => selected, frontend)
  try {
    const first = (await carrierClient(gateway, token))!
    const initial = await first.wait('view.snapshot')
    const current = await frontend.view()
    const manage = current.actions.find(option => option.kind === 'manage')
    expect(manage).toBeDefined()
    expect((initial.view as PlayerView).actions.some(option => option.kind === 'manage')).toBe(false)
    const submitOption = (id: string, optionId: string) => {
      first.send({ type: 'player.input', id, inputId: id, kind: 'perform', payload: { optionId } })
      return first.wait('player.ack', row => row.id === id)
    }
    expect(await submitOption('manage', manage!.id)).toMatchObject({ status: 'rejected', code: 'invalid-option' })
    expect(await submitOption('stale', 'stale-local-option')).toMatchObject({
      status: 'rejected',
      code: 'invalid-option',
    })
    expect(perform).not.toHaveBeenCalled()
    const visibleLiteral = '/status example {}'
    const speak = {
      type: 'player.input',
      id: 'send-1',
      inputId: 'stable-speech',
      kind: 'speak',
      payload: { text: '  ' + visibleLiteral },
    }
    first.send(speak)
    expect(await first.wait('player.ack', row => row.id === speak.id)).toMatchObject({ status: 'received' })
    expect(await first.wait('player.result')).toMatchObject({ committed: true, state: 'complete' })
    const patch = await first.wait('view.patch', row => JSON.stringify(row).includes(visibleLiteral))
    expect(patch).toMatchObject({
      viewEpoch: initial.viewEpoch,
      fromVersion: 1,
      toVersion: 2,
      patch: { historyAppend: [{ text: visibleLiteral }] },
    })
    const second = (await carrierClient(gateway, token))!
    expect(await first.close).not.toBe(1000)
    const resumed = await second.wait('view.snapshot')
    expect(resumed.viewEpoch).not.toBe(initial.viewEpoch)
    expect(resumed.version).toBe(1)
    expect((resumed.view as PlayerView).history.filter(row => row.text === visibleLiteral)).toHaveLength(1)
    second.send({ type: 'player.query', id: 'query-1', inputId: speak.inputId })
    expect(await second.wait('player.status')).toMatchObject({ committed: true, state: 'complete' })
    second.send({ ...speak, id: 'retry-1' })
    expect(await second.wait('player.result', row => row.id === 'retry-1')).toMatchObject({
      committed: true,
      state: 'complete',
    })
    second.send({ ...speak, id: 'different', payload: { text: 'new content' } })
    expect(await second.wait('player.ack', row => row.id === 'different')).toMatchObject({ status: 'rejected' })
    expect(submit).toHaveBeenCalledOnce()
    expect(submit.mock.calls[0]![0]).toBe('/act speak {"text":"/status example {}"}')
    second.send({ type: 'view.resync' })
    expect(await second.wait('view.snapshot', row => row.viewEpoch !== resumed.viewEpoch)).toMatchObject({ version: 1 })
    // Changing the actual mounted scope invalidates the existing grant permanently.
    selected = { ...scope, branchId: 'mounted-new-branch' }
    await second.close
    selected = scope
    await carrierClient(gateway, token, { expectDenied: true })
  } finally {
    await gateway.close()
  }
}, 12_000)

it('looks up an input after its connection drops without consuming the original ACK/result', async () => {
  const f = fixture()
  let enter!: () => void
  let finish!: () => void
  const started = new Promise<void>(resolve => {
    enter = resolve
  })
  const wait = new Promise<void>(resolve => {
    finish = resolve
  })
  f.submit.mockImplementation(async (_text, _key, committed) => {
    enter()
    await wait
    committed?.()
    return f.state
  })
  const gateway = await startCarrierGateway({ token, permissions: ['view', 'player-input'] }, () => scope, f.frontend)
  try {
    const first = (await carrierClient(gateway, token))!
    await first.wait('view.snapshot')
    // Drop the receiver once the formal operation starts, before looking at either reply.
    const lost = { type: 'player.input', id: 'first', inputId: 'stable', kind: 'speak', payload: { text: 'one' } }
    first.send(lost)
    await started
    first.socket.terminate()
    await first.close
    const next = (await carrierClient(gateway, token))!
    next.send({ type: 'player.query', id: 'check-first', inputId: 'stable' })
    expect(await next.wait('player.status')).toMatchObject({ state: 'pending' })
    finish()
    await delay(5350)
    next.send({ type: 'player.query', id: 'check-later', inputId: 'stable' })
    expect(await next.wait('player.status', row => row.id === 'check-later')).toMatchObject({
      state: 'complete',
      committed: true,
    })
    next.send({ ...lost, id: 'duplicate' })
    expect(await next.wait('player.result', row => row.id === 'duplicate')).toMatchObject({
      state: 'complete',
      committed: true,
    })
    expect(f.submit).toHaveBeenCalledOnce()
  } finally {
    finish()
    await gateway.close()
  }
}, 12_000)

it('does not claim commit merely on receipt; story-only check remains after asynchronous revalidation', async () => {
  const { frontend, submit } = fixture()
  const action = frontendActionRequest({
    requestId: 'r',
    actionId: 'a',
    operation: 'speak',
    payload: { text: 'hello' },
  })
  const result = frontend.perform(action, { storyOnly: true, stillBound: () => false })
  expect(frontend.actionResult('a')).toEqual({ state: 'pending' })
  await expect(result).rejects.toThrow('玩家授权已失效')
  await delay(0)
  expect(frontend.actionResult('a')).toMatchObject({ state: 'failed', committed: false })
  expect(submit).not.toHaveBeenCalled()
})

it('A30 reconnects with long UTF-8 correspondence and scrolls both player feeds without gaps', async () => {
  const { runtime, state } = fixture()
  const messages = Array.from({ length: 50 }, (_, i) => ({
    id: 'message:' + i,
    seq: i + 1,
    contactId: 'character:friend',
    name: '朋友',
    outgoing: true,
    text: '信'.repeat(1800),
  }))
  const transcript = Array.from({ length: 400 }, (_, i) => ({
    seq: i + 1,
    speaker: '朋友',
    text: '回忆'.repeat(90),
    player: false,
  }))
  let current = { ...state, messages, transcript }
  const frontend = new FrontendActions({ ...runtime, state: async () => current })
  const gateway = await startCarrierGateway({ token, permissions: ['view'] }, () => scope, frontend)
  try {
    const first = (await carrierClient(gateway, token))!
    const initial = await first.wait('view.snapshot')
    const peer = (await carrierClient(gateway, token))!
    const snap = await peer.wait('view.snapshot')
    expect(snap.viewEpoch).not.toBe(initial.viewEpoch)
    expect(snap.view).toEqual(initial.view)
    const projected = await frontend.view()
    const older = snap.older as Record<string, number>
    for (const section of ['history', 'messages'] as const) {
      let rows: unknown[] = [...(snap.view as PlayerView)[section]!]
      expect(rows.length).toBeGreaterThan(0)
      expect(older[section]).toBeGreaterThan(0)
      let before = older[section]
      while (before !== undefined) {
        const id = section + '-' + before
        peer.send({ type: 'view.page', id, section, before, viewEpoch: snap.viewEpoch, version: snap.version })
        const page = await peer.wait('view.page_result', frame => frame.id === id)
        expect(page).toMatchObject({ section, viewEpoch: snap.viewEpoch, version: snap.version })
        const previous = page.rows as unknown[]
        expect(previous.length).toBeGreaterThan(0)
        expect(previous.length).toBeLessThanOrEqual(256)
        expect(page.before ?? 0).toBe(before - previous.length)
        rows = [...previous, ...rows]
        before = page.before as number | undefined
      }
      expect(rows).toEqual(projected[section])
    }
    current = { ...current, messages: [...messages, { ...messages[0]!, id: 'message:50', seq: 51, text: '新消息' }] }
    const patch = await peer.wait('view.patch')
    expect(patch).toMatchObject({ viewEpoch: snap.viewEpoch, fromVersion: 1, toVersion: 2 })
    expect(JSON.stringify(patch)).toContain('新消息')
    peer.send({
      type: 'view.page',
      id: 'stale',
      section: 'messages',
      before: older.messages,
      viewEpoch: snap.viewEpoch,
      version: 1,
    })
    expect(await peer.wait('protocol.error', row => row.id === 'stale')).toMatchObject({ code: 'stale-view' })
    for (const frame of peer.frames) {
      expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(256 * 1024)
      expect(JSON.stringify(frame)).not.toContain('fixture-sealed-context')
    }
  } finally {
    await gateway.close()
  }
}, 25_000)
