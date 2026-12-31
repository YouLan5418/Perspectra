import { DatabaseSync } from 'node:sqlite'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { brandId } from '@perspectra/sdk/contracts'
import { createWorldReader } from '../../apps/host/src/runtime/world-reader.ts'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { coreAdapter } from '../support/core-adapter.ts'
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

const npc = brandId('character:npc', 'CharacterId')

it('never borrows a transaction-local head or reopens a rejected world', async () => {
  const f = fixture()
  const head = await f.initial.head(f.address)
  await f.initial.close()
  let expired = false
  const writer = new WorldStore(f.options.worldPath, {
    hit(point) {
      if (point !== 'store.before-commit') return
      expect(writer.isInTransaction).toBe(true)
      expect(writer.head(f.address).headSeq).toBe(head.headSeq + 1)
      expect(reader.head().headSeq).toBe(head.headSeq)
      throw new Error('discard transaction')
    },
  })
  const reader = createWorldReader(f.options.worldPath, f.address, () => {
    if (expired) throw new Error('branch runtime expired')
    return writer
  })
  const leases = new WriterLeaseService(f.options.worldPath)
  const lease = leases.acquire(f.address, 'pending')
  try {
    expect(reader.head().headSeq).toBe(head.headSeq)
    await expect(
      writer.commitRound({
        address: f.address,
        writerFencingToken: lease.fencingToken,
        transactionId: brandId('transaction:pending', 'TransactionId'),
        roundId: brandId('round:pending', 'InteractionRoundId'),
        expectedHeadSeq: head.headSeq,
        expectedTick: head.tick,
        nextTick: head.tick + 1,
        events: [{ eventType: 'observation.remove', eventVersion: 1, data: { id: 'pending' } }],
        outbox: [],
        correlationId: 'transaction',
      }),
    ).rejects.toThrow('discard transaction')
    expired = true
    expect(() => reader.head()).toThrow('branch runtime expired')
  } finally {
    leases.release(f.address, 'pending', lease.fencingToken)
    leases.close()
    writer.close()
  }
})

