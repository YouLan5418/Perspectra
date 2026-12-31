import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js'
import { canonicalizeWorldJson, isJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import { debugSchemas } from '@perspectra/sdk/debug'
import { CaseTextError, decodeCaseText } from '../debug/case-text.ts'
import {
  DEFAULT_PAGE_MAX_BYTES,
  ENVIRONMENT_SNAPSHOT_FORMAT,
  EnvironmentFault,
  environmentProtocols,
  MAX_PAGE_LIMIT,
  MAX_RAW_ARGUMENTS_LENGTH,
  MAX_REQUEST_BYTES,
  normalizeProtocols,
  publicationIdPattern,
  type EnvironmentMethod,
  type EnvironmentRequest,
  type EnvironmentSnapshotRef,
} from './protocol.ts'
export { EnvironmentFault }

const scenario = debugSchemas.scenario.$defs
const service = debugSchemas.service.$defs
const trace = debugSchemas.trace.$defs
const text = { type: 'string', minLength: 1 }
const natural = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
const positive = { ...natural, minimum: 1 }
const id = scenario.stepId
const actorId = scenario.characterId
const protocol = { enum: environmentProtocols }
const handle = trace.tokenized
const expected = handle
const target = { instance: text, generation: positive }
const page = {
  after: { anyOf: [{ const: 0 }, text] },
  limit: { ...positive, maximum: MAX_PAGE_LIMIT },
  maxBytes: { ...positive, maximum: DEFAULT_PAGE_MAX_BYTES },
}
function closed(properties: Record<string, object>, required = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false }
}
const snapshot = closed({
  id,
  publicationId: { type: 'string', pattern: publicationIdPattern.source },
  format: { const: ENVIRONMENT_SNAPSHOT_FORMAT },
  digest: scenario.sha256,
  prefixDigest: scenario.sha256,
  producerEngineDigest: scenario.sha256,
} satisfies Record<keyof EnvironmentSnapshotRef, object>)
const protocols = closed(
  { default: protocol, characters: { type: 'object', propertyNames: actorId, additionalProperties: protocol } },
  [],
)
const plugin = scenario.pack.properties.plugins.items
const pack = {
  ...scenario.pack,
  required: [...scenario.pack.required, 'engineDigest'],
  properties: {
    ...scenario.pack.properties,
    plugins: {
      type: 'array',
      items: {
        ...plugin,
        required: [...plugin.required, 'configDigest'],
        properties: { ...plugin.properties, configDigest: scenario.sha256 },
      },
    },
  },
}
const determinism = {
  ...scenario.determinism,
  properties: { ...scenario.determinism.properties, profile: { const: 'recorded' } },
}
const pending = {
  ...service.pending,
  properties: { ...service.pending.properties, step: trace.ref, at: scenario.point },
}
const input = {
  oneOf: [
    ...scenario.writableInput.oneOf.map(branch => closed(branch.properties, branch.required)),
    closed({ board: text, operation: { enum: ['read', 'enroll', 'withdraw'] } }),
  ],
}
const call = { callId: text, name: text }
const toolCall = {
  oneOf: [
    closed({ ...call, arguments: { type: 'object' } }, ['name']),
    closed({ ...call, rawArguments: { type: 'string', maxLength: MAX_RAW_ARGUMENTS_LENGTH } }, [
      'name',
      'rawArguments',
    ]),
  ],
}
const model = { mode: { const: 'model' }, protocol }
// A model may produce an invalid tool name or truncated arguments. Do not decode these
// here, or apply a reflection responseSchema before the real provider gets its output.
const reply = {
  oneOf: [
    ...scenario.reply.oneOf.map(branch =>
      closed({ ...branch.properties, mode: { const: 'structured' } }, ['mode', ...branch.required]),
    ),
    closed(
      {
        ...model,
        content: { type: 'string' },
        toolCalls: { type: 'array', items: toolCall },
        abstain: { type: 'boolean' },
      },
      ['mode', 'protocol'],
    ),
    closed({ mode: model.mode, protocol: { const: 'reflection' }, output: {} }),
  ],
}
const proposal = {
  oneOf: [closed({ kind: { const: 'player' }, id, input }), closed({ kind: { const: 'stub' }, pending, reply })],
}
const params = {
  describe: closed({}),
  list: closed(page, []),
  create: closed(
    {
      createSeq: positive,
      pack,
      start: { oneOf: [scenario.legacyStart, closed({ snapshot })] },
      determinism,
      title: text,
      mind: service.initial.properties.mind,
      protocols,
    },
    ['createSeq', 'pack', 'start', 'determinism'],
  ),
  read: closed({ handle }),
  freeze: closed({ target: closed({ ...target, advanceRequestId: service.requestId }) }),
  stop: closed({ target: closed(target) }),
  observe: closed({ handle, perspective: actorId, ...page }, ['handle', 'perspective', 'after', 'limit']),
  options: closed({ handle, actorId }),
  tools: closed({ handle, actorId, pointRef: text }),
  submit: closed({ expected, proposal }),
  advance: closed({ expected, to: service.stop, includePrepared: { type: 'boolean' } }, ['expected', 'to']),
  result: closed({ handle, ...page }, ['handle']),
  diff: closed({ handle, afterFrame: natural, throughFrame: natural, ...page }, [
    'handle',
    'afterFrame',
    'throughFrame',
  ]),
  ack: closed({ expected, throughEntry: natural }),
  'snapshot.save': closed({ expected, id, title: text }, ['expected', 'id']),
  'snapshot.list': closed(page, []),
  fork: closed({ expected, route: id }),
  'snapshot.drop': closed({ snapshot }),
} satisfies Record<EnvironmentMethod, object>
export const environmentMethods = Object.freeze(Object.keys(params) as EnvironmentMethod[])

