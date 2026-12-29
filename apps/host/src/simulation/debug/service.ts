import { isDeepStrictEqual as same } from 'node:util'
import type {
  DebugParams as Params,
  DebugResult as Output,
  DebugCapabilities,
  DebugCaseRead,
  DebugCaseResult,
  DebugHandle,
  DebugRequest,
  DebugResponse,
  DebugStatus,
  DebugUnit,
  RunDiagnostic,
} from '@perspectra/sdk/debug'
import { isJsonObject } from '@perspectra/sdk/contracts'
import { CommandReceipts, ReceiptError } from './command-receipts.ts'
import { DebugFault, publicSchemas, debugMethods, inspectRequest, failureEffects } from './validate.ts'
import { limits } from './experiment.ts'

type Method = DebugRequest['method']
type Start = Extract<DebugRequest, { method: 'fork' | 'replay' | 'snapshot.load' }>
export type LocalRequest = Exclude<
  DebugRequest,
  { method: 'describe' | 'schema' | 'case.get' | 'case.put' | 'case.validate' | 'create' | 'read' } | Start
>
type LocalResult = Output<LocalRequest['method']>
type Maybe<T> = T | Promise<T>

export interface SessionEndpoint {
  title: string
  caseId?: string
  status(): DebugStatus
  /** A state-changing command must advance its revision synchronously before its first await. */
  execute(request: LocalRequest): Maybe<LocalResult>
  close(): Maybe<void>
}
export interface DebugProject {
  id: string
  describe(): Maybe<NonNullable<DebugCapabilities['project']>>
  cases: {
    get(ref: Params<'case.get'>['ref']): DebugCaseResult
    put(params: Params<'case.put'>): DebugCaseRead
    validate(params: Params<'case.validate'>): Maybe<Output<'case.validate'>>
  }
  liveUnits: DebugUnit[]
  protocols: string[]
  checkpoints: DebugCapabilities['checkpoints']
  create(params: Params<'create'>): Promise<SessionEndpoint>
  derive?(request: Start, parent: SessionEndpoint): Promise<SessionEndpoint>
}
export interface DebugClient {
  key: string
  access: 'read' | 'operate' | 'edit'
}

export const sessionLimit = 8
const readonly = new Set<Method>([
  'describe',
  'schema',
  'case.get',
  'case.validate',
  'read',
  'observe',
  'tools',
  'options',
  'result',
  'diff',
  'record',
])
function fault(code: string, message: string, pointer = '') {
  return new DebugFault('session', code, pointer, message)
}
function diagnostic(reason: unknown): RunDiagnostic {
  if (reason instanceof DebugFault) return reason.diagnostic
  if (reason instanceof ReceiptError) return fault(reason.code, reason.message, '/requestId').diagnostic
  return fault('SERVICE_ERROR', '操作未完成。请先读取当前实例位置并核对已提交内容。').diagnostic
}

