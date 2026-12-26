import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { brandId, hashWorldJson, type WorldEventDraft } from '@perspectra/sdk/contracts'
import { FrozenInteractionRulebook, WorldBootstrap } from '@perspectra/core/kernel'
import { CharacterViewBuilder, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { upsertSentinel, retireSentinel, createSchedulerRound } from '@perspectra/core'
import { createChatProvider, RequestInspector } from '@perspectra/providers/chat'
import { startFakeProvider } from '../support/fake-provider.ts'
import { createAttention, type AttentionOptions } from '@perspectra/providers/attention'
import { coreAssetDirectory, createAttentionEmbedding, E5InputTooLongError } from '@perspectra/memory-core'
import { createE5Worker } from '../../packages/memory-core/src/node/e5-client.ts'
import { assembleAttention } from '../../apps/host/src/memory-composition.ts'
import { settleAttention } from '../../packages/core/src/application/attention.ts'
import { observationSource } from '../../packages/core/src/application/deferred-work.ts'
import { sentinelPolicies } from '../../packages/core/src/application/mind-policy.ts'
import { advanceLogicalTime, executeWorldRound } from '../../packages/core/src/application/world-round-execution.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../fixtures/frozen-interaction-world.ts'

const a = brandId('character:npc', 'CharacterId'),
  b = brandId('character:bob', 'CharacterId'),
  c = brandId('character:carol', 'CharacterId')
const signal = new AbortController().signal
function threeNpcWorld() {
  const base = frozenInteractionWorld()
  const actor = { ...base.manifest.characters[0]!, characterId: c, name: 'Carol' }
  const manifest = { ...base.manifest, characters: [...base.manifest.characters, actor] }
  const manifestHash = hashWorldJson('compiled-world-manifest', manifest)
  const genesisEvents = [
    ...base.genesisEvents.map(event =>
      event.eventType === 'world.manifest-locked'
        ? { ...event, data: { manifestHash, genesisPlanHash: manifest.genesisPlanHash } }
        : event,
    ),
    { eventType: 'character.created', eventVersion: 1, data: { ...actor, lifecycleState: 'active' } },
  ]
  return { manifest, manifestHash, genesisEvents, genesisHash: hashWorldJson('world-genesis-plan', genesisEvents) }
}

function fixture(world = frozenInteractionWorld()) {
  const root = mkdtempSync(join(tmpdir(), 'attention-'))
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  new WorldBootstrap(store, false, new FrozenInteractionRulebook([basicInteractionPackage])).activate(world)
  const address = world.manifest.address
  store.takeControl(address)
  const second = new WorldStore(path)
  onTestFinished(() => {
    second.close()
    leases.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const characterIds = world.manifest.characters
    .filter(actor => actor.controllerClass === 'scripted')
    .map(actor => actor.characterId)
  const input = { store, address, leases, signal, characterIds }
  const head = () => store.head(address).headSeq
  const publish = (event: WorldEventDraft) =>
    executeWorldRound({ ...input, owner: 'test:' + head() }, () => ({ events: [event], authority: { source: 'test' } }))
  const observe = async (id: string, text = 'weather', observerId = a) => {
    await publish({
      eventType: 'observation.upsert',
      eventVersion: 1,
      data: { id, value: { observerId, content: { speech: { segments: [{ type: 'speech', text }] } } } },
    })
    return observationSource(store.readEvents(address).at(-2)!)
  }
  const remove = (id: string) => publish({ eventType: 'observation.remove', eventVersion: 1, data: { id } })
  const seed = async (actorId = a, sentinelId = 'rain') => {
    const source = await observe(actorId + sentinelId, 'basis', actorId)
    const rule = {
      actorId,
      sentinelId,
      summary: 'PRIVATE_' + actorId,
      keywords: ['storm'],
      queryText: 'weather',
      sourceRefs: [source],
      version: 1,
    }
    await upsertSentinel(input, rule)
    return rule
  }
  const scan = (options: AttentionOptions) => settleAttention({ ...input, evaluate: createAttention(options) })
  const checkpoint = (id = a) => sentinelPolicies(store.readEvents(address)).get(id)?.checkpoint
  return { input, head, observe, remove, seed, scan, checkpoint, takeover: () => second.takeControl(address) }
}

it('does not apply a rule installed during another actor review to the older event prefix', async () => {
  const { input, seed, observe, checkpoint } = fixture()
  await seed(a)
  const before = await seed(b)
  const heard = await observe('a.heard', 'weather', a)
  await observe('b.heard', 'weather', b)
  let updated = false
  const pass = await settleAttention({
    ...input,
    evaluate: async () => {
      if (!updated) {
        updated = true
        await upsertSentinel(input, { ...before, version: 2 })
      }
      return { status: 'reviewed', ruleIds: ['rain'], candidates: 1 }
    },
  })
  expect(pass?.read(a)).toEqual([{ source: heard, ruleId: 'rain' }])
  expect(pass?.read(b)).toEqual([])
  expect(checkpoint(b)).toBeUndefined()
  const later = await observe('b.later', 'weather', b)
  const next = await settleAttention({
    ...input,
    evaluate: async () => ({ status: 'reviewed', ruleIds: ['rain'], candidates: 1 }),
  })
  expect(next?.read(b)).toEqual([{ source: later, ruleId: 'rain' }])
})

it('keeps a bounded retry load across failed attention cycles and clears all grants when the provider recovers', async () => {
  const { input, seed, observe, checkpoint } = fixture()
  await seed()
  const calls: number[] = []
  const authorized: number[] = []
  for (let cycle = 0; cycle < 10; cycle++) {
    const ref = await observe('a.' + cycle, 'weather ' + cycle)
    authorized.push(ref.sourceSeq)
    let attempts = 0
    await settleAttention({
      ...input,
      evaluate: async () => {
        attempts++
        return { status: 'retry', candidates: 0, ruleIds: [] }
      },
    })
    calls.push(attempts)
  }
  expect(checkpoint()?.retry).toEqual(authorized)
  expect(calls.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(30)
  const received: number[] = []
  for (let cycle = 0; cycle < 10 && checkpoint()?.retry.length; cycle++) {
    const pass = await settleAttention({
      ...input,
      evaluate: async () => ({ status: 'reviewed', ruleIds: ['rain'], candidates: 1 }),
    })
    received.push(...(pass?.read(a).map(m => m.source.sourceSeq) ?? []))
  }
  expect(received.toSorted((x, y) => x - y)).toEqual(authorized)
  expect(checkpoint()?.retry).toEqual([])
})

it('retains a retried attention stimulus across a stale replan and consumes it once handled', async () => {
  const { input, seed, observe, head } = fixture()
  await seed()
  const old = await observe('prior', 'weather')
  await settleAttention({ ...input, evaluate: async () => ({ status: 'retry', ruleIds: [], candidates: 0 }) })
  const pass = await settleAttention({
    ...input,
    evaluate: async () => ({ status: 'reviewed', ruleIds: ['rain'], candidates: 1 }),
  })
  const afterSeq = head()
  const next = await observe('fresh', 'weather')
  let attempts = 0
  const run = vi.fn(async () => ({
    status: ++attempts === 1 ? ('stale' as const) : ('abstained' as const),
    calls: 1,
    controlledCommitted: false,
    publicationCommitted: false,
  }))
  const round = createSchedulerRound({
    ...input,
    afterSeq,
    wakeupSources: [pass!.source],
    allowConcurrent: false,
    world: {} as never,
    limits: { maximumWaves: 1, maximumNpcCalls: 3, maximumCallsPerCharacter: 2 },
    turn: { run },
  })
  const options = { stimulusSeqs: [next.sourceSeq], signal, maxCalls: 1 as const }
  await round.turn(a, options)
  await round.turn(a, options)
  expect(run).toHaveBeenLastCalledWith(a, expect.objectContaining({ stimulusSeqs: [old.sourceSeq, next.sourceSeq] }))
  await round.turn(a, options)
  expect(run).toHaveBeenLastCalledWith(a, expect.objectContaining({ stimulusSeqs: [next.sourceSeq] }))
})

it('uses one semantic timeout across actors without delaying a subsequent hard match', async () => {
  const { seed, observe, scan, checkpoint } = fixture()
  await seed(a)
  await seed(b)
  const backlog = []
  for (let i = 0; i < 4; i++) backlog.push(await observe('passage.' + i, 'unrelated ' + i, i < 2 ? a : b))
  const hit = await observe('b.hard', 'storm', b)
  const semanticMatch = vi.fn<NonNullable<AttentionOptions['semanticMatch']>>(() => new Promise<never>(() => {}))
  const pass = await scan({ embeddingMs: 40, semanticMatch })
  expect(semanticMatch).toHaveBeenCalledTimes(1)
  expect(pass?.read(b)).toEqual([{ source: hit, ruleId: 'rain' }])
  expect(checkpoint(a)?.retry).toEqual(backlog.slice(0, 2).map(x => x.sourceSeq))
  expect(checkpoint(b)?.retry).toEqual(backlog.slice(2).map(x => x.sourceSeq))
})

it('gives a deferred actor semantic time while another actor keeps exhausting the shared deadline', async () => {
  const { seed, observe, scan, checkpoint } = fixture()
  await seed(a)
  await seed(b)
  const slow = await observe('a.first', 'slow')
  const quick = await observe('b.first', 'quick', b)
  const attempts: string[] = []
  const options: AttentionOptions = {
    embeddingMs: 40,
    semanticMatch: (_, score) =>
      score({
        async encode([text], query) {
          if (!query) {
            const stalled = text!.includes('slow')
            attempts.push(stalled ? 'slow' : 'quick')
            if (stalled) return new Promise<never>(() => {})
          }
          return [[1]]
        },
      }),
  }
  expect(await scan(options)).toBeUndefined()
  expect(attempts).toEqual(['slow'])
  expect(checkpoint(a)?.retry).toEqual([slow.sourceSeq])
  expect(checkpoint(b)?.retry).toEqual([quick.sourceSeq])
  const received: number[] = []
  for (let cycle = 0; cycle < 2; cycle++) {
    await observe('a.fresh.' + cycle, 'slow')
    const hard = await observe('b.hard.' + cycle, 'storm', b)
    const pass = await scan(options)
    const hits = pass?.read(b) ?? []
    expect(hits).toContainEqual({ source: hard, ruleId: 'rain' })
    received.push(...hits.filter(hit => hit.source.sourceSeq !== hard.sourceSeq).map(hit => hit.source.sourceSeq))
  }
  expect(received).toEqual([quick.sourceSeq])
  expect(attempts.filter(kind => kind === 'quick')).toHaveLength(1)
  expect(checkpoint(b)?.retry).toEqual([])
})

it('waits after repeated failures, still checking fresh observations and pruning withdrawn sources', async () => {
  const { seed, observe, remove, input, checkpoint } = fixture()
  await seed()
  const old = await observe('a.old', 'old')
  const seen: string[] = []
  const scan = () =>
    settleAttention({
      ...input,
      evaluate: async ({ text }) => {
        seen.push(text.includes('old') ? 'old' : 'new')
        return { status: 'retry', ruleIds: [], candidates: 0 }
      },
    })
  await scan()
  await scan()
  expect(seen).toEqual(['old', 'old'])
  const fresh = await observe('a.fresh', 'fresh')
  await scan()
  expect(seen).toEqual(['old', 'old', 'new'])
  expect(checkpoint()?.retry).toEqual([old.sourceSeq, fresh.sourceSeq])
  await remove('a.old')
  await scan()
  expect(checkpoint()?.retry).toEqual([fresh.sourceSeq])
})

it('shares retry slots across actors before retrying the first actor twice', async () => {
  const { input, seed, observe, checkpoint } = fixture()
  await seed()
  await seed(b)
  const first = await observe('a.first')
  const second = await observe('a.second')
  const other = await observe('b.first', 'weather', b)
  await settleAttention({ ...input, evaluate: async () => ({ status: 'retry', ruleIds: [], candidates: 0 }) })
  const evaluate = vi.fn(async () => ({ status: 'reviewed' as const, ruleIds: ['rain'], candidates: 1 }))
  const pass = await settleAttention({ ...input, evaluate })
  expect(evaluate).toHaveBeenCalledTimes(2)
  expect(pass?.read(a)).toEqual([{ source: first, ruleId: 'rain' }])
  expect(pass?.read(b)).toEqual([{ source: other, ruleId: 'rain' }])
  expect(checkpoint(a)?.retry).toEqual([second.sourceSeq])
  expect(checkpoint(b)?.retry).toEqual([])
})

it('rotates the first semantic retry through three continuously backlogged actors with two slots per scan', async () => {
  const { input, seed, observe, checkpoint } = fixture(threeNpcWorld())
  const actors = [a, b, c]
  for (const actor of actors) {
    await seed(actor)
    await observe(actor + '.one', 'slow', actor)
    await observe(actor + '.two', 'slow', actor)
  }
  await settleAttention({ ...input, evaluate: async () => ({ status: 'retry', ruleIds: [], candidates: 0 }) })
  const first: string[] = []
  for (let cycle = 0; cycle < actors.length; cycle++) {
    const attempts: string[] = []
    await settleAttention({
      ...input,
      evaluate: async ({ rules }) => {
        attempts.push(rules[0]!.summary)
        return { status: attempts.length === 1 ? 'retry' : 'deferred', ruleIds: [], candidates: 0 }
      },
    })
    expect(attempts).toHaveLength(2)
    expect(new Set(attempts).size).toBe(2)
    for (const actor of actors) expect(checkpoint(actor)?.retry).toHaveLength(2)
    first.push(attempts[0]!)
  }
  expect(new Set(first)).toEqual(new Set(actors.map(actor => 'PRIVATE_' + actor)))
})

it('does not redeliver a retried grant if a stale decision already committed a controlled action', async () => {
  const { input, seed, observe, head } = fixture()
  await seed()
  const old = await observe('prior')
  await settleAttention({ ...input, evaluate: async () => ({ status: 'retry', ruleIds: [], candidates: 0 }) })
  const pass = await settleAttention({
    ...input,
    evaluate: async () => ({ status: 'reviewed', ruleIds: ['rain'], candidates: 1 }),
  })
  const run = vi.fn(async () => ({
    status: 'stale' as const,
    calls: 1,
    controlledCommitted: true,
    publicationCommitted: false,
  }))
  const round = createSchedulerRound({
    ...input,
    afterSeq: head(),
    wakeupSources: [pass!.source],
    allowConcurrent: false,
    world: {} as never,
    limits: { maximumWaves: 1, maximumNpcCalls: 3, maximumCallsPerCharacter: 2 },
    turn: { run },
  })
  const options = { stimulusSeqs: [], signal, maxCalls: 1 as const }
  await round.turn(a, options)
  expect(run).toHaveBeenLastCalledWith(a, expect.objectContaining({ stimulusSeqs: [old.sourceSeq] }))
  await round.turn(a, options)
  expect(run).toHaveBeenLastCalledWith(a, expect.objectContaining({ stimulusSeqs: [] }))
})

it('keeps policies private, enforces actor, version and tombstone, and never evaluates inactive worlds', async () => {
  const { input, seed, scan, observe, remove, head } = fixture()
  const { store, address } = input
  const reviewer = { decide: vi.fn() },
    embedding = { encode: vi.fn() }
  const before = head()
  await scan({ reviewer, embedding })
  expect(head()).toBe(before)
  const rule = await seed()
  await expect(upsertSentinel(input, { ...rule, actorId: b })).rejects.toThrow('unauthorized')
  await expect(upsertSentinel(input, rule)).rejects.toThrow('version')
  await upsertSentinel(input, { ...rule, version: 2 })
  for (const id of [b, brandId('character:player', 'CharacterId')]) {
    const view = new CharacterViewBuilder(store).readFieldsFromEvents(address, id, head(), store.readEvents(address))
    expect(JSON.stringify(view)).not.toContain('PRIVATE_')
  }
  await expect(retireSentinel(input, a, 'rain', 1)).rejects.toThrow('version')
  await retireSentinel(input, a, 'rain', 2)
  await expect(upsertSentinel(input, { ...rule, version: 3 })).rejects.toThrow('retired')
  const second = await seed(a, 'wind')
  await remove(second.sourceRefs[0]!.sourceId)
  await observe('next')
  const last = head()
  expect(await scan({ reviewer, embedding })).toBeUndefined()
  expect(head()).toBe(last)
  expect(embedding.encode).not.toHaveBeenCalled()
  expect(reviewer.decide).not.toHaveBeenCalled()
})

it('reviews three candidates once and removes only revoked source/rule pairs, including after nomination', async () => {
  const { input, seed, scan, observe, remove, head, checkpoint } = fixture()
  const first = await seed()
  for (const sentinelId of ['wind', 'snow']) await upsertSentinel(input, { ...first, sentinelId })
  const message = await observe('one')
  const hard = await observe('two', 'storm')
  const decide = vi.fn(async () => ({ ruleIds: ['wind', 'snow'] }))
  const result = await scan({ reviewer: { decide } })
  expect(decide).toHaveBeenCalledTimes(1)
  expect(checkpoint()?.counts).toMatchObject({ l0: 3, l1a: 3, l1b: 2 })
  expect(result?.read(a)).toEqual([
    ...['wind', 'snow'].map(ruleId => ({ ruleId, source: message })),
    ...['rain', 'wind', 'snow'].map(ruleId => ({ ruleId, source: hard })),
  ])
  expect(result?.read(b)).toEqual([])
  await remove('two')
  await retireSentinel(input, a, 'wind', 1)
  expect(result?.read(a)).toEqual([{ source: message, ruleId: 'snow' }])
  const nominate = () =>
    result!.source.nominate({ characterIds: [a, b], afterSeq: 0, throughSeq: head(), observations: [] })
  expect(nominate()).toEqual([{ characterId: a, stimulusSeqs: [message.sourceSeq] }])
  await remove('one')
  expect(nominate()).toEqual([])
})

it('bounds a stalled review without holding the clock, persists retries and delivers older grants once', async () => {
  const { input, seed, scan, observe, checkpoint, head } = fixture()
  await seed()
  await seed(b)
  const timeout = await observe('timeout', 'weather timeout')
  const failure = await observe('fault', 'weather fault')
  const ok = await observe('ok')
  const other = await observe('other', 'weather', b)
  const started = Promise.withResolvers<AbortSignal>()
  const result = scan({
    reviewMs: 50,
    reviewer: {
      decide: async (request, stage) => {
        const data = request.messages[1]!.content
        if (data.includes('timeout')) {
          started.resolve(stage)
          return new Promise<never>(() => {})
        }
        if (data.includes('fault')) throw new Error('private fault')
        return { ruleIds: ['rain'] }
      },
    },
  })
  const stage = await started.promise
  await advanceLogicalTime(input, 9)
  expect(input.store.logicalTime(input.address)).toBe(9)
  const pass = await result
  expect(stage.aborted).toBe(true)
  expect(pass?.read(a)).toEqual([{ source: ok, ruleId: 'rain' }])
  expect(pass?.read(b)).toEqual([{ source: other, ruleId: 'rain' }])
  expect(checkpoint()).toMatchObject({ cursor: ok.sourceSeq, retry: [timeout.sourceSeq, failure.sourceSeq] })
  expect(JSON.stringify(checkpoint())).not.toMatch(/weather|private|PRIVATE/)
  const afterSeq = head()
  const decide = vi.fn(async () => ({ ruleIds: ['rain'] }))
  const next = await scan({ reviewer: { decide } })
  expect(decide).toHaveBeenCalledTimes(2)
  expect(checkpoint()).toMatchObject({ retry: [], counts: { retries: 2 } })
  const fresh = await observe('current', 'new signal')
  const run = vi.fn(async () => ({
    status: 'abstained' as const,
    calls: 1,
    controlledCommitted: false,
    publicationCommitted: false,
  }))
  const round = createSchedulerRound({
    ...input,
    afterSeq,
    wakeupSources: [next!.source],
    allowConcurrent: false,
    world: {} as never,
    limits: { maximumWaves: 1, maximumNpcCalls: 2, maximumCallsPerCharacter: 1 },
    turn: { run },
  })
  expect(round.wakeups!()).toMatchObject([{ characterId: a, stimulusSeqs: [] }])
  await round.turn(a, { stimulusSeqs: [fresh.sourceSeq], signal, maxCalls: 1 })
  expect(run).toHaveBeenCalledWith(
    a,
    expect.objectContaining({
      stimulusSeqs: [timeout.sourceSeq, failure.sourceSeq, fresh.sourceSeq],
      stimulus: [expect.anything(), expect.anything(), expect.anything()],
    }),
  )
  await round.turn(a, { stimulusSeqs: [], signal, maxCalls: 1 })
  expect(run).toHaveBeenLastCalledWith(a, expect.objectContaining({ stimulus: [] }))
  expect(await scan({ reviewer: { decide } })).toBeUndefined()
  expect(decide).toHaveBeenCalledTimes(2)
})

it.each(['remove', 'takeover', 'retire', 'replace'] as const)(
  'blocks dispatch after vector stage and discards late reviews on %s',
  async mode => {
    for (const late of [false, true]) {
      const { input, seed, observe, scan, takeover, remove, checkpoint } = fixture()
      const rule = await seed()
      await observe('message')
      const interrupt = async () => {
        if (mode === 'takeover') takeover()
        if (mode === 'remove') await remove('message')
        if (mode === 'retire') await retireSentinel(input, a, 'rain', 1)
        if (mode === 'replace') await upsertSentinel(input, { ...rule, version: 2 })
      }
      const decide = vi.fn(async () => {
        if (late) await interrupt()
        return { ruleIds: ['rain'] }
      })
      const pass = await scan({
        embedding: {
          async encode(_, query) {
            if (query && !late) await interrupt()
            return [[1]]
          },
        },
        reviewer: { decide },
      })
      expect(decide).toHaveBeenCalledTimes(Number(late))
      expect(pass).toBeUndefined()
      expect(checkpoint()?.counts.l1b ?? 0).toBe(0)
      if (mode === 'takeover') expect(checkpoint()).toBeUndefined()
    }
  },
)

it.skipIf(!existsSync(join(coreAssetDirectory(), 'onnx/model_quantized.onnx')))(
  'uses verified E5, rejects a long private message, advances the cursor and isolates retrieval during cancellation',
  async () => {
    const { input, observe, seed, checkpoint } = fixture()
    await seed()
    const text = '明天我们还要一起去图书馆吗？'.repeat(82)
    expect(text.length).toBeGreaterThanOrEqual(1140)
    const long = await observe('private', text)
    const short = await observe('short')
    const decide = vi.fn(async () => ({ ruleIds: ['rain'] }))
    const attention = assembleAttention({ reviewer: { decide }, embeddingMs: 30000 })
    const retrieval = createE5Worker(coreAssetDirectory())
    const local = createAttentionEmbedding()!
    try {
      const pending = retrieval.encode(['archive'], false, signal)
      const pass = await settleAttention({ ...input, evaluate: attention.evaluate })
      expect(checkpoint()).toMatchObject({ cursor: short.sourceSeq, input_rejected: [long.sourceSeq], retry: [] })
      expect(pass?.read(a)).toEqual([{ source: short, ruleId: 'rain' }])
      expect(decide).toHaveBeenCalledTimes(1)
      await attention.close()
      const before = await pending
      expect(before.vectors[0]).toHaveLength(384)
      await expect(local.encode([text], true, signal)).rejects.toBeInstanceOf(E5InputTooLongError)
      for (let i = 0; i < 2; i++) {
        const concurrent = retrieval.encode(['archive'], false, signal)
        const stage = AbortSignal.timeout(1)
        await expect(local.encode(Array(8).fill('weather '.repeat(90)), false, stage)).rejects.toThrow('worker stopped')
        expect(stage.aborted).toBe(true)
        expect((await concurrent).vectors).toEqual(before.vectors)
        expect((await retrieval.encode(['archive'], false, signal)).vectors).toEqual(before.vectors)
        expect((await local.encode(['weather'], true, signal))[0]).toHaveLength(384)
      }
      await advanceLogicalTime(input, 10)
      expect(input.store.logicalTime(input.address)).toBe(10)
    } finally {
      await Promise.all([local.close(), retrieval.close(), attention.close()])
    }
  },
  90000,
)

it('keeps private L1b HTTP calls out of inspection and checks the mount at transport dispatch', async () => {
  const { seed, observe, scan, takeover } = fixture()
  await seed()
  const first = await observe('first')
  const backend = await startFakeProvider('openai', () => ({ tool: { ruleIds: ['rain'] } }))
  onTestFinished(() => backend.close())
  const inspector = new RequestInspector()
  inspector.configure(true)
  let revoked = false
  const reviewer = createChatProvider({
    endpoint: new URL(backend.endpoint),
    model: 'fixture',
    inspector,
    maxRetries: 2,
    onAttempt: () => {
      if (revoked) takeover()
    },
  })
  expect((await scan({ reviewer }))?.read(a)).toEqual([{ ruleId: 'rain', source: first }])
  expect(backend.calls).toHaveLength(1)
  expect(backend.calls[0]!.userText).toContain('PRIVATE_' + a)
  expect(inspector.snapshot().requests).toEqual([])
  await observe('second')
  revoked = true
  expect(await scan({ reviewer })).toBeUndefined()
  expect(backend.calls).toHaveLength(1)
})
