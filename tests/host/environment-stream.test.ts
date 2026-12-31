import type { WorldJsonValue } from '@perspectra/sdk/contracts'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PAGE_MAX_BYTES,
  type EnvironmentRecord,
  type EnvironmentSettlement,
} from '../../apps/host/src/simulation/environment/protocol.ts'
import { EnvironmentStream, type AuthorizedDelivery } from '../../apps/host/src/simulation/environment/stream.ts'

function stream(baseline?: WorldJsonValue, instance = 'world') {
  return new EnvironmentStream(
    instance,
    new Map([
      ['player', baseline],
      ['alice', undefined],
      ['bob', undefined],
    ]),
  )
}

const step = { branch: 'main', stepId: 's1' }
const frame = (n: number) => ({
  kind: 'frame.committed' as const,
  step,
  frame: n,
  transactionId: 'tx-' + n,
  baseHeadSeq: n - 1,
  headSeq: n,
  headHash: 'hash-' + n,
  tick: n,
  roundId: 'round-1',
})
const sealed = (headSeq: number) => ({ kind: 'round.sealed' as const, step, headSeq })
const settled = {
  kind: 'decision.settled',
  decisionId: 'd1',
  source: 'external',
  opIndex: 0,
  callId: 'call-1',
  status: 'accepted',
  frame: 1,
  transactionId: 'tx-1',
  attribution: 'verified',
} as const satisfies EnvironmentSettlement
const message = (actorId: string, content: WorldJsonValue): AuthorizedDelivery => ({
  actorId,
  source: 'message',
  content,
})
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
const fault = (code: string, details = {}) =>
  expect.objectContaining({
    diagnostic: expect.objectContaining({ code, ...details }),
  })

describe('EnvironmentStream publication', () => {
  it('keeps all five record kinds immutable and charges each UTF-8 entry exactly once', () => {
    const log = stream()
    const at = { actorId: 'alice', activation: 1, window: 1, attempt: 2 }
    const updates = [{ operationId: 'op', recordId: '记忆🌙' }]
    const records: EnvironmentRecord[] = [
      { kind: 'decision.prepared', decisionId: 'd1', pointRef: 'point-2', step, at, schemaDigest: 'schema' },
      frame(1),
      { ...settled, reflection: { updates, habits: [{ habitId: 'h', version: 3 }] } },
      sealed(1),
      {
        kind: 'decision.settled',
        decisionId: 'd2',
        source: 'activity_script',
        status: 'failed',
        frame: null,
        transactionId: null,
        attribution: 'unverified',
        reason: '未执行',
      },
      {
        kind: 'round.interrupted',
        step: { ...step, stepId: 's2' },
        committedThroughSeq: 1,
        reason: '停止',
        missing: ['d3'],
      },
    ]
    const expected = structuredClone(records.map((record, i) => ({ ...record, entry: i + 1 })))
    let total = 0
    const publish = (record: EnvironmentRecord, i: number) => {
      expect(log.append(record, [message('alice', '另计的投递')])).toBe(i + 1)
      total += bytes(expected[i])
      expect(log.traceBytes).toBe(total)
    }
    publish(records[0]!, 0)
    at.attempt = 99
    const early = log.result()
    records.slice(1).forEach((record, i) => publish(record, i + 1))
    updates[0]!.recordId = 'changed'
    expect(early.entries).toEqual(expected.slice(0, 1))
    expect(early.usage).toMatchObject({ frames: 0, traceBytes: bytes(expected[0]) })
    expect(log.result({ after: early.cursor }).entries).toEqual(expected.slice(1))
    const page = log.result()
    expect(page.entries).toEqual(expected)
    const first = page.entries[0]!
    if (first.kind !== 'decision.prepared') throw new Error('expected prepared decision')
    first.at.attempt = 77
    page.usage.frames = 77
    expect(log.result().entries).toEqual(expected)
    expect(log.usage).toMatchObject({ frames: 1, traceBytes: total })
    expect(log.sealedThrough).toBe(4)
    expect(log.lastEntry).toBe(6)
  })

  it('rejects invalid attribution, discontinuous frames and incomplete delivery batches atomically', () => {
    const log = stream()
    expect(() => log.append(settled)).toThrow(fault('UNVERIFIED_TRANSACTION'))
    expect(() => log.append(frame(2))).toThrow(fault('FRAME_DISCONTINUITY'))
    expect(() => log.append(frame(1), [message('alice', 'first'), message('unknown', 'last')])).toThrow(
      fault('UNKNOWN_ACTOR'),
    )
    expect(log.observe('alice')).toMatchObject({ deliveries: [], observedThroughEntry: 0 })
    expect(log.lastFrame).toBe(0)
    expect(log.traceBytes).toBe(0)
    expect(log.append(frame(1))).toBe(1)
    const before = log.result()
    expect(() => log.append(frame(1))).toThrow(fault('FRAME_DISCONTINUITY'))
    expect(() => log.append({ ...settled, transactionId: 'tx-2' })).toThrow(fault('UNVERIFIED_TRANSACTION'))
    expect(() => log.append({ ...settled, frame: 2 })).toThrow(fault('UNVERIFIED_TRANSACTION'))
    for (const opIndex of [-1, 0.5])
      expect(() => log.append({ ...settled, opIndex })).toThrow(fault('INVALID_OPERATION'))
    expect(log.result()).toEqual(before)
    expect(log.append(settled)).toBe(2)
  })

  it('keeps execution counters separate and rejects invalid increments without changing totals', () => {
    const log = stream()
    log.count('decisions')
    log.count('operations', 3)
    log.count('virtualMs', Number.MAX_SAFE_INTEGER)
    for (const amount of [-1, 0.5, 1]) expect(() => log.count('virtualMs', amount)).toThrow(fault('INVALID_COUNTER'))
    expect(log.usage).toMatchObject({
      decisions: 1,
      operations: 3,
      virtualMs: Number.MAX_SAFE_INTEGER,
      frames: 0,
      traceBytes: 0,
    })
  })
})

