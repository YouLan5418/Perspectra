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
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { hashWorldJson, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type { CaseDeterminism, CaseLegacyStart, CaseV1, RunEngine } from '@perspectra/sdk/debug'
import { readPluginSet, writePluginSet, type PluginSetRecord } from '../../runtime/plugin-set.ts'
import type { ExperimentSource } from '../../runtime/world-runtime.ts'
import { durableJson, restoreTail } from '../../tail-storage.ts'
import { digest } from '../acceptance-identity.ts'
import type { ExperimentTime } from '../debug/experiment.ts'
import { DebugFault } from '../debug/validate.ts'
import type { LensSimulation } from '../simulation.ts'
import type { EnvironmentPack } from './publication.ts'

const format = 'perspectra/env-snapshot/v1'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
const sha256 = /^sha256:[0-9a-f]{64}$/u
type Head = { headSeq: number; headHash: string; tick: number }
type Protocol = 'native_multi' | 'batch_single' | 'legacy_single'
export interface EnvironmentProtocols {
  default?: Protocol
  actors?: Record<string, Protocol>
}

export interface EnvironmentSnapshotRef {
  id: string
  publicationId: string
  format: typeof format
  digest: string
  prefixDigest: string
  producerEngineDigest: string
}

interface Source {
  sourceProjectId: string
  sourceCreateSeq?: number
  sourceRequestId: string
}

export interface EnvironmentSnapshotPrefix extends Source {
  pack: EnvironmentPack
  start: CaseLegacyStart
  determinism: CaseDeterminism
  cursor: ReturnType<ExperimentTime['cursor']>
  head: Head
  queue: NonNullable<ExperimentSource['resume']>
  nextStepCount: number
  activeActivities: [string, string, string, number][]
  protocols: EnvironmentProtocols
  mind?: CaseV1['mind']
  playerMenuDigest: string
}

interface Checkpoint extends EnvironmentSnapshotPrefix {
  id: string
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
  candidates: readonly { selector: unknown }[]
  expression: unknown
  canWait: boolean
}) {
  return hashWorldJson('perspectra/env-player-menu/v1', {
    selectors: menu.candidates.map(candidate => candidate.selector),
    expression: menu.expression,
    canWait: menu.canWait,
  } as WorldJsonValue)
}

function fail(code: string, message: string, cause?: unknown) {
  const fault = new DebugFault('checkpoint', code, '/snapshot', message, { retryable: code === 'SNAPSHOT_BUSY' })
  if (cause !== undefined) fault.cause = cause
  return fault
}
const corrupt = (cause?: unknown) => fail('SNAPSHOT_CORRUPT', '快照元数据或备份不完整，拒绝恢复。', cause)
const unknown = (cause?: unknown) => fail('UNKNOWN_SNAPSHOT', '快照不存在或已停止发布。', cause)
const errno = (cause: unknown) => (cause as NodeJS.ErrnoException).code
const label = (id: string) =>
  typeof id === 'string' && !!id.trim() && !/[/\\:]/u.test(id) && !id.includes('\0') && id !== '.' && id !== '..'