/** Owned by one editor workspace. Never mounted in the production gameplay server. */
export class DebugSessionService {
  readonly #project: DebugProject
  readonly #sessions = new Map<string, SessionEndpoint>()
  readonly #receipts = new CommandReceipts()
  #closed = false
  #opening = 0
  constructor(project: DebugProject) {
    this.#project = project
  }
  async close() {
    this.#closed = true
    const all = [...this.#sessions.values()]
    this.#sessions.clear()
    await Promise.allSettled(all.map(async session => session.close()))
  }
  async #open(factory: () => Promise<SessionEndpoint>) {
    if (this.#sessions.size + this.#opening >= sessionLimit)
      throw fault(
        'SESSION_LIMIT',
        '本工程测试实例已达 ' +
          sessionLimit +
          ' 个。请先保留录制结果，再在顶部选择不再使用的实例并关闭，或通过 stop 结束。',
      )
    this.#opening++
    try {
      const endpoint = await factory()
      const status = endpoint.status()
      if (this.#closed || this.#sessions.has(status.handle.instance)) {
        await endpoint.close()
        throw fault('SESSION_CLOSED', '调试服务已关闭或新实例标识无效。')
      }
      this.#sessions.set(status.handle.instance, endpoint)
      return status
    } finally {
      this.#opening--
    }
  }
  #get(handle: DebugHandle) {
    const endpoint = this.#sessions.get(handle.instance)
    const current = endpoint?.status().handle
    if (!endpoint || !current || current.generation !== handle.generation || current.branch !== handle.branch)
      throw fault('SESSION_NOT_FOUND', '测试实例已关闭、已重建或不属于当前工程。')
    return endpoint
  }
  async #run(request: DebugRequest): Promise<Output<Method>> {
    const project = this.#project
    if (this.#closed) throw fault('SESSION_CLOSED', '调试服务已关闭。')
    const params = request.params
    const target = 'ref' in params ? params.ref.projectId : 'projectId' in params ? params.projectId : undefined
    if (target !== undefined && target !== project.id)
      throw fault(
        'PROJECT_MISMATCH',
        '工程标识与当前连接不匹配。',
        '/params/' + ('ref' in params ? 'ref/' : '') + 'projectId',
      )
    switch (request.method) {
      case 'describe':
        return {
          caseVersions: ['legacy', 'perspectra/scenario/v1'],
          methods: debugMethods,
          failureEffects,
          protocols: project.protocols,
          liveUnits: project.liveUnits,
          reviewUnits: ['frame', 'decision', 'round'],
          checkpoints: project.checkpoints,
          sessions: 'test-only',
          limits,
          project: await project.describe(),
          instances: [...this.#sessions.values()].map(item => ({
            title: item.title,
            ...(item.caseId ? { caseId: item.caseId } : {}),
            status: item.status(),
          })),
        }
      case 'schema': {
        const { reference } = request.params
        const schema = publicSchemas.get(reference)
        if (!isJsonObject(schema)) throw fault('UNSUPPORTED_VERSION', '服务不认识这个协议。', '/params/reference')
        return { reference, schema: schema as Output<'schema'>['schema'] }
      }
      case 'case.get':
        return project.cases.get(request.params.ref)
      case 'case.put':
        return project.cases.put(request.params)
      case 'case.validate':
        return project.cases.validate(request.params)
      case 'create':
        return this.#open(() => project.create(request.params))
    }
    const req = request.params
    const handle = 'expected' in req ? req.expected : req.handle
    const endpoint = this.#get(handle)
    if ('expected' in req && !same(handle, endpoint.status().handle))
      throw fault('STALE_SESSION', '实例位置已改变。请先刷新并检查本步是否已执行，勿自动重交。', '/params/expected')
    switch (request.method) {
      case 'read':
        return endpoint.status()
      case 'replay':
      case 'snapshot.load':
      case 'fork': {
        if (!project.derive) throw fault('UNSUPPORTED_FEATURE', '本次服务不能创建衍生实例。')
        return this.#open(() => project.derive!(request, endpoint))
      }
      case 'advance':
        if (!project.liveUnits.includes(request.params.to.unit))
          throw fault('UNSUPPORTED_FEATURE', '此边界仅支持回看。', '/params/to/unit')
        break
      case 'stop': {
        const result = await endpoint.execute(request)
        this.#sessions.delete(handle.instance)
        await endpoint.close()
        return result
      }
    }
    return endpoint.execute(request)
  }

  async dispatch(client: DebugClient, value: unknown): Promise<DebugResponse> {
    let parsed: DebugRequest | undefined
    const apiVersion = 'perspectra/debug/v1' as const
    const failed = (reason: unknown): DebugResponse => {
      const error = diagnostic(reason)
      const raw = isJsonObject(value) ? value : {}
      const requestId =
        typeof raw.requestId === 'string' && /^[A-Za-z0-9_-]{1,80}$/u.test(raw.requestId) ? raw.requestId : 'invalid'
      const method = parsed?.method ?? (debugMethods.includes(String(raw.method)) ? (raw.method as Method) : 'describe')
      const args = parsed?.params
      const current =
        error.code === 'STALE_SESSION' && args && 'expected' in args
          ? this.#sessions.get(args.expected.instance)?.status().handle
          : undefined
      return { ok: false, apiVersion, method, requestId, error, ...(current ? { current } : {}) }
    }
    try {
      const request = inspectRequest(value)
      parsed = request
      const { requestId, method } = request
      const read = readonly.has(method)
      if ((client.access === 'read' && !read) || (method === 'case.put' && client.access !== 'edit'))
        throw fault('PERMISSION_DENIED', '连接没有执行该操作的权限。')
      const run = async (): Promise<DebugResponse> => {
        try {
          const result = await this.#run(request)
          return { ok: true, apiVersion, requestId, method, result } as DebugResponse
        } catch (error) {
          return failed(error)
        }
      }
      return read ? structuredClone(await run()) : await this.#receipts.run(client.key, request, run)
    } catch (error) {
      return failed(error)
    }
  }
}
