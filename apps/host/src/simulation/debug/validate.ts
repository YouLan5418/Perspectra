import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js'
import { canonicalizeWorldJson, isJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import { debugSchemas } from '@perspectra/sdk/debug'
import type {
  CasePoint,
  CaseExpectedFailure,
  CaseStep,
  CaseV1,
  DebugRequest,
  DebugResponse,
  RunDiagnostic,
  RunReport,
  RunTrace,
} from '@perspectra/sdk/debug'
import type { Prefix } from './checkpoints.ts'
import { CaseTextError, decodeCaseText } from './case-text.ts'

const { scenario, trace, service } = debugSchemas
export const publicSchemas: ReadonlyMap<string, object> = new Map(
  [scenario, trace, service].map(document => [document.$id, document]),
)
export const debugMethods = service.$defs.request.oneOf.map(item => item.properties.method.const)

function utc(text: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(text)) return false
  const d = new Date(text)
  return Number.isFinite(+d) && d.toISOString().slice(0, 19) === text.slice(0, 19)
}
// Only these bundled documents get compiled. A pack cannot install a schema, method or format.
let ajv: Ajv2020 | undefined
function validators() {
  if (ajv) return ajv
  ajv = new Ajv2020({ strict: false, ownProperties: true, allErrors: true, inlineRefs: false, validateFormats: true })
  ajv.addFormat('date-time', utc)
  for (const document of publicSchemas.values()) ajv.addSchema(document)
  return ajv
}
function check<T>(id: string, def: string): ValidateFunction<T> {
  const validator = validators().getSchema<T>(id + '#/$defs/' + def)
  if (!validator) throw new Error('Missing public protocol definition ' + def)
  return validator
}
export function volatileSelectionField(name: string) {
  return ['bindingId', 'callId', 'offerId', 'pointRef', 'instanceId', 'revision', 'activityId'].includes(name)
}

export class DebugFault extends TypeError {
  readonly diagnostic: RunDiagnostic
  constructor(
    layer: RunDiagnostic['layer'],
    code: string,
    pointer: string,
    message: string,
    extra: Partial<RunDiagnostic> = {},
  ) {
    super((pointer || '/') + ' · ' + message)
    this.diagnostic = { layer, code, pointer, message, retryable: false, ...extra }
  }
}
function suffix(key: string) {
  return '/' + key.replaceAll('~', '~0').replaceAll('/', '~1')
}