describe('EnvironmentStream observation', () => {
  it('pins the original baseline through a late first read, caller mutations and release', () => {
    const initial = { ui: { place: '门口' } }
    const log = stream(initial)
    initial.ui.place = '走廊'
    const delta = { ui: { place: '教室' } }
    log.append(frame(1), [{ actorId: 'player', source: 'player-ui', content: delta }, message('alice', '私信')])
    delta.ui.place = '操场'
    const first = log.observe('player')
    expect(first.baseline).toEqual({ ui: { place: '门口' } })
    expect(first.deliveries).toEqual([{ source: 'player-ui', content: { ui: { place: '教室' } } }])
    const original = structuredClone(first)
    ;(first.baseline as typeof initial).ui.place = 'changed'
    ;(first.deliveries[0]!.content as typeof delta).ui.place = 'changed'
    expect(log.observe('player', { after: 0 })).toEqual(original)
    expect(log.observe('player', { after: first.cursor })).not.toHaveProperty('baseline')
    expect(log.observe('alice')).not.toHaveProperty('baseline')
    expect(log.observe('alice').deliveries).toEqual([{ source: 'message', content: '私信' }])
    log.ack(log.append(sealed(1)))
    expect(log.observe('player', { after: 0 })).toMatchObject({
      baseline: original.baseline,
      deliveries: [],
      observedThroughEntry: 2,
    })
  })

  it('omits recursively empty deliveries, preserves false and zero, and advances silent actors independently', () => {
    const log = stream()
    const bob = log.observe('bob')
    expect(bob).toMatchObject({ deliveries: [], more: false, observedThroughEntry: 0 })
    const empty = [null, ' \t', [], {}, { nested: [null, {}, ['  ']] }]
    log.append(frame(1), [...empty.map(value => message('bob', value)), message('alice', 0), message('alice', false)])
    log.append(sealed(1))
    expect(log.observe('bob', { after: bob.cursor })).toMatchObject({
      deliveries: [],
      more: false,
      observedThroughEntry: 2,
    })
    const alice = log.observe('alice')
    expect(alice.deliveries).toEqual([
      { source: 'message', content: 0 },
      { source: 'message', content: false },
    ])
    log.append(frame(2), [message('bob', 'private')])
    expect(log.observe('alice', { after: alice.cursor })).toMatchObject({
      deliveries: [],
      more: false,
      observedThroughEntry: 3,
    })
    expect(() => log.observe('unknown')).toThrow(fault('UNKNOWN_ACTOR'))
  })
})

