import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import golden from '../../test-fixtures/world-json-v1-golden.json' with { type: 'json' }
import {
  VersionedRegistry,
  WorldError,
  assertProtocolString,
  brandId,
  canonicalizeWorldJson,
  compareWorldText,
  createErrorEnvelope,
  deterministicId,
  failWorld,
  hashWorldJson,
  worldAddressKey,
  type WorldJsonValue,
} from './index.ts'

describe('world-json/v1', () => {
  it('matches the versioned cross-platform byte and domain hash fixture', () => {
    expect(golden).toMatchObject({ fixtureVersion: 1, canonicalVersion: 'world-json/v1' })
    for (const fixture of golden.cases) {
      expect(Buffer.from(canonicalizeWorldJson(fixture.value as WorldJsonValue)).toString('hex'), fixture.name).toBe(
        fixture.expectedUtf8Hex,
      )
      expect(hashWorldJson(fixture.kind, fixture.value as WorldJsonValue), fixture.name).toBe(fixture.expectedHash)
    }
  })

  it('canonicalizes supported values without Unicode normalization', () => {
    const nullPrototype = Object.assign(Object.create(null) as Record<string, WorldJsonValue>, { z: 2, a: 1 })
    expect(
      Buffer.from(
        canonicalizeWorldJson({ é: 'é', arr: [true, false, null, 1, '😀'], a: 'e\u0301', object: nullPrototype }),
      ).toString(),
    ).toBe('{"a":"é","arr":[true,false,null,1,"😀"],"object":{"a":1,"z":2},"é":"é"}')
    expect(hashWorldJson('text', 'é')).not.toBe(hashWorldJson('text', 'e\u0301'))
    expect(hashWorldJson('left', 1)).not.toBe(hashWorldJson('right', 1))
    expect(deterministicId('thing', { a: 1 })).toMatch(/^thing:[0-9a-f]{24}$/)
  })

  it('reuses only immutable records and preserves the exact ordered envelope across replacements and removals', () => {
    const kind = 'turn-visible-state'
    const one = Object.freeze({ id: '一', value: Object.freeze({ text: '雪🌠\n"' }) })
    const two = Object.freeze({ id: '二', value: Object.freeze({ text: 'reply' }) })
    const updated = Object.freeze({ ...one, value: two.value })
    const check = (observations: readonly WorldJsonValue[]) => {
      const value = { view: { observations: Object.freeze(observations) } }
      const digest = hashWorldJson(kind, value)
      expect(digest).toBe(hashWorldJson(kind, structuredClone(value)))
      return digest
    }
    const initial = check([one, two])
    expect(check([one, two])).toBe(initial)
    expect(check([two, one])).not.toBe(initial)
    expect(check([updated, two])).not.toBe(initial)
    expect(check([two])).not.toBe(initial)
    const nested = { text: 'old' }
    const shallow = Object.freeze({ nested })
    const old = check([shallow])
    nested.text = 'new'
    expect(check([shallow])).not.toBe(old)
    const unstable = Object.freeze(Object.defineProperty([], '0', { get: () => nested.text }))
    const withGetter = Object.freeze([Object.freeze({ unstable })])
    const first = hashWorldJson(kind, withGetter)
    nested.text = 'changed'
    expect(hashWorldJson(kind, withGetter)).not.toBe(first)
    const cycle: Record<string, WorldJsonValue> = {}
    cycle.self = cycle
    expect(() => hashWorldJson(kind, Object.freeze([Object.freeze(cycle)]))).toThrow('cycles')
  })

  it('does not cache a stale value when a nested getter replaces itself and freezes its array', () => {
    const nested = [1]
    Object.defineProperty(nested, '0', {
      get() {
        Object.defineProperty(nested, '0', { value: 2 })
        Object.freeze(nested)
        return 1
      },
    })
    const rows = Object.freeze([Object.freeze({ nested })])
    const encode = () => Buffer.from(canonicalizeWorldJson(rows)).toString()
    expect(encode()).toBe('[{"nested":[1]}]')
    expect(encode()).toBe('[{"nested":[2]}]')
  })

  it('keeps cold and warm WorldJson errors identical for non-data records and sparse or cyclic arrays', () => {
    const cycle: unknown[] = []
    cycle.push(cycle)
    const getter = Object.defineProperty({}, 'text', { enumerable: true, get: () => 'x' })
    const invalid = [
      [new Date(), 'prototype'],
      [new Map(), 'prototype'],
      [new Set(), 'prototype'],
      [Object.defineProperty({}, 'hidden', { value: 1 }), 'enumerable'],
      [getter, 'enumerable'],
      [{ [Symbol('hidden')]: 1 }, 'symbol'],
      [Array(2), 'holes'],
      [cycle, 'cycles'],
    ] as const
    const valid = Object.freeze(Object.assign(Object.create(null), { ok: 1 }))
    for (const [child, message] of invalid) {
      const row = Object.freeze({ child: Object.freeze(child) }) as unknown as WorldJsonValue
      for (const input of [[valid, row], Object.freeze([valid, row]), Object.freeze([valid, row])]) {
        expect(() => canonicalizeWorldJson(input)).toThrow(TypeError)
        expect(() => hashWorldJson('nested', input)).toThrow(message)
      }
    }
    const proxy = Proxy.revocable(Object.freeze({ text: 'initial' }), {})
    const record = Object.freeze({ item: proxy.proxy })
    const warm = Object.freeze([record])
    expect(hashWorldJson('proxy', warm)).toBe(hashWorldJson('proxy', [record]))
    proxy.revoke()
    expect(() => canonicalizeWorldJson(warm)).toThrow(TypeError)
    expect(() => hashWorldJson('proxy', warm)).toThrow(TypeError)
    const list = Object.freeze(
      Object.defineProperty([1], 'ignored', {
        get: () => {
          throw new Error('extra property')
        },
      }),
    )
    expect(hashWorldJson('array', Object.freeze([Object.freeze({ list })]))).toBe(
      hashWorldJson('array', [{ list: [1] }]),
    )
  })

  it('hashes long UTF-8 text as the exact canonical envelope and rejects malformed keys, values and domains', () => {
    const kind = '对话🌠/v1'
    const text = '台词🍵\n"\\\u0000e\u0301'.repeat(4000)
    const value = { [kind]: [text, { [text]: '尾' }] }
    const bytes = canonicalizeWorldJson({ kind, hashVersion: 1, value })
    expect(hashWorldJson(kind, value)).toBe('sha256:' + createHash('sha256').update(bytes).digest('hex'))
    expect(() => hashWorldJson(kind, { [text + '\udc00']: 0 })).toThrow('low surrogate')
    expect(() => hashWorldJson(kind, [text + '\ud800'])).toThrow('high surrogate')
    expect(() => hashWorldJson(kind + '\ud800x\udc00', value)).toThrow('high surrogate')
  })

  it('orders domain text by raw UTF-16 code units without locale or normalization', () => {
    const values = ['Ａ', '\uE000', '😀', '𐀀', '中', 'é', 'e\u0301', 'a']
    expect(values.sort(compareWorldText)).toEqual(['a', 'e\u0301', 'é', '中', '𐀀', '😀', '\uE000', 'Ａ'])
    expect(compareWorldText('same', 'same')).toBe(0)
    expect(compareWorldText('z', 'a')).toBeGreaterThan(0)
    expect(compareWorldText('a', 'z')).toBeLessThan(0)
    expect(hashWorldJson('utf16-domain-order/v1', values)).toBe(
      'sha256:649fb99feda653b31c092f5a094c283d6e2f80dc6452e94486071e01d433618d',
    )
  })

  it.each([
    -0,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    undefined,
    1n,
    Symbol('value'),
    () => undefined,
    new Date(0),
  ])('rejects an unsupported value: %s', value => {
    expect(() => canonicalizeWorldJson(value as WorldJsonValue)).toThrow(TypeError)
  })

  it('rejects invalid object, array, cycle, and Unicode representations', () => {
    const cycle: Record<string, WorldJsonValue> = {}
    cycle.self = cycle
    expect(() => canonicalizeWorldJson(cycle)).toThrow('cycles')
    const sparse = Array.from({ length: 2 }) as WorldJsonValue[]
    delete sparse[0]
    expect(() => canonicalizeWorldJson(sparse)).toThrow('holes')
    const symbolObject = { value: 1 } as Record<PropertyKey, unknown>
    symbolObject[Symbol('hidden')] = 2
    expect(() => canonicalizeWorldJson(symbolObject as WorldJsonValue)).toThrow('symbol')
    const accessor = {}
    Object.defineProperty(accessor, 'value', { enumerable: true, get: () => 1 })
    expect(() => canonicalizeWorldJson(accessor as WorldJsonValue)).toThrow('data properties')
    const hidden = {}
    Object.defineProperty(hidden, 'value', { enumerable: false, value: 1 })
    expect(() => canonicalizeWorldJson(hidden as WorldJsonValue)).toThrow('data properties')
    expect(() => canonicalizeWorldJson('\ud800')).toThrow('high surrogate')
    expect(() => canonicalizeWorldJson('\udc00')).toThrow('low surrogate')
    expect(() => canonicalizeWorldJson({ ['\ud800']: 1 })).toThrow('high surrogate')
  })
})