function issue(error: ErrorObject): RunDiagnostic {
  const { keyword, params, instancePath } = error
  const name = params.additionalProperty ?? params.unevaluatedProperty ?? params.missingProperty
  const pointer = instancePath + (name === undefined ? '' : suffix(String(name)))
  const messages: Record<string, string> = {
    required: '缺少必填字段。',
    additionalProperties: '当前版本不认识这个字段。',
    unevaluatedProperties: '此处不能使用该字段。',
    minLength: '文本不能为空。',
    format: '格式不符。时间应使用 UTC 日期和 Z 后缀。',
    uniqueItems: '不能重复填写。',
    enum: '请输入允许的选项。',
    minimum: '数值不能小于 ' + params.limit + '。',
    maximum: '数值不能大于 ' + params.limit + '。',
    pattern: '请输入符合约定的标识或值。',
    minItems: '至少填写一项。',
    maxItems: '最多填写 ' + params.limit + ' 项。',
    type: '需要 ' + params.type + ' 类型的值。',
    const: '该值与当前协议不符。',
    oneOf: '请只选择一种形式。',
  }
  return {
    layer: 'schema',
    code: 'INVALID_FIELD',
    pointer,
    message: messages[keyword] ?? '这项内容不符合测试协议。',
    retryable: false,
  }
}
// oneOf includes diagnostics for alternatives that the author did not select.
// Only refine an already rejected value. Use the selected public schema variant
// so a missing field isn't blamed on another variant's discriminator.
function variantIssue(errors: ErrorObject[], input: unknown) {
  const pointers = new Set(
    errors.flatMap(e =>
      e.keyword === 'oneOf' &&
      (e.instancePath === '' || e.instancePath.endsWith('/reply') || /\/expect\/evidence\/\d+$/u.test(e.instancePath))
        ? [e.instancePath]
        : [],
    ),
  )
  for (const pointer of pointers) {
    const parts = pointer ? pointer.slice(1).split('/') : []
    let value: unknown = input
    for (const key of parts) {
      if (Array.isArray(value)) value = value[Number(key)]
      else if (isJsonObject(value) && Object.hasOwn(value, key)) value = value[key]
      else {
        value = undefined
        break
      }
    }
    if (isJsonObject(value) && !pointer.endsWith('/reply') && typeof value.kind === 'string') {
      const kind = value.kind
      const index = scenario.$defs.evidence.oneOf.findIndex(b => {
        const source = '$ref' in b ? scenario.$defs.expectedFailure : b
        return source.properties.kind.const === kind
      })
      if (index < 0) continue
      const variant = check(scenario.$id, 'evidence/oneOf/' + index)
      if (!variant(value) && variant.errors?.length) {
        const detail = best(variant.errors)
        return { ...detail, pointer: pointer + detail.pointer }
      }
      continue
    }
    if (!isJsonObject(value) || !pointer.endsWith('/reply') || typeof value.protocol !== 'string') continue
    const protocol = value.protocol
    const candidate = value
    const index = scenario.$defs.reply.oneOf.findIndex(branch => {
      const rule = branch.properties.protocol
      if (!('enum' in rule ? rule.enum.includes(protocol) : rule.const === protocol)) return false
      return Object.keys(branch.properties).some(key => key !== 'protocol' && Object.hasOwn(candidate, key))
    })
    if (index < 0) continue
    const branch = check(scenario.$id, 'reply/oneOf/' + index)
    if (!branch(value) && branch.errors?.length) {
      const detail = best(branch.errors)
      return { ...detail, pointer: pointer + detail.pointer }
    }
  }
}
function best(errors: ErrorObject[] | null | undefined, input?: unknown): RunDiagnostic {
  if (input !== undefined && errors?.length) {
    const focused = variantIssue(errors, input)
    if (focused) return focused
  }
  const score = ({ instancePath, keyword }: ErrorObject) =>
    instancePath.split('/').length * 10 +
    (keyword === 'if' || keyword === 'oneOf'
      ? -9
      : keyword === 'required' || keyword === 'additionalProperties'
        ? 0
        : keyword === 'const'
          ? 1
          : 5)
  return issue((errors ?? []).reduce((a, b) => (score(a) >= score(b) ? a : b)))
}
function checked<T>(validator: ValidateFunction<T>, value: unknown): T {
  if (validator(value)) return value
  const d = best(validator.errors, value)
  throw new DebugFault(d.layer, d.code, d.pointer, d.message)
}
/** Text fields in the workbench must preserve the same lexical rules as full files.
 * A deliberate invalid gameplay argument still belongs to the real proposal path. */
export function parseDebugFragment(kind: unknown, source: unknown) {
  if ((kind !== 'arguments' && kind !== 'evidence') || typeof source !== 'string')
    throw new TypeError('需要参数或断言原文。')
  let value
  try {
    value = decodeCaseText(source)
  } catch (error) {
    if (error instanceof CaseTextError) throw new DebugFault('schema', 'INVALID_JSON', error.pointer, error.message)
    throw error
  }
  if (!isJsonObject(value)) throw new TypeError('需要填写一个 JSON 对象。')
  if (kind === 'evidence') checked(check(scenario.$id, 'evidence'), value)
  return value
}
export function validateTrace(value: unknown): RunTrace {
  return checked(check<RunTrace>(trace.$id, 'trace'), value)
}
export function validateReport(value: unknown): RunReport {
  return checked(check<RunReport>(trace.$id, 'report'), value)
}
export const failureEffects = scenario.$defs.expectedFailure['x-runnerEffects']
// An extensible protocol can name failure kinds that this Host cannot yet prove.
// Only offer and execute pairs backed by evidence in this runner.
export const failureSource = (check: CaseExpectedFailure) =>
  check.subject || check.layer === 'tool-protocol' ? 'stub' : 'player'