function validate(ref: EnvironmentSnapshotRef) {
  if (
    !ref ||
    ref.format !== format ||
    !label(ref.id) ||
    typeof ref.publicationId !== 'string' ||
    !uuid.test(ref.publicationId) ||
    ![ref.digest, ref.prefixDigest, ref.producerEngineDigest].every(s => typeof s === 'string' && sha256.test(s)) ||
    Object.keys(ref).length !== 6
  )
    throw fail('INVALID_SNAPSHOT', '请使用服务返回的完整快照引用。')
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
  return hashWorldJson('perspectra/env-views/v1', sim.perceived())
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
function source(p: Source) {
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
function reference(value: Checkpoint, checksum: string, prefixDigest: string): EnvironmentSnapshotRef {
  const { id, publicationId, engine } = value
  return { id, publicationId, format, digest: checksum, prefixDigest, producerEngineDigest: engine.digest }
}

function readCheckpoint(path: string, publicationId: string, expected?: EnvironmentSnapshotRef) {
  try {
    const file = join(path, 'checkpoint.json')
    if (!lstatSync(file).isFile() || !lstatSync(join(path, 'tail')).isDirectory()) throw corrupt()
    const bytes = readFileSync(file)
    const checksum = digest(bytes)
    if (expected && expected.digest !== checksum) throw corrupt()
    const { prefixDigest: stored, ...value } = JSON.parse(bytes.toString('utf8')) as Checkpoint & {
      prefixDigest: string
    }
    const snapshot = reference(value, checksum, prefixDigest(value))
    validate(snapshot)
    if (
      value.publicationId !== publicationId ||
      stored !== snapshot.prefixDigest ||
      (expected && !same(snapshot, expected)) ||
      !sha256.test(value.playerMenuDigest) ||
      value.pack.engineDigest !== value.engine.digest ||
      value.queue.mind !== value.mind ||
      !Number.isSafeInteger(value.nextStepCount) ||
      value.nextStepCount < 0 ||
      !value.sourceProjectId ||
      !value.sourceRequestId ||
      !value.savedAt ||
      !value.pluginSet ||
      'snapshot' in value.start ||
      'steps' in value
    )
      throw corrupt()
    return { value, snapshot }
  } catch (cause) {
    if (cause instanceof DebugFault && cause.diagnostic.code === 'SNAPSHOT_CORRUPT') throw cause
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
    throw cause
  }
}

export class EnvironmentSnapshotStore {
  readonly #directory: string
  readonly canOnlineDrop = process.platform === 'win32' || process.platform === 'linux'

  constructor(projectRoot: string, home = homedir()) {
    const key = digest(Buffer.from(realpathSync(projectRoot))).slice(7)
    this.#directory = privateDir(privateDir(privateDir(realpathSync(home), '.perspectra-env'), 'snapshots'), key)
  }

  async save(id: string, sim: LensSimulation, engine: RunEngine, input: EnvironmentSnapshotPrefix) {
    if (
      !label(id) ||
      !Number.isSafeInteger(input.nextStepCount) ||
      input.nextStepCount < 0 ||
      !sha256.test(input.playerMenuDigest) ||
      input.pack.engineDigest !== engine.digest ||
      !input.sourceProjectId ||
      !input.sourceRequestId ||
      'snapshot' in input.start
    )
      throw fail('INVALID_SNAPSHOT', '快照标签、来源或恢复前缀无效。')
    const runtime = sim.previewRuntime
    const experiment = runtime.experiment
    if (!experiment || input.mind !== input.queue.mind || !same(input.queue, experiment.queue()))
      throw fail('NOT_SETTLED', '无法核实保存点的调度状态。')
    const publicationId = randomUUID()
    const stage = mkdtempSync(join(this.#directory, '.pending-'))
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
        ...prefix(input),
        pack: snapshotPack(input.pack),
        ...source(input),
        id,
        publicationId,
        engine,
        pluginSet,
        savedAt: new Date().toISOString(),
        views: views(sim),
        baseDigest: saved.baseDigest,
      }
      const file = join(stage, 'checkpoint.json')
      // list() has no caller-supplied digest. Keep the prefix checksum in the
      // publication too, so it cannot mint a fresh reference for a damaged prefix.
      const checksum = prefixDigest(value)
      durableJson(file, { ...value, prefixDigest: checksum })
      const ref = reference(value, digest(readFileSync(file)), checksum)
      mkdirSync(join(stage, 'readers'), { mode: 0o700 })
      renameSync(stage, join(this.#directory, publicationId))
      return ref
    } catch (cause) {
      rmSync(stage, { recursive: true, force: true, maxRetries: 5 })
      if (cause instanceof DebugFault) throw cause
      throw fail('SNAPSHOT_SAVE_FAILED', '备份或发布快照失败。', cause)
    }
  }

  prepareRestore(
    ref: EnvironmentSnapshotRef,
    expectedPack: EnvironmentPack,
    engine: RunEngine,
    determinism: CaseDeterminism,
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
        !same(value.protocols, expectedProtocols)
      )
        throw fail('INCOMPATIBLE_SNAPSHOT', '快照的包、插件、引擎、时钟、心智或连接协议不匹配。')
      return {
        value: structuredClone(value),
        release,
        async restore(targetDataDir) {
          if (released || copying) throw fail('READER_CLOSED', '同一快照恢复句柄只能复制一次。')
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
        },
        verify(sim, head, menu) {
          const runtime = sim.previewRuntime
          if (
            !same(head, value.head) ||
            !same(runtime.experiment?.queue(), value.queue) ||
            views(sim) !== value.views ||
            menu !== value.playerMenuDigest ||
            !same(readPluginSet(runtime.dataDirectory), value.pluginSet)
          )
            throw fail('RESTORE_DIVERGED', '恢复后的世界头、调度、授权视图、玩家菜单或插件与保存点不一致。')
        },
      }
    } catch (cause) {
      release()
      throw cause
    }
  }

  list(after?: string, limit = 50) {
    if ((after !== undefined && !uuid.test(after)) || !Number.isInteger(limit) || limit < 1 || limit > 500)
      throw fail('INVALID_PAGE', '快照分页需要有效游标和 1–500 的条数。')
    const items: (Source & { snapshot: EnvironmentSnapshotRef; savedAt: string; head: Head; nextStepCount: number })[] =
      []
    let more = false
    for (const id of readdirSync(this.#directory).sort()) {
      if (!uuid.test(id) || (after && id <= after)) continue
      const path = join(this.#directory, id)
      try {
        published(path)
        const { snapshot, value } = readCheckpoint(path, id)
        published(path)
        if (items.length === limit) {
          more = true
          break
        }
        items.push({
          ...source(value),
          snapshot,
          savedAt: value.savedAt,
          head: value.head,
          nextStepCount: value.nextStepCount,
        })
      } catch (cause) {
        if (!(cause instanceof DebugFault) || !['UNKNOWN_SNAPSHOT', 'SNAPSHOT_CORRUPT'].includes(cause.diagnostic.code))
          throw cause
      }
    }
    return { items, more, cursor: items.at(-1)?.snapshot.publicationId ?? after }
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
      if (cause instanceof DebugFault && cause.diagnostic.code === 'UNKNOWN_SNAPSHOT') return { dropped: false }
      // A concurrent drop can retire the publication between discovery and reading its metadata.
      if (cause instanceof DebugFault && !lstatSync(join(path, 'readers'), { throwIfNoEntry: false }))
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
      throw cause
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
