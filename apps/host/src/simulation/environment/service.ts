import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { isJsonObject } from '@perspectra/sdk/contracts'
import { authoringPlugins } from '../../authoring-installation.ts'
import { pluginServices } from '../../host-plugin-settings.ts'
import { DEFAULT_PLAY_SETTINGS } from '../../play-settings.ts'
import { readPluginManifest } from '../../plugin-manifest-file.ts'
import { DebugFault } from '../debug/validate.ts'
import {
  DEFAULT_PAGE_MAX_BYTES,
  EnvironmentFault,
  environmentProtocols,
  MAX_PAGE_LIMIT,
  MAX_RAW_ARGUMENTS_LENGTH,
  MAX_REQUEST_BYTES,
  type EnvironmentCapabilities,
  type EnvironmentCreate,
  type EnvironmentDiagnostic,
  type EnvironmentPage,
  type EnvironmentRequest,
  type EnvironmentResponse,
  type EnvironmentResult,
  type EnvironmentTarget,
} from './protocol.ts'
import { openFrozenPublication, type FrozenPublication } from './publication.ts'
import { CreateAdmission, StopReceiptCache } from './receipts.ts'
import { EnvironmentSession } from './session.ts'
import { EnvironmentSnapshotStore } from './snapshots.ts'
import { decodeEnvironmentRequest, environmentMethods, inspectEnvironmentRequest } from './validate.ts'

export type EnvironmentServiceOptions = {
  projectDir: string
  home?: string
} & NonNullable<Parameters<typeof openFrozenPublication>[1]>

function closed() {
  return new EnvironmentFault('session', 'SERVICE_CLOSED', '', '环境服务已关闭。')
}

// Resolve opening references against the frozen catalog before reserving a new
// sequence or launching plugins. Host still validates the actual initial values.
function checkCreate(publication: FrozenPublication, { pack, start, protocols }: EnvironmentCreate) {
  if (!isDeepStrictEqual(pack, publication.pack))
    throw new EnvironmentFault('identity', 'IDENTITY_MISMATCH', '/params/pack', '开局绑定与冻结发布不符。')
  if ('snapshot' in start) return
  const {
    pack: { content },
    registry,
    status,
    menus,
  } = publication.catalog
  function actor(id: string, pointer: string) {
    if (!content.characters.some(c => c.characterId === id))
      throw new EnvironmentFault('selection', 'UNKNOWN_ACTOR', pointer, '指定的角色不在当前发布中。')
  }
  for (const id of Object.keys(protocols?.characters ?? {})) actor(id, '/params/protocols/characters')
  for (const [id, scene] of Object.entries(start.scenes ?? {})) {
    actor(id, '/params/start/scenes')
    if (!content.scenes.some(s => s.sceneId === scene))
      throw new EnvironmentFault('selection', 'UNKNOWN_REFERENCE', '/params/start/scenes', '指定的起点场景不存在。')
  }
  for (const key of start.skipAutoStart ?? [])
    if (!menus.has(key))
      throw new EnvironmentFault('selection', 'UNKNOWN_REFERENCE', '/params/start/skipAutoStart', '指定的活动不存在。')
  function states(entries: object, scope: 'world' | 'character') {
    for (const key of Object.keys(entries))
      if (registry.get('state', key)?.stateDefinition?.ref.scope !== scope || !status.opening.has(key))
        throw new EnvironmentFault(
          'initialization',
          'INVALID_START',
          '/params/start/status',
          '该状态或作用域不支持开局覆盖。',
        )
  }
  if (start.status?.public) states(start.status.public, 'world')
  for (const [id, entries] of Object.entries(start.status?.characters ?? {})) {
    actor(id, '/params/start/status/characters')
    states(entries, 'character')
  }
}