function checkedFailure(check: CaseExpectedFailure, path: string, source?: 'player' | 'stub') {
  const table = failureEffects
  const layer = check.layer
  const kind = source ?? failureSource(check)
  const options: Record<string, readonly string[]> = table[kind]
  const supported = options[layer]
  if (!supported)
    throw new DebugFault(
      'schema',
      'UNSUPPORTED_FAILURE',
      path + '/layer',
      '当前执行路径无法核验此失败环节。可用环节为 ' + Object.keys(options).join('、') + '。原稿未改动。',
    )
  if (!supported.includes(check.effect))
    throw new DebugFault(
      'schema',
      'UNSUPPORTED_FAILURE',
      path + '/effect',
      '该失败环节无法核验此结果。可用结果为 ' + supported.join('、') + '。原稿未改动。',
    )
  if (source === 'player' && check.subject)
    throw new DebugFault('schema', 'UNSUPPORTED_FAILURE', path + '/subject', '玩家输入不能绑定角色回复中的调用。')
}
export function inspectRequest(value: unknown): DebugRequest {
  if (!isJsonObject(value) || value.apiVersion !== 'perspectra/debug/v1')
    throw new DebugFault('schema', 'UNSUPPORTED_VERSION', '/apiVersion', '未知的调试协议版本。')
  const index = debugMethods.indexOf(String(value.method))
  if (index < 0) throw new DebugFault('schema', 'UNKNOWN_METHOD', '/method', '未知的调试命令。')
  const validator = check<DebugRequest>(service.$id, 'request/oneOf/' + index)
  if (validator(value)) {
    if (value.method === 'submit') {
      const { expectedFailure, kind } = value.params.proposal
      if (expectedFailure) checkedFailure(expectedFailure, '/params/proposal/expectedFailure', kind)
    }
    return value
  }
  // A malformed player input also violates every property of a stub and vice versa.
  // Use the public branch the client actually selected for the field diagnostic.
  if (value.method === 'submit' && isJsonObject(value.params) && isJsonObject(value.params.proposal)) {
    const proposal = value.params.proposal
    const branch = service.$defs.submitInput.oneOf.findIndex(item => item.properties.kind.const === proposal.kind)
    if (branch >= 0) {
      const selected = check(service.$id, 'submitInput/oneOf/' + branch)
      if (!selected(proposal)) {
        const d = best(selected.errors, proposal)
        throw new DebugFault(d.layer, d.code, '/params/proposal' + d.pointer, d.message)
      }
    }
  }
  const d = best(validator.errors, value)
  throw new DebugFault(d.layer, d.code, d.pointer, d.message)
}

/** Keep the original number tokens until we've established which grammar owns
 * the message. Only unversioned case files retain the old numeric policy. */
export function decodeDebugWire(raw: string, wrapped = false) {
  try {
    return decodeCaseText(raw, envelope => {
      const request = wrapped && isJsonObject(envelope) ? envelope.request : envelope
      if (
        !isJsonObject(request) ||
        (request.method !== 'case.validate' && request.method !== 'case.put') ||
        !isJsonObject(request.params)
      )
        return true
      const doc = request.params.scenario
      return !isJsonObject(doc) || Object.hasOwn(doc, 'schemaVersion')
    })
  } catch (error) {
    if (wrapped && error instanceof CaseTextError && error.pointer.startsWith('/request/'))
      throw new CaseTextError(error.pointer.slice('/request'.length), error.message)
    throw error
  }
}

export function rejectedCommand(error: DebugFault | CaseTextError): DebugResponse {
  const fault =
    error instanceof CaseTextError ? new DebugFault('schema', 'INVALID_JSON', error.pointer, error.message) : error
  return {
    apiVersion: 'perspectra/debug/v1',
    requestId: 'invalid',
    method: 'describe',
    ok: false,
    error: fault.diagnostic,
  }
}

export const pointKey = ({ actorId, activation, window, attempt, purpose }: CasePoint) =>
  [actorId, activation, window, attempt, purpose ?? 'normal'].join('/')

// A recorded negative step can contain other actors, repairs and a valid
// reflection. Infer scope from the persisted expectation, as in live submit.
export function negativeInput(step: CaseStep, at?: CasePoint): boolean {
  if (step.intent !== 'negative') return false
  return (
    step.expect?.evidence?.some(check => {
      if (check.kind !== 'failure') return false
      if (failureSource(check) === 'player') return !at
      if (!at) return false
      return check.subject ? pointKey(check.subject.at) === pointKey(at) : at.purpose !== 'reflection'
    }) ?? false
  )
}