describe('EnvironmentStream pagination', () => {
  it('holds both read ceilings across appends and advances only past fully delivered entries', () => {
    const log = stream()
    const empty = log.result()
    log.append(frame(1))
    log.append(frame(2), [message('alice', 'a'), message('bob', 'private'), message('alice', 'b')])
    log.append(sealed(2))
    const first = log.result({ after: empty.cursor, limit: 1 })
    const seen = log.observe('alice', { limit: 1 })
    expect(first.entries.map(row => row.entry)).toEqual([1])
    expect(first.more).toBe(true)
    expect(seen).toMatchObject({ deliveries: [{ content: 'a' }], more: true, observedThroughEntry: 1 })

    log.append(frame(3), [message('alice', 'c')])
    const rest = log.result({ after: first.cursor })
    const remaining = log.observe('alice', { after: seen.cursor })
    expect(rest.entries.map(row => row.entry)).toEqual([2, 3])
    expect(rest.more).toBe(false)
    expect(remaining).toMatchObject({ deliveries: [{ content: 'b' }], more: false, observedThroughEntry: 3 })
    expect(log.result({ after: rest.cursor }).entries.map(row => row.entry)).toEqual([4])
    expect(log.observe('alice', { after: remaining.cursor })).toMatchObject({
      deliveries: [{ content: 'c' }],
      more: false,
      observedThroughEntry: 4,
    })
  })

  it('keeps a byte-limited continuation stable as live usage grows from 3 to 100 rounds', () => {
    const log = stream()
    const round = (n: number) => {
      log.count('cycles')
      log.append(frame(n))
      log.append(sealed(n))
    }
    for (let n = 1; n <= 3; n++) round(n)
    const after = log.result({ limit: 2 }).cursor
    const remaining = log.result({ after })
    expect(remaining.entries.map(row => row.entry)).toEqual([3, 4, 5, 6])
    const options = { after, maxBytes: bytes(remaining) }
    const page = log.result(options)
    const tailOptions = { ...options, after: page.cursor }
    const tail = log.result(tailOptions)
    expect([...page.entries, ...tail.entries]).toEqual(remaining.entries)
    for (let n = 4; n <= 100; n++) {
      round(n)
      const replay = log.result(options)
      expect(replay).toEqual({ ...page, usage: log.usage })
      expect(bytes(replay)).toBeLessThanOrEqual(options.maxBytes)
      expect(log.result(tailOptions)).toEqual({ ...tail, usage: log.usage })
    }
    expect(page).toMatchObject({ entries: [{ entry: 3 }, { entry: 4 }], more: true, usage: { cycles: 3 } })
    expect(tail).toMatchObject({ entries: [{ entry: 5 }, { entry: 6 }], more: false })
    expect(log.usage.cycles).toBe(100)
  })

  it('counts the entire UTF-8 page including cursor, metadata, delimiters and baseline', () => {
    const log = stream({ title: '开局🌙' })
    log.append(frame(1), [message('player', '第一条')])
    log.append(frame(2), [message('player', '第二条')])
    const result = log.result()
    expect(log.result({ maxBytes: bytes(result) })).toEqual(result)
    expect(log.result({ maxBytes: bytes(result) - 1 })).toMatchObject({ entries: [{ entry: 1 }], more: true })
    const observation = log.observe('player')
    expect(log.observe('player', { maxBytes: bytes(observation) })).toEqual(observation)
    expect(log.observe('player', { maxBytes: bytes(observation) - 1 })).toMatchObject({
      deliveries: [{ content: '第一条' }],
      more: true,
      observedThroughEntry: 1,
    })
  })

  it('makes progress with a single oversized record, baseline or delivery', () => {
    const log = stream('超大基线')
    log.append(frame(1), [message('player', 'a'), message('player', 'b')])
    log.append(sealed(1))
    const first = log.result({ maxBytes: 1 })
    expect(first).toMatchObject({ entries: [{ entry: 1 }], more: true })
    expect(log.result({ after: first.cursor, maxBytes: 1 })).toMatchObject({ entries: [{ entry: 2 }], more: false })
    const initial = log.observe('player', { maxBytes: 1 })
    expect(initial).toMatchObject({ baseline: '超大基线', deliveries: [], more: true, observedThroughEntry: 0 })
    const next = log.observe('player', { after: initial.cursor, maxBytes: 1 })
    expect(next).not.toHaveProperty('baseline')
    expect(next).toMatchObject({ deliveries: [{ content: 'a' }], more: true, observedThroughEntry: 0 })
    expect(log.observe('player', { after: next.cursor, maxBytes: 1 })).toMatchObject({
      deliveries: [{ content: 'b' }],
      more: false,
      observedThroughEntry: 2,
    })
  })

  it('validates page sizes and binds cursors to the interface, actor and instance incarnation', () => {
    const log = stream()
    expect(log.result({ limit: 500 })).toMatchObject({ entries: [], more: false })
    for (const limit of [0, 1.5, 501])
      expect(() => log.result({ limit })).toThrow(fault('INVALID_FIELD', { pointer: '/params/limit' }))
    expect(log.result({ maxBytes: DEFAULT_PAGE_MAX_BYTES })).toEqual(log.result())
    expect(log.observe('alice', { maxBytes: DEFAULT_PAGE_MAX_BYTES })).toEqual(log.observe('alice'))
    for (const maxBytes of [0, 1.5, Infinity, DEFAULT_PAGE_MAX_BYTES + 1]) {
      expect(() => log.result({ maxBytes })).toThrow(fault('INVALID_FIELD', { pointer: '/params/maxBytes' }))
      expect(() => log.observe('alice', { maxBytes })).toThrow(fault('INVALID_FIELD', { pointer: '/params/maxBytes' }))
    }
    const result = log.result().cursor
    const alice = log.observe('alice').cursor
    const invalid = fault('INVALID_CURSOR', { pointer: '/params/after' })
    for (const after of ['', '0', '0.0', 'x'.repeat(101), result + 'x', alice]) {
      expect(() => log.result({ after })).toThrow(invalid)
    }
    expect(() => log.observe('alice', { after: result })).toThrow(invalid)
    expect(() => log.observe('bob', { after: alice })).toThrow(invalid)
    for (const other of [stream(undefined, 'other'), stream()]) {
      expect(() => other.result({ after: result })).toThrow(invalid)
      expect(() => other.observe('alice', { after: alice })).toThrow(invalid)
    }
  })
})