it.each(['catchUp', 'synchronize'] as const)(
  'keeps a foreign capture and its receipts intact until %s replaces them atomically',
  async method => {
    const a = fixture(),
      b = fixture()
    await a.say(a.initial, 'future-A')
    await b.say(b.initial, 'future-B')
    const left = await a.initial.head(a.address)
    const right = await b.initial.head(b.address)
    expect(left.headSeq).toBe(right.headSeq)
    expect(left.eventHash).not.toBe(right.eventHash)
    await a.initial.close()
    await b.initial.close()
    const seedWorld = new WorldStore(a.options.worldPath)
    const seed = new AuthorizedSourceStore(a.options.memoryPath, seedWorld)
    const epoch = (() => {
      try {
        return seed.catchUp(a.address, npc, left.headSeq).watermark.memoryEpoch
      } finally {
        seed.close()
        seedWorld.close()
      }
    })()
    copyFileSync(a.options.memoryPath, b.options.memoryPath)
    const rows = () => {
      const db = new DatabaseSync(b.options.memoryPath, { readOnly: true })
      try {
        return {
          namespaces: db.prepare('SELECT * FROM cognitive_memory_v2_namespaces').all(),
          sources: db.prepare('SELECT * FROM cognitive_memory_v2_sources').all(),
          receipts: db.prepare('SELECT * FROM cognitive_memory_v2_receipts').all(),
        }
      } finally {
        db.close()
      }
    }
    const before = rows()
    expect(before.receipts.length).toBeGreaterThan(0)
    expect(JSON.stringify(before.sources)).toContain('future-A')
    const world = new WorldStore(b.options.worldPath)
    let fault = true
    const memory = new AuthorizedSourceStore(b.options.memoryPath, world, {
      hit(point) {
        if (fault && point === 'memory.before-catchup') throw new Error('stop before replacement')
      },
    })
    try {
      const capture = () => memory[method](b.address, npc, right.headSeq, 'replace')
      expect(() => capture()).toThrow('stop before replacement')
      expect(memory.watermark(b.address, npc)).toBeUndefined()
      expect(memory.sources(b.address, npc, right.headSeq)).toEqual([])
      expect(rows()).toEqual(before)
      fault = false
      capture()
      capture()
      expect(memory.watermark(b.address, npc)?.memoryEpoch).toBe(epoch + 1)
      const content = JSON.stringify(memory.sources(b.address, npc, right.headSeq))
      expect(content).not.toContain('future-A')
      expect(content).toContain('future-B')
    } finally {
      memory.close()
      world.close()
    }
  },
)
it.each(['mount', 'reader', 'delta', 'cached', 'receipt', 'v9', 'extension'] as const)(
  'does not re-use a different future at the same address and height (%s)',
  async access => {
    const a = fixture(),
      b = fixture()
    await a.say(a.initial, 'future-A')
    await b.say(b.initial, 'future-B')
    const left = await a.initial.head(a.address)
    const right = await b.initial.head(b.address)
    expect(left.headSeq).toBe(right.headSeq)
    expect(left.tick).toBe(right.tick)
    expect(left.eventHash).not.toBe(right.eventHash)
    await a.initial.close()
    await b.initial.close()
    const previous = createWorldReader(a.options.worldPath, a.address).sourceDelta(npc, left.headSeq, 0, 0)
    expect(JSON.stringify(previous.sources)).toContain('future-A')
    copyFileSync(a.options.memoryPath, b.options.memoryPath)
    if (access === 'v9') {
      // Represent a real legacy capture, which had no way to prove its event prefix.
      const old = new DatabaseSync(b.options.memoryPath)
      try {
        const columns = old.prepare('PRAGMA table_info(cognitive_memory_v2_namespaces)').all()
        if (columns.some(c => c.name === 'captured_event_hash'))
          old.exec('ALTER TABLE cognitive_memory_v2_namespaces DROP COLUMN captured_event_hash; PRAGMA user_version=9')
        expect(old.prepare('PRAGMA user_version').get()?.user_version).toBe(9)
      } finally {
        old.close()
      }
    }
    const reader = createWorldReader(b.options.worldPath, b.address)
    const app = b.open()
    if (access === 'mount') await app.head(b.address)
    if (access === 'receipt') {
      const world = new WorldStore(b.options.worldPath)
      const memory = new AuthorizedSourceStore(b.options.memoryPath, world)
      try {
        const first = memory.catchUp(b.address, npc, right.headSeq)
        expect(first.watermark.memoryEpoch).toBeGreaterThan(previous.epoch)
        expect(memory.catchUp(b.address, npc, right.headSeq)).toEqual(first)
      } finally {
        memory.close()
        world.close()
      }
    }
    if (access === 'extension') await b.say(app, 'extended')
    if (access === 'cached')
      expect(JSON.stringify(reader.authorizedSources(npc, right.headSeq, { catchUp: false }))).not.toContain('future-A')
    if (access === 'reader') expect(JSON.stringify(reader.authorizedSources(npc, right.headSeq))).toContain('future-B')
    const delta = reader.sourceDelta(
      npc,
      access === 'extension' ? (await app.head(b.address)).headSeq : right.headSeq,
      left.headSeq,
      previous.epoch,
    )
    expect(delta.start).toBe(0)
    expect(delta.epoch).toBeGreaterThan(previous.epoch)
    expect(JSON.stringify(delta.sources)).toContain('future-B')
    expect(JSON.stringify(delta.sources)).not.toContain('future-A')
    await b.say(app, 'next')
    const current = reader.authorizedSources(npc, (await app.head(b.address)).headSeq)
    expect(JSON.stringify(current)).not.toContain('future-A')
    expect(JSON.stringify(current)).toContain('future-B')
    expect(JSON.stringify(current)).toContain('next')
  },
)