function diagnostic(error: unknown): EnvironmentDiagnostic {
  if (error instanceof EnvironmentFault) return error.diagnostic
  if (error instanceof DebugFault) {
    // The shared execution code also supports debug-only diagnostic attachments.
    const { layer, code, pointer, message, retryable, committedThroughSeq } = error.diagnostic
    return {
      layer,
      code,
      pointer,
      message,
      retryable,
      ...(committedThroughSeq === undefined ? {} : { committedThroughSeq }),
    }
  }
  return new EnvironmentFault('session', 'SERVICE_ERROR', '', '操作未完成。请读取实例位置并核对已提交内容。').diagnostic
}

// Never use a partially decoded request for dispatch. Only recover the correlation fields
// of a lexically valid document rejected by the schema.
function correlation(raw: unknown, error: EnvironmentDiagnostic) {
  let value = raw
  if (
    (typeof raw === 'string' || raw instanceof Uint8Array) &&
    !['INVALID_JSON', 'INVALID_UTF8', 'REQUEST_TOO_LARGE'].includes(error.code)
  ) {
    value = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw))
  }
  const fields = isJsonObject(value) ? value : {}
  const requestId =
    typeof fields.requestId === 'string' && /^[A-Za-z0-9_-]{1,80}$/u.test(fields.requestId)
      ? fields.requestId
      : 'invalid'
  const method = environmentMethods.find(name => name === fields.method) ?? 'describe'
  return { requestId, method }
}

function bytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value))
}

/** Each pager counts its own result, including metadata. Reserve the wire envelope once. */
function pageBudget(request: EnvironmentRequest, page: EnvironmentPage) {
  const { requestId, method } = request
  const overhead = bytes({ requestId, method, ok: true, result: null }) - 4
  page.maxBytes = Math.max(1, (page.maxBytes ?? DEFAULT_PAGE_MAX_BYTES) - overhead)
}

export class EnvironmentService {
  readonly #projectId = 'project-' + randomUUID()
  readonly #publication: FrozenPublication
  readonly #snapshots: EnvironmentSnapshotStore
  readonly #officialScheduler: boolean
  readonly #creates = new CreateAdmission()
  readonly #stops = new StopReceiptCache()
  readonly #sessions = new Map<string, { session: EnvironmentSession; generation: number; order: number }>()
  readonly #requests = new Set<Promise<EnvironmentResponse>>()
  readonly #shutdown = new AbortController()
  #lateCleanupFailed = false
  #closing?: Promise<void>
  #order = 0

  static async open(options: EnvironmentServiceOptions) {
    const publication = await openFrozenPublication(options.projectDir, options)
    try {
      // Only a scheduler replacement loses the official clock and resume guarantees.
      // A plugin contributing additive wakeups leaves the official scheduler in place.
      const officialScheduler = await publication.withPlugins(async () => {
        for (const setting of authoringPlugins()) {
          const manifest = await readPluginManifest(setting.path)
          if (!manifest || pluginServices(manifest).includes('scheduler')) return false
        }
        return true
      })
      return new EnvironmentService(
        publication,
        new EnvironmentSnapshotStore(publication.root, options.home),
        officialScheduler,
      )
    } catch (error) {
      publication.close()
      throw error
    }
  }

  private constructor(publication: FrozenPublication, snapshots: EnvironmentSnapshotStore, officialScheduler: boolean) {
    this.#publication = publication
    this.#snapshots = snapshots
    this.#officialScheduler = officialScheduler
  }

