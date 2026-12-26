import { DatabaseSync } from 'node:sqlite'
import { brandId, createErrorEnvelope } from '@perspectra/sdk/contracts'
import { BranchQuarantineService, SessionDeliveryAdapter, WorldOutbox, WorldStore } from '@perspectra/core/store'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { WorldApplication } from '@perspectra/core'
import { basicInteractionPackage } from '../fixtures/frozen-interaction-world.ts'
import { frozenIntentWorld } from '../fixtures/player-intent-world.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'paired-db-'))
  const world = frozenIntentWorld()
  const options = {
    worldPath: join(root, 'world.sqlite'),
    sessionPath: join(root, 'session.sqlite'),
    memoryPath: join(root, 'memory.sqlite'),
    contextPath: join(root, 'context.sqlite'),
    interactionPackages: [basicInteractionPackage],
  }
  const address = world.manifest.address
  const binding = world.manifest.playerBindings[0]!
  const apps: WorldApplication[] = []
  const open = (paths: Partial<typeof options> = {}) => {
    const app = new WorldApplication({ ...options, ...paths })
    apps.push(app)
    return app
  }
  onTestFinished(async () => {
    for (const app of apps.reverse()) await app.close()
    rmSync(root, { recursive: true, force: true })
  })
  const initial = open()
  initial.activate(world)
  const request = (text: string) => ({
    principalId: binding.principalId,
    correlationId: 'say',
    idempotencyKey: text,
    text,
  })
  const say = async (app: WorldApplication, text: string, at = address) => {
    expect((await app.submitText(at, request(text))).status).toBe('submitted')
    expect(await app.deliver(at, 'deliver')).toBe(1)
    await app.yieldWriter(at)
  }
  return { address, open, options, initial, request, say, binding }
}

it.each(['empty', 'ahead', 'different'] as const)(
  'rejects an internally valid but %s Session before new work is admitted',
  async mode => {
    const a = fixture(),
      b = fixture()
    await a.say(a.initial, 'shared')
    if (mode !== 'empty') await b.say(b.initial, mode === 'different' ? 'another' : 'shared')
    if (mode === 'ahead') await b.say(b.initial, 'future')
    if (mode === 'empty') await b.initial.head(b.address)
    const before = await a.initial.head(a.address)
    await a.initial.close()
    await b.initial.close()
    const session = new SessionDeliveryAdapter(b.options.sessionPath)
    try {
      expect(session.verifyIntegrity(a.address, 'verify').deliveryCount).toBe(
        mode === 'empty' ? 0 : mode === 'ahead' ? 2 : 1,
      )
    } finally {
      session.close()
    }
    const paired = a.open({ sessionPath: b.options.sessionPath })
    try {
      await expect(paired.head(a.address)).rejects.toMatchObject({
        envelope: { errorCode: 'SESSION_DELIVERY_DIVERGED' },
      })
    } finally {
      await paired.close()
    }
    const store = new WorldStore({ readOnly: a.options.worldPath })
    try {
      expect(store.head(a.address)).toEqual(before)
    } finally {
      store.close()
    }
  },
)

it('verifies all legitimate producers of a shared Session on mount and on quarantine recovery', async () => {
  const f = fixture()
  const child = { ...f.address, branchId: brandId('branch:child', 'BranchId') }
  await f.say(f.initial, 'parent')
  await f.initial.admin.forkAtHead(f.address, child, 'test', 'fork')
  await f.say(f.initial, 'child', child)
  await f.initial.close()
  const quarantine = new BranchQuarantineService(f.options.worldPath)
  try {
    quarantine.quarantine({
      address: child,
      error: createErrorEnvelope({
        address: child,
        category: 'integrity',
        errorCode: 'BUNDLE_HASH_MISMATCH',
        message: 'fixture',
        correlationId: 'recover',
        retryable: false,
      }),
      source: 'test',
    })
  } finally {
    quarantine.close()
  }
  const app = f.open()
  expect(await app.admin.quarantineRecover(child, 'verify')).toMatchObject({ status: 'recovered' })
  await f.say(app, 'parent again')
  await f.say(app, 'child again', child)
  const session = new SessionDeliveryAdapter(f.options.sessionPath)
  try {
    expect(session.deliveryBindings().map(row => row.sessionDeliverySeq)).toEqual([1, 2, 3, 4])
  } finally {
    session.close()
  }
})

