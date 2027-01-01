import { randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
} from 'node:fs'
import { constants, homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { CharacterViewBuilder, WorldStore } from '@perspectra/core/store'
import { brandId, hashWorldJson, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type { CaseLegacyStart, CaseV1, RunEngine } from '@perspectra/sdk/debug'
import { readPluginSet, writePluginSet, type PluginSetRecord } from '../../runtime/plugin-set.ts'
import type { ExperimentSource } from '../../runtime/world-runtime.ts'
import { durableJson, restoreTail } from '../../tail-storage.ts'
import { digest } from '../acceptance-identity.ts'
import type { ExperimentTime } from '../debug/experiment.ts'
import type { LensSimulation } from '../simulation.ts'
import {
  DEFAULT_PAGE_MAX_BYTES,
  ENVIRONMENT_SNAPSHOT_FORMAT,
  normalizeProtocols,
  publicationIdPattern,
  type EnvironmentDeterminism,
  type EnvironmentPack,
  type EnvironmentPage,
  type EnvironmentProtocols,
  type EnvironmentResult,
  type EnvironmentSnapshotInfo,
  type EnvironmentSnapshotOrigin,
  type EnvironmentSnapshotRef,
} from './protocol.ts'
import {
  EnvironmentFault,
  isEnvironmentPage,
  isEnvironmentProtocols,
  isEnvironmentSnapshotRef,
  isSnapshotIdentity,
} from './validate.ts'

const sha256 = /^sha256:[0-9a-f]{64}$/u
type Head = EnvironmentSnapshotInfo['head']

export interface EnvironmentSnapshotPrefix extends EnvironmentSnapshotOrigin {
  title?: string
  pack: EnvironmentPack
  start: CaseLegacyStart
  determinism: EnvironmentDeterminism
  cursor: ReturnType<ExperimentTime['cursor']>
  head: Head
  queue: NonNullable<ExperimentSource['resume']>
  nextStepCount: number
  activeActivities: [string, string, string, number][]
  protocols?: EnvironmentProtocols
  mind?: CaseV1['mind']
  playerMenuDigest: string
}

interface Checkpoint extends EnvironmentSnapshotPrefix {
  id: string
  title: string
  protocols: EnvironmentProtocols
  publicationId: string
  savedAt: string
  engine: RunEngine
  views: string
  baseDigest: string
  pluginSet: PluginSetRecord
}

export interface PreparedRestore {
  readonly value: Checkpoint
  restore(targetDataDir: string): Promise<void>
  verify(sim: LensSimulation, head: Head, playerMenuDigest: string): void
  /** Also call in the opener's finally, in case initialization failed before restore(). */
  release(): void
}

export function playerMenuDigest(menu: {
  candidates: readonly { selector: unknown; argumentSchema: unknown }[]
  expression: unknown
  canWait: boolean
}) {
  return hashWorldJson('perspectra/env-player-menu/v1', {
    candidates: menu.candidates.map(({ selector, argumentSchema }) => ({ selector, argumentSchema })),
    expression: menu.expression,
    canWait: menu.canWait,
  } as WorldJsonValue)
}

function fail(code: string, message: string, cause?: unknown) {
  const fault = new EnvironmentFault('checkpoint', code, '/snapshot', message, { retryable: code === 'SNAPSHOT_BUSY' })
  if (cause !== undefined) fault.cause = cause
  return fault
}
const corrupt = (cause?: unknown) => fail('SNAPSHOT_CORRUPT', '快照元数据或备份不完整，拒绝恢复。', cause)
const unknown = (cause?: unknown) => fail('UNKNOWN_SNAPSHOT', '快照不存在或已停止发布。', cause)
const errno = (cause: unknown) => (cause as NodeJS.ErrnoException).code

export function removeSnapshotTemp(path: string, onFailure?: (error: EnvironmentFault) => void) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5 })
  } catch (cause) {
    const code = errno(cause)
    // File system messages can contain a private local path.
    const detail = code && Object.hasOwn(constants.errno, code) ? ' (' + code + ')' : ''
    const error = fail('SNAPSHOT_CLEANUP_FAILED', '清理快照临时目录失败。' + detail, cause)
    onFailure?.(error)
    throw error
  }
}

function storage<T>(access: () => T): T {
  try {
    return access()
  } catch (cause) {
    if (cause instanceof EnvironmentFault) throw cause
    throw fail('SNAPSHOT_STORAGE_FAILED', '无法访问本机快照存储。', cause)
  }
}

