import { useModelInput } from '../support/decision-inputs.ts'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { executeWorldRound, WorldApplication } from '@perspectra/core'
import {
  CharacterViewBuilder,
  CognitionProjectionRebuilder,
  WorldOutbox,
  WorldStore,
  WriterLeaseService,
} from '@perspectra/core/store'
import { excerptRoundStarts } from '../../apps/host/src/story-excerpt.ts'
import { pacingHistory } from '../../apps/host/src/gameplay/pacing-state.ts'
import { brandId, playerRoundNumber, publicationSourceText, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { playSettings } from '../../apps/host/src/play-settings.ts'
import { createWorldReader } from '../../apps/host/src/runtime/world-reader.ts'
import { WorldHostCore, WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { assertSettled } from '../../apps/host/src/tail-storage.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'

const inputFromWire = useModelInput()

afterEach(() => vi.restoreAllMocks())

async function fixture(legacy: boolean, history: boolean, native = false, reflect = false, composite = false) {
  const root = mkdtempSync(join(tmpdir(), 'host-accepted-'))
  const packPath = join(root, 'pack')
  writeFixture(packPath, composite ? 'dynamic-scheduling' : 'prototype-g1')
  if (composite) {
    const file = join(packPath, 'worldpack.source.json')
    const source = JSON.parse(readFileSync(file, 'utf8'))
    source.assetFiles = source.assetFiles.filter((path: string) => path !== 'scripts/status.js')
    writeFileSync(file, JSON.stringify(source))
  } else if (!native) {
    // Use a speech-only pack for the interruption matrix. Test native initialization separately below.
    const path = join(packPath, 'worldpack.source.json')
    const source = JSON.parse(readFileSync(path, 'utf8'))
    delete source.scripts
    source.plugins = {}
    source.assetFiles = []
    if (reflect) {
      source.assetFiles.push('cognition-reflection.json')
      writeFileSync(
        join(packPath, 'cognition-reflection.json'),
        JSON.stringify({
          triggers: [{ kind: 'conversation', minimumObservations: 2, actors: ['character:companion'] }],
        }),
      )
    }
    writeFileSync(path, JSON.stringify(source))
  }
  if (legacy) {
    const file = join(packPath, 'world.json')
    const world = JSON.parse(readFileSync(file, 'utf8'))
    world.playerInputPolicy = { version: 'legacy-speech/v1' }
    writeFileSync(file, JSON.stringify(world))
  }
  if (!history) vi.spyOn(WorldHostCore.prototype, 'supportsHistoryRestore').mockReturnValue(false)
  const provider = await startFakeProvider('openai', async call => ({
    tool:
      reflect && call.userText.startsWith('{') && Array.isArray(JSON.parse(call.userText).evidence)
        ? { updates: [] }
        : { decision: 'abstain' },
  }))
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
  const stop = async (point: string, text = '断点原文', purpose: 'history' | 'live' = 'history') => {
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
    expect(() => assertSettled(root, address, undefined, purpose)).toThrow('尚未完成')
    return request
  }
  return { root, address, provider, open, stop, session, speech }
}

// Continue on the same World, Session and Memory files after the two cold opens, using the
// official native channel for speech and the Host's conversation trigger for both reflections.
async function checkRecoveredCognition(root: string, change: 'remove' | 'replace', length: number) {
  const companion = brandId('character:companion', 'CharacterId')
  const text = '雨'.repeat(length - 1) + '晴'
  const segments = [{ type: 'speech', text }]
  const objective = '明天归还钥匙'
  const evidence: number[] = []
  const decisions: string[] = []
  let published = false
  const provider = await startFakeProvider('openai', call => {
    const request = inputFromWire(call.body)
    if (Array.isArray(request.evidence)) {
      const observations = request.evidence.filter((row: { kind: string }) => row.kind === 'observation')
      const seq = Math.max(...observations.map((row: { seq: number }) => row.seq))
      if (!Number.isSafeInteger(seq) || evidence.length >= 2) return { tool: { updates: [] } }
      evidence.push(seq)
      return { tool: { updates: [{ kind: 'character-goal', status: 'active', text: objective, evidenceSeq: seq }] } }
    }
    const actor = request.context.character.characterId
    decisions.push(actor)
    if (actor !== companion || published) return { text: 'abstain' }
    published = true
    return { calls: [{ name: 'express', args: { segments, endTurn: true } }] }
  })
  const open = (limit: number) =>
    WorldHostRuntime.create({
      dataDirectory: root,
      packPath: join(root, 'pack'),
      models: fakeModels(provider.endpoint, 'openai', 'fixture', 'fixture-key', 'official'),
      playSettings: playSettings({ publicationCharacters: limit }),
    })
  const file = join(root, 'world.sqlite')
  let host: WorldHostRuntime | undefined
  try {
    host = await open(16000)
    const { address, playerId } = host
    const result = await host.submit('钥匙还在吗？', 'long-answer')
    expect(result.transcript.filter(row => row.text === text)).toHaveLength(1)
    expect(evidence).toHaveLength(1)
    const store = new WorldStore(file)
    const leases = new WriterLeaseService(file)
    try {
      const history = () =>
        new CognitionProjectionRebuilder(store)
          .historyAt(address, store.head(address).headSeq)
          .filter(row => row.kind === 'character-goal' && JSON.stringify(row.value).includes(objective))
      const previous = history()
      expect(previous).toHaveLength(1)
      const source = store.readEvents(address).find(row => row.seq === evidence[0])!
      expect(source.eventType).toBe('observation.upsert')
      const { id } = source.data as WorldJsonObject
      expect(typeof id).toBe('string')
      const event =
        change === 'remove'
          ? { eventType: 'observation.remove', eventVersion: 1, data: { id: id! } }
          : {
              eventType: 'observation.upsert',
              eventVersion: 1,
              data: { id: id!, value: { observerId: companion, content: { text: '更正此前的消息。' } } },
            }
      await executeWorldRound({ store, leases, address, owner: 'test:correct-evidence' }, () => ({
        events: [event],
        authority: { source: 'test' },
      }))
      expect(history()).toEqual([])
      await host.submit('我重新确认过了。', 'confirm-goal')
      await host.submit('明天可以还我钥匙吗？', 'renew-goal')
      expect(evidence).toHaveLength(2)
      expect(evidence[1]!).toBeGreaterThan(source.seq)
      const next = history()
      expect(next).toHaveLength(1)
      expect(next[0]!.id).not.toBe(previous[0]!.id)
      expect(next[0]!.value).toMatchObject({ basisRefs: [{ sourceSeq: evidence[1] }] })
      await host.close()
      host = await open(2000)
      const seq = store.head(address).headSeq
      const self = new CharacterViewBuilder(store).rebuildAt(address, companion, seq).selfObservations
      expect(self).toContainEqual(expect.objectContaining({ content: expect.objectContaining({ segments }) }))
      expect(createWorldReader(file, address).authorizedSources(playerId, seq)).toContainEqual(
        expect.objectContaining({
          epistemicKind: 'reported_speech',
          text: publicationSourceText({ characterId: companion, segments }),
        }),
      )
      expect(history()).toEqual(next)
      const offset = decisions.length
      const resumed = await host.submit('大家都听到了吗？', 'after-renewal')
      expect(decisions.slice(offset)).toEqual(expect.arrayContaining([companion, 'character:friend']))
      expect(resumed.transcript.filter(row => row.text === text)).toHaveLength(1)
      expect(history()).toEqual(next)
      store.verifyBranchIntegrity(address)
      assertSettled(root, address)
    } finally {
      leases.close()
      store.close()
    }
  } finally {
    await host?.close()
    await provider.close()
  }
}

it.each(['received', 'committed', 'outbox-claim', 'session-applied', 'second-commit'] as const)(
  'cold-opens the active Host after a killed player submission at %s',
  async phase => {
    const withCognition = phase === 'received' || phase === 'committed'
    const f = await fixture(false, true, false, withCognition, phase === 'second-commit')
    const text = '意外中断的玩家发言'
    const key = 'crash-input'
    const before = f.session()
    const config = {
      phase,
      text,
      key,
      dataDirectory: f.root,
      packPath: join(f.root, 'pack'),
      endpoint: f.provider.endpoint,
    }
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'tests/support/accepted-input-crash.ts', JSON.stringify(config)],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const exit = new Promise<void>(done => child.once('close', () => done()))
    let output = '',
      errors = ''
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error('worker timeout: ' + output + errors)), 45000)
        const finish = (error?: Error) => {
          clearTimeout(timer)
          child.off('exit', earlyExit)
          child.off('error', finish)
          if (error) reject(error)
          else resolve()
        }
        const earlyExit = () => finish(new Error('worker exited before the durable cut: ' + output + errors))
        child.once('error', finish)
        child.once('exit', earlyExit)
        child.stderr.on('data', chunk => {
          errors += String(chunk)
        })
        child.stdout.on('data', chunk => {
          output += String(chunk)
          if (output.includes('CRASH_POINT ' + phase + '\n')) finish()
        })
      })
      expect(child.exitCode).toBeNull()
      if (phase === 'outbox-claim' || phase === 'session-applied') {
        const peer = new WorldOutbox(join(f.root, 'world.sqlite'))
        try {
          expect(peer.claimNext(f.address)).toBeUndefined()
        } finally {
          peer.close()
        }
      }
      if (phase === 'committed') {
        // A second application cannot treat a blocked, but still living, owner as abandoned.
        const peer = new WorldApplication({
          worldPath: join(f.root, 'world.sqlite'),
          sessionPath: join(f.root, 'session.sqlite'),
          memoryPath: join(f.root, 'memory.sqlite'),
          contextPath: join(f.root, 'context.sqlite'),
        })
        try {
          await expect(peer.head(f.address)).rejects.toMatchObject({ envelope: { errorCode: 'WORLDSTORE_BUSY' } })
        } finally {
          await peer.close()
        }
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exit
    }
    if (phase === 'second-commit') {
      const count = () => {
        const store = new WorldStore({ readOnly: join(f.root, 'world.sqlite') })
        try {
          const rows = store.readEvents(f.address)
          const actions = rows.filter(
            row => row.eventType === 'action.resolved' && (row.data as WorldJsonObject).sourceRole === 'player',
          )
          expect(actions.every(row => (row.data as WorldJsonObject).accepted === true)).toBe(true)
          const through = rows.at(-1)!.seq
          return {
            actions: actions.length,
            round: playerRoundNumber(rows, through, false).round,
            pacing: pacingHistory(rows, through, { managedActivities: [], progress: { statuses: [], activities: [] } })
              .round,
            excerpts: excerptRoundStarts(rows).length,
          }
        } finally {
          store.close()
        }
      }
      expect(count().actions).toBe(2)
      const host = await f.open()
      expect(count()).toEqual({ actions: 2, round: 1, pacing: 1, excerpts: 1 })
      const head = assertSettled(f.root, f.address)
      await host.close()
      const again = await f.open()
      expect(f.provider.calls).toHaveLength(0)
      expect(assertSettled(f.root, f.address)).toEqual(head)
      await again.submit('继续。', 'next')
      expect(count()).toEqual({ actions: 3, round: 2, pacing: 2, excerpts: 2 })
      return
    }
    expect(f.speech()).toEqual(phase === 'received' ? [] : [text])
    // Delivery follows the original response cycle. A cold open must never schedule that cycle again.
    const beforeReopen = [...f.provider.calls]
    if (phase === 'received' || phase === 'committed') expect(beforeReopen).toHaveLength(0)
    else expect(beforeReopen.length).toBeGreaterThan(0)
    const interrupted = f.session()
    if (phase === 'session-applied') expect(interrupted).toHaveLength(before.length + 1)
    else expect(interrupted).toEqual(before)
    const host = await f.open()
    expect((await host.state()).transcript.filter(row => row.player && row.text.includes(text))).toHaveLength(1)
    expect(f.speech()).toEqual([text])
    const settled = assertSettled(f.root, f.address)
    const delivered = f.session()
    if (phase === 'session-applied') expect(delivered).toEqual(interrupted)
    expect(delivered).toHaveLength(before.length + 1)
    expect(delivered.at(-1)?.payload_hash).toBe(delivered.at(-1)?.event_hash)
    await host.close()
    const again = await f.open()
    expect(assertSettled(f.root, f.address)).toEqual(settled)
    expect(f.session()).toEqual(delivered)
    expect(f.provider.calls).toEqual(beforeReopen)
    await again.submit(text, key)
    expect(f.speech()).toEqual([text])
    expect(f.session()).toEqual(delivered)
    await again.submit('重启后的新发言', 'next')
    expect(f.speech()).toEqual([text, '重启后的新发言'])
    if (withCognition) {
      await again.close()
      if (phase === 'received') await checkRecoveredCognition(f.root, 'remove', 2001)
      else await checkRecoveredCognition(f.root, 'replace', 16000)
    }
  },
  90000,
)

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
  const request = await f.stop('player-input.after-round-enqueue', undefined, 'live')
  expect(() => assertSettled(f.root, f.address)).toThrow('外部状态尚未配对')
  const active = await f.open()
  expect(f.speech()).toEqual([request.text])
  expect(() => assertSettled(f.root, f.address, undefined, 'live')).not.toThrow()
  expect(() => assertSettled(f.root, f.address)).toThrow('外部状态尚未配对')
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
