import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PAGE_MAX_BYTES,
  EnvironmentFault,
  MAX_RAW_ARGUMENTS_LENGTH,
  MAX_REQUEST_BYTES,
  type EnvironmentInput,
  type EnvironmentMethod,
  type EnvironmentParams,
  type EnvironmentPending,
  type EnvironmentReply,
  type EnvironmentSnapshotRef,
} from '../../apps/host/src/simulation/environment/protocol.ts'
import {
  decodeEnvironmentRequest,
  environmentMethods,
  inspectEnvironmentRequest,
} from '../../apps/host/src/simulation/environment/validate.ts'

const digest = 'sha256:' + 'a'.repeat(64)
const snapshot = {
  id: 'save-1',
  publicationId: 'ede48aff-bfeb-4c72-be21-e5dd9ef77cfc',
  format: 'perspectra/env-snapshot/v1',
  digest,
  prefixDigest: digest,
  producerEngineDigest: digest,
} satisfies EnvironmentSnapshotRef
const target = { instance: 'instance-a', generation: 1 }
const handle = { ...target, branch: 'main', revision: 0, headSeq: 12, headHash: 'head-12' }
const actorId = 'character:cheng'
const pending: EnvironmentPending = {
  pointRef: 'point-1',
  step: { branch: 'main', stepId: 's1' },
  at: { actorId, activation: 1, window: 1, attempt: 1 },
  schemaDigest: digest,
}
const reflection: EnvironmentPending = { ...pending, at: { ...pending.at, purpose: 'reflection' } }
const clock = { mode: 'virtual', epochUtc: '2030-01-01T00:00:00Z', tickMs: 1 } as const
const plugin = { id: 'dice', version: '1', artifactDigest: digest, configDigest: digest }
const create = {
  createSeq: 1,
  pack: {
    id: 'campus',
    version: '1',
    sourceSchemaVersion: 'worldpack-source/v5',
    packHash: digest,
    exportDigest: digest,
    engineDigest: digest,
    plugins: [plugin],
  },
  start: {},
  protocols: { default: 'native_multi' },
  determinism: { profile: 'recorded', generator: 'splitmix64/v1', seed: '0000000000000042', clock },
} satisfies EnvironmentParams<'create'>
const valid = {
  describe: {},
  list: {},
  create,
  read: { handle },
  freeze: { target: { ...target, advanceRequestId: 'run-1' } },
  stop: { target },
  observe: { handle, perspective: actorId, after: 0, limit: 1 },
  options: { handle, actorId },
  tools: { handle, actorId, pointRef: pending.pointRef },
  submit: { expected: handle, proposal: { kind: 'player', id: 's1', input: { say: '我们从哪儿开始找？🧭' } } },
  advance: { expected: handle, to: { unit: 'round' }, includePrepared: true },
  result: { handle },
  diff: { handle, afterFrame: 0, throughFrame: 3 },
  ack: { expected: handle, throughEntry: 0 },
  'snapshot.save': { expected: handle, id: snapshot.id },
  'snapshot.list': { after: 'cursor', limit: 500, maxBytes: 4096 },
  fork: { expected: handle, route: 'branch-a' },
  'snapshot.drop': { snapshot },
} satisfies { [M in EnvironmentMethod]: EnvironmentParams<M> }

function request(method: string, params: unknown) {
  return { requestId: 'req-1', projectId: 'project-a', method, params }
}
function player(input: unknown) {
  return request('submit', { expected: handle, proposal: { kind: 'player', id: 's1', input } })
}
function stub(reply: unknown, point = pending) {
  return request('submit', { expected: handle, proposal: { kind: 'stub', pending: point, reply } })
}
function accepts(value: unknown, expected: unknown = value) {
  expect(inspectEnvironmentRequest(value)).toStrictEqual(expected)
  expect(decodeEnvironmentRequest(Buffer.from(JSON.stringify(value)))).toStrictEqual(expected)
}
function fault(run: () => unknown, code: string, pointer: string | RegExp) {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(EnvironmentFault)
    expect(error).toMatchObject({
      diagnostic: {
        layer: code === 'PROTOCOL_MISMATCH' ? 'tool-protocol' : 'schema',
        code,
        pointer: typeof pointer === 'string' ? pointer : expect.stringMatching(pointer),
        retryable: false,
      },
    })
    return
  }
  expect.fail('Expected ' + code + ' at ' + pointer)
}
function rejects(value: unknown, pointer: string | RegExp, code = 'INVALID_FIELD') {
  fault(() => inspectEnvironmentRequest(value), code, pointer)
  fault(() => decodeEnvironmentRequest(JSON.stringify(value)), code, pointer)
}

