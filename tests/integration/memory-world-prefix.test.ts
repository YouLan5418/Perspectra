import { DatabaseSync } from 'node:sqlite'
import { WorldStore } from '@perspectra/core/store'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { brandId } from '@perspectra/sdk/contracts'
import { createWorldReader } from '../../apps/host/src/runtime/world-reader.ts'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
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

const npc = brandId('character:npc', 'CharacterId')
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