describe('identifiers, errors, and registries', () => {
  it('validates opaque ids and addresses', () => {
    const address = {
      tenantId: brandId('tenant', 'TenantId'),
      worldId: brandId('world', 'WorldId'),
      branchId: brandId('main', 'BranchId'),
    }
    expect(worldAddressKey(address)).toBe('tenant\u001fworld\u001fmain')
    expect(() => brandId('', 'TenantId')).toThrow()
    expect(() => brandId(' padded ', 'TenantId')).toThrow()
    expect(() => brandId('tenant\u001fworld', 'TenantId')).toThrow('control characters')
    expect(() => brandId('line\nbreak', 'WorldId')).toThrow('control characters')
    expect(() => brandId('delete\u007f', 'BranchId')).toThrow('control characters')
    expect(assertProtocolString('关联:正常', 'correlationId')).toBe('关联:正常')
    expect(() => assertProtocolString('round\u0000hidden', 'idempotencyKey')).toThrow('control characters')
  })

  it('creates stable error envelopes and typed errors', () => {
    const minimal = createErrorEnvelope({
      errorCode: 'INVALID_REQUEST',
      category: 'admission',
      message: 'invalid',
      retryable: false,
      correlationId: 'correlation',
    })
    expect(minimal.errorId).toBe('error:correlation:INVALID_REQUEST')
    const address = {
      tenantId: brandId('tenant', 'TenantId'),
      worldId: brandId('world', 'WorldId'),
      branchId: brandId('main', 'BranchId'),
    }
    const complete = createErrorEnvelope({
      errorId: 'explicit',
      errorCode: 'WORLD_COMMIT_FAILED',
      category: 'persistence',
      message: 'failed',
      retryable: true,
      correlationId: 'correlation',
      address,
      roundId: brandId('round', 'InteractionRoundId'),
      details: { value: 1 },
      causedByErrorId: 'previous',
    })
    expect(new WorldError(complete)).toMatchObject({ name: 'WorldError', envelope: complete, message: 'failed' })
    expect(() =>
      failWorld({
        errorCode: minimal.errorCode,
        category: minimal.category,
        message: minimal.message,
        retryable: minimal.retryable,
        correlationId: minimal.correlationId,
      }),
    ).toThrow(WorldError)
  })

  it('freezes sorted exact-version registries', () => {
    const registry = new VersionedRegistry('event')
    const hashA = hashWorldJson('schema', { a: 1 })
    const hashB = hashWorldJson('schema', { b: 1 })
    registry.register({ name: 'z', version: 1, schemaHash: hashB })
    registry.register({ name: 'a', version: 2, schemaHash: hashA })
    registry.register({ name: 'a', version: 1, schemaHash: hashA })
    expect(registry.get('a', 1)?.schemaHash).toBe(hashA)
    expect(registry.get('missing', 1)).toBeUndefined()
    const frozen = registry.freeze()
    expect(frozen.manifest.definitions.map(value => `${value.name}@${value.version}`)).toEqual(['a@1', 'a@2', 'z@1'])
    expect(frozen.hash).toMatch(/^sha256:/)
    expect(() => registry.register({ name: 'later', version: 1, schemaHash: hashA })).toThrow('frozen')

    const duplicate = new VersionedRegistry('action')
    duplicate.register({ name: 'same', version: 1, schemaHash: hashA })
    expect(() => duplicate.register({ name: 'same', version: 1, schemaHash: hashA })).toThrow('duplicate')
    expect(() => new VersionedRegistry('rule').register({ name: 'bad', version: 0, schemaHash: hashA })).toThrow(
      TypeError,
    )
    expect(() =>
      new VersionedRegistry('projection').register({ name: 'bad', version: 1.5, schemaHash: hashA }),
    ).toThrow(TypeError)
    const reverseComparison = new VersionedRegistry('event')
    reverseComparison.register({ name: 'a', version: 1, schemaHash: hashA })
    reverseComparison.register({ name: 'z', version: 1, schemaHash: hashB })
    expect(reverseComparison.freeze().manifest.definitions.map(value => value.name)).toEqual(['a', 'z'])
  })
})