function validate(ref: EnvironmentSnapshotRef) {
  if (!isEnvironmentSnapshotRef(ref)) throw fail('INVALID_SNAPSHOT', '请使用服务返回的完整快照引用。')
}

function privateDir(parent: string, name: string) {
  const path = join(parent, name)
  try {
    mkdirSync(path, { mode: 0o700 })
  } catch (cause) {
    if (errno(cause) !== 'EEXIST') throw cause
  }
  const stat = lstatSync(path)
  if (
    !stat.isDirectory() ||
    realpathSync(path) !== path ||
    (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))
  )
    throw fail('UNTRUSTED_DIRECTORY', '环境快照需要当前用户独占的目录。')
  return path
}

function views(sim: LensSimulation) {
  const perceived = sim.perceived()
  const { address, dataDirectory } = sim.previewRuntime
  const store = new WorldStore(join(dataDirectory, 'world.sqlite'))
  try {
    const builder = new CharacterViewBuilder(store)
    const { headSeq } = store.head(address)
    const events = store.readEventPrefix(address, headSeq)
    // Text alone loses e.g. location, lifecycle, goals and visibility. Only persist
    // a digest of the actor-scoped projection, never raw private records or runtime paths.
    const actors = Object.keys(perceived)
      .sort()
      .map(id => {
        const { locationId, lifecycleState, scenes, observations, selfObservations, claims, goals, visibility } =
          builder.readFieldsFromEvents(address, brandId(id, 'CharacterId'), headSeq, events)
        return { id, locationId, lifecycleState, scenes, observations, selfObservations, claims, goals, visibility }
      })
    return hashWorldJson('perspectra/env-views/v1', { perceived, actors })
  } finally {
    store.close()
  }
}

// Only persist the published identity, even if a caller paired it with local installation data.
function snapshotPack(pack: EnvironmentPack): EnvironmentPack {
  const { id, version, sourceSchemaVersion, packHash, engineDigest, exportDigest } = pack
  return {
    id,
    version,
    sourceSchemaVersion,
    packHash,
    engineDigest,
    exportDigest,
    plugins: pack.plugins.map(({ id, version, artifactDigest, configDigest, dataVersion }) => ({
      id,
      version,
      artifactDigest,
      configDigest,
      ...(dataVersion === undefined ? {} : { dataVersion }),
    })),
  }
}

// Explicit projection: no debug recording, historical cursors or caller-owned extra fields.
function prefix(p: EnvironmentSnapshotPrefix) {
  return {
    pack: p.pack,
    start: p.start,
    determinism: p.determinism,
    cursor: p.cursor,
    head: p.head,
    queue: p.queue,
    nextStepCount: p.nextStepCount,
    activeActivities: p.activeActivities,
    protocols: p.protocols,
    ...(p.mind ? { mind: p.mind } : {}),
    playerMenuDigest: p.playerMenuDigest,
  }
}
function source(p: EnvironmentSnapshotOrigin) {
  return {
    sourceProjectId: p.sourceProjectId,
    ...(p.sourceCreateSeq !== undefined ? { sourceCreateSeq: p.sourceCreateSeq } : {}),
    sourceRequestId: p.sourceRequestId,
  }
}
function prefixDigest(value: Checkpoint) {
  const { engine, pluginSet, baseDigest, views } = value
  return hashWorldJson('perspectra/env-snapshot-prefix/v1', {
    ...prefix(value),
    engine,
    pluginSet,
    baseDigest,
    views,
  } as unknown as WorldJsonValue)
}
function metadataDigest(value: Checkpoint, prefixDigest: string) {
  const { id, title, publicationId, savedAt } = value
  return hashWorldJson('perspectra/env-snapshot-metadata/v1', {
    id,
    title,
    publicationId,
    savedAt,
    ...source(value),
    prefixDigest,
  })
}
function reference(value: Checkpoint, checksum: string, prefixDigest: string): EnvironmentSnapshotRef {
  const { id, publicationId, engine } = value
  return {
    id,
    publicationId,
    format: ENVIRONMENT_SNAPSHOT_FORMAT,
    digest: checksum,
    prefixDigest,
    producerEngineDigest: engine.digest,
  }
}