// Compile only the reusable leaves. No debug request, budget or test-author variant is reachable.
const definitions = {
  characterId: actorId,
  sha256: scenario.sha256,
  clock: scenario.clock,
  select: scenario.select,
  port: scenario.port,
  proposalCall: scenario.proposalCall,
}
const validators = new Map<EnvironmentMethod, ValidateFunction<EnvironmentRequest>>()
const ajv = new Ajv2020({ strict: true, ownProperties: true, inlineRefs: false })
ajv.addFormat('date-time', (value: string) => {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(value)) return false
  const date = new Date(value)
  return Number.isFinite(+date) && date.toISOString().slice(0, 19) === value.slice(0, 19)
})
// Store callers, including in-process forks, share the wire identity checks.
export const isEnvironmentSnapshotRef = ajv.compile<EnvironmentSnapshotRef>(snapshot)
export const isEnvironmentPage = ajv.compile(closed(page, []))
export const isEnvironmentProtocols = ajv.compile(protocols)
export const isSnapshotIdentity = ajv.compile({
  $defs: definitions,
  type: 'object',
  properties: {
    id,
    title: text,
    sourceProjectId: id,
    sourceCreateSeq: positive,
    sourceRequestId: service.requestId,
    pack,
    determinism,
    protocols,
  },
  required: ['id', 'title', 'sourceProjectId', 'sourceRequestId', 'pack', 'determinism', 'protocols'],
})
function validator(method: EnvironmentMethod) {
  const cached = validators.get(method)
  if (cached) return cached
  const required = ['requestId', 'method', 'params']
  if (method !== 'describe') required.push('projectId')
  const validate = ajv.compile<EnvironmentRequest>({
    $defs: definitions,
    ...closed(
      { requestId: service.requestId, projectId: id, method: { const: method }, params: params[method] },
      required,
    ),
  })
  validators.set(method, validate)
  return validate
}
function issue(errors: ErrorObject[]) {
  // Prefer a concrete nested field over the enclosing oneOf or a missing sibling variant.
  const score = (e: ErrorObject) =>
    e.instancePath.split('/').length * 10 +
    (e.keyword === 'oneOf' ? 0 : e.keyword === 'required' || e.keyword === 'const' ? 1 : 2)
  const error = errors.reduce((a, b) => (score(a) >= score(b) ? a : b))
  const name = error.params.additionalProperty ?? error.params.missingProperty ?? error.params.propertyName
  const pointer =
    error.instancePath + (name === undefined ? '' : '/' + String(name).replaceAll('~', '~0').replaceAll('/', '~1'))
  return new EnvironmentFault('schema', 'INVALID_FIELD', pointer, '字段不符合环境模式请求格式。')
}
function checked(value: unknown): EnvironmentRequest {
  if (!isJsonObject(value) || typeof value.method !== 'string' || !Object.hasOwn(params, value.method))
    throw new EnvironmentFault('schema', 'UNKNOWN_METHOD', '/method', '未知的环境方法。')
  const validate = validator(value.method as EnvironmentMethod)
  if (!validate(value)) throw issue(validate.errors!)
  if (value.method === 'create')
    return { ...value, params: { ...value.params, protocols: normalizeProtocols(value.params.protocols) } }
  if (value.method === 'diff' && value.params.throughFrame < value.params.afterFrame)
    throw new EnvironmentFault('schema', 'INVALID_RANGE', '/params/throughFrame', '结束帧不能早于起始帧。')
  if (value.method === 'submit') {
    const p = value.params.proposal
    if (
      p.kind === 'stub' &&
      p.reply.mode === 'model' &&
      p.reply.protocol !== 'reflection' &&
      p.reply.abstain === true &&
      p.reply.toolCalls?.length
    )
      throw new EnvironmentFault(
        'schema',
        'INVALID_FIELD',
        '/params/proposal/reply/toolCalls',
        '放弃行动时不能同时提交工具调用。',
      )
    if (p.kind === 'stub' && (p.pending.at.purpose === 'reflection') !== (p.reply.protocol === 'reflection'))
      throw new EnvironmentFault(
        'tool-protocol',
        'PROTOCOL_MISMATCH',
        '/params/proposal/reply/protocol',
        '反思窗口与回复协议不匹配。',
      )
  }
  return value
}
function checkSize(bytes: number) {
  if (bytes > MAX_REQUEST_BYTES)
    throw new EnvironmentFault('schema', 'REQUEST_TOO_LARGE', '', '环境请求不能超过 8 MiB。')
}