describe('EnvironmentStream release', () => {
  it('releases only complete rounds, preserves the exact boundary and expires older cursors', () => {
    const log = stream()
    expect(log.ack(0)).toBe(0)
    log.append(frame(1), [message('alice', 'a'), message('bob', 'b'), message('alice', 'c')])
    const oldResult = log.result()
    const oldAlice = log.observe('alice', { limit: 1 })
    const boundary = log.append(sealed(1))
    const atBoundary = log.result()
    const silent = log.observe('player')
    log.append(frame(2), [message('alice', 'd'), message('bob', 'e')])
    const second = log.append(sealed(2))
    const continuation = log.observe('alice', { limit: 2 })
    expect(continuation).toMatchObject({ more: true, observedThroughEntry: boundary })
    const usage = log.usage
    for (const through of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => log.ack(through)).toThrow(fault('INVALID_FIELD', { pointer: '/params/throughEntry' }))
    }
    for (const through of [1, 3, 5]) expect(() => log.ack(through)).toThrow(fault('ROUND_NOT_SEALED'))
    expect(log.releasedThrough).toBe(0)
    expect(log.ack(boundary)).toBe(boundary)
    expect(log.ack(boundary)).toBe(boundary)
    expect(log.releasedThrough).toBe(boundary)
    const expired = fault('CURSOR_EXPIRED', { releasedThrough: boundary })
    expect(() => log.result({ after: oldResult.cursor })).toThrow(expired)
    expect(() => log.observe('alice', { after: oldAlice.cursor })).toThrow(expired)
    const retained = log.result({ after: 0 })
    expect(retained.entries.map(row => row.entry)).toEqual([3, 4])
    expect(log.result({ after: atBoundary.cursor })).toEqual(retained)
    expect(log.observe('alice', { after: continuation.cursor })).toEqual(log.observe('alice', { after: 0 }))
    expect(log.observe('alice').deliveries).toEqual([{ source: 'message', content: 'd' }])
    expect(log.observe('bob').deliveries).toEqual([{ source: 'message', content: 'e' }])
    expect(log.observe('player', { after: silent.cursor })).toMatchObject({
      deliveries: [],
      observedThroughEntry: second,
    })
    expect(() => log.append(settled)).toThrow(fault('UNVERIFIED_TRANSACTION'))
    expect(log.ack(second)).toBe(second)
    expect(log.ack(boundary)).toBe(second)
    expect(log.result()).toMatchObject({ entries: [], more: false, usage })
    expect(log.observe('alice')).toMatchObject({ deliveries: [], observedThroughEntry: second })
    expect(log.append(frame(3), [message('alice', 'new')])).toBe(5)
    expect(log.observe('alice').deliveries).toEqual([{ source: 'message', content: 'new' }])
    expect(log.traceBytes).toBe(usage.traceBytes + bytes({ ...frame(3), entry: 5 }))
  })
})
