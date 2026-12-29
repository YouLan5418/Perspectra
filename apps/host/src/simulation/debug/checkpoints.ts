import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import type {
  CaseBudget,
  CaseDeterminism,
  CaseLegacyStart,
  CasePack,
  CaseSnapshot,
  CaseStep,
  CaseV1,
  RunEngine,
} from '@perspectra/sdk/debug'
import { hashWorldJson, type WorldJsonValue } from '@perspectra/sdk/contracts'
import { readPluginSet, writePluginSet, type PluginSetRecord } from '../../runtime/plugin-set.ts'
import { durableJson, restoreTail } from '../../tail-storage.ts'
import { digest } from '../acceptance-identity.ts'
import type { LensSimulation } from '../simulation.ts'
import type { ExperimentSource } from '../../runtime/world-runtime.ts'
import type { ExperimentTime } from './experiment.ts'
import { DebugFault, validatePaths } from './validate.ts'
import type { SavedConnections } from './routes.ts'

/** An optional file pin never removes the engine binding of a live snapshot. */
export function runtimePack(pack: CasePack, engine: RunEngine) {
  return { ...pack, engineDigest: pack.engineDigest ?? engine.digest }
}

type Coordinate = { headSeq: number; headHash: string; tick: number }
export interface Prefix {
  pack: CasePack
  start: CaseLegacyStart
  steps: CaseStep[]
  modes: SavedConnections
  determinism: CaseDeterminism
  cursor: ReturnType<ExperimentTime['cursor']>
  head: Coordinate
  queue: NonNullable<ExperimentSource['resume']>
  starts: [string, string, string, number][]
  spent: CaseBudget
}
interface Checkpoint extends Prefix {
  id: string
  engine: RunEngine
  pluginSet?: PluginSetRecord
  baseDigest: string
  views: string
}
export interface Restored {
  value: Checkpoint
  restore(data: string): Promise<void>
  verify(sim: LensSimulation, head: Coordinate): void
}

const format = 'perspectra/tail-test/v1'
function fail(code: string, message: string) {
  return new DebugFault('checkpoint', code, '/snapshot', message)
}
function ref(value: Checkpoint, bytes: Buffer): CaseSnapshot {
  const { id, engine, head, steps, modes, start, determinism, cursor, pack, queue, starts } = value
  const prefixDigest = hashWorldJson('perspectra/checkpoint-prefix/v1', {
    head,
    steps,
    modes,
    start,
    determinism,
    cursor,
    pack,
    queue,
    starts,
  } as unknown as WorldJsonValue)
  return { id, format, digest: digest(bytes), prefixDigest, producerEngineDigest: engine.digest }
}
function views(sim: LensSimulation) {
  return digest(Buffer.from(JSON.stringify(sim.perceived())))
}
function privateDir(parent: string, name: string) {
  const path = join(parent, name)
  if (!existsSync(path)) mkdirSync(path, { mode: 0o700 })
  const stat = lstatSync(path)
  if (
    !stat.isDirectory() ||
    realpathSync(path) !== path ||
    (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))
  )
    throw fail('UNTRUSTED_DIRECTORY', '测试快照需要当前用户独占的目录。')
  return path
}

/** Only this user's verified, project-local index can resolve an opaque checkpoint.
 * Never read a backup path supplied in a pack, request or import. */
export class CheckpointStore {
  readonly #key: string
  readonly #home: string
  constructor(root: string, home = homedir()) {
    this.#key = digest(Buffer.from(realpathSync(root))).slice(7)
    this.#home = home
  }
  #directory() {
    return privateDir(privateDir(privateDir(realpathSync(this.#home), '.perspectra-debug'), 'snapshots'), this.#key)
  }
  async save(id: string, sim: LensSimulation, engine: RunEngine, prefix: Prefix) {
    const dir = this.#directory(),
      stage = mkdtempSync(join(dir, '.pending-'))
    try {
      const runtime = sim.previewRuntime
      if (!runtime.experiment) throw fail('NOT_SETTLED', '测试世界未开启。')
      const saved = await runtime.experiment.snapshot(join(stage, 'tail'))
      if (saved.headSeq !== prefix.head.headSeq || saved.tick !== prefix.head.tick)
        throw fail('HEAD_CHANGED', '静止点已前移，请先核对最新世界头。')
      const pluginSet = readPluginSet(runtime.dataDirectory)
      const value: Checkpoint = {
        ...prefix,
        id,
        engine,
        views: views(sim),
        baseDigest: saved.baseDigest,
        ...(pluginSet ? { pluginSet } : {}),
      }
      const file = join(stage, 'checkpoint.json')
      durableJson(file, value)
      const pointer = ref(value, readFileSync(file))
      const target = join(dir, pointer.digest.slice(7))
      if (!existsSync(target)) renameSync(stage, target)
      return pointer
    } catch (error) {
      if (error instanceof DebugFault) throw error
      throw fail('NOT_SETTLED', '备份未完成，请确认角色、必要投递和写入全部结束。')
    } finally {
      rmSync(stage, { recursive: true, force: true, maxRetries: 3 })
    }
  }
  bind(pointer: CaseSnapshot, doc: CaseV1, engine: RunEngine): Restored {
    const restored = this.load(pointer, runtimePack(doc.pack, engine), engine, doc.determinism)
    if (restored.value.queue.mind !== doc.mind)
      throw new DebugFault(
        'checkpoint',
        'CHECKPOINT_MODE_MISMATCH',
        '/mind',
        '快照中的反思和习惯授权与本次模式不同，请按原模式恢复或从开局重放。',
      )
    validatePaths(doc, restored.value)
    return restored
  }
  load(pointer: CaseSnapshot, pack: CasePack, engine: RunEngine, determinism: CaseDeterminism): Restored {
    if (
      pointer.format !== format ||
      pointer.producerEngineDigest !== engine.digest ||
      !/^sha256:[0-9a-f]{64}$/u.test(pointer.digest)
    )
      throw fail('INCOMPATIBLE_SNAPSHOT', '快照的格式或引擎与当前测试不兼容。')
    const path = join(this.#directory(), pointer.digest.slice(7))
    const corrupt = () => fail('SNAPSHOT_CORRUPT', '快照不存在或内容已改变，未挂载。可从完整用例重放。')
    try {
      if (realpathSync(path) !== path) throw corrupt()
      const file = join(path, 'checkpoint.json')
      if (!lstatSync(file).isFile()) throw corrupt()
      const bytes = readFileSync(file)
      if (pointer.digest !== digest(bytes)) throw corrupt()
      const value = JSON.parse(bytes.toString('utf8')) as Checkpoint
      if (!same(pointer, ref(value, bytes))) throw corrupt()
      if (!same(value.pack, pack) || !same(value.determinism, determinism))
        throw fail('INCOMPATIBLE_SNAPSHOT', '快照的包、插件或时钟配置已经改变。')
      return {
        value,
        async restore(data) {
          try {
            await restoreTail(join(path, 'tail'), data, value.baseDigest)
            if (value.pluginSet) writePluginSet(data, value.pluginSet)
          } catch {
            throw corrupt()
          }
        },
        verify(sim, head) {
          if (!same(head, value.head) || views(sim) !== value.views)
            throw fail('RESTORE_DIVERGED', '恢复后世界头或角色观察与保存点不符，已停止挂载。')
        },
      }
    } catch (error) {
      if (error instanceof DebugFault) throw error
      throw corrupt()
    }
  }
}