  #describe(): EnvironmentCapabilities {
    return structuredClone({
      mode: 'environment',
      projectId: this.#projectId,
      pack: this.#publication.pack,
      engine: this.#publication.engine,
      nextCreateSeq: this.#creates.nextCreateSeq,
      methods: environmentMethods,
      units: ['round', 'frame', 'decision'],
      replyModes: ['structured', 'model'],
      protocols: environmentProtocols,
      playerCapabilities: {
        supportedInputs: ['say', 'move', 'interact', 'activity', 'wait', 'board'],
        compound: false,
        directedSpeech: false,
        narration: false,
      },
      timeouts: {
        activationMs: DEFAULT_PLAY_SETTINGS.activationTimeoutSeconds * 1000,
        reflectionMs: 25_000,
        writeLeaseMs: 180_000,
      },
      transport: {
        maxRequestBytes: MAX_REQUEST_BYTES,
        maxPageLimit: MAX_PAGE_LIMIT,
        defaultPageMaxBytes: DEFAULT_PAGE_MAX_BYTES,
        maxRawArgumentsLength: MAX_RAW_ARGUMENTS_LENGTH,
      },
      scheduler: { virtualTime: this.#officialScheduler, restore: this.#officialScheduler },
      quotas: 'external',
    } satisfies EnvironmentCapabilities)
  }

  #list({ after, limit = 100, maxBytes = DEFAULT_PAGE_MAX_BYTES }: EnvironmentPage): EnvironmentResult<'list'> {
    // Pin the registration range. A concurrent stop cannot shift the next row and a
    // late create or fork will first appear in a new scan.
    let position = 0
    let ceiling = this.#order
    if (after) {
      const [project, start, end] = after.split(':')
      position = Number(start)
      ceiling = Number(end)
      if (
        project !== this.#projectId ||
        after !== [project, position, ceiling].join(':') ||
        !Number.isSafeInteger(position) ||
        !Number.isSafeInteger(ceiling) ||
        position < 0 ||
        position > ceiling ||
        ceiling > this.#order
      )
        throw new EnvironmentFault('session', 'INVALID_CURSOR', '/params/after', '实例列表游标无效。')
    }
    const instances: EnvironmentResult<'list'>['instances'][number][] = []
    let used = 0
    const cursor = (order: number) => [this.#projectId, order, ceiling].join(':')
    let more = false
    for (const { session, order } of this.#sessions.values()) {
      if (order <= position) continue
      if (order > ceiling) break
      if (instances.length === limit) {
        more = true
        break
      }
      const row = { title: session.title, origin: session.origin, status: session.status() }
      const size = bytes(row) + (instances.length ? 1 : 0)
      if (instances.length && used + size + bytes({ instances: [], cursor: cursor(order), more: false }) > maxBytes) {
        more = true
        break
      }
      instances.push(row)
      position = order
      used += size
    }
    return { instances: structuredClone(instances), cursor: cursor(position), more }
  }