it('rejects a hot prefix after a complete world and memory pair changes at the same height and epoch', async () => {
  const a = fixture(),
    b = fixture()
  await a.say(a.initial, 'future-A')
  await b.say(b.initial, 'future-B')
  const left = await a.initial.head(a.address)
  const right = await b.initial.head(b.address)
  await a.initial.close()
  await b.initial.close()
  expect(left.headSeq).toBe(right.headSeq)
  expect(left.eventHash).not.toBe(right.eventHash)
  const prime = (f: ReturnType<typeof fixture>) =>
    createWorldReader(f.options.worldPath, f.address).sourceDelta(npc, left.headSeq, 0, 0)
  const old = prime(a),
    current = prime(b)
  expect(old.epoch).toBe(current.epoch)
  expect(JSON.stringify(old.sources)).toContain('future-A')
  expect(JSON.stringify(current.sources)).toContain('future-B')
  let captured = ''
  const adapter = coreAdapter(dirname(a.options.worldPath), a.address, async input => {
    if (input.operation !== 'build') throw new Error('only a synthetic build was requested')
    captured = JSON.stringify(input.sources)
    return {
      archive: { scope: input.scope!, sources: input.sources!, facts: [], episodes: [], observations: [] },
      index: { scope: input.scope!, units: [], vectors: [] },
    }
  })
  try {
    await adapter.project(
      { context: { character: { characterId: npc }, scene: { people: [] } }, continuation: false },
      AbortSignal.timeout(5000),
    )
    // Both readers release their handles. Simulate mounting another verified pair
    // in this isolated folder, with no mutation to either database's internals.
    copyFileSync(b.options.worldPath, a.options.worldPath)
    copyFileSync(b.options.memoryPath, a.options.memoryPath)
    expect(prime(a).sources).toEqual(current.sources)
    await adapter.refresh([npc], AbortSignal.timeout(5000), () => {})
    expect(captured).toContain('future-B')
    expect(captured).not.toContain('future-A')
  } finally {
    await adapter.close()
  }
})

it.each(['hot', 'cold', 'trace', 'archive'] as const)(
  'separates aliases and raw history on complete same-height pair replacement (%s)',
  async mode => {
    const a = fixture(),
      b = fixture()
    await a.say(a.initial, 'pair-A')
    await b.say(b.initial, 'pair-B')
    const left = await a.initial.head(a.address),
      right = await b.initial.head(b.address)
    await a.initial.close()
    await b.initial.close()
    expect(left.headSeq).toBe(right.headSeq)
    expect(left.eventHash).not.toBe(right.eventHash)
    const root = dirname(a.options.worldPath)
    let history = ''
    const open = () =>
      coreAdapter(
        root,
        a.address,
        async input => {
          if (input.operation !== 'build') throw new Error('unexpected recall')
          history = JSON.stringify(input.aliasHistory)
          return {
            archive: { scope: input.scope!, sources: input.sources!, facts: [], episodes: [], observations: [] },
            index: { scope: input.scope!, units: [], vectors: [] },
          }
        },
        { triggerTokens: 10000, compactTokens: 1000, minimumRecentTokens: 0 },
      )
    let adapter = open()
    try {
      await adapter.project(
        {
          context: {
            character: { characterId: npc },
            scene: { people: [{ characterId: 'character:player', name: 'left-only-name' }] },
          },
          continuation: false,
        },
        AbortSignal.timeout(5000),
      )
      expect(JSON.stringify(adapter.snapshotAliases([npc]))).toContain('left-only-name')
      if (mode === 'archive') {
        await adapter.refresh([npc], AbortSignal.timeout(5000), () => {})
        expect(adapter.shortTermAfterSeq(npc)).toBe(left.headSeq)
        expect(adapter.snapshotArchives([npc])).toHaveProperty(npc)
        expect(JSON.stringify(adapter.snapshotAliases([npc]))).toContain('left-only-name')
      }
      if (mode === 'cold' || mode === 'trace') {
        await adapter.close()
        if (mode === 'trace') rmSync(join(root, 'memory-core', 'aliases.index'))
        adapter = open()
      }
      copyFileSync(b.options.worldPath, a.options.worldPath)
      copyFileSync(b.options.memoryPath, a.options.memoryPath)
      createWorldReader(a.options.worldPath, a.address).sourceDelta(npc, right.headSeq, 0, 0)
      if (mode === 'archive') {
        expect(() => adapter.shortTermAfterSeq(npc)).toThrow('memory source prefix changed')
        expect(() => adapter.archivePrefix(npc)).toThrow('memory source prefix changed')
        expect(() => adapter.snapshotAliases([npc])).toThrow('memory source prefix changed')
        await expect(
          adapter.project(
            { context: { character: { characterId: npc }, scene: { people: [] } } },
            AbortSignal.timeout(5000),
          ),
        ).rejects.toThrow('memory source prefix changed')
        return
      }
      expect(JSON.stringify(adapter.snapshotAliases([npc]))).not.toContain('left-only-name')
      await adapter.refresh([npc], AbortSignal.timeout(5000), () => {})
      expect(history).not.toContain('left-only-name')
    } finally {
      await adapter.close()
    }
  },
)

