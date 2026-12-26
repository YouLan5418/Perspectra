import { packRecord, unpackRecord } from './sqlite.ts'
import { ACTIVE_INPUT_PREDICATE, PLAYER_INPUT_SCHEMA } from './player-input-schema.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { brandId, hashWorldJson, worldAddressKey } from '@perspectra/sdk/contracts'
import { BranchAdministration } from './branch-administration.ts'
import { RoundInbox } from './round-inbox.ts'
import { WorldStore } from './world-store.ts'
import { WriterLeaseService } from './writer-lease.ts'
import {
  ACTIVE_INPUT_QUERY,
  PlayerInputJobs,
  readPlayerInputRow,
  PLAYER_INPUT_TRANSITIONS,
  type PlayerInputStatus,
} from './player-input-jobs.ts'
import { FrozenInteractionRulebook, WorldBootstrap } from '@perspectra/core/kernel'
import { frozenIntentWorld } from '../../../../tests/fixtures/player-intent-world.ts'
import { basicInteractionPackage } from '../../../../tests/fixtures/frozen-interaction-world.ts'

it('reads legacy and compact records with identical JSON and rejects truncated evidence', () => {
  const text = JSON.stringify({ input: '巡检🌠'.repeat(2000) })
  const packed = packRecord(text)
  expect(packed.length).toBeLessThan(text.length)
  expect(unpackRecord(text)).toBe(text)
  expect(unpackRecord(packed)).toBe(text)
  expect(() => unpackRecord(packed.slice(0, -8) + '"')).toThrow()
})
function setup(encoding: 'UTF-8' | 'UTF-16le' = 'UTF-8') {
  const root = mkdtempSync(join(tmpdir(), 'intent-jobs-'))
  const path = join(root, 'world.sqlite')
  if (encoding === 'UTF-16le') {
    const raw = new DatabaseSync(path)
    raw.exec("PRAGMA encoding='UTF-16le'; CREATE TABLE fixture (id INTEGER)")
    raw.close()
  }
  const compiled = frozenIntentWorld()
  const address = compiled.manifest.address
  const world = new WorldStore(path)
  new WorldBootstrap(world, true, new FrozenInteractionRulebook([basicInteractionPackage])).activate(compiled)
  world.close()
  const leases = new WriterLeaseService(path, () => 100)
  const lease = leases.acquire(address, 'writer', 1000)
  const jobs = new PlayerInputJobs(path, () => 100)
  return {
    root,
    path,
    address,
    lease,
    leases,
    jobs,
    close() {
      jobs.close()
      leases.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

it('reopens packed terminal evidence, retries it and verifies legacy and damaged rows', () => {
  const s = setup()
  const raw = new DatabaseSync(s.path)
  const evidence = { reason: '巡检🌠'.repeat(1000) }
  try {
    const job = s.jobs.receive(s.address, 'p', 'retry', 'input', 1)
    s.jobs.claim(s.address, s.lease)
    const done = s.jobs.advance(job, s.lease, 'cancelled', evidence)
    const packed = raw.prepare('SELECT job_json FROM player_input_jobs').get()!.job_json as string
    const original = unpackRecord(packed)
    expect(packed.length).toBeLessThan(original.length)
    const other = new PlayerInputJobs(s.path, () => 100)
    try {
      expect(other.read(s.address, 'retry')).toEqual(done)
      expect(other.advance(job, s.lease, 'cancelled', evidence)).toEqual(done)
      const update = raw.prepare('UPDATE player_input_jobs SET job_json=?')
      update.run(original)
      expect(other.read(s.address, 'retry')).toEqual(done)
      update.run(packRecord(original.replace('巡检', '篡改')))
      expect(() => other.read(s.address, 'retry')).toThrow('inconsistent')
    } finally {
      other.close()
    }
  } finally {
    raw.close()
    s.close()
  }
})
it('includes accepted interpretation work in fork, maintenance and archive barriers while allowing it to drain', () => {
  const s = setup()
  const admin = new BranchAdministration(s.path, () => 2000)
  const world = new WorldStore(s.path)
  const inbox = new RoundInbox(s.path)
  try {
    let job = s.jobs.receive(s.address, 'p', 'input', { text: 'hello' }, 2)
    const request = {
      address: s.address,
      principalId: 'p',
      idempotencyKey: 'input',
      correlationId: 'test',
      playerInputId: job.inputId,
      input: { playerInputId: job.inputId },
    }
    expect(() => inbox.enqueue(request, 2)).toThrow('earlier player input')
    expect(() => world.forkBranch(s.address, { ...s.address, branchId: brandId('child', 'BranchId') }, 0)).toThrow(
      'pending or claimed',
    )
    admin.setAdmission(s.address, 'draining', 'test', 'test')
    expect(() => admin.enterMaintenance(s.address, 'test', 'test')).toThrow('maintenance requires')
    expect(() => admin.archive(s.address, 'test', 'test')).toThrow('archive requires')
    s.jobs.claim(s.address, s.lease)
    job = s.jobs.advance(job, s.lease, 'validated', {})
    for (const invalid of [{ idempotencyKey: 'other' }, { principalId: 'other' }, { input: {} }]) {
      expect(() => inbox.enqueue({ ...request, ...invalid }, 2)).toThrow('invalid durable player input binding')
    }
    expect(inbox.enqueue(request, 2).status).toBe('enqueued')
    expect(() => inbox.enqueue({ ...request, playerInputId: 'invented', idempotencyKey: 'invented' }, 2)).toThrow(
      'earlier player input',
    )
    expect(job.status).toBe('validated')
  } finally {
    inbox.close()
    world.close()
    admin.close()
    s.close()
  }
})

it.each(['UTF-8', 'UTF-16le'] as const)(
  'audits changed terminal evidence and immediately checks all active inputs in %s',
  async encoding => {
    const s = setup(encoding)
    const raw = new DatabaseSync(s.path)
    const audit = new WorldStore(s.path)
    const inbox = new RoundInbox(s.path)
    try {
      expect(raw.prepare('PRAGMA encoding').get()?.encoding).toBe(encoding)
      const old = s.jobs.receive(s.address, 'p', 'old', '上一条🌠', 1)
      s.jobs.claim(s.address, s.lease)
      s.jobs.advance(old, s.lease, 'cancelled', { reason: 'cancel' })
      const evidence = raw.prepare('SELECT job_json FROM player_input_jobs WHERE input_seq = 1').get()!
        .job_json as string
      const change = raw.prepare('UPDATE player_input_jobs SET job_json = ? WHERE input_seq = 1')
      const bad = evidence.replace('上一条🌠', '改过了🌠')
      await WorldStore.withEventReadCache(async () => {
        const parse = vi.spyOn(JSON, 'parse')
        try {
          const active = s.jobs.receive(s.address, 'p', 'new', 'next', 1)
          expect(active.inputSeq).toBe(2)
          expect(s.jobs.claim(s.address, s.lease)).toEqual(active)
          expect(parse.mock.calls.filter(([text]) => text === evidence)).toHaveLength(0)
          change.run(evidence.replace('上一条🌠', '\\ud800'))
          expect(() => audit.verifyBranchIntegrity(s.address)).toThrow('unpaired')
          change.run(bad)
          expect(() => audit.verifyBranchIntegrity(s.address)).toThrow('inconsistent')
          change.run(evidence)
          raw.exec("UPDATE player_input_jobs SET idempotency_key='changed' WHERE input_seq=1")
          expect(() => audit.verifyBranchIntegrity(s.address)).toThrow('inconsistent')
          raw.exec("UPDATE player_input_jobs SET idempotency_key='old' WHERE input_seq=1")
          const job = s.jobs.advance(active, s.lease, 'validated', {})
          const request = {
            address: s.address,
            principalId: 'p',
            idempotencyKey: job.idempotencyKey,
            correlationId: 'test',
            playerInputId: job.inputId,
            input: { playerInputId: job.inputId },
          }
          change.run(bad)
          expect(() => s.jobs.read(s.address, 'old')).toThrow('inconsistent')
          change.run(evidence)
          const later = s.jobs.receive(s.address, 'p', 'later', 'later', 2)
          expect(later.inputSeq).toBe(3)
          raw.exec("UPDATE player_input_jobs SET state_hash='bad' WHERE input_seq=3")
          expect(() => inbox.enqueue(request, 2)).toThrow('inconsistent')
          expect(() => s.jobs.claim(s.address, s.lease)).toThrow('inconsistent')
          expect(raw.prepare('SELECT count(*) AS n FROM round_inbox').get()!.n).toBe(0)
        } finally {
          parse.mockRestore()
        }
      })
    } finally {
      audit.close()
      inbox.close()
      raw.close()
      s.close()
    }
  },
)

it('indexes precisely the active FIFO while preserving explicit terminal reads and audit', () => {
  const s = setup()
  const db = new DatabaseSync(s.path)
  db.exec('DROP INDEX player_input_jobs_active')
  const store = new WorldStore(s.path)
  try {
    const statuses = Object.entries(PLAYER_INPUT_TRANSITIONS)
      .filter(([, transitions]) => transitions.length)
      .map(([status]) => status)
    expect(ACTIVE_INPUT_PREDICATE.match(/[a-z_]+/gu)?.slice(1)).toEqual(statuses)
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + ACTIVE_INPUT_QUERY).all(worldAddressKey(s.address))
    expect(plan.map(row => row.detail).join(' ')).toContain('player_input_jobs_active')
    const job = s.jobs.receive(s.address, 'p', 'cancel', '等一下🌠', 1)
    s.jobs.claim(s.address, s.lease)
    const terminal = s.jobs.advance(job, s.lease, 'cancelled', { reason: 'cancel' })
    const text = db.prepare('SELECT job_json FROM player_input_jobs').get()!.job_json as string
    const parse = vi.spyOn(JSON, 'parse')
    try {
      expect(s.jobs.claim(s.address, s.lease)).toBeUndefined()
      expect(parse.mock.calls.some(([value]) => value === text)).toBe(false)
      expect(s.jobs.read(s.address, 'cancel')).toEqual(terminal)
      expect(store.verifyBranchIntegrity(s.address).headSeq).toBeGreaterThan(0)
      expect(parse.mock.calls.filter(([value]) => value === text)).toHaveLength(2)
    } finally {
      parse.mockRestore()
    }
    db.prepare('UPDATE player_input_jobs SET job_json = ?').run(text.replace('等一下🌠', '换一下🌠'))
    expect(s.jobs.claim(s.address, s.lease)).toBeUndefined()
    expect(() => store.verifyBranchIntegrity(s.address)).toThrow('inconsistent')
  } finally {
    store.close()
    db.close()
    s.close()
  }
})

it('rejects invented input handles without a durable job', () => {
  const s = setup()
  const inbox = new RoundInbox(s.path)
  try {
    expect(() =>
      inbox.enqueue(
        {
          address: s.address,
          principalId: 'p',
          idempotencyKey: 'fake',
          correlationId: 'test',
          playerInputId: 'fake',
          input: {},
        },
        1,
      ),
    ).toThrow('invalid durable player input binding')
  } finally {
    inbox.close()
    s.close()
  }
})

it('durably binds input identity and FIFO across reopen, ambiguity and explicit fallback', () => {
  const s = setup()
  try {
    expect(s.jobs.claim(s.address, s.lease)).toBeUndefined()
    const first = s.jobs.receive(s.address, 'principal:p', 'one', { text: 'hold' }, 2)
    expect(first).toMatchObject({
      acceptedManifestHash: frozenIntentWorld().manifestHash,
      acceptedHeadSeq: expect.any(Number),
      acceptedHeadHash: expect.stringMatching(/^sha256:/u),
    })
    expect(s.jobs.unfinishedAddresses()).toEqual([s.address])
    expect(s.jobs.receive(s.address, 'principal:p', 'one', { text: 'hold' }, 2)).toEqual(first)
    expect(() => s.jobs.receive(s.address, 'principal:p', 'one', { text: 'different' }, 2)).toThrow('different content')
    const playerTurnId = hashWorldJson('player-turn/v1', ['new', 2])
    const second = s.jobs.receive(s.address, 'principal:p', 'two', { text: '/move next' }, 2, playerTurnId)
    expect(second.playerTurnId).toBe(playerTurnId)
    expect(() =>
      s.jobs.receive(
        s.address,
        'principal:p',
        'two',
        { text: '/move next' },
        2,
        hashWorldJson('player-turn/v1', ['other', 2]),
      ),
    ).toThrow('different content')
    expect(() => s.jobs.receive(s.address, 'principal:p', 'three', {}, 2)).toThrow('queue is full')
    expect(() => s.jobs.advance(second, s.lease, 'cancelled', {})).toThrow('not claimed')
    expect(s.jobs.claim(s.address, s.lease)).toEqual(first)
    let current = s.jobs.advance(first, s.lease, 'prepared', { profile: 'v1' })
    expect(s.jobs.advance(first, s.lease, 'prepared', { profile: 'v1' })).toEqual(current)
    expect(() => s.jobs.advance(first, s.lease, 'prepared', { profile: 'v2' })).toThrow('stale')
    current = s.jobs.advance(current, s.lease, 'dispatch_started', { modelCallId: 'call:1' })
    const reopened = new PlayerInputJobs(s.path)
    expect(reopened.read(s.address, 'one')).toEqual(current)
    expect(reopened.read(s.address, 'two')).toEqual(second)
    reopened.close()
    current = s.jobs.advance(current, s.lease, 'timed_out_ambiguous', { reason: 'restart' })
    expect(() => s.jobs.advance(current, s.lease, 'validated', {})).toThrow('invalid')
    expect(s.jobs.claim(s.address, s.lease)).toEqual(second)
    let next = s.jobs.advance(second, s.lease, 'validated', { explicit: true })
    next = s.jobs.advance(next, s.lease, 'round_enqueued', { roundId: 'r', inboxSeq: 1 })
    next = s.jobs.advance(next, s.lease, 'completed', { tick: 1 })
    expect(next.records.validated).toEqual({ explicit: true })
    expect(s.jobs.claim(s.address, s.lease)).toBeUndefined()
    expect(s.jobs.unfinishedAddresses()).toEqual([])
  } finally {
    s.close()
  }
})

it.each(['clarification_required', 'invalid_response', 'timed_out', 'cancelled', 'validated'] as const)(
  'persists %s terminal or validated outcomes',
  state => {
    const s = setup()
    try {
      let job = s.jobs.receive(s.address, 'p', 'key', 'text', 1)
      s.jobs.claim(s.address, s.lease)
      if (state !== 'clarification_required' && state !== 'cancelled') {
        job = s.jobs.advance(job, s.lease, 'prepared', {})
        job = s.jobs.advance(job, s.lease, 'dispatch_started', {})
        if (state === 'validated') job = s.jobs.advance(job, s.lease, 'response_received', {})
      }
      expect(s.jobs.advance(job, s.lease, state, {}).status).toBe(state)
      expect(PLAYER_INPUT_TRANSITIONS[state]).toBeDefined()
    } finally {
      s.close()
    }
  },
)

it('rejects invalid admission and stale/expired/missing writer leases', () => {
  const s = setup()
  try {
    expect(() => s.jobs.receive(s.address, 'p', 'bad-group', 'text', 2, 'sha256:broken')).toThrow(/playerTurnId/u)
    expect(s.jobs.read(s.address, 'bad-group')).toBeUndefined()
    for (const limit of [0, 1.5]) expect(() => s.jobs.receive(s.address, 'p', 'k', '', limit)).toThrow('queueLimit')
    const first = s.jobs.receive(s.address, 'p', 'one', 'text', 2)
    for (const lease of [
      { ...s.lease, ownerId: 'other' },
      { ...s.lease, fencingToken: 99 },
    ])
      expect(() => s.jobs.claim(s.address, lease)).toThrow('lease lost')
    const expired = new PlayerInputJobs(s.path, () => 99999)
    expect(() => expired.claim(s.address, s.lease)).toThrow('lease lost')
    expired.close()
    s.jobs.claim(s.address, s.lease)
    expect(() => s.jobs.advance({ ...first, idempotencyKey: 'missing' }, s.lease, 'cancelled', {})).toThrow('missing')
    const raw = new DatabaseSync(s.path)
    for (const update of [
      "admission_state='draining'",
      "admission_state='open', runtime_phase='maintenance'",
      "runtime_phase='active', lifecycle_state='archived'",
    ]) {
      raw.exec(`UPDATE branch_controls SET ${update}`)
      expect(() => s.jobs.receive(s.address, 'p', 'new', 'text', 2)).toThrow('not open')
    }
    raw.exec('DELETE FROM writer_leases')
    expect(() => s.jobs.claim(s.address, s.lease)).toThrow('lease lost')
    raw.exec(
      "UPDATE branch_controls SET admission_state='open',runtime_phase='active',lifecycle_state='active'; DELETE FROM branch_activations",
    )
    expect(() => s.jobs.receive(s.address, 'p', 'no-manifest', 'text', 2)).toThrow('no active Manifest or Head')
    raw.exec('DELETE FROM branch_controls')
    expect(() => s.jobs.receive(s.address, 'p', 'new', 'text', 2)).toThrow('not open')
    raw.close()
  } finally {
    s.close()
  }
})

it('detects damaged imported or locally stored input authority', () => {
  const s = setup()
  try {
    const job = s.jobs.receive(s.address, 'p', 'key', 'source', 1)
    const row = {
      address_key: worldAddressKey(s.address),
      input_seq: 1,
      idempotency_key: 'key',
      input_hash: job.inputHash,
      status: job.status,
      job_json: JSON.stringify(job),
      state_hash: hashWorldJson('player-input-state/v1', job),
    }
    expect(readPlayerInputRow(row)).toEqual(job)
    for (const patch of [
      { version: 'bad' },
      { address: { ...s.address, branchId: 'other' } },
      { inputSeq: 2 },
      { idempotencyKey: 'bad' },
      { status: 'completed' },
      { input: 'changed' },
      { inputHash: 'bad' },
      { inputId: 'bad' },
      { acceptedManifestHash: 'bad' },
      { acceptedHeadSeq: -1 },
      { acceptedHeadSeq: 0 },
      { acceptedHeadSeq: 1.5 },
      { acceptedHeadHash: 'bad' },
    ]) {
      const changed = { ...job, ...patch }
      expect(() =>
        readPlayerInputRow({
          ...row,
          job_json: JSON.stringify(changed),
          state_hash: hashWorldJson('player-input-state/v1', changed),
        }),
      ).toThrow()
    }
    expect(() => readPlayerInputRow({ ...row, state_hash: 'sha256:bad' })).toThrow('inconsistent')
    expect(() =>
      readPlayerInputRow({
        ...row,
        status: 'unknown' as PlayerInputStatus,
        job_json: JSON.stringify({ ...job, status: 'unknown' }),
      }),
    ).toThrow('inconsistent')
  } finally {
    s.close()
  }
})

it('upgrades the input fault terminal constraint while preserving existing input evidence and world facts', () => {
  const s = setup()
  let reopened: PlayerInputJobs | undefined
  try {
    const original = s.jobs.receive(s.address, 'p', 'original', { text: 'preserve' }, 2)
    const db = new DatabaseSync(s.path)
    const before = db.prepare('SELECT * FROM player_input_jobs').all()
    const head = db.prepare('SELECT * FROM heads').all()
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec('ALTER TABLE player_input_jobs RENAME TO player_input_jobs_newer')
      db.exec(PLAYER_INPUT_SCHEMA)
      db.exec(
        'INSERT INTO player_input_jobs SELECT * FROM player_input_jobs_newer; DROP TABLE player_input_jobs_newer; PRAGMA user_version=20; COMMIT',
      )
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    db.close()
    reopened = new PlayerInputJobs(s.path, () => 100)
    expect(reopened.read(s.address, 'original')).toEqual(original)
    const upgraded = new DatabaseSync(s.path)
    expect(upgraded.prepare('SELECT * FROM player_input_jobs').all()).toEqual(before)
    expect(upgraded.prepare('SELECT * FROM heads').all()).toEqual(head)
    upgraded.close()
    const claimed = reopened.claim(s.address, s.lease)!
    expect(reopened.advance(claimed, s.lease, 'failed', { pluginId: 'test', operation: 'affordances' }).status).toBe(
      'failed',
    )
  } finally {
    reopened?.close()
    s.close()
  }
})
