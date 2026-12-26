import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { WorldApplication } from '@perspectra/core'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { WorldHostCore, WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { assertSettled } from '../../apps/host/src/tail-storage.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'

afterEach(() => vi.restoreAllMocks())

async function fixture(legacy: boolean, history: boolean, native = false) {
  const root = mkdtempSync(join(tmpdir(), 'host-accepted-'))
  const packPath = join(root, 'pack')
  writeFixture(packPath, 'prototype-g1')
  if (!native) {
    // Use a speech-only pack for the interruption matrix. Test native initialization separately below.
    const path = join(packPath, 'worldpack.source.json')
    const source = JSON.parse(readFileSync(path, 'utf8'))
    delete source.scripts
    source.plugins = {}
    source.assetFiles = []
    writeFileSync(path, JSON.stringify(source))
  }
  if (legacy) {
    const file = join(packPath, 'world.json')
    const world = JSON.parse(readFileSync(file, 'utf8'))
    world.playerInputPolicy = { version: 'legacy-speech/v1' }
    writeFileSync(file, JSON.stringify(world))
  }
  if (!history) vi.spyOn(WorldHostCore.prototype, 'supportsHistoryRestore').mockReturnValue(false)
  const provider = await startFakeProvider('openai', async () => ({ tool: { decision: 'abstain' } }))
  const hosts: WorldHostRuntime[] = []
  onTestFinished(async () => {
    for (const host of hosts.reverse()) await host.close()
    await provider.close()
    rmSync(root, { recursive: true, force: true })
  })
  const open = async (candidate = false) => {
    const host = await WorldHostRuntime.create({
      dataDirectory: root,
      packPath,
      models: fakeModels(provider.endpoint),
      candidate,
    })
    hosts.push(host)
    return host
  }
  const initial = await open()
  const address = initial.address
  expect(initial.supportsHistoryRestore()).toBe(history)
  await initial.close()
  const worldPath = join(root, 'world.sqlite')
  const sessionPath = join(root, 'session.sqlite')
  const session = () => {
    const db = new DatabaseSync(sessionPath, { readOnly: true })
    try {
      return db
        .prepare(
          `
        SELECT i.delivery_id,i.session_delivery_seq,i.payload_hash,e.payload_hash AS event_hash
        FROM session_delivery_inbox i LEFT JOIN session_events e
          ON i.session_id=e.session_id AND i.session_delivery_seq=e.session_event_seq
        ORDER BY i.session_id,i.session_delivery_seq`,
        )
        .all()
    } finally {
      db.close()
    }
  }
  const speech = () => {
    const store = new WorldStore({ readOnly: worldPath })
    try {
      return store
        .readEvents(address)
        .filter(event => event.eventType === 'character.speak')
        .map(event => (event.data as WorldJsonObject).text)
    } finally {
      store.close()
    }
  }
  const stop = async (point: string, text = '断点原文') => {
    const app = new WorldApplication({
      worldPath,
      sessionPath,
      memoryPath: join(root, 'memory.sqlite'),
      contextPath: join(root, 'context.sqlite'),
      faultInjector: {
        hit(actual) {
          if (actual === point) throw new Error('interrupted at ' + point)
        },
      },
    })
    const request = {
      text,
      idempotencyKey: 'cut',
      correlationId: 'interruption',
      principalId: 'principal:web-playtest',
    }
    try {
      if (point === 'accept') {
        const queued = await app.acceptRound(address, {
          ...request,
          action: { actionType: 'speak', parameters: { text: request.text } },
        })
        expect(queued.status).toBe('queued')
      } else if (point === 'before-delivery') {
        expect((await app.submitText(address, request)).status).toBe('submitted')
      } else {
        await expect(app.submitText(address, request)).rejects.toThrow('interrupted at ' + point)
      }
    } finally {
      await app.close()
    }
    expect(() => assertSettled(root, address)).toThrow('尚未完成')
    return request
  }
  return { root, address, provider, open, stop, session, speech }
}

it('keeps pending input untouched in a candidate and resumes only on the active mount', async () => {
  const f = await fixture(false, true)
  const request = await f.stop('player-input.after-received')
  const candidate = await f.open(true)
  expect(f.speech()).toEqual([])
  expect(() => assertSettled(f.root, f.address)).toThrow('尚未完成')
  await candidate.close()
  await f.open()
  expect(f.speech()).toEqual([request.text])
  expect(() => assertSettled(f.root, f.address)).not.toThrow()
}, 30000)

it('does not retry an external action of unknown outcome when unrelated player input resumes', async () => {
  const f = await fixture(false, true)
  const path = join(f.root, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  const owner = 'test:external'
  const lease = leases.acquire(f.address, owner)
  const intent = {
    actionId: 'previous-unknown',
    capability: 'device',
    version: '1',
    method: 'switch',
    actorId: 'character:player',
    operation: 'external:switch',
    argumentsHash: 'hash',
    baseSeq: store.head(f.address).headSeq,
    deadlineMs: Date.now() + 60000,
    asyncReceipt: true,
  }
  try {
    expect(
      await store.withExternalActionFence(f.address, lease.fencingToken, () =>
        store.reserveExternalAction(f.address, intent),
      ),
    ).toBe(true)
  } finally {
    leases.release(f.address, owner, lease.fencingToken)
    leases.close()
    store.close()
  }
  const request = await f.stop('player-input.after-round-enqueue')
  const active = await f.open()
  expect(f.speech()).toEqual([request.text])
  expect(active.externalActionLedger()).toMatchObject([
    { actionId: intent.actionId, dispatch: 'intent', settlement: 'none', attempt: 0 },
  ])
  expect(f.provider.calls).toHaveLength(0)
}, 30000)

it('recovers a native player command after the gameplay resolver is installed', async () => {
  const f = await fixture(false, true, true)
  await f.stop(
    'player-input.after-received',
    '/act interact {"targetRef":{"kind":"character","id":"character:companion"},"bindingId":"gameplay","definitionRef":{"id":"contact:hold-hand","version":1},"arguments":{"partnerId":"character:companion"}}',
  )
  await f.open()
  const store = new WorldStore({ readOnly: join(f.root, 'world.sqlite') })
  try {
    const changes = store
      .readEvents(f.address)
      .filter(event => event.eventType === 'status.updated')
      .flatMap(event => (event.data as { changes: { key: string; holderId: string; value: unknown }[] }).changes)
    expect(
      changes.findLast(change => change.key === 'contact-partners' && change.holderId === 'character:player')?.value,
    ).toEqual(['character:companion'])
    expect(f.provider.calls).toHaveLength(0)
    expect(() => assertSettled(f.root, f.address)).not.toThrow()
  } finally {
    store.close()
  }
}, 30000)

const cuts = [
  [false, 'player-input.after-received'],
  [false, 'player-input.after-validated'],
  [false, 'player-input.after-round-enqueue'],
  [false, 'store.before-commit'],
  [false, 'store.after-commit'],
  [false, 'player-input.after-world-commit'],
  [false, 'before-delivery'],
  [true, 'accept'],
  [true, 'store.before-commit'],
  [true, 'store.after-commit'],
] as const

for (const history of [true, false]) {
  it.each(cuts)(
    'resumes accepted player work before opening the first turn (history=' + history + ', legacy=%s, %s)',
    async (legacy, point) => {
      const f = await fixture(legacy, history)
      const before = f.session()
      const request = await f.stop(point)
      const reopened = await f.open()
      const head = assertSettled(f.root, f.address)
      expect(f.speech()).toEqual([request.text])
      expect(
        (await reopened.state()).transcript.filter(line => line.player && line.text.includes(request.text)),
      ).toHaveLength(1)
      expect(f.provider.calls).toHaveLength(0)
      const delivery = f.session()
      expect(delivery.length).toBe(before.length + 1)
      expect(delivery.at(-1)?.event_hash).toBe(delivery.at(-1)?.payload_hash)
      await reopened.close()
      const next = await f.open()
      expect(assertSettled(f.root, f.address)).toEqual(head)
      expect(f.session()).toEqual(delivery)
      expect(f.provider.calls).toHaveLength(0)
      await next.submit(request.text, request.idempotencyKey)
      await next.submit('正常下一轮', 'fresh')
      expect(f.speech()).toEqual([request.text, '正常下一轮'])
    },
    30000,
  )
}