describe('environment request contracts', () => {
  it('advertises exactly the 18 methods and permits discovery before project binding', () => {
    expect(environmentMethods).toHaveLength(18)
    expect([...environmentMethods].sort()).toEqual(Object.keys(valid).sort())
    accepts({ requestId: 'hello', method: 'describe', params: {} })
  })
  it.each(environmentMethods)('accepts %s on both paths and closes its envelope', method => {
    const params = valid[method]
    accepts(request(method, params))
    rejects(request(method, { ...params, budget: { frames: 1 } }), '/params/budget')
    if (method !== 'describe') rejects({ requestId: 'req-1', method, params }, '/projectId')
  })
  it.each(['snapshot.load', 'case.put', 'constructor', 'toString'])('rejects unknown method %s', method => {
    rejects(request(method, { snapshot }), '/method', 'UNKNOWN_METHOD')
  })
  it('enforces distinct read, write, freeze and stop identities', () => {
    rejects(request('read', { handle: target }), '/params/handle/branch')
    rejects(request('ack', { expected: { ...handle, generation: 0 }, throughEntry: 0 }), '/params/expected/generation')
    rejects(request('stop', valid.freeze), '/params/target/advanceRequestId')
    rejects(request('freeze', valid.stop), '/params/target/advanceRequestId')
    rejects(request('freeze', { target: { ...target, advanceRequestId: '' } }), '/params/target/advanceRequestId')
    rejects(request('stop', { target: { ...target, revision: 0 } }), '/params/target/revision')
    rejects({ ...request('list', {}), 'extra~/field': true }, '/extra~0~1field')
  })
  it('requires real character identifiers, point references and a complete decision boundary', () => {
    rejects(request('observe', { ...valid.observe, perspective: 'omniscient' }), '/params/perspective')
    rejects(request('options', { handle, actorId: 'player' }), '/params/actorId')
    rejects(request('tools', { ...valid.tools, pointRef: '' }), '/params/pointRef')
    for (const to of [
      { unit: 'frame' },
      { unit: 'decision', edge: 'before', actorId },
      { unit: 'decision', edge: 'after' },
    ])
      accepts(request('advance', { expected: handle, to }))
    for (const to of [{ unit: 'decision' }, { unit: 'frame', actorId }, { unit: 'tick' }])
      rejects(request('advance', { expected: handle, to }), /^\/params\/to\//)
  })
})

describe('creation and snapshot identity', () => {
  it('allows separate start overrides and restore by full publication reference', () => {
    accepts(
      request('create', {
        ...create,
        title: '开局',
        mind: 'move-habits',
        protocols: {
          default: 'batch_single',
          characters: { [actorId]: 'legacy_single', 'character:other': 'native_multi' },
        },
        start: { scenes: { [actorId]: 'school' }, status: { public: { day: 1 } }, skipAutoStart: ['club'] },
      }),
    )
    accepts(request('create', { ...create, start: { snapshot }, mind: 'reflect' }))
    rejects(request('create', { ...create, start: { snapshot, scenes: {} } }), /^\/params\/start\//)
    rejects(request('fork', { ...valid.fork, snapshot }), '/params/snapshot')
    rejects(request('snapshot.save', { expected: handle, id: '../save' }), '/params/id')
    accepts(request('snapshot.save', { expected: handle, id: 'A'.repeat(80), title: '夜班' }))
    rejects(request('snapshot.save', { expected: handle, id: 'A'.repeat(81) }), '/params/id')
    rejects(request('snapshot.save', { expected: handle, id: 'ok', title: '' }), '/params/title')
  })
  it.each([
    { id: snapshot.id, digest },
    { id: snapshot.id, publicationId: snapshot.publicationId, digest },
    { ...snapshot, id: 'a'.repeat(81) },
    { ...snapshot, format: 'perspectra/env-snapshot/v2' },
    { ...snapshot, publicationId: 'ede48aff-bfeb-1c72-be21-e5dd9ef77cfc' },
    { ...snapshot, publicationId: 'ede48aff-bfeb-4c72-1e21-e5dd9ef77cfc' },
    { ...snapshot, prefixDigest: '' },
    { ...snapshot, producerEngineDigest: 'bad' },
    { ...snapshot, publicationId: '' },
    { ...snapshot, digest: 'wrong' },
    { ...snapshot, path: './file' },
  ])('rejects incomplete, malformed or path-based snapshot references %#', bad => {
    rejects(request('snapshot.drop', { snapshot: bad }), /^\/params\/snapshot\//)
    rejects(request('create', { ...create, start: { snapshot: bad } }), /^\/params\/start\/snapshot\//)
  })
  it('checks sequence, plugin digest, configured protocols and recorded determinism', () => {
    rejects(request('create', { ...create, createSeq: 0 }), '/params/createSeq')
    const { engineDigest, ...noEngine } = create.pack
    const { configDigest, ...noConfig } = plugin
    expect([engineDigest, configDigest]).toEqual([digest, digest])
    rejects(request('create', { ...create, pack: noEngine }), '/params/pack/engineDigest')
    rejects(
      request('create', { ...create, pack: { ...create.pack, plugins: [noConfig] } }),
      '/params/pack/plugins/0/configDigest',
    )
    const pack = { ...create.pack, plugins: [{ ...plugin, configDigest: 'invalid' }] }
    rejects(request('create', { ...create, pack }), '/params/pack/plugins/0/configDigest')
    rejects(request('create', { ...create, protocols: { default: 'reflection' } }), '/params/protocols/default')
    rejects(
      request('create', { ...create, protocols: { characters: { npc: 'native_multi' } } }),
      /^\/params\/protocols\/characters/,
    )
    for (const [key, value] of Object.entries({ seed: 'ABCDEF0123456789', generator: 'random', profile: 'strict' })) {
      const determinism = { ...create.determinism, [key]: value }
      rejects(request('create', { ...create, determinism }), '/params/determinism/' + key)
    }
  })
  it('canonicalizes omitted and empty protocol settings on both paths without mutating the caller', () => {
    const { protocols, ...implicit } = create
    expect(protocols.default).toBe('native_multi')
    const expected = request('create', create)
    accepts(request('create', implicit), expected)
    accepts(request('create', { ...create, protocols: {} }), expected)
    const characters = { [actorId]: 'legacy_single' }
    const input = { ...create, protocols: { characters } }
    accepts(request('create', input), request('create', { ...create, protocols: { ...protocols, characters } }))
    expect(input.protocols).toStrictEqual({ characters })
    rejects(request('create', { ...create, protocols: { actors: characters } }), '/params/protocols/actors')
  })
  it('requires a real UTC instant with millisecond precision and a positive virtual tick', () => {
    const withClock = (fields: object) =>
      request('create', {
        ...create,
        determinism: { ...create.determinism, clock: { ...clock, ...fields } },
      })
    accepts(withClock({ epochUtc: '2032-02-29T12:34:56.789Z' }))
    for (const epochUtc of [
      '2030-02-29T00:00:00Z',
      '2030-01-01T00:00:00+00:00',
      '2030-01-01T00:00:00.1234Z',
      '2030-01-01T24:00:00Z',
    ])
      rejects(withClock({ epochUtc }), '/params/determinism/clock/epochUtc')
    rejects(withClock({ mode: 'wall' }), '/params/determinism/clock/mode')
    rejects(withClock({ tickMs: 0 }), '/params/determinism/clock/tickMs')
  })
})

describe('player and decision proposals', () => {
  const inputs: EnvironmentInput[] = [
    { move: 'location:library' },
    {
      interact: 'borrow',
      target: 'book',
      select: { version: 1, targetKind: 'item', fixed: { shelf: 2 } },
      arguments: { count: 1 },
    },
    { activity: 'club', operation: 'start', parameters: { npcIds: [actorId] } },
    { activity: 'club', operation: 'retry' },
    { wait: true },
    { board: 'club', operation: 'read' },
    { board: 'club', operation: 'enroll' },
    { board: 'club', operation: 'withdraw' },
  ]
  it.each(inputs)('preserves the player selector %j', input => accepts(player(input)))
  it.each([
    { say: 'hi', move: 'home' },
    { say: 'hi', target: actorId },
    { narration: 'hi' },
    { wait: false },
    { board: 'club', operation: 'delete' },
    { board: '', operation: 'read' },
    { activity: 'club', retry: true },
  ])('rejects unsupported player input %j', input => rejects(player(input), /^\/params\/proposal\/input\//))

  const structured = { mode: 'structured', protocol: 'native_multi' } as const
  const model = { mode: 'model', protocol: 'native_multi' } as const
  const move = { kind: 'move', locationId: 'location:library' } as const
  const replies: EnvironmentReply[] = [
    {
      ...structured,
      calls: [
        { kind: 'query', name: 'recall', arguments: { text: '书' } },
        { kind: 'tool', name: 'speak', arguments: { text: '走吧' } },
        {
          kind: 'operation',
          interact: 'read',
          target: 'book',
          select: { version: 1, activity: { key: 'club', phase: 'open', port: 'read' } },
          arguments: {},
        },
        move,
      ],
    },
    { ...structured, protocol: 'batch_single', calls: [move, move] },
    { ...structured, protocol: 'legacy_single', calls: [move] },
    { ...structured, abstain: true },
    {
      ...model,
      content: '我去看看。',
      toolCalls: [
        { name: 'interact', callId: 'a', arguments: { choice: 1, arguments: {} } },
        { name: 'unknown', callId: 'b', rawArguments: '{"bad":1,"bad":2,"unfinished":' },
      ],
    },
    {
      ...model,
      protocol: 'batch_single',
      toolCalls: [{ name: 'submit_actions', arguments: { abstain: true, ops: [] } }],
    },
    {
      ...model,
      protocol: 'legacy_single',
      toolCalls: [{ name: 'submit_actions', arguments: { decision: 'abstain' } }],
    },
    { ...model, abstain: true },
  ]
  it.each(replies)('preserves $mode $protocol output and call order %#', reply => accepts(stub(reply)))
  it('allows empty calls on abstention but rejects a simultaneous tool invocation', () => {
    accepts(stub({ ...model, abstain: true, toolCalls: [] }))
    accepts(stub({ ...model, abstain: false, toolCalls: [{ name: 'move' }] }))
    rejects(stub({ ...model, abstain: true, toolCalls: [{ name: 'move' }] }), '/params/proposal/reply/toolCalls')
  })
  it('keeps structured calls separate from model envelopes and requires complete pending identity', () => {
    for (const reply of [
      { protocol: 'native_multi', abstain: true },
      { ...structured, toolCalls: [{ name: 'move' }] },
      { ...structured, calls: [] },
      { ...structured, protocol: 'legacy_single', calls: [move, move] },
      { ...model, calls: [move] },
      { ...model, toolCalls: [{ name: 'move', arguments: {}, rawArguments: '{' }] },
      { ...model, toolCalls: [{ name: 'move', arguments: [] }] },
    ])
      rejects(stub(reply), /^\/params\/proposal\/reply\//)
    for (const key of Object.keys(pending)) {
      const partial = Object.fromEntries(Object.entries(pending).filter(([name]) => name !== key))
      rejects(
        request('submit', { expected: handle, proposal: { kind: 'stub', pending: partial, reply: model } }),
        '/params/proposal/pending/' + key,
      )
    }
    rejects(stub(model, { ...pending, at: { ...pending.at, attempt: 0 } }), '/params/proposal/pending/at/attempt')
  })
  it('allows raw malformed arguments through the inclusive text limit', () => {
    const raw = (rawArguments: string) => stub({ ...model, toolCalls: [{ name: 'move', rawArguments }] })
    const atLimit = '{'.repeat(MAX_RAW_ARGUMENTS_LENGTH)
    accepts(raw(atLimit))
    rejects(raw(atLimit + '{'), '/params/proposal/reply/toolCalls/0/rawArguments')
  })
  it('accepts a structured habit or abstention and leaves complete model output to the reflection provider', () => {
    const habit = {
      habitId: 'visit',
      version: 1,
      summary: '去图书馆',
      evidenceContains: '借书',
      destination: 'location:library',
      trigger: { period: 'day' },
    }
    accepts(stub({ ...structured, protocol: 'reflection', habit }, reflection))
    accepts(stub({ ...structured, protocol: 'reflection', abstain: true }, reflection))
    const output = {
      updates: [{ kind: 'character-goal', text: '去借书', evidenceSeq: 1, status: 'active' }],
      habitProposals: [null, { habitId: 'incomplete' }],
    }
    accepts(stub({ ...model, protocol: 'reflection', output }, reflection))
    accepts(stub({ ...model, protocol: 'reflection', output: null }, reflection))
    rejects(stub({ ...model, protocol: 'reflection' }, reflection), /^\/params\/proposal\/reply\//)
    rejects(stub({ ...structured, protocol: 'reflection', output }, reflection), /^\/params\/proposal\/reply\//)
  })
  it('diagnoses mismatched decision and reflection windows on both tracks', () => {
    for (const value of [
      stub({ ...structured, protocol: 'reflection', abstain: true }),
      stub({ ...model, protocol: 'reflection', output: {} }),
      stub({ ...structured, abstain: true }, reflection),
      stub({ ...model, content: 'hi' }, reflection),
    ])
      rejects(value, '/params/proposal/reply/protocol', 'PROTOCOL_MISMATCH')
  })
})

describe('paging and frame ranges', () => {
  it.each(['list', 'snapshot.list', 'observe', 'result', 'diff'] as const)(
    'bounds %s pages without parsing opaque cursors',
    method => {
      const page = (fields: object) => request(method, { ...valid[method], ...fields })
      accepts(page({ after: 0, limit: 1, maxBytes: 1 }))
      accepts(page({ after: 'opaque:next', limit: 500, maxBytes: DEFAULT_PAGE_MAX_BYTES }))
      rejects(page({ maxBytes: DEFAULT_PAGE_MAX_BYTES + 1 }), '/params/maxBytes')
      rejects(page({ maxBytes: Number.MAX_SAFE_INTEGER }), '/params/maxBytes')
      for (const limit of [0, 501]) rejects(page({ limit }), '/params/limit')
      for (const after of [-1, 1, '']) rejects(page({ after }), '/params/after')
      rejects(page({ maxBytes: 0 }), '/params/maxBytes')
    },
  )
  it('requires both observation bounds and allows empty but not reversed frame ranges', () => {
    rejects(request('observe', { handle, perspective: actorId, limit: 1 }), '/params/after')
    rejects(request('observe', { handle, perspective: actorId, after: 0 }), '/params/limit')
    accepts(request('diff', { handle, afterFrame: 3, throughFrame: 3 }))
    rejects(request('diff', { handle, afterFrame: 4, throughFrame: 3 }), '/params/throughFrame', 'INVALID_RANGE')
    rejects(request('diff', { ...valid.diff, afterFrame: -1 }), '/params/afterFrame')
    rejects(request('ack', { ...valid.ack, throughEntry: -1 }), '/params/throughEntry')
  })
})

describe('strict transport decoding', () => {
  it('classifies duplicate keys whose object value was replaced by null as invalid JSON', () => {
    fault(() => decodeEnvironmentRequest('{"params":{"nested":1},"params":null}'), 'INVALID_JSON', '')
  })
  it('rejects invalid UTF-8, malformed JSON and unpaired surrogates before schema validation', () => {
    fault(() => decodeEnvironmentRequest(Uint8Array.of(0xc3, 0x28)), 'INVALID_UTF8', '')
    fault(() => decodeEnvironmentRequest('{"method":'), 'INVALID_JSON', '')
    const invalid = player({ say: '\ud800' })
    fault(() => decodeEnvironmentRequest(JSON.stringify(invalid)), 'INVALID_JSON', '/params/proposal/input/say')
    fault(() => inspectEnvironmentRequest(invalid), 'INVALID_JSON', '')
  })
  it('detects repeated decoded keys and escapes JSON pointer segments within tool arguments', () => {
    const raw = JSON.stringify(
      stub({ mode: 'model', protocol: 'native_multi', toolCalls: [{ name: 'move', arguments: { 'a~/b': 1 } }] }),
    )
    const duplicate = raw.replace('"a~/b":1', '"a~/b":1,"\\u0061~/b":2')
    fault(
      () => decodeEnvironmentRequest(Buffer.from(duplicate)),
      'INVALID_JSON',
      '/params/proposal/reply/toolCalls/0/arguments/a~0~1b',
    )
  })
  it('enforces safe canonical integers before JSON.parse can erase the original spelling', () => {
    const ack = (throughEntry: number) => request('ack', { expected: handle, throughEntry })
    accepts(ack(Number.MAX_SAFE_INTEGER))
    for (const literal of ['-0', '1.0', '1e0', '1.5', '9007199254740993']) {
      const raw = JSON.stringify(ack(0)).replace('"throughEntry":0', '"throughEntry":' + literal)
      fault(() => decodeEnvironmentRequest(raw), 'INVALID_JSON', '/params/throughEntry')
    }
    for (const n of [-0, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN])
      fault(() => inspectEnvironmentRequest(ack(n)), 'INVALID_JSON', '')
  })
  it('counts original UTF-8 bytes including whitespace, accepting exactly 8 MiB', () => {
    expect(MAX_REQUEST_BYTES).toBe(8 * 1024 * 1024)
    const value = request('submit', valid.submit)
    const json = JSON.stringify(value)
    const exact = json + ' '.repeat(MAX_REQUEST_BYTES - Buffer.byteLength(json))
    expect(decodeEnvironmentRequest(Buffer.from(exact))).toEqual(value)
    fault(() => decodeEnvironmentRequest(exact + ' '), 'REQUEST_TOO_LARGE', '')
    fault(() => decodeEnvironmentRequest(Buffer.alloc(MAX_REQUEST_BYTES + 1, 0xff)), 'REQUEST_TOO_LARGE', '')
  })
  it('decodes a single text field that fills the entire remaining request budget', () => {
    const size = MAX_REQUEST_BYTES - Buffer.byteLength(JSON.stringify(player({ say: '' })))
    const value = player({ say: 'a'.repeat(size) })
    const bytes = Buffer.from(JSON.stringify(value))
    expect(bytes.byteLength).toBe(MAX_REQUEST_BYTES)
    expect(decodeEnvironmentRequest(bytes)).toEqual(value)
  })
  it('reports a protocol fault for a maximal string in a malformed envelope', () => {
    const size = MAX_REQUEST_BYTES - Buffer.byteLength('{"say":""}')
    const bytes = Buffer.from(JSON.stringify({ say: 'x'.repeat(size) }))
    expect(bytes.byteLength).toBe(MAX_REQUEST_BYTES)
    // Some V8 builds exhaust the tokenizer's regexp stack before checking the method.
    expect(() => decodeEnvironmentRequest(bytes)).toThrow(EnvironmentFault)
  })
  it('also bounds in-process requests by canonical byte size', () => {
    const size = MAX_REQUEST_BYTES - Buffer.byteLength(JSON.stringify(player({ say: '' })))
    const say = '界'.repeat(Math.floor(size / 3)) + 'x'.repeat(size % 3)
    const value = player({ say })
    expect(inspectEnvironmentRequest(value)).toEqual(value)
    fault(() => inspectEnvironmentRequest(player({ say: say + '!' })), 'REQUEST_TOO_LARGE', '')
  })
})