  #register(session: EnvironmentSession) {
    if (this.#shutdown.signal.aborted) throw closed()
    const status = session.status()
    const { instance, generation } = status.handle
    if (this.#sessions.has(instance)) throw new EnvironmentFault('session', 'INSTANCE_CONFLICT', '', '实例标识已存在。')
    if (!Number.isSafeInteger(this.#order + 1))
      throw new EnvironmentFault('session', 'SEQUENCE_EXHAUSTED', '', '无法再安全递增实例登记序号。')
    this.#sessions.set(instance, { session, generation, order: ++this.#order })
    return status
  }

  async #create({ projectId, requestId, params }: EnvironmentRequest<'create'>) {
    const signal = this.#shutdown.signal
    if (signal.aborted) throw closed()
    let session: EnvironmentSession | undefined
    let openCleanupFailed = false
    try {
      // Retain the instance even if withPlugins' post-initialization check rejects.
      await this.#publication.withPlugins(async () => {
        session = await EnvironmentSession.open(
          {
            publication: this.#publication,
            snapshots: this.#snapshots,
            params,
            origin: { projectId, requestId, createSeq: params.createSeq },
            signal,
          },
          () => {
            openCleanupFailed = true
          },
        )
      })
      this.#publication.verifyLivePlugins()
      return { status: this.#register(session!) }
    } catch (error) {
      if (session && (await session.stopUnregistered()).length) {
        if (!signal.aborted) throw new EnvironmentFault('session', 'CLEANUP_FAILED', '', '未登记的实例未能完整清理。')
        this.#lateCleanupFailed = true
      }
      if (signal.aborted) {
        if (openCleanupFailed) this.#lateCleanupFailed = true
        throw closed()
      }
      throw error
    }
  }

  #stop(target: EnvironmentTarget) {
    const entry = this.#sessions.get(target.instance)
    if (!entry || entry.generation !== target.generation) return this.#stops.run(target)
    return this.#stops.run(target, async () => {
      const receipt = await entry.session.stop()
      this.#sessions.delete(target.instance)
      this.#creates.release(target.instance)
      return receipt
    })
  }

  #dispatch(request: EnvironmentRequest) {
    if (this.#shutdown.signal.aborted) throw closed()
    if (request.projectId !== undefined && request.projectId !== this.#projectId)
      throw new EnvironmentFault('session', 'PROJECT_MISMATCH', '/projectId', '工程标识与当前环境服务不匹配。')
    switch (request.method) {
      case 'describe':
        return this.#describe()
      case 'list':
        pageBudget(request, request.params)
        return this.#list(request.params)
      case 'create':
        // Replays and gaps must go through admission's original receipt/conflict checks.
        if (request.params.createSeq === this.#creates.nextCreateSeq) checkCreate(this.#publication, request.params)
        return this.#creates.run(request, () => this.#create(request))
      case 'stop':
        return this.#stop(request.params.target)
      case 'snapshot.list':
        pageBudget(request, request.params)
        return this.#snapshots.list(request.params)
      case 'snapshot.drop':
        return this.#snapshots.drop(request.params.snapshot)
      case 'observe':
      case 'result':
      case 'diff':
        pageBudget(request, request.params)
        break
    }
    const params = request.params
    const target = 'expected' in params ? params.expected : 'handle' in params ? params.handle : params.target
    const entry = this.#sessions.get(target.instance)
    if (!entry || entry.generation !== target.generation)
      throw new EnvironmentFault('session', 'INSTANCE_NOT_FOUND', '/params', '找不到指定实例或代次。')
    return entry.session.request(request, child => this.#register(child))
  }

  async #respond(raw: unknown): Promise<EnvironmentResponse> {
    let request: EnvironmentRequest | undefined
    try {
      request =
        typeof raw === 'string' || raw instanceof Uint8Array
          ? decodeEnvironmentRequest(raw)
          : structuredClone(inspectEnvironmentRequest(raw))
      const { requestId, method } = request
      const result = await this.#dispatch(request)
      return { requestId, method, ok: true, result } as EnvironmentResponse
    } catch (cause) {
      const error = diagnostic(cause)
      const { requestId, method } = request ?? correlation(raw, error)
      const params = request?.params
      const current =
        error.code === 'STALE_SESSION' && params && 'expected' in params
          ? this.#sessions.get(params.expected.instance)?.session.status().handle
          : undefined
      return { requestId, method, ok: false, error, ...(current ? { current } : {}) }
    }
  }

  async request(raw: unknown): Promise<EnvironmentResponse> {
    const task = this.#respond(raw)
    this.#requests.add(task)
    try {
      return await task
    } finally {
      this.#requests.delete(task)
    }
  }

  close() {
    return (this.#closing ??= this.#close())
  }

  async #close() {
    this.#shutdown.abort()
    // Stop first: an outstanding advance can itself be waiting for external input.
    const stops = [...this.#sessions].map(([instance, { generation }]) => this.#stop({ instance, generation }))
    const [results] = await Promise.all([
      Promise.allSettled(stops),
      this.#creates.drain(),
      Promise.allSettled(this.#requests),
    ])
    this.#sessions.clear()
    this.#publication.close()
    if (
      this.#lateCleanupFailed ||
      results.some(result => result.status === 'rejected' || result.value.cleanup.some(stage => !stage.ok))
    )
      throw new EnvironmentFault('session', 'CLEANUP_FAILED', '', '部分环境实例未能完整清理。')
  }
}