it('rejects a warm archive from a longer future after rolling back both stores', async () => {
  const a = fixture(),
    b = fixture()
  await a.say(a.initial, 'after checkpoint')
  const previous = await a.initial.head(a.address)
  const restored = await b.initial.head(b.address)
  await a.initial.close()
  await b.initial.close()
  createWorldReader(b.options.worldPath, b.address).sourceDelta(npc, restored.headSeq, 0, 0)
  const adapter = coreAdapter(dirname(a.options.worldPath), a.address, async input => {
    if (input.operation !== 'build') throw new Error('stale archive was recalled')
    return { archive: { scope: input.scope!, sources: input.sources! }, index: { scope: input.scope! } }
  })
  try {
    await adapter.refresh([npc], AbortSignal.timeout(5000), () => {})
    expect(adapter.archivePrefix(npc)).toBe(previous.headSeq)
    expect(JSON.stringify(adapter.snapshotArchives([npc]))).toContain('after checkpoint')
    copyFileSync(b.options.worldPath, a.options.worldPath)
    copyFileSync(b.options.memoryPath, a.options.memoryPath)
    expect(() => adapter.shortTermAfterSeq(npc)).toThrow('future prefix')
    expect(() => adapter.snapshotAliases([npc])).toThrow('future prefix')
    await expect(
      adapter.project(
        { context: { character: { characterId: npc }, scene: { people: [] } } },
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow('future prefix')
  } finally {
    await adapter.close()
  }
})

it('rebinds a cache from a longer future exactly once, keeping subsequent deltas incremental', async () => {
  const a = fixture(),
    b = fixture()
  await a.say(a.initial, 'after checkpoint')
  const previous = await a.initial.head(a.address)
  const restored = await b.initial.head(b.address)
  expect(previous.headSeq).toBeGreaterThan(restored.headSeq)
  await a.initial.close()
  await b.initial.close()
  const old = createWorldReader(a.options.worldPath, a.address).sourceDelta(npc, previous.headSeq, 0, 0)
  expect(JSON.stringify(old.sources)).toContain('after checkpoint')
  copyFileSync(a.options.memoryPath, b.options.memoryPath)
  const reader = createWorldReader(b.options.worldPath, b.address)
  const reset = reader.sourceDelta(npc, restored.headSeq, previous.headSeq, old.epoch)
  expect(reset.start).toBe(0)
  expect(reset.epoch).toBeGreaterThan(old.epoch)
  expect(JSON.stringify(reset.sources)).not.toContain('after checkpoint')
  const next = reader.sourceDelta(npc, restored.headSeq, restored.headSeq, reset.epoch)
  expect(next).toMatchObject({ start: restored.headSeq, epoch: reset.epoch, sources: [] })
})
