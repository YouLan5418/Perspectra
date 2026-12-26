import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { WorldApplication } from '@perspectra/core'
import {
  BranchQuarantineService,
  PlayerInputJobs,
  RoundInbox,
  WorldStore,
  WriterLeaseService,
} from '@perspectra/core/store'
import { createErrorEnvelope, hashWorldJson, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { basicInteractionPackage, frozenInteractionWorld } from '../fixtures/frozen-interaction-world.ts'
import { frozenIntentWorld } from '../fixtures/player-intent-world.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

function fixture(point = '', legacy = false) {
  const root = mkdtempSync(join(tmpdir(), 'input-fifo-'))
  cleanup.push(async () => rmSync(root, { recursive: true, force: true }))
  const world = legacy ? frozenInteractionWorld() : frozenIntentWorld()
  const address = world.manifest.address
  const worldPath = join(root, 'world.sqlite')
  const open = () => {
    const app = new WorldApplication({
      worldPath,
      sessionPath: join(root, 'session.sqlite'),
      memoryPath: join(root, 'memory.sqlite'),
      contextPath: join(root, 'context.sqlite'),
      interactionPackages: [basicInteractionPackage],
      faultInjector: {
        hit(name) {
          if (name === point) {
            point = ''
            throw new Error('simulated interruption: ' + name)
          }
        },
      },
    })
    cleanup.push(() => app.close())
    return app
  }
  const app = open()
  app.activate(world)
  const jobs = new PlayerInputJobs(worldPath)
  const inbox = new RoundInbox(worldPath)
  const store = new WorldStore(worldPath)
  cleanup.push(async () => {
    jobs.close()
    inbox.close()
    store.close()
  })
  const principalId = world.manifest.playerBindings[0]!.principalId
  const request = (idempotencyKey: string, text = idempotencyKey) => ({
    principalId,
    idempotencyKey,
    text,
    correlationId: 'input:' + idempotencyKey,
  })
  const direct = (key: string) => ({ ...request(key), action: { actionType: 'speak', parameters: { text: key } } })
  const speech = () =>
    store
      .readEvents(address)
      .filter(event => event.eventType === 'character.speak')
      .map(event => (event.data as WorldJsonObject).text)
  const quarantine = (fault = false) => {
    const service = new BranchQuarantineService(worldPath, Date.now, {
      hit(name) {
        if (fault && name === 'quarantine.before-commit') throw new Error('abort quarantine')
      },
    })
    try {
      return service.quarantine({
        address,
        source: 'test',
        error: createErrorEnvelope({
          address,
          errorCode: 'BUNDLE_HASH_MISMATCH',
          category: 'integrity',
          message: 'invalid binding',
          retryable: false,
          correlationId: 'quarantine',
        }),
      })
    } finally {
      service.close()
    }
  }
  return { app, open, address, worldPath, jobs, inbox, store, request, direct, speech, quarantine, principalId }
}

it.each(['null', '[]', 'true'])(
  'terminates malformed /act speak %s with its original text and no World facts',
  async raw => {
    const { app, address, jobs, request, store, speech } = fixture()
    const bad = request('bad', '/act speak ' + raw)
    const before = store.head(address)
    const result = await app.submitText(address, bad)
    expect(result).toMatchObject({ status: 'clarification_required' })
    expect(jobs.read(address, 'bad')).toMatchObject({ status: 'clarification_required', input: { text: bad.text } })
    expect(await app.submitText(address, bad)).toEqual(result)
    expect(store.head(address)).toEqual(before)
    expect((await app.submitText(address, request('next'))).status).toBe('submitted')
    expect(speech()).toEqual(['next'])
  },
)

it('rejects a structured malformed speech request before it occupies a durable slot', async () => {
  const { app, address, jobs, direct, request } = fixture()
  const invalid = { ...direct('bad'), action: { actionType: 'speak', parameters: null } }
  await expect(app.submit(address, invalid)).rejects.toThrow(/speak/)
  expect(jobs.read(address, 'bad')).toBeUndefined()
  expect((await app.submitText(address, request('next'))).status).toBe('submitted')
})

it('shares queue capacity with earlier direct rounds and only consumes one slot per bound pair', async () => {
  const { app, address, jobs, request, direct, speech } = fixture()
  for (const key of ['one', 'two', 'three', 'four']) await app.acceptRound(address, direct(key))
  await expect(app.submitText(address, request('last'))).rejects.toMatchObject({
    envelope: { errorCode: 'ROUND_QUEUE_FULL' },
  })
  expect(jobs.read(address, 'last')).toBeUndefined()
  expect((await app.processNextBranchWork(address, 'one')).status).toBe('player_round')
  expect((await app.submitText(address, request('last'))).status).toBe('submitted')
  expect(speech()).toEqual(['one', 'two', 'three', 'four', 'last'])
})

it('drains an older overfull queue in acceptance order, one durable item per step', async () => {
  const { app, open, address, jobs, principalId, direct, speech } = fixture()
  const keys = ['one', 'two', 'three', 'four']
  for (const key of keys) await app.acceptRound(address, direct(key))
  jobs.receive(address, principalId, 'last', { text: 'last' }, 5)
  await app.close()
  const reopened = open()
  for (const [i, key] of keys.entries()) {
    expect((await reopened.processNextBranchWork(address, key)).status).toBe('player_round')
    expect(speech()).toEqual(keys.slice(0, i + 1))
    expect(jobs.read(address, 'last')?.status).toBe('received')
  }
  expect(await reopened.processNextBranchWork(address, 'last')).toMatchObject({
    status: 'player_input',
    inputStatus: 'completed',
  })
  expect(await reopened.processAcceptedRounds(address, 'idle')).toBe(0)
  expect(speech()).toEqual([...keys, 'last'])
})

it('does not count a validated job twice during the enqueue crash window', async () => {
  const { app, address, jobs, principalId, request, speech } = fixture('player-input.after-round-enqueue')
  await expect(app.submitText(address, request('first'))).rejects.toThrow('simulated interruption')
  for (const text of ['two', 'three', 'four']) jobs.receive(address, principalId, text, { text }, 4)
  expect(() => jobs.receive(address, principalId, 'five', { text: 'five' }, 4)).toThrow(/queue is full/)
  expect(await app.processAcceptedRounds(address, 'resume')).toBe(4)
  expect(speech()).toEqual(['first', 'two', 'three', 'four'])
})

it('finishes an older conflicting job without replacing or replaying a direct Round', async () => {
  const { app, address, jobs, request, direct, principalId, worldPath, speech } = fixture()
  await app.acceptRound(address, direct('same'))
  const old = jobs.receive(address, principalId, 'later', { text: 'later' }, 4)
  // Old releases admitted this second producer under the same key. Its input identity is otherwise intact.
  const job = { ...old, idempotencyKey: 'same' }
  const db = new DatabaseSync(worldPath)
  try {
    db.prepare('UPDATE player_input_jobs SET idempotency_key=?, job_json=?, state_hash=? WHERE input_seq=?').run(
      job.idempotencyKey,
      JSON.stringify(job),
      hashWorldJson('player-input-state/v1', job),
      job.inputSeq,
    )
  } finally {
    db.close()
  }
  expect(await app.processAcceptedRounds(address, 'resume')).toBe(1)
  expect(jobs.read(address, 'same')).toMatchObject({
    status: 'failed',
    records: { failed: { errorCode: 'IDEMPOTENCY_KEY_CONFLICT' } },
  })
  await expect(app.submitText(address, request('same', 'later'))).rejects.toMatchObject(conflict)
  expect((await app.submitText(address, request('fresh'))).status).toBe('submitted')
  expect(speech()).toEqual(['same', 'fresh'])
})

it('replays a quarantined direct Round as a terminal failure without taking a new claim', async () => {
  const { app, open, address, direct, speech, quarantine } = fixture('', true)
  await app.acceptRound(address, direct('a'))
  await app.processNextBranchWork(address, 'finish-first')
  await app.acceptRound(address, direct('halt'))
  await app.close()
  expect(quarantine().abortedRoundCount).toBe(1)
  const reopened = open()
  await reopened.admin.quarantineRecover(address, 'recover')
  await reopened.acceptRound(address, direct('b'))
  await expect(reopened.submit(address, direct('halt'))).rejects.toMatchObject({
    envelope: { category: 'admission', retryable: false },
  })
  expect(speech()).toEqual(['a'])
  expect(await reopened.processAcceptedRounds(address, 'drain')).toBe(1)
  expect(speech()).toEqual(['a', 'b'])
})

const conflict = { envelope: { errorCode: 'IDEMPOTENCY_KEY_CONFLICT' } }
it('rejects direct Round key reuse before writing a job', async () => {
  const { app, address, jobs, request, direct, speech } = fixture()
  const accepted = await app.acceptRound(address, direct('one'))
  await expect(app.submitText(address, request('one', 'other'))).rejects.toMatchObject(conflict)
  expect(jobs.read(address, 'one')).toBeUndefined()
  expect(await app.acceptRound(address, direct('one'))).toEqual(accepted)
  expect(await app.processAcceptedRounds(address, 'resume')).toBe(1)
  expect(speech()).toEqual(['one'])
})

it.each([false, true])('protects a durable clarification key against direct admission (legacy=%s)', async legacy => {
  const { app, address, request, direct, inbox } = fixture('', legacy)
  const bad = request('one', '/unrecognized')
  const result = await app.submitText(address, bad)
  expect(result.status).toBe('clarification_required')
  await expect(app.acceptRound(address, direct('one'))).rejects.toMatchObject(conflict)
  expect(inbox.readStatus(address, { idempotencyKey: 'one' })).toBeUndefined()
  expect(await app.submitText(address, bad)).toEqual(result)
})

it('keeps a legacy clarification from reusing a direct Round key', async () => {
  const { app, address, request, direct, store } = fixture('', true)
  await app.acceptRound(address, direct('one'))
  await expect(app.submitText(address, request('one', '/unrecognized'))).rejects.toMatchObject(conflict)
  expect(store.readClarification(address, 'one')).toBeUndefined()
})

it('replays a cancelled direct request without processing another queued Round', async () => {
  const { app, address, direct, inbox, speech } = fixture('', true)
  await app.acceptRound(address, direct('a'))
  await app.acceptRound(address, direct('b'))
  await app.cancelQueuedRound(address, { idempotencyKey: 'a' }, 'cancel')
  await expect(app.submit(address, direct('a'))).rejects.toThrow(/cancelled/)
  expect(inbox.readStatus(address, { idempotencyKey: 'b' })?.status).toBe('queued')
  expect(speech()).toEqual([])
})

it('cancels a bound input atomically before the enqueue acknowledgement and keeps later work pending', async () => {
  const { app, address, jobs, request, speech, principalId } = fixture('player-input.after-round-enqueue')
  await expect(app.submitText(address, request('a'))).rejects.toThrow('simulated interruption')
  expect(jobs.read(address, 'a')?.status).toBe('validated')
  jobs.receive(address, principalId, 'b', { text: 'b' }, 4)
  await app.cancelQueuedRound(address, { idempotencyKey: 'a' }, 'cancel')
  expect(jobs.read(address, 'a')?.status).toBe('cancelled')
  expect(await app.submitText(address, request('a'))).toMatchObject({ status: 'service_failed', reason: 'cancelled' })
  expect(jobs.read(address, 'b')?.status).toBe('received')
  expect(await app.processAcceptedRounds(address, 'drain')).toBe(1)
  expect(speech()).toEqual(['b'])
})

it.each(['player-input.after-round-enqueue', 'store.before-commit'])(
  'quarantines both halves atomically after %s',
  async point => {
    const { app, open, address, jobs, inbox, request, quarantine, speech } = fixture(point)
    await expect(app.submitText(address, request('a'))).rejects.toThrow('simulated interruption')
    await app.close()
    const before = jobs.read(address, 'a')
    const round = inbox.readStatus(address, { idempotencyKey: 'a' })
    expect(() => quarantine(true)).toThrow('abort quarantine')
    expect(jobs.read(address, 'a')).toEqual(before)
    expect(inbox.readStatus(address, { idempotencyKey: 'a' })).toEqual(round)
    const result = quarantine()
    expect(result.abortedRoundCount).toBe(1)
    expect(jobs.read(address, 'a')).toMatchObject({
      status: 'failed',
      records: { failed: { failureId: result.failureId, errorCode: 'BUNDLE_HASH_MISMATCH' } },
    })
    expect(inbox.readStatus(address, { idempotencyKey: 'a' })?.status).toBe('failed')
    const reopened = open()
    await reopened.admin.quarantineRecover(address, 'recover')
    expect(await reopened.processAcceptedRounds(address, 'drain')).toBe(0)
    expect(await reopened.submitText(address, request('a'))).toMatchObject({
      status: 'service_failed',
      reason: 'failed',
    })
    expect((await reopened.submitText(address, request('b'))).status).toBe('submitted')
    expect(speech()).toEqual(['b'])
  },
)

it.each(['store.after-commit', 'player-input.after-world-commit'])(
  'reconciles an already committed input exactly once after %s',
  async point => {
    const { app, open, address, jobs, request, quarantine, speech } = fixture(point)
    await expect(app.submitText(address, request('a'))).rejects.toThrow('simulated interruption')
    expect(speech()).toEqual(['a'])
    await app.close()
    expect(quarantine().abortedRoundCount).toBe(0)
    const reopened = open()
    await reopened.admin.quarantineRecover(address, 'recover')
    expect(await reopened.processAcceptedRounds(address, 'resume')).toBe(1)
    expect(jobs.read(address, 'a')?.status).toBe('completed')
    expect(await reopened.processAcceptedRounds(address, 'again')).toBe(0)
    expect((await reopened.submitText(address, request('a'))).status).toBe('submitted')
    expect(speech()).toEqual(['a'])
  },
)

it('reconciles a legacy cancelled binding without retrying or claiming the following job', async () => {
  const { app, address, jobs, request, worldPath, speech, principalId } = fixture('player-input.after-round-enqueue')
  await expect(app.submitText(address, request('a'))).rejects.toThrow('simulated interruption')
  const db = new DatabaseSync(worldPath)
  try {
    const old = db.prepare('SELECT status,job_json,state_hash FROM player_input_jobs WHERE idempotency_key=?').get('a')!
    await app.cancelQueuedRound(address, { idempotencyKey: 'a' }, 'cancel')
    // Recreate an old save where only the Inbox had reached its terminal state.
    db.prepare('UPDATE player_input_jobs SET status=?,job_json=?,state_hash=? WHERE idempotency_key=?').run(
      old.status!,
      old.job_json!,
      old.state_hash!,
      'a',
    )
  } finally {
    db.close()
  }
  jobs.receive(address, principalId, 'b', { text: 'b' }, 4)
  await app.close()
  const leases = new WriterLeaseService(worldPath)
  try {
    const lease = leases.acquire(address, 'resume', 10000)
    expect(jobs.claim(address, lease)).toMatchObject({ idempotencyKey: 'a', status: 'cancelled' })
    expect(jobs.read(address, 'a')?.status).toBe('cancelled')
  } finally {
    leases.close()
  }
  expect(speech()).toEqual([])
  expect(jobs.read(address, 'b')?.status).toBe('received')
})