function readCheckpoint(path: string, publicationId: string, expected?: EnvironmentSnapshotRef) {
  try {
    const file = join(path, 'checkpoint.json')
    if (!lstatSync(file).isFile() || !lstatSync(join(path, 'tail')).isDirectory()) throw corrupt()
    const bytes = readFileSync(file)
    const checksum = digest(bytes)
    if (expected && expected.digest !== checksum) throw corrupt()
    const {
      prefixDigest: stored,
      metadataDigest: metadata,
      ...value
    } = JSON.parse(bytes.toString('utf8')) as Checkpoint & {
      prefixDigest: string
      metadataDigest: string
    }
    const snapshot = reference(value, checksum, prefixDigest(value))
    validate(snapshot)
    if (
      value.publicationId !== publicationId ||
      !isSnapshotIdentity(value) ||
      stored !== snapshot.prefixDigest ||
      metadata !== metadataDigest(value, stored) ||
      (expected && !same(snapshot, expected)) ||
      !sha256.test(value.playerMenuDigest) ||
      value.pack.engineDigest !== value.engine.digest ||
      value.queue.mind !== value.mind ||
      !Number.isSafeInteger(value.nextStepCount) ||
      value.nextStepCount < 0 ||
      new Date(value.savedAt).toISOString() !== value.savedAt ||
      !value.pluginSet ||
      'snapshot' in value.start ||
      'steps' in value
    )
      throw corrupt()
    return { value, snapshot }
  } catch (cause) {
    if (cause instanceof EnvironmentFault && cause.diagnostic.code === 'SNAPSHOT_CORRUPT') throw cause
    throw corrupt(cause)
  }
}

function published(path: string) {
  const readers = join(path, 'readers')
  try {
    if (!lstatSync(path).isDirectory() || !lstatSync(readers).isDirectory() || realpathSync(readers) !== readers)
      throw corrupt()
    return readers
  } catch (cause) {
    if (errno(cause) === 'ENOENT') throw unknown(cause)
    if (cause instanceof EnvironmentFault) throw cause
    throw corrupt(cause)
  }
}

function listingBounds(after: EnvironmentPage['after']) {
  if (after === undefined || after === 0) return
  const valid = (key: string) => {
    const date = key.slice(0, 24)
    return (
      publicationIdPattern.test(key.slice(24)) &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString() === date
    )
  }
  const [lower, upper, ...ties] = after.split('|')
  if (
    !lower ||
    !upper ||
    !valid(lower) ||
    !valid(upper) ||
    lower > upper ||
    ties.some(id => !publicationIdPattern.test(id))
  )
    throw fail('INVALID_PAGE', '快照列表游标无效。')
  return { lower, upper, ties: new Set(ties) }
}

export class EnvironmentSnapshotStore {
  readonly #directory: string
  readonly canOnlineDrop = process.platform === 'win32' || process.platform === 'linux'