it('accepts a pending receipt when the Session commit won the crash race', async () => {
  const f = fixture()
  await f.initial.submitText(f.address, f.request('pending'))
  await f.initial.close()
  const outbox = new WorldOutbox(f.options.worldPath, undefined, { now: () => 1000 })
  const session = new SessionDeliveryAdapter(f.options.sessionPath)
  try {
    const item = outbox.claimNext(f.address)!
    expect(
      await session.appendIfAbsent({ ...item, observationEvent: item.payload, correlationId: 'delivery' }),
    ).toMatchObject({ status: 'applied' })
  } finally {
    outbox.close()
    session.close()
  }
  const app = f.open()
  await app.head(f.address)
  expect(await app.deliver(f.address, 'retry')).toBe(1)
  expect(await app.deliver(f.address, 'idle')).toBe(0)
  const db = new DatabaseSync(f.options.sessionPath, { readOnly: true })
  try {
    expect(db.prepare('SELECT COUNT(*) AS n FROM session_events').get()?.n).toBe(1)
  } finally {
    db.close()
  }
})

it.each(['reset', 'missing', 'ahead'] as const)(
  'rejects a delivery counter (%s) before it can allocate an invalid Session sequence',
  async mode => {
    const f = fixture()
    await f.say(f.initial, 'already delivered')
    await f.initial.close()
    const db = new DatabaseSync(f.options.worldPath)
    try {
      expect(
        db
          .prepare(
            mode === 'missing'
              ? 'DELETE FROM outbox_session_counters'
              : mode === 'ahead'
                ? 'UPDATE outbox_session_counters SET next_delivery_seq=3'
                : 'UPDATE outbox_session_counters SET next_delivery_seq=1',
          )
          .run().changes,
      ).toBe(1)
    } finally {
      db.close()
    }
    await expect(f.open().head(f.address)).rejects.toMatchObject({
      envelope: { errorCode: 'SESSION_DELIVERY_DIVERGED' },
    })
  },
)

it('holds a child behind an undelivered sequence already assigned to the parent', async () => {
  const f = fixture()
  const child = { ...f.address, branchId: brandId('branch:delayed-child', 'BranchId') }
  await f.initial.admin.forkAtHead(f.address, child, 'sibling before delivery', 'fork')
  const app = f.initial
  await app.submitText(f.address, f.request('first'))
  await app.yieldWriter(f.address)
  const outbox = new WorldOutbox(f.options.worldPath, undefined, { now: () => 1000 })
  try {
    expect(outbox.claimNext(f.address)?.sessionDeliverySeq).toBe(1)
    await app.submitText(child, f.request('second'))
    await app.yieldWriter(child)
    expect(outbox.claimNext(child)).toBeUndefined()
    expect(await app.deliver(f.address, 'expired-claim')).toBe(1)
    expect(await app.deliver(child, 'resume')).toBe(1)
  } finally {
    outbox.close()
  }
  const session = new SessionDeliveryAdapter(f.options.sessionPath)
  try {
    expect(session.deliveryBindings().map(row => row.sessionDeliverySeq)).toEqual([1, 2])
  } finally {
    session.close()
  }
})

it('detects an observation missing its Session receipt even if the other cursor rows are consistent', async () => {
  const f = fixture()
  await f.say(f.initial, 'first')
  await f.initial.close()
  const db = new DatabaseSync(f.options.sessionPath)
  try {
    db.exec('PRAGMA foreign_keys=OFF')
    expect(
      db
        .prepare(
          'INSERT INTO session_events SELECT session_id,2,event_type,payload_hash,payload_json FROM session_events',
        )
        .run().changes,
    ).toBe(1)
  } finally {
    db.close()
  }
  await expect(f.open().head(f.address)).rejects.toMatchObject({ envelope: { errorCode: 'SESSION_DELIVERY_DIVERGED' } })
})