/** Only for in-process JSON values. Wire callers must retain the original bytes. */
export function inspectEnvironmentRequest(value: unknown): EnvironmentRequest {
  let size: number
  try {
    size = canonicalizeWorldJson(value as WorldJsonValue).byteLength
  } catch {
    throw new EnvironmentFault('schema', 'INVALID_JSON', '', '需要有效的 Unicode 与安全整数。')
  }
  checkSize(size)
  return checked(value)
}

export function decodeEnvironmentRequest(raw: string | Uint8Array): EnvironmentRequest {
  checkSize(typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength)
  let source: string
  try {
    source = typeof raw === 'string' ? raw : new TextDecoder('utf-8', { fatal: true }).decode(raw)
  } catch {
    throw new EnvironmentFault('schema', 'INVALID_UTF8', '', '环境请求需要有效的 UTF-8。')
  }
  let value: unknown
  try {
    value = decodeCaseText(source)
  } catch (error) {
    if (error instanceof CaseTextError)
      throw new EnvironmentFault('schema', 'INVALID_JSON', error.pointer, error.message)
    // JSON.parse keeps the last duplicate. Token traversal can encounter null
    // while visiting an earlier object before it reaches the duplicate key.
    if (error instanceof TypeError)
      throw new EnvironmentFault('schema', 'INVALID_JSON', '', '请求中的 JSON 字段结构无效或含重复键。')
    // A single string near the wire limit can exhaust V8's regexp stack during tokenization.
    // Reject it without falling back to JSON.parse, which loses duplicate keys and number spellings.
    if (error instanceof RangeError)
      throw new EnvironmentFault('schema', 'INVALID_JSON', '', '无法完整校验请求中的超长字段。')
    throw error
  }
  return checked(value)
}