  constructor(projectRoot: string, home = homedir()) {
    this.#directory = storage(() => {
      const key = digest(Buffer.from(realpathSync(projectRoot))).slice(7)
      return privateDir(privateDir(privateDir(realpathSync(home), '.perspectra-env'), 'snapshots'), key)
    })
  }

  async save(
    id: string,
    sim: LensSimulation,
    engine: RunEngine,
    input: EnvironmentSnapshotPrefix,
    onCleanupFailure?: (error: EnvironmentFault) => void,
  ) {
    const { title = id, protocols = {} } = input
    const identity = { id, title, pack: snapshotPack(input.pack), ...source(input) }
    if (
      !isSnapshotIdentity({ ...identity, determinism: input.determinism, protocols }) ||
      !Number.isSafeInteger(input.nextStepCount) ||
      input.nextStepCount < 0 ||
      !sha256.test(input.playerMenuDigest) ||
      input.pack.engineDigest !== engine.digest ||
      'snapshot' in input.start
    )
      throw fail('INVALID_SNAPSHOT', '快照标签、来源或恢复前缀无效。')
    const runtime = sim.previewRuntime
    const experiment = runtime.experiment
    if (!experiment || input.mind !== input.queue.mind || !same(input.queue, experiment.queue()))
      throw fail('NOT_SETTLED', '无法核实保存点的调度状态。')
    const savedPrefix = { ...prefix(input), ...identity, protocols: normalizeProtocols(protocols) }
    const publicationId = randomUUID()
    const stage = storage(() => mkdtempSync(join(this.#directory, '.pending-')))
    try {
      const saved = await experiment.snapshot(join(stage, 'tail'))
      if (
        saved.headSeq !== input.head.headSeq ||
        saved.tick !== input.head.tick ||
        !same(input.queue, experiment.queue())
      )
        throw fail('HEAD_CHANGED', '备份期间世界头或调度位置已改变。')
      const pluginSet = readPluginSet(runtime.dataDirectory)
      if (!pluginSet) throw fail('NOT_SETTLED', '缺少运行实例的插件兼容记录。')
      const value: Checkpoint = {
        ...savedPrefix,
        publicationId,
        engine,
        pluginSet,
        views: views(sim),
        baseDigest: saved.baseDigest,
        savedAt: new Date().toISOString(),
      }
      const file = join(stage, 'checkpoint.json')
      // list() has no caller-supplied checksum. Bind the publication separately
      // so identical world prefixes keep their identity across saves and forks.
      const checksum = prefixDigest(value)
      durableJson(file, { ...value, prefixDigest: checksum, metadataDigest: metadataDigest(value, checksum) })
      const ref = reference(value, digest(readFileSync(file)), checksum)
      mkdirSync(join(stage, 'readers'), { mode: 0o700 })
      renameSync(stage, join(this.#directory, publicationId))
      return ref
    } catch (cause) {
      removeSnapshotTemp(stage, onCleanupFailure)
      if (cause instanceof EnvironmentFault) throw cause
      throw fail('SNAPSHOT_SAVE_FAILED', '备份或发布快照失败。', cause)
    }
  }

  prepareRestore(
    ref: EnvironmentSnapshotRef,
    expectedPack: EnvironmentPack,
    engine: RunEngine,
    determinism: EnvironmentDeterminism,
    expectedMind: CaseV1['mind'] = undefined,
    expectedProtocols: EnvironmentProtocols = {},
  ): PreparedRestore {
    validate(ref)
    const path = join(this.#directory, ref.publicationId)
    const reader = join(published(path), randomUUID())
    try {
      // Competes with rmdir(readers). Never recreate a directory that drop has retired.
      mkdirSync(reader, { mode: 0o700 })
    } catch (cause) {
      if (errno(cause) === 'ENOENT') throw unknown(cause)
      throw corrupt(cause)
    }
    let released = false
    let copying = false
    let restored = false
    function release() {
      if (released || copying) return
      try {
        rmdirSync(reader)
      } catch (cause) {
        if (errno(cause) !== 'ENOENT') throw fail('READER_RELEASE_FAILED', '释放快照读者目录失败。', cause)
      }
      released = true
    }
    try {
      const { value } = readCheckpoint(path, ref.publicationId, ref)
      if (
        !same(value.pack, expectedPack) ||
        !same(value.engine, engine) ||
        !same(value.determinism, determinism) ||
        value.mind !== expectedMind ||
        !isEnvironmentProtocols(expectedProtocols) ||
        !same(normalizeProtocols(value.protocols), normalizeProtocols(expectedProtocols))
      )
        throw fail('INCOMPATIBLE_SNAPSHOT', '快照的包、插件、引擎、时钟、心智或连接协议不匹配。')
      return {
        value: structuredClone(value),
        release,
        async restore(targetDataDir) {
          if (released || copying || restored) throw fail('READER_CLOSED', '同一快照恢复句柄只能复制一次。')
          copying = true
          try {
            await restoreTail(join(path, 'tail'), targetDataDir, value.baseDigest)
            writePluginSet(targetDataDir, value.pluginSet)
          } catch (cause) {
            throw corrupt(cause)
          } finally {
            copying = false
            release()
          }
          restored = true
        },
        verify(sim, head, menu) {
          if (!restored) throw fail('RESTORE_NOT_COMPLETED', '当前句柄尚未成功恢复快照。')
          const runtime = sim.previewRuntime
          if (
            !same(head, value.head) ||
            !same(runtime.experiment?.queue(), value.queue) ||
            storage(() => views(sim)) !== value.views ||
            menu !== value.playerMenuDigest ||
            !same(
              storage(() => readPluginSet(runtime.dataDirectory)),
              value.pluginSet,
            )
          )
            throw fail('RESTORE_DIVERGED', '恢复后的世界头、调度、授权视图、玩家菜单或插件与保存点不一致。')
        },
      }
    } catch (cause) {
      release()
      throw cause
    }
  }

  list(page: EnvironmentPage = {}): EnvironmentResult<'snapshot.list'> {
    if (!isEnvironmentPage(page)) throw fail('INVALID_PAGE', '快照列表分页参数无效。')
    const { after, limit = 50, maxBytes = DEFAULT_PAGE_MAX_BYTES } = page
    const bounds = listingBounds(after)
    const items = new Map<string, EnvironmentSnapshotInfo>()
    for (const id of storage(() => readdirSync(this.#directory))) {
      if (!publicationIdPattern.test(id)) continue
      const path = join(this.#directory, id)
      try {
        published(path)
        const { snapshot, value } = readCheckpoint(path, id)
        published(path)
        const key = value.savedAt + id
        if (bounds) {
          if (key <= bounds.lower || key > bounds.upper) continue
          if (key !== bounds.upper && bounds.upper.startsWith(value.savedAt) && !bounds.ties.has(id)) continue
        }
        items.set(key, {
          origin: source(value),
          title: value.title,
          snapshot,
          savedAt: value.savedAt,
          head: value.head,
          nextStepCount: value.nextStepCount,
        })
      } catch (cause) {
        if (
          !(cause instanceof EnvironmentFault) ||
          !['UNKNOWN_SNAPSHOT', 'SNAPSHOT_CORRUPT'].includes(cause.diagnostic.code)
        )
          throw cause
      }
    }
    // Keep both ends of the original range in the cursor, even if its last
    // publication disappears. The same cursor works in another host process.
    const keys = [...items.keys()].sort()
    if (!keys.length) return { snapshots: [], cursor: '', more: false }
    // Random UUIDs do not encode publication order. Pin the other IDs sharing
    // the ceiling millisecond so a later publication cannot sort into that tie.
    const upper = bounds?.upper ?? keys.at(-1)!
    const ties =
      bounds?.ties ??
      keys
        .slice(0, -1)
        .filter(key => key.startsWith(upper.slice(0, 24)))
        .map(key => key.slice(24))
    const ceiling = [upper, ...ties].join('|')
    const snapshots: EnvironmentSnapshotInfo[] = []
    let cursor = ''
    let used = 0
    for (const key of keys.slice(0, limit)) {
      const item = items.get(key)!
      const next = key + '|' + ceiling
      const more = snapshots.length + 1 < keys.length
      const overhead = Buffer.byteLength(JSON.stringify({ snapshots: [], cursor: next, more }))
      const bytes = Buffer.byteLength(JSON.stringify(item)) + (snapshots.length ? 1 : 0)
      if (snapshots.length && overhead + used + bytes > maxBytes) break
      snapshots.push(item)
      cursor = next
      used += bytes
    }
    return { snapshots, cursor, more: snapshots.length < keys.length }
  }

  drop(ref: EnvironmentSnapshotRef) {
    validate(ref)
    if (!this.canOnlineDrop) throw fail('OFFLINE_ONLY', '当前平台只支持离线删除快照。')
    const path = join(this.#directory, ref.publicationId)
    let readers: string
    try {
      readers = published(path)
      readCheckpoint(path, ref.publicationId, ref)
    } catch (cause) {
      if (cause instanceof EnvironmentFault && cause.diagnostic.code === 'UNKNOWN_SNAPSHOT') return { dropped: false }
      // A concurrent drop can retire the publication between discovery and reading its metadata.
      if (
        cause instanceof EnvironmentFault &&
        !storage(() => lstatSync(join(path, 'readers'), { throwIfNoEntry: false }))
      )
        return { dropped: false }
      throw cause
    }
    try {
      rmdirSync(readers)
    } catch (cause) {
      const code = errno(cause)
      if (code === 'ENOENT') return { dropped: false }
      if (code && ['ENOTEMPTY', 'EEXIST', 'EBUSY', 'EPERM'].includes(code))
        throw fail('SNAPSHOT_BUSY', '快照仍被读取，请在恢复结束后重试。', cause)
      throw fail('SNAPSHOT_DROP_FAILED', '无法撤销快照发布。', cause)
    }
    // No future reader can enter this publication, even if physical cleanup fails.
    const trash = join(this.#directory, '.trash-' + ref.publicationId)
    try {
      renameSync(path, trash)
      rmSync(trash, { recursive: true, force: true, maxRetries: 5 })
    } catch (cause) {
      throw fail('SNAPSHOT_CLEANUP_FAILED', '快照已停止发布、物理释放未完成。', cause)
    }
    return { dropped: true }
  }
}
