import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { brandId, createErrorEnvelope, WorldError, worldAddressKey, type WorldAddress } from '@perspectra/sdk/contracts'
import { ThrowingFaultInjector } from '@perspectra/testkit'
import { BranchAdministration } from './branch-administration.ts'
import { BranchQuarantineService } from './quarantine.ts'
import { RoundInbox } from './round-inbox.ts'
import { WriterLeaseService } from './writer-lease.ts'
import { WorldStore } from './world-store.ts'

const directories: string[] = []

function fixture(): { path: string; address: WorldAddress } {
  const directory = mkdtempSync(join(tmpdir(), 'hcw-quarantine-'))
  directories.push(directory)
  return {
    path: join(directory, 'world.sqlite'),
    address: {
      tenantId: brandId('tenant:quarantine', 'TenantId'),
      worldId: brandId('world:quarantine', 'WorldId'),
      branchId: brandId('branch:main', 'BranchId'),
    },
  }
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function integrityError(address: WorldAddress, message = 'bundle integrity failed') {
  return createErrorEnvelope({
    errorCode: 'BUNDLE_HASH_MISMATCH',
    category: 'integrity',
    message,
    retryable: false,
    correlationId: 'quarantine:detected',
    address,
  })
}

describe('BranchQuarantineService', () => {
  it('atomically closes admission, fences the writer, aborts uncommitted Rounds, and records diagnostics', async () => {
    const { path, address } = fixture()
    const store = new WorldStore(path)
    store.createBranch(address)
    const inbox = new RoundInbox(path, () => 1_000)
    for (const idempotencyKey of ['round:claimed', 'round:pending']) {
      inbox.enqueue(
        {
          address,
          idempotencyKey,
          principalId: 'principal:player',
          input: { actionType: 'speak', parameters: { text: idempotencyKey } },
          correlationId: idempotencyKey,
        },
        4,
      )
    }
    const leases = new WriterLeaseService(path, () => 1_000)
    const lease = leases.acquire(address, 'writer:quarantine', 1_000)
    expect(inbox.claimNext(address, lease.ownerId, lease.fencingToken)).toMatchObject({ inboxSeq: 1 })

    const quarantine = new BranchQuarantineService(path, () => 1_100)
    const error = integrityError(address)
    expect(quarantine.quarantine({ address, error, source: 'world-store.committed-round' })).toEqual({
      status: 'quarantined',
      failureId: error.errorId,
      abortedRoundCount: 2,
      runtimeEpoch: 0,
    })
    expect(store.head(address)).toMatchObject({ headSeq: 0, tick: 0 })
    const administration = new BranchAdministration(path)
    expect(administration.status(address)).toMatchObject({
      admissionState: 'draining',
      runtimePhase: 'quarantined',
      runtimeEpoch: 0,
    })
    expect(() => store.assertAdmissionOpen(address, 'after-quarantine')).toThrow('quarantined')
    expect(() => leases.renew(address, lease.ownerId, lease.fencingToken, 1_000)).toThrow('fenced')
    expect(() => leases.acquire(address, 'writer:new', 1_000)).toThrow('quarantined')
    expect(() =>
      inbox.enqueue(
        {
          address,
          idempotencyKey: 'round:new',
          principalId: 'principal:player',
          input: { actionType: 'speak', parameters: {} },
          correlationId: 'round:new',
        },
        4,
      ),
    ).toThrow('quarantined')
    expect(() => administration.setAdmission(address, 'open', 'unsafe reopen', 'quarantine:reopen')).toThrow(
      'quarantined',
    )
    expect(() =>
      store.forkBranch(
        address,
        {
          ...address,
          branchId: brandId('branch:blocked-child', 'BranchId'),
        },
        0,
      ),
    ).toThrow('quarantined')
    await expect(
      store.commitRound({
        address,
        transactionId: brandId('transaction:quarantine:blocked', 'TransactionId'),
        roundId: brandId('round:quarantine:blocked', 'InteractionRoundId'),
        expectedHeadSeq: 0,
        expectedTick: 0,
        nextTick: 1,
        events: [{ eventType: 'quarantine.blocked', eventVersion: 1, data: {} }],
        outbox: [],
        correlationId: 'quarantine:blocked',
      }),
    ).rejects.toMatchObject({ envelope: { errorCode: 'BRANCH_QUARANTINED' } })
    expect(store.readEvents(address)).toEqual([])
    expect(quarantine.explain(address)).toMatchObject({
      runtimePhase: 'quarantined',
      failures: [
        {
          failureId: error.errorId,
          status: 'open',
          source: 'world-store.committed-round',
          error: { errorCode: 'BUNDLE_HASH_MISMATCH' },
        },
      ],
    })
    const raw = new DatabaseSync(path, { readOnly: true })
    expect(
      (raw.prepare(`SELECT COUNT(*) AS count FROM round_inbox WHERE status = 'failed'`).get() as { count: number })
        .count,
    ).toBe(2)
    expect((raw.prepare(`SELECT COUNT(*) AS count FROM writer_leases`).get() as { count: number }).count).toBe(0)
    raw.close()
    expect(inbox.readStatus(address, { idempotencyKey: 'round:claimed' })).toMatchObject({
      status: 'failed',
      result: { failureId: error.errorId, errorCode: 'BUNDLE_HASH_MISMATCH' },
    })
    expect(inbox.readStatus(address, { idempotencyKey: 'round:pending' })).toMatchObject({
      status: 'failed',
      result: { failureId: error.errorId, errorCode: 'BUNDLE_HASH_MISMATCH' },
    })
    expect(administration.readAudit(address)).toEqual(
      expect.arrayContaining([expect.objectContaining({ operation: 'branch.quarantined' })]),
    )

    expect(quarantine.quarantine({ address, error, source: 'world-store.committed-round' })).toMatchObject({
      status: 'already_quarantined',
      abortedRoundCount: 0,
    })
    expect(() =>
      quarantine.quarantine({
        address,
        error: { ...error, message: 'different bytes' },
        source: 'world-store.committed-round',
      }),
    ).toThrow('another ErrorEnvelope')
    expect(() =>
      quarantine.quarantine({
        address: { ...address, branchId: brandId('branch:other', 'BranchId') },
        error,
        source: 'mismatch',
      }),
    ).toThrow('does not match')

    administration.close()
    quarantine.close()
    leases.close()
    inbox.close()
    store.close()
  })

  it('scopes reused diagnostic ids by branch and recovery lifetime without accepting a changed open diagnostic', () => {
    const { path, address } = fixture()
    const sibling = { ...address, branchId: brandId('branch:sibling', 'BranchId') }
    const store = new WorldStore(path)
    const inbox = new RoundInbox(path, () => 1000)
    const admin = new BranchAdministration(path)
    let now = 1000
    const quarantine = new BranchQuarantineService(path, () => ++now)
    const isolate = (branch: WorldAddress, message: string) =>
      quarantine.quarantine({
        address: branch,
        error: integrityError(branch, message),
        source: 'same-operation',
      })
    try {
      store.createBranch(address)
      store.createBranch(sibling)
      const first = isolate(address, 'initial')
      inbox.enqueue(
        {
          address: sibling,
          idempotencyKey: 'peer',
          principalId: 'principal:player',
          input: { actionType: 'speak', parameters: { text: 'peer' } },
          correlationId: 'peer',
        },
        4,
      )
      const peer = isolate(sibling, 'different world')
      expect(peer.failureId).not.toBe(first.failureId)
      expect(inbox.readStatus(sibling, { idempotencyKey: 'peer' })).toMatchObject({
        status: 'failed',
        result: { failureId: peer.failureId },
      })
      expect(admin.readAudit(sibling)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            operation: 'branch.quarantined',
            details: expect.objectContaining({ failureId: peer.failureId }),
          }),
        ]),
      )
      expect(isolate(sibling, 'different world')).toMatchObject({
        status: 'already_quarantined',
        failureId: peer.failureId,
      })
      expect(() => isolate(sibling, 'changed while open')).toThrow('another ErrorEnvelope')
      expect(quarantine.explain(sibling)).toMatchObject({
        runtimePhase: 'quarantined',
        failures: [{ failureId: peer.failureId, status: 'open' }],
      })
      quarantine.recover(address, 'verified', () => ({ verified: true }))
      const later = isolate(address, 'new occurrence')
      expect(later.failureId).not.toBe(first.failureId)
      expect(isolate(address, 'new occurrence')).toMatchObject({
        status: 'already_quarantined',
        failureId: later.failureId,
      })
      expect(quarantine.explain(address).failures).toMatchObject([
        { failureId: first.failureId, status: 'recovered', recoveryCorrelationId: 'verified' },
        { failureId: later.failureId, status: 'open' },
      ])
      expect(quarantine.explain(sibling).failures).toMatchObject([{ failureId: peer.failureId, status: 'open' }])
      quarantine.recover(sibling, 'peer-only', () => ({ verified: true }))
      expect(quarantine.explain(address).runtimePhase).toBe('quarantined')
    } finally {
      admin.close()
      inbox.close()
      quarantine.close()
      store.close()
    }
  })

  it('only reopens through maintenance after validation and remains quarantined after failure', () => {
    const { path, address } = fixture()
    const store = new WorldStore(path)
    store.createBranch(address)
    const quarantine = new BranchQuarantineService(
      path,
      (() => {
        let now = 2_000
        return () => (now += 10)
      })(),
    )
    quarantine.quarantine({ address, error: integrityError(address), source: 'projection.rebuild' })
    expect(() =>
      quarantine.recover(address, 'recover:failed', () => {
        throw new Error('projection still corrupt')
      }),
    ).toThrow('controlled quarantine recovery validation failed')
    expect(quarantine.explain(address)).toMatchObject({
      runtimePhase: 'quarantined',
      failures: [
        { status: 'open', error: { errorCode: 'BUNDLE_HASH_MISMATCH' } },
        { status: 'open', error: { errorCode: 'RECOVERY_VALIDATION_FAILED' } },
      ],
    })
    const recovered = quarantine.recover(address, 'recover:verified', () => ({
      eventChain: 'verified',
      projection: 'verified',
      session: 'verified',
    }))
    expect(recovered).toMatchObject({
      status: 'recovered',
      runtimeEpoch: 1,
      validationHash: expect.stringMatching(/^sha256:/),
    })
    expect(quarantine.explain(address)).toMatchObject({
      runtimePhase: 'active',
      runtimeEpoch: 1,
      failures: [{ status: 'recovered' }, { status: 'recovered' }],
    })
    expect(() => quarantine.recover(address, 'recover:illegal', () => ({}))).toThrow('requires a quarantined branch')
    const administration = new BranchAdministration(path)
    expect(administration.status(address)).toMatchObject({ admissionState: 'open', runtimePhase: 'active' })
    expect(
      quarantine.quarantine({ address, error: integrityError(address), source: 'projection.rebuild' }),
    ).toMatchObject({
      status: 'quarantined',
    })
    try {
      const again = quarantine.explain(address)
      expect(again).toMatchObject({
        runtimePhase: 'quarantined',
        failures: [
          { status: 'recovered', recoveryCorrelationId: 'recover:verified' },
          { status: 'recovered', recoveryCorrelationId: 'recover:verified' },
          { status: 'open', error: { errorCode: 'BUNDLE_HASH_MISMATCH' } },
        ],
      })
      expect(again.failures[0]!.failureId).not.toBe(again.failures[2]!.failureId)
    } finally {
      administration.close()
      quarantine.close()
      store.close()
    }
  })

  it('restores the pre-quarantine admission intent and supports legacy maintenance without an audit hint', () => {
    const { path, address } = fixture()
    const store = new WorldStore(path)
    store.createBranch(address)
    const administration = new BranchAdministration(path)
    administration.setAdmission(address, 'draining', 'planned drain', 'drain:planned')
    const quarantine = new BranchQuarantineService(path)
    quarantine.quarantine({ address, error: integrityError(address), source: 'draining:failure' })
    quarantine.recover(address, 'draining:recover', () => ({ verified: true }))
    expect(administration.status(address)).toMatchObject({ admissionState: 'draining', runtimePhase: 'active' })

    const legacy = { ...address, branchId: brandId('branch:legacy-maintenance', 'BranchId') }
    store.createBranch(legacy)
    const raw = new DatabaseSync(path)
    raw
      .prepare(`UPDATE branch_controls SET runtime_phase = 'maintenance' WHERE address_key = ?`)
      .run(worldAddressKey(legacy))
    raw.close()
    quarantine.quarantine({
      address: legacy,
      error: createErrorEnvelope({
        errorCode: 'BUNDLE_HASH_MISMATCH',
        category: 'integrity',
        message: 'legacy maintenance failure',
        retryable: false,
        correlationId: 'legacy:maintenance',
        address: legacy,
      }),
      source: 'legacy:maintenance',
    })
    quarantine.recover(legacy, 'legacy:recover', () => ({ verified: true }))
    expect(administration.status(legacy)).toMatchObject({ admissionState: 'open', runtimePhase: 'active' })

    quarantine.close()
    administration.close()
    store.close()
  })

  it('fails closed for unknown and archived branches and can resume an interrupted maintenance validation', async () => {
    const { path, address } = fixture()
    const archived = { ...address, branchId: brandId('branch:archived', 'BranchId') }
    const store = new WorldStore(path)
    store.createBranch(address)
    store.createBranch(archived)
    const admin = new BranchAdministration(path)
    admin.setAdmission(archived, 'draining', 'archive', 'archive:drain')
    admin.archive(archived, 'archive', 'archive:complete')
    const quarantine = new BranchQuarantineService(path)
    expect(() =>
      quarantine.quarantine({ address: archived, error: integrityError(archived), source: 'archived' }),
    ).toThrow('archived branch')
    expect(() => quarantine.explain({ ...address, branchId: brandId('branch:missing', 'BranchId') })).toThrow(
      'unknown world branch',
    )

    quarantine.quarantine({ address, error: integrityError(address), source: 'resume' })
    const raw = new DatabaseSync(path)
    raw
      .prepare(`UPDATE branch_controls SET runtime_phase = 'maintenance' WHERE address_key = ?`)
      .run(worldAddressKey(address))
    raw.close()
    const maintenanceInbox = new RoundInbox(path)
    expect(() =>
      maintenanceInbox.enqueue(
        {
          address,
          idempotencyKey: 'maintenance:blocked',
          principalId: 'principal:player',
          input: { actionType: 'wait' },
          correlationId: 'maintenance:blocked',
        },
        4,
      ),
    ).toThrow('maintenance')
    maintenanceInbox.close()
    await expect(
      store.commitRound({
        address,
        transactionId: brandId('transaction:maintenance:blocked', 'TransactionId'),
        roundId: brandId('round:maintenance:blocked', 'InteractionRoundId'),
        expectedHeadSeq: 0,
        expectedTick: 0,
        nextTick: 1,
        events: [{ eventType: 'maintenance.blocked', eventVersion: 1, data: {} }],
        outbox: [],
        correlationId: 'maintenance:blocked',
      }),
    ).rejects.toThrow('maintenance')
    expect(quarantine.recover(address, 'recover:resume', () => ({ resumed: true }))).toMatchObject({ runtimeEpoch: 1 })

    quarantine.close()
    admin.close()
    store.close()
  })

  it('records WorldError recovery causes and rolls back when maintenance ownership changes', () => {
    const { path, address } = fixture()
    const store = new WorldStore(path)
    store.createBranch(address)
    const quarantine = new BranchQuarantineService(path)
    quarantine.quarantine({ address, error: integrityError(address), source: 'recovery:world-error' })
    expect(() =>
      quarantine.recover(address, 'recover:world-error', () => {
        throw new WorldError(integrityError(address, 'nested integrity failure'))
      }),
    ).toThrow('controlled quarantine recovery validation failed')
    expect(quarantine.explain(address).failures.at(-1)).toMatchObject({
      error: { details: { causedByErrorCode: 'BUNDLE_HASH_MISMATCH', causedByErrorId: expect.any(String) } },
    })

    const raw = new DatabaseSync(path)
    expect(() =>
      quarantine.recover(address, 'recover:lost-maintenance', () => {
        raw
          .prepare(`UPDATE branch_controls SET runtime_phase = 'quarantined' WHERE address_key = ?`)
          .run(worldAddressKey(address))
        return { eventChain: 'verified' }
      }),
    ).toThrow('branch left maintenance')
    raw.close()
    quarantine.close()
    store.close()
  })

  it.each([
    ['quarantine.before-commit', 'active', 0],
    ['quarantine.after-commit', 'quarantined', 1],
  ] as const)('preserves atomic quarantine state at %s', (point, phase, failureCount) => {
    const { path, address } = fixture()
    const store = new WorldStore(path)
    store.createBranch(address)
    const faulting = new BranchQuarantineService(path, () => 3_000, new ThrowingFaultInjector(point))
    expect(() => faulting.quarantine({ address, error: integrityError(address), source: 'fault:test' })).toThrow(
      `simulated fault at ${point}`,
    )
    expect(faulting.explain(address)).toMatchObject({ runtimePhase: phase })
    expect(faulting.explain(address).failures).toHaveLength(failureCount)
    faulting.close()
    store.close()
  })

  it.each(['quarantine-recovery.after-maintenance-commit', 'quarantine-recovery.before-commit'] as const)(
    'requires verified recovery after %s, while retaining normal maintenance for a healthy branch',
    point => {
      const { path, address } = fixture()
      const store = new WorldStore(path)
      const admin = new BranchAdministration(path)
      const quarantine = new BranchQuarantineService(path)
      const faulting = new BranchQuarantineService(path, Date.now, new ThrowingFaultInjector(point))
      const inbox = new RoundInbox(path)
      const enqueue = () =>
        inbox.enqueue(
          {
            address,
            idempotencyKey: 'after',
            principalId: 'principal:player',
            input: { actionType: 'wait' },
            correlationId: 'admit',
          },
          4,
        )
      try {
        store.createBranch(address)
        quarantine.quarantine({ address, error: integrityError(address), source: 'recovery:setup' })
        expect(() => faulting.recover(address, 'interrupted', () => ({ verified: true }))).toThrow('simulated fault')
        const held = admin.status(address)
        expect(held).toMatchObject({ runtimePhase: 'maintenance', admissionState: 'draining', runtimeEpoch: 0 })
        expect(() => admin.exitMaintenance(address, 'ordinary exit', 'skip')).toThrow(/quarantine/)
        expect(admin.status(address)).toEqual(held)
        expect(quarantine.explain(address).failures).toMatchObject([{ status: 'open' }])
        expect(enqueue).toThrow('maintenance')
        expect(quarantine.recover(address, 'verified', () => ({ verified: true }))).toMatchObject({ runtimeEpoch: 1 })
        expect(quarantine.explain(address).failures).toMatchObject([{ status: 'recovered' }])
        admin.setAdmission(address, 'draining', 'backup', 'drain')
        admin.enterMaintenance(address, 'backup', 'begin')
        expect(admin.exitMaintenance(address, 'backup complete', 'end')).toMatchObject({ runtimeEpoch: 2 })
        expect(enqueue()).toMatchObject({ status: 'enqueued' })
      } finally {
        inbox.close()
        faulting.close()
        quarantine.close()
        admin.close()
        store.close()
      }
    },
  )

  it('does not accept ordinary maintenance as a pending quarantine recovery', () => {
    const { path, address } = fixture()
    const store = new WorldStore(path)
    const admin = new BranchAdministration(path)
    const quarantine = new BranchQuarantineService(path)
    try {
      store.createBranch(address)
      admin.setAdmission(address, 'draining', 'upgrade', 'drain')
      const held = admin.enterMaintenance(address, 'upgrade', 'begin')
      expect(() => quarantine.recover(address, 'wrong recovery', () => ({ verified: true }))).toThrow(
        'requires a quarantined branch',
      )
      expect(admin.status(address)).toEqual(held)
      expect(admin.exitMaintenance(address, 'upgrade complete', 'end')).toMatchObject({ runtimeEpoch: 1 })
    } finally {
      quarantine.close()
      admin.close()
      store.close()
    }
  })

  it.each([
    ['quarantine-recovery.after-maintenance-commit', 'maintenance', 'open'],
    ['quarantine-recovery.before-commit', 'maintenance', 'open'],
    ['quarantine-recovery.after-commit', 'active', 'recovered'],
  ] as const)('preserves resumable recovery state at %s', (point, phase, failureStatus) => {
    const { path, address } = fixture()
    const store = new WorldStore(path)
    store.createBranch(address)
    const setup = new BranchQuarantineService(path)
    setup.quarantine({ address, error: integrityError(address), source: 'fault:recovery-setup' })
    setup.close()
    const faulting = new BranchQuarantineService(path, () => 9_000_000_000_000_000, new ThrowingFaultInjector(point))
    expect(() => faulting.recover(address, `fault:${point}`, () => ({ verified: true }))).toThrow(
      `simulated fault at ${point}`,
    )
    expect(faulting.explain(address)).toMatchObject({
      runtimePhase: phase,
      failures: [{ status: failureStatus }],
    })
    faulting.close()
    store.close()
  })
})