type History = Pick<Prefix, 'starts' | 'steps'> | 'pending' | undefined
function validateRoute(steps: CaseStep[], prefix: Set<string>, path: string, mind: CaseV1['mind'], history: History) {
  const fail = (at: string, message: string): never => {
    throw new DebugFault('schema', 'INVALID_REFERENCE', at, message)
  }
  const inherited = history && history !== 'pending' ? history : undefined
  const earlier = new Set(inherited?.steps.map(s => s.id))
  const ids = new Set([...prefix, ...earlier])
  const local = new Set(steps.map(s => s.id))
  function previous(activity: string, ref: { openedAt?: string; occurrence?: number }, base: string) {
    const { openedAt, occurrence } = ref
    if (openedAt === undefined) return
    if (openedAt !== 'setup' && !ids.has(openedAt)) {
      // A case opened without the local checkpoint can still be inspected and
      // edited. Its inherited coordinates must be bound before Host startup.
      if (history === 'pending' && !local.has(openedAt)) return
      fail(base + '/openedAt', '引用必须指向本路径更早的开启步骤。')
    }
    if (inherited && (earlier.has(openedAt) || openedAt === 'setup')) {
      const matches = inherited.starts.filter(([key, , origin]) => key === activity && origin === openedAt)
      if (!matches.length) fail(base + '/openedAt', '快照中没有该活动从此步骤开启的记录。')
      if (occurrence !== undefined && !matches.some(row => row[3] === occurrence))
        fail(base + '/occurrence', '快照里没有这一次活动开启记录。')
    }
  }
  function selector(
    op: { select: { activity?: { key: string; openedAt?: string; occurrence?: number }; fixed?: object } },
    base: string,
  ) {
    const port = op.select.activity
    if (port) previous(port.key, port, base + '/select/activity')
    for (const key of Object.keys(op.select.fixed ?? {})) {
      if (volatileSelectionField(key))
        fail(base + '/select/fixed' + suffix(key), '不能用本次运行的临时标识作为稳定业务选择器。')
    }
  }
  for (const [i, step] of steps.entries()) {
    const base = path + '/' + i
    if (step.id === 'setup' || ids.has(step.id)) fail(base + '/id', '步骤名重复或为保留的 setup。')
    if ('interact' in step) selector(step, base)
    const planned = new Set<string>()
    for (const [index, stub] of (step.decisions ?? []).entries()) {
      const pos = base + '/decisions/' + index
      if ((stub.at.purpose === 'reflection') !== (stub.reply.protocol === 'reflection'))
        fail(pos + '/at/purpose', '反思窗口需要匹配反思协议。')
      if (stub.at.purpose === 'reflection' && !mind) fail(pos + '/at/purpose', '请先选择反思或习惯测试模式。')
      const id = pointKey(stub.at)
      if (planned.has(id)) fail(pos + '/at', '同一决策点不能提交两份桩。')
      planned.add(id)
      if ('calls' in stub.reply)
        for (const [j, call] of stub.reply.calls.entries()) {
          const at = pos + '/reply/calls/' + j
          if (call.kind === 'operation') selector(call, at)
          if (call.kind === 'tool' && ['interact', 'move', 'abstain'].includes(call.name))
            fail(at + '/name', '请通过稳定操作、移动目标或单独放弃提交。')
        }
    }
    ids.add(step.id)
    for (const [index, e] of (step.expect?.evidence ?? []).entries()) {
      if (e.kind === 'knowledge' && e.at.purpose === 'reflection')
        fail(base + '/expect/evidence/' + index + '/at/purpose', '请为知识投递选择普通角色请求。')
      if (e.kind === 'failure') checkedFailure(e, base + '/expect/evidence/' + index)
      if (e.kind === 'state' && e.ref.scope === 'activity')
        previous(e.ref.activity, e.ref, base + '/expect/evidence/' + index + '/ref')
    }
  }
}
export function parseVersioned(value: unknown): CaseV1 {
  if (!isJsonObject(value) || value.schemaVersion !== 'perspectra/scenario/v1')
    throw new DebugFault('schema', 'UNSUPPORTED_VERSION', '/schemaVersion', '用例版本无法识别，原稿未改动。')
  const doc = checked(check<CaseV1>(scenario.$id, 'v1'), value)
  try {
    canonicalizeWorldJson(doc as WorldJsonValue)
  } catch {
    throw new DebugFault('schema', 'INVALID_JSON', '', '用例只能包含有效 Unicode 和安全整数。')
  }
  validatePaths(doc, 'snapshot' in doc.start ? 'pending' : undefined)
  return doc
}

export function validatePaths(doc: CaseV1, history: History) {
  validateRoute(doc.steps, new Set(), '/steps', doc.mind, history)
  if ((doc.branches?.length ?? 0) > doc.budget.branches)
    throw new DebugFault(
      'budget',
      'BUDGET_EXCEEDED',
      '/budget/branches',
      '分支预算小于用例中的分支数。请提高预算或移除无需运行的分支。',
    )
  const names = new Set(['main'])
  for (const [i, branch] of (doc.branches ?? []).entries()) {
    const path = '/branches/' + i
    if (names.has(branch.id))
      throw new DebugFault('schema', 'DUPLICATE_ROUTE', path + '/id', '分支名重复或与主线同名。')
    names.add(branch.id)
    const last = doc.steps.findIndex(step => step.id === branch.after)
    if (last < 0) throw new DebugFault('schema', 'UNKNOWN_PREFIX', path + '/after', '找不到分支的主线起点。')
    validateRoute(
      branch.steps,
      new Set(doc.steps.slice(0, last + 1).map(s => s.id)),
      path + '/steps',
      doc.mind,
      history,
    )
  }
}

export function validateStructure(value: unknown): RunDiagnostic[] {
  try {
    parseVersioned(value)
    return []
  } catch (error) {
    if (error instanceof DebugFault) return [error.diagnostic]
    throw error
  }
}
