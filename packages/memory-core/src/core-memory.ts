import { unlinkSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  brandId,
  canonicalizeWorldJson,
  type WorldAddress,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import type { WorldReader } from '@perspectra/sdk'
import type { MemoryRequest } from '@perspectra/sdk'
import { identityEntry } from './alias-history.ts'
import { segments } from './node/archive.ts'
import type { CoreRunner } from './node/worker-client.ts'
import { queryProvenance, recallInput } from './node/recall-transfer.ts'

import { appendTrace } from './node/trace.ts'

function checkArchiveVersion(value: WorldJsonObject) {
  if (typeof value.schemaVersion === 'number' && value.schemaVersion > 1)
    throw new Error('长期记忆文件版本过高，请升级 Perspectra 后再打开。')
  if (value.schemaVersion !== undefined && value.schemaVersion !== 1) throw new Error('长期记忆文件版本字段损坏。')
}

function object(value: WorldJsonValue | undefined): WorldJsonObject {
  if (value === null || value === undefined || Array.isArray(value) || typeof value !== 'object')
    throw new TypeError('invalid memory object')
  return value as WorldJsonObject
}
const same = (left: WorldJsonValue, right: WorldJsonValue) =>
  Buffer.compare(canonicalizeWorldJson(left), canonicalizeWorldJson(right)) === 0

function freezeArchive(value: WorldJsonValue): void {
  if (value === null || typeof value !== 'object') return
  for (const child of Array.isArray(value) ? value : Object.values(value)) freezeArchive(child)
  Object.freeze(value)
}

export interface MemoryContextBudget {
  readonly triggerTokens: number
  readonly compactTokens: number
  readonly minimumRecentTokens?: number
}
export const DEFAULT_MEMORY_CONTEXT_BUDGET: MemoryContextBudget = {
  triggerTokens: 170_000,
  compactTokens: 120_000,
  minimumRecentTokens: 16_000,
}
export const MEMORY_DELIVERY_BUDGET = { maxItems: 6, maxJsonChars: 12_000 } as const

/** Conservative local estimate, not the gateway's tokenizer: ASCII / 3, other code points / 1. */
export function estimateContextTokens(text: string): number {
  let ascii = 0,
    other = 0
  for (const char of text) {
    if (char.codePointAt(0)! < 128) ascii++
    else other++
  }
  return Math.ceil(ascii / 3 + other)
}

const needsAttribution = (kind: WorldJsonValue | undefined) =>
  kind === 'reported_speech' || kind === 'subjective_inference' || kind === 'self_intention'

function lacksAttribution(cached: WorldJsonObject) {
  const sources = object(cached.archive).sources as WorldJsonObject[]
  return sources.some(row => needsAttribution(row.epistemicKind) && row.attribution === undefined)
}

type Snapshot = { scope: WorldJsonObject; sources: WorldJsonObject[]; tick: number }
export interface MemoryBuildOptions {
  readonly run?: CoreRunner
  /** A character's own memory model; characters without one use the shared runners. */
  readonly runFor?: (actor: string) => { readonly recall: CoreRunner; readonly build: CoreRunner } | undefined
  readonly roleConcurrency?: number
  readonly retainConcurrency?: number
  readonly worldVersion?: string
  readonly versionValid?: () => boolean
}
interface SourceStatus {
  readonly headSeq?: number
  readonly capturedThroughSeq?: number
  readonly memoryEpoch?: number
  readonly epoch: number | undefined
  readonly hash: string | undefined
  readonly revoked: readonly number[]
}
interface BuildJob {
  readonly checkSources: () => void
  readonly id: string
  readonly actor: string
  readonly prefix: number
  readonly compactedThrough: number
  readonly reuse?: WorldJsonObject
  readonly snapshot: Snapshot
  readonly worldVersion: string
  readonly input: WorldJsonObject
  readonly controller: AbortController
  readonly frozenAt: number
  readonly done: Promise<void>
  readonly finish: () => void
  started: boolean
  failure?: unknown
}

/** Host adapter only. The Core worker receives authorized snapshots, never world paths or other roles' views. */
export class CoreMemoryAdapter {
  readonly #sourcePrefixes = new Map<
    string,
    {
      through: number
      epoch: number
      runtimeEpoch: number | undefined
      hash: string | undefined
      rows: WorldJsonObject[]
    }
  >()
  readonly #directory: string
  readonly #archives = new Map<string, { version: string; data: WorldJsonObject }>()
  readonly #aliases = new Map<string, { archive: WorldJsonObject | undefined; entries: WorldJsonObject[] }>()
  readonly #verifiedSources = new WeakMap<WorldJsonObject, WorldJsonObject[]>()
  readonly #pending = new Map<string, number>()
  readonly #reflections = new Map<string, number>()
  readonly #attempted = new Map<string, number>()
  readonly #jobs = new Map<string, BuildJob>()
  readonly #buildRun: CoreRunner
  readonly #runFor: MemoryBuildOptions['runFor']
  readonly #roleConcurrency: number
  readonly #retainConcurrency: number
  readonly #worldVersion: string
  readonly #versionValid: () => boolean
  #installationGate: Promise<void> | undefined
  #releaseInstallation: (() => void) | undefined
  holdInstallation(): void {
    if (!this.#installationGate)
      this.#installationGate = new Promise<void>(done => {
        this.#releaseInstallation = done
      })
  }
  releaseInstallation(): void {
    this.#releaseInstallation?.()
    this.#releaseInstallation = undefined
    this.#installationGate = undefined
  }
  #active = 0
  #closed = false
  #counts = { completed: 0, failed: 0, discarded: 0, cancelled: 0 }
  #startedAt: number | null = null
  #finishedAt: number | null = null
  constructor(
    readonly world: WorldReader & {
      sourceStatus?: (through?: number, actor?: Parameters<WorldReader['authorizedSources']>[0]) => SourceStatus
      sourceDelta?: (
        actor: Parameters<WorldReader['authorizedSources']>[0],
        through: number,
        after: number,
        epoch: number,
        priorHash?: string,
        priorRuntimeEpoch?: number,
      ) => {
        hash?: string
        start: number
        epoch: number
        runtimeEpoch?: number | undefined
        sources: ReturnType<WorldReader['authorizedSources']>
        ticks: ReturnType<WorldReader['eventTicks']>
      }
    },
    readonly dataDirectory: string,
    readonly address: WorldAddress,
    readonly run: CoreRunner,
    readonly budget: MemoryContextBudget = DEFAULT_MEMORY_CONTEXT_BUDGET,
    build: MemoryBuildOptions = {},
    readonly deliveryBudget: { maxItems: number; maxJsonChars: number } = MEMORY_DELIVERY_BUDGET,
  ) {
    if (
      !Number.isSafeInteger(deliveryBudget.maxItems) ||
      deliveryBudget.maxItems < 1 ||
      deliveryBudget.maxItems > 30 ||
      !Number.isSafeInteger(deliveryBudget.maxJsonChars) ||
      deliveryBudget.maxJsonChars < 1000 ||
      deliveryBudget.maxJsonChars > 64000
    )
      throw new TypeError('invalid memory delivery budget')
    if (
      !Number.isSafeInteger(budget.triggerTokens) ||
      !Number.isSafeInteger(budget.compactTokens) ||
      budget.compactTokens <= 0 ||
      budget.triggerTokens <= budget.compactTokens
    )
      throw new TypeError('invalid memory context budget')
    this.#worldVersion = build.worldVersion ?? randomUUID()
    this.#versionValid = build.versionValid ?? (() => !this.#closed)
    this.#buildRun = build.run ?? run
    this.#runFor = build.runFor
    this.#roleConcurrency = build.roleConcurrency ?? 2
    this.#retainConcurrency = build.retainConcurrency ?? 2
    if (
      ![this.#roleConcurrency, this.#retainConcurrency].every(n => Number.isInteger(n) && n >= 1 && n <= 4) ||
      !Number.isSafeInteger(budget.minimumRecentTokens ?? 16_000) ||
      (budget.minimumRecentTokens ?? 16_000) < 0
    )
      throw new TypeError('invalid memory build limits')
    this.#directory = resolve(dataDirectory, 'memory-core')
    mkdirSync(this.#directory, { recursive: true })
  }
  #path(actor: string): string {
    return resolve(this.#directory, Buffer.from(actor).toString('base64url') + '.json')
  }
  #load(actor: string, captured?: Snapshot, verifyCutoff = false): WorldJsonObject | undefined {
    const path = this.#path(actor)
    const stat = statSync(path, { bigint: true, throwIfNoEntry: false })
    if (!stat) {
      if (this.#archives.delete(actor)) this.#aliases.delete(actor)
      return undefined
    }
    // Files are atomically replaced. Include file identity and nanosecond changes
    // for reinstalls of the same prefix, including replacements from another adapter.
    const version = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
    const prior = this.#archives.get(actor)
    const hit = prior?.version === version
    if (!hit) this.#aliases.delete(actor)
    const cached = hit ? prior.data : object(JSON.parse(readFileSync(path, 'utf8')))
    if (!hit) checkArchiveVersion(cached)
    // An archive and its index are indivisible. Fall back to the raw authorized
    // tail until the next build rather than delivering a partial summary.
    const cutoff = verifyCutoff ? this.#prefix(actor, cached) : undefined
    const prefix = verifyCutoff ? this.#sourcePrefixes.get(actor) : undefined
    const status = this.world.sourceStatus?.(
      prefix?.through ?? cutoff,
      captured ? undefined : brandId(actor, 'CharacterId'),
    )
    if (status?.revoked.length) {
      const revoked = new Set(status.revoked)
      if ((object(cached.archive).sources as WorldJsonObject[]).some(row => revoked.has(Number(row.worldSeq))))
        return undefined
    }
    const legacy = !hit && lacksAttribution(cached)
    // Coverage, not the number of authorized rows, decides whether this archive can
    // be verified. An incomplete namespace must never trim raw history or supply aliases.
    const through = status?.capturedThroughSeq
    if (through !== undefined && through < Number(object(object(cached.archive).scope).asOfWorldSeq)) {
      if (through > 0) this.#validate(cached, this.#snapshot(actor, false), legacy, through)
      else
        this.#checkedArchive(cached, {
          worldAddress: { ...this.address },
          characterId: actor,
          asOfWorldSeq: status?.headSeq ?? this.world.head().headSeq,
        })
      return undefined
    }
    // Old summaries omit attribution. Check integrity before discarding them even
    // when the complete captured prefix has zero authorized rows.
    if (legacy) {
      const snapshot = captured ?? this.#snapshot(actor, false)
      if (!captured && through === undefined && !snapshot.sources.length) this.#checkedArchive(cached, snapshot.scope)
      else this.#validate(cached, snapshot, true)
      return undefined
    }
    // Authenticate the entire cached source prefix, even if the archive covers less.
    // A matching event hash alone cannot detect a reset of the role's namespace.
    if (cutoff !== undefined && through !== undefined) {
      if (
        prefix &&
        prefix.through >= cutoff &&
        prefix.through <= through &&
        status?.hash &&
        status.hash === prefix.hash &&
        status.epoch !== undefined &&
        status.epoch === prefix.runtimeEpoch &&
        status.memoryEpoch === prefix.epoch
      ) {
        this.#validate(cached, {
          scope: { worldAddress: { ...this.address }, characterId: actor, asOfWorldSeq: prefix.through },
          sources: prefix.rows,
        })
      } else this.#validate(cached, this.#snapshot(actor, false))
    }
    if (!hit) freezeArchive(cached)
    this.#archives.delete(actor)
    if (this.#archives.size >= 4) {
      const evicted = this.#archives.keys().next().value!
      this.#archives.delete(evicted)
      this.#aliases.delete(evicted)
    }
    this.#archives.set(actor, { version, data: cached })
    return cached
  }

  #guard(snapshot: Snapshot) {
    const through = Number(snapshot.scope.asOfWorldSeq)
    const actor = brandId(String(snapshot.scope.characterId), 'CharacterId')
    const initial = this.world.sourceStatus?.(through, actor)
    return () => {
      if (this.#closed || !this.#versionValid()) throw new Error('memory task world version expired')
      if (!initial) return
      const status = this.world.sourceStatus!(through, actor)
      if (status.epoch === undefined || status.epoch !== initial.epoch || !status.hash || status.hash !== initial.hash)
        throw new Error('memory task world version expired')
      const revoked = new Set(status.revoked)
      if (revoked.size && snapshot.sources.some(row => revoked.has(Number(row.worldSeq))))
        throw new Error('memory source revoked')
      if (status.memoryEpoch !== initial.memoryEpoch) throw new Error('memory task role epoch expired')
    }
  }
  #aliasIndex: Map<string, WorldJsonObject[]> | undefined
  #saveIndex(index: Map<string, WorldJsonObject[]>) {
    const path = resolve(this.#directory, 'aliases.index')
    writeFileSync(path + '.tmp', JSON.stringify(Object.fromEntries(index)), { flush: true })
    renameSync(path + '.tmp', path)
    this.#aliasIndex = index
  }
  #loadIndex() {
    if (this.#aliasIndex) return this.#aliasIndex
    const path = resolve(this.#directory, 'aliases.index')
    if (existsSync(path)) {
      const raw = object(JSON.parse(readFileSync(path, 'utf8')))
      return (this.#aliasIndex = new Map(Object.entries(raw) as [string, WorldJsonObject[]][]))
    }
    // 旧存档按角色一次性提取身份，索引不包含请求正文。交付前仍逐条验证世界与前缀。
    const index = new Map<string, WorldJsonObject[]>()
    const trace = resolve(this.#directory, 'recall-trace.jsonl')
    if (existsSync(trace)) {
      const headSeq = this.world.head().headSeq
      for (const line of readFileSync(trace, 'utf8').split('\n').filter(Boolean)) {
        const row = object(JSON.parse(line)),
          own = object(row.scope)
        if (
          typeof row.actor !== 'string' ||
          own.characterId !== row.actor ||
          !same(own.worldAddress!, { ...this.address }) ||
          !Number.isSafeInteger(own.asOfWorldSeq) ||
          Number(own.asOfWorldSeq) > headSeq
        )
          throw new Error('identity trace crosses authorized world or prefix')
        const entry: WorldJsonObject = {
          ...identityEntry(object(object(row.request).context), own, Number(own.asOfWorldSeq)),
          ...(typeof row.eventHash === 'string' ? { eventHash: row.eventHash } : {}),
        }
        const entries = index.get(row.actor) ?? []
        if (!entries.some(e => same(e.people!, entry.people!))) entries.push(entry)
        index.set(row.actor, entries)
      }
      this.#saveIndex(index)
    } else this.#aliasIndex = index
    return index
  }
  #matchesAlias(entry: WorldJsonObject) {
    return (
      entry.eventHash === undefined ||
      !this.world.sourceStatus ||
      this.world.sourceStatus(Number(entry.worldSeq)).hash === entry.eventHash
    )
  }
  #restoreAliases(
    actor: string,
    scope: WorldJsonObject,
    cached: WorldJsonObject | undefined,
    recheck = false,
  ): WorldJsonObject[] {
    const prior = this.#aliases.get(actor)
    if (prior && prior.archive === cached) {
      // A fresh source delta already checked ancestry. Snapshot-only calls
      // must also verify the newest bound view without forcing catch-up.
      const latest = recheck ? prior.entries.findLast(entry => entry.eventHash !== undefined) : undefined
      if (!latest || this.#matchesAlias(latest)) return prior.entries
    }
    const entries = this.#readAliases(actor, scope, cached)
    this.#aliases.set(actor, { archive: cached, entries })
    return entries
  }
  #readAliases(actor: string, scope: WorldJsonObject, cached: WorldJsonObject | undefined) {
    const seedPath = resolve(this.dataDirectory, 'memory-aliases.json')
    const seed = existsSync(seedPath) ? object(JSON.parse(readFileSync(seedPath, 'utf8'))) : {}
    const entries = [
      ...((cached?.aliasHistory ?? []) as WorldJsonObject[]),
      ...((seed[actor] ?? []) as WorldJsonObject[]),
      ...(this.#loadIndex().get(actor) ?? []),
    ]
    for (const entry of entries) {
      const own = object(entry.scope)
      if (
        own.characterId !== actor ||
        !same(own.worldAddress!, scope.worldAddress!) ||
        !Number.isSafeInteger(entry.worldSeq) ||
        Number(entry.worldSeq) > Number(scope.asOfWorldSeq) ||
        !Number.isSafeInteger(own.asOfWorldSeq) ||
        Number(own.asOfWorldSeq) > Number(scope.asOfWorldSeq)
      )
        throw new Error('identity history crosses authorized world or prefix')
    }
    const verified = entries.filter(entry => this.#matchesAlias(entry))
    return verified.filter((e, i) => verified.findIndex(other => same(e.people!, other.people!)) === i)
  }
  #snapshot(actor: string, catchUp = true): { scope: WorldJsonObject; sources: WorldJsonObject[]; tick: number } {
    const head = this.world.head()
    const characterId = brandId(actor, 'CharacterId')
    const last = this.#sourcePrefixes.get(actor)
    const prior = last?.hash && last.runtimeEpoch !== undefined ? last : undefined
    const delta = catchUp
      ? this.world.sourceDelta?.(
          characterId,
          head.headSeq,
          prior?.through ?? 0,
          prior?.epoch ?? 0,
          prior?.hash,
          prior?.runtimeEpoch,
        )
      : undefined
    const sources = delta?.sources ?? this.world.authorizedSources(characterId, head.headSeq, { catchUp })
    // The host supplies timestamps only for the character's already authorized source rows.
    const ticks = new Map((delta?.ticks ?? this.world.eventTicks(head.headSeq)).map(e => [e.seq, e.tick]))
    const added: WorldJsonObject[] = sources.map(source => {
      const tick = ticks.get(source.sourceSeq)
      if (tick === undefined) throw new Error('authorized source timestamp is missing')
      return {
        sourceId: source.sourceId,
        sourceHash: source.sourceHash,
        epistemicKind: source.epistemicKind,
        worldSeq: source.sourceSeq,
        characterId: actor,
        worldAddress: { ...this.address },
        text: source.text,
        ...(needsAttribution(source.epistemicKind)
          ? { attribution: 'attribution' in source ? object(source.attribution as WorldJsonValue) : {} }
          : {}),
        knownTick: tick,
      }
    })
    const rows = delta?.start && prior ? (added.length ? [...prior.rows, ...added] : prior.rows) : added
    if (delta) {
      if (delta.start === 0) this.#aliases.delete(actor)
      for (const row of added) freezeArchive(row)
      this.#sourcePrefixes.set(actor, {
        through: head.headSeq,
        epoch: delta.epoch,
        runtimeEpoch: delta.runtimeEpoch,
        hash: delta.hash,
        rows,
      })
    }
    return {
      scope: { worldAddress: { ...this.address }, characterId: actor, asOfWorldSeq: head.headSeq },
      tick: head.tick,
      sources: rows,
    }
  }
  #checkedArchive(cached: WorldJsonObject, expectedScope: WorldJsonObject) {
    checkArchiveVersion(cached)
    const archive = object(cached.archive),
      scope = object(archive.scope),
      index = object(cached.index)
    if (
      !same(scope.worldAddress!, expectedScope.worldAddress!) ||
      scope.characterId !== expectedScope.characterId ||
      !Number.isSafeInteger(scope.asOfWorldSeq) ||
      Number(scope.asOfWorldSeq) < 0 ||
      Number(scope.asOfWorldSeq) > Number(expectedScope.asOfWorldSeq) ||
      !same(index.scope!, scope)
    )
      throw new Error('memory archive belongs to another role, world or future prefix')
    return { archive, scope }
  }
  #validate(
    cached: WorldJsonObject,
    snapshot: Pick<Snapshot, 'scope' | 'sources'>,
    legacy = false,
    partialThrough?: number,
  ): void {
    const { archive, scope } = this.#checkedArchive(cached, snapshot.scope)
    const limit = partialThrough ?? Number(scope.asOfWorldSeq)
    const expected = snapshot.sources.filter(s => Number(s.worldSeq) <= limit)
    // Only a full comparison of an installed, deeply frozen file may establish a match.
    // Check every row in order, including length: a reset or fork rebuilds row identities.
    const actor = String(scope.characterId)
    const installedFile = !legacy && partialThrough === undefined && this.#archives.get(actor)?.data === cached
    const verified = installedFile ? this.#verifiedSources.get(cached) : undefined
    if (verified?.length && verified.length === expected.length && expected.every((row, i) => row === verified[i]))
      return
    const installed =
      partialThrough === undefined
        ? archive.sources!
        : (archive.sources as WorldJsonObject[]).filter(s => Number(s.worldSeq) <= limit)
    const original = legacy ? expected.map(({ attribution: _attribution, ...row }) => row) : expected
    if (!same(installed, original)) {
      if (this.#sourcePrefixes.get(actor)?.rows === snapshot.sources) this.#sourcePrefixes.delete(actor)
      throw new Error('memory source prefix changed')
    }
    if (installedFile && this.#sourcePrefixes.get(actor)?.rows === snapshot.sources)
      this.#verifiedSources.set(cached, expected)
  }
  archivePrefix(actor: string): number {
    return this.#prefix(actor, this.#load(actor, undefined, true))
  }
  #prefix(actor: string, cached: WorldJsonObject | undefined): number {
    if (!cached) return 0
    const scope = object(object(cached.archive).scope)
    if (
      scope.characterId !== actor ||
      !same(scope.worldAddress!, { ...this.address }) ||
      !Number.isSafeInteger(scope.asOfWorldSeq) ||
      Number(scope.asOfWorldSeq) < 0
    )
      throw new Error('memory archive belongs to another role or world')
    return Number(scope.asOfWorldSeq)
  }
  // Reflection may run well before the compression threshold. Only a real
  // compaction or manual refresh transfers ownership of the raw window.
  #compacted(actor: string, cached: WorldJsonObject | undefined): number {
    const prefix = this.#prefix(actor, cached)
    const end = Number(cached?.compactedThrough ?? prefix)
    if (!Number.isSafeInteger(end) || end < 0 || end > prefix) throw new Error('invalid memory compaction prefix')
    return end
  }
  shortTermAfterSeq(actor: string): number {
    const cached = this.#load(actor, undefined, true)
    if (!cached) return 0
    const prefix = this.#compacted(actor, cached)
    if (!prefix) return 0
    // A small overlapping raw tail prevents a manual refresh from clearing all recent experience.
    let tokens = 0,
      afterSeq = prefix
    for (const source of (object(cached.archive).sources as WorldJsonObject[]).toReversed()) {
      if (Number(source.worldSeq) > prefix) continue
      if (tokens >= (this.budget.minimumRecentTokens ?? 16_000)) break
      tokens += estimateContextTokens(JSON.stringify(source))
      afterSeq = Math.min(afterSeq, Number(source.worldSeq) - 1)
    }
    return Math.max(0, afterSeq)
  }
  backgroundState(): WorldJsonObject {
    return {
      running: this.#active,
      queued: this.#jobs.size - this.#active,
      ...this.#counts,
      startedAt: this.#startedAt,
      finishedAt: this.#finishedAt,
      roleConcurrency: this.#roleConcurrency,
      retainConcurrency: this.#retainConcurrency,
    }
  }
  get hasPendingCompaction(): boolean {
    return this.#pending.size > 0
  }

  /** The Host supplies the final payload size without transferring tool signatures or reasoning. */
  observeContext<T extends MemoryRequest>(
    request: T & {
      readonly providerWindow?: {
        readonly inputTokens: number
        readonly inputCapacity?: number
        readonly currentWindow?: { readonly inputTokens: number; selected: boolean }
      }
    },
    promptText: string,
  ): void {
    if (this.#closed) return
    const actor = String(object(request.context.character).characterId)
    const { inputTokens, inputCapacity, currentWindow } = request.providerWindow ?? {}
    const margin = 512 // provider framing
    const tokens = (inputTokens ?? estimateContextTokens(promptText)) + margin
    const triggerTokens =
      inputCapacity !== undefined && inputCapacity > 0
        ? Math.min(this.budget.triggerTokens, inputCapacity)
        : this.budget.triggerTokens
    if (tokens < triggerTokens) return
    const afterSeq = this.#compacted(actor, this.#load(actor, undefined, true)),
      groups = new Map<number, number>()
    for (const record of [
      ...((request.context.observations ?? []) as WorldJsonObject[]),
      ...((request.context.selfObservations ?? []) as WorldJsonObject[]),
    ]) {
      const seq = Number(record.sourceSeq)
      if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('invalid short-term source sequence')
      if (seq <= afterSeq) continue // An archive may have advanced while foreground recall was awaiting its worker.
      groups.set(seq, (groups.get(seq) ?? 0) + estimateContextTokens(JSON.stringify(record)))
    }
    // Never archive the newest group. When only optional replay or obsolete
    // snapshots put us over the trigger, prefer a fresh authorized baseline.
    // A full batch, or pressure from the current grant itself, still compacts
    // at the normal trigger, even if a group straddles the target.
    const eligible = [...groups.entries()].sort(([a], [b]) => a - b).slice(0, -1)
    if (
      currentWindow &&
      eligible.reduce((total, [, size]) => total + size, 0) < this.budget.compactTokens &&
      currentWindow.inputTokens + margin < triggerTokens
    ) {
      currentWindow.selected = true
      return
    }
    // A pending job prevents a second archive, not a local rebase of the request.
    if (this.#pending.has(actor) || [...this.#jobs.values()].some(job => job.actor === actor)) return
    let selectedTokens = 0,
      cutoff = afterSeq
    for (const [seq, size] of eligible) {
      if (selectedTokens > 0 && selectedTokens + size > this.budget.compactTokens) break
      selectedTokens += size
      cutoff = seq
      if (selectedTokens >= this.budget.compactTokens) break
    }
    if (cutoff === afterSeq) return
    this.#pending.set(actor, cutoff)
    appendTrace(
      resolve(this.#directory, 'compaction-trace.jsonl'),
      JSON.stringify({
        actor,
        estimatedPromptTokens: tokens,
        selectedHistoryTokens: selectedTokens,
        afterSeq,
        cutoff,
        triggerTokens,
        compactTokens: this.budget.compactTokens,
        status: 'queued',
      }) + '\n',
    )
  }
  startPending(): void {
    const entries: [string, number, boolean][] = []
    for (const [actor, prefix] of this.#pending) entries.push([actor, prefix, false])
    for (const [actor, prefix] of this.#reflections) {
      if (this.#pending.has(actor)) continue
      this.#attempted.set(actor, prefix)
      entries.push([actor, prefix, true])
    }
    this.#reflections.clear()
    this.#pending.clear()
    this.#startJobs(entries)
  }
  #considerReflection(actor: string, snapshot: Snapshot, cached: WorldJsonObject | undefined) {
    if (
      this.#closed ||
      this.#pending.has(actor) ||
      this.#reflections.has(actor) ||
      [...this.#jobs.values()].some(job => job.actor === actor)
    )
      return
    const after = Math.max(this.#prefix(actor, cached), this.#attempted.get(actor) ?? 0)
    const distinct = new Set<string>()
    const ticks = new Set<number>()
    let tokens = 0
    for (let i = snapshot.sources.length - 1; i >= 0; i--) {
      const row = snapshot.sources[i]!
      if (Number(row.worldSeq) <= after) break
      // Repeated idle notices, projected beliefs and the owner's own replies
      // cannot on their own start a new cycle of self-confirmation.
      if (row.epistemicKind !== 'direct_observation' && row.epistemicKind !== 'reported_speech') continue
      const parts = segments(row).filter(part => part.actorId !== actor)
      const body = [...new Set(parts.map(part => String(part.context).trim()))].join('\n')
      if (!body || distinct.has(body)) continue
      distinct.add(body)
      ticks.add(Number(row.knownTick))
      tokens += estimateContextTokens(body)
      if (distinct.size >= 8 && ticks.size >= 2 && tokens >= 256) {
        this.#reflections.set(actor, Number(snapshot.scope.asOfWorldSeq))
        break
      }
    }
  }
  async compactPending(signal: AbortSignal, progress: (index: number, total: number) => void): Promise<void> {
    this.startPending()
    await this.#waitJobs([...this.#jobs.values()], signal, progress)
  }
  async project<T extends MemoryRequest>(request: T, signal: AbortSignal): Promise<T & MemoryRequest> {
    const actor = String(object(request.context.character).characterId)
    const snapshot = this.#snapshot(actor),
      cached = this.#load(actor, snapshot)
    if (cached) this.#validate(cached, snapshot)
    const checkSources = this.#guard(snapshot)
    checkSources()
    const aliases = this.#restoreAliases(actor, snapshot.scope, cached)
    const eventHash = this.#sourcePrefixes.get(actor)?.hash
    const identity: WorldJsonObject = {
      ...identityEntry(request.context, snapshot.scope, Number(snapshot.scope.asOfWorldSeq)),
      ...(eventHash === undefined ? {} : { eventHash }),
    }
    if (!aliases.some(a => same(a.people!, identity.people!))) {
      const index = new Map(this.#loadIndex())
      // The index records the role's own views, not aliases supplied by a replaceable archive.
      index.set(actor, [...(index.get(actor) ?? []), identity])
      this.#saveIndex(index)
      aliases.push(identity)
    }
    let memories: WorldJsonObject[] = [],
      understandings: WorldJsonObject[] = [],
      result: WorldJsonObject | undefined
    if (cached !== undefined) {
      const context = request.context
      const queryRequest: WorldJsonObject = {
        context: {
          character: context.character!,
          scene: context.scene!,
          items: context.items ?? [],
          stimulus: context.stimulus ?? [],
          observations: context.observations ?? [],
          selfObservations: context.selfObservations ?? [],
        },
      }
      result = await (this.#runFor?.(actor)?.recall ?? this.run)(
        recallInput(cached, {
          request: queryRequest,
          tick: snapshot.tick,
          observations: true,
          deliveryMode: 'minimal',
          deliveryBudget: this.deliveryBudget,
        }),
        signal,
        checkSources,
      )
      checkSources()
      memories = result.delivery as WorldJsonObject[]
      if (
        !Array.isArray(memories) ||
        memories.length > this.deliveryBudget.maxItems ||
        // Worker delivery is budgeted in Unicode code points of the serialized JSON.
        [...JSON.stringify(memories)].length > this.deliveryBudget.maxJsonChars
      )
        throw new Error('memory delivery budget exceeded')
      const sources = new Map(snapshot.sources.map(s => [String(s.sourceId), s]))
      const trace = object(result.deliveryTrace)
      const impressions = (result.understandings ?? []) as WorldJsonObject[]
      understandings = impressions.map(row => object(row.entry))
      if (
        understandings.length > Math.min(4, this.deliveryBudget.maxItems) ||
        [...JSON.stringify(understandings)].length > Math.min(1600, this.deliveryBudget.maxJsonChars) ||
        impressions.some(row => !Array.isArray(row.sourceRefs) || !row.sourceRefs.length)
      )
        throw new Error('invalid memory understanding')
      const references = [
        ...impressions.flatMap(row => row.sourceRefs as WorldJsonObject[]),
        ...(trace.delivered as WorldJsonObject[]).flatMap(t => [
          ...(t.sourceRefs as WorldJsonObject[]),
          ...((t.relationSourceRefs ?? []) as WorldJsonObject[]),
        ]),
        ...((trace.activityCoverage ?? []) as WorldJsonObject[]).flatMap(t => t.endingSourceRefs as WorldJsonObject[]),
      ]
      for (const ref of references) {
        const source = sources.get(String(ref.sourceId))
        const expected =
          source &&
          Object.fromEntries(
            ['sourceId', 'sourceHash', 'epistemicKind', 'worldSeq', 'characterId', 'worldAddress'].map(k => [
              k,
              source[k]!,
            ]),
          )
        if (!expected || !same(ref, expected)) throw new Error('memory delivery crosses authorized evidence')
      }
      for (const m of memories)
        if (!(m.sourceIds as string[]).every(id => sources.has(id)))
          throw new Error('memory delivery source is unauthorized')
      for (const m of memories)
        for (const excerpt of (m.keyEvidence ?? []) as WorldJsonObject[])
          if (!(m.sourceIds as string[]).includes(String(excerpt.sourceId)) || !sources.has(String(excerpt.sourceId)))
            throw new Error('memory excerpt source is unauthorized')
    }
    appendTrace(
      resolve(this.#directory, 'recall-trace.jsonl'),
      JSON.stringify({
        actor,
        scope: snapshot.scope,
        tick: snapshot.tick,
        headSeq: snapshot.scope.asOfWorldSeq,
        memoryPrefix: cached ? object(object(cached.archive).scope).asOfWorldSeq : null,
        eventHash,
        // Keep the identity fallback for older directories and the delivered
        // evidence. The model trace already holds the original request.
        request: { context: { character: { characterId: actor }, scene: { people: identity.people } } },
        result: result
          ? { query: queryProvenance(result.query), delivery: memories, deliveryTrace: result.deliveryTrace }
          : null,
        status: cached ? 'core' : 'not-yet-consolidated',
      }) + '\n',
    )
    this.#considerReflection(actor, snapshot, cached)
    return {
      ...request,
      context: { ...request.context, memories, ...(understandings.length ? { understandings } : {}) },
    }
  }
  recordDecision(request: MemoryRequest, response: unknown): void {
    appendTrace(
      resolve(this.#directory, 'model-trace.jsonl'),
      JSON.stringify({ request, response, status: 'returned' }) + '\n',
    )
  }
  startRefresh(actors: readonly string[], asOfWorldSeq?: number): void {
    // Freeze every role now, including roles waiting for a free slot. No Python gets a world path.
    this.#startJobs(actors.map(actor => [actor, asOfWorldSeq]))
  }
  async refresh(
    actors: readonly string[],
    signal: AbortSignal,
    progress: (index: number, total: number) => void,
  ): Promise<void> {
    this.startRefresh(actors)
    await this.#waitJobs([...this.#jobs.values()], signal, progress)
  }
  async #waitJobs(
    jobs: readonly BuildJob[],
    signal: AbortSignal,
    progress: (index: number, total: number) => void,
  ): Promise<void> {
    const abort = () => {
      for (const job of jobs) job.controller.abort(signal.reason)
      this.#pump()
    }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    try {
      let completed = 0
      await Promise.all(
        jobs.map(async job => {
          await job.done
          progress(++completed, jobs.length)
        }),
      )
      signal.throwIfAborted()
      const failed = jobs.find(job => job.failure !== undefined)
      if (failed) throw failed.failure
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
  /** Names only, from this role's authorized views; no provider requests or future archive is copied. */
  snapshotAliases(actors: readonly string[]): WorldJsonObject {
    const head = this.world.head()
    return Object.fromEntries(
      actors.map(actor => {
        const scope = { worldAddress: { ...this.address }, characterId: actor, asOfWorldSeq: head.headSeq }
        const cached = this.#load(actor)
        // Installed archives still require source-prefix validation. Names without an archive
        // only need their role/world/prefix checks, not a rebuild of every authorized source.
        if (cached) this.#validate(cached, this.#snapshot(actor))
        return [actor, structuredClone(this.#restoreAliases(actor, scope, cached, !cached))]
      }),
    )
  }
  /** Copy only installed, authorized archives. Node creation never builds new memories. */
  snapshotArchives(actors: readonly string[]): WorldJsonObject {
    return Object.fromEntries(
      actors.flatMap(actor => {
        const cached = this.#load(actor)
        if (!cached) return []
        this.#validate(cached, this.#snapshot(actor))
        return [[actor, structuredClone(cached)]]
      }),
    )
  }
  /** Validate an installed archive without catch-up, recall or model work. */
  inspectArchive(
    actor: string,
    offset: number,
    limit: number,
  ): {
    archivePrefix: number | null
    sections: Record<string, { total: number; items: WorldJsonValue[]; hasMore: boolean }>
    maintenance: WorldJsonObject
  } {
    const cached = this.#load(actor)
    const jobs = [...this.#jobs.values()].filter(job => job.actor === actor)
    const maintenance: WorldJsonObject = {
      pendingPrefix: this.#pending.get(actor) ?? null,
      jobs: jobs.map(job => ({ prefix: job.prefix, status: job.started ? 'running' : 'queued' })),
    }
    if (!cached) return { archivePrefix: null, sections: {}, maintenance }
    this.#validate(cached, this.#snapshot(actor, false))
    const archive = object(cached.archive)
    const sections = Object.fromEntries(
      Object.entries(archive)
        .filter(([, value]) => Array.isArray(value))
        .map(([key, value]) => {
          const rows = value as WorldJsonValue[]
          return [
            key,
            {
              total: rows.length,
              items: structuredClone(rows.slice(offset, offset + limit)),
              hasMore: offset + limit < rows.length,
            },
          ]
        }),
    )
    return { archivePrefix: Number(object(archive.scope).asOfWorldSeq), sections, maintenance }
  }
  /** Restore the node's actual memory boundary, including an explicitly empty archive set. */
  restoreArchives(archives: WorldJsonObject, actors: readonly string[]): void {
    if (Object.keys(archives).some(actor => !actors.includes(actor)))
      throw new Error('node memory contains an unknown role')
    for (const actor of actors) {
      const cached = archives[actor]
      if (cached !== undefined) {
        const snapshot = this.#snapshot(actor)
        this.#validate(object(cached), snapshot, lacksAttribution(object(cached)))
        this.#readAliases(actor, snapshot.scope, object(cached))
      }
    }
    for (const actor of actors) {
      const cached = archives[actor],
        path = this.#path(actor)
      this.#archives.delete(actor)
      this.#aliases.delete(actor)
      if (cached === undefined) {
        if (existsSync(path)) unlinkSync(path)
      } else {
        writeFileSync(path + '.tmp', JSON.stringify({ ...object(cached), schemaVersion: 1 }))
        renameSync(path + '.tmp', path)
      }
    }
  }
  async waitForBackground(): Promise<void> {
    while (this.#jobs.size) await Promise.all([...this.#jobs.values()].map(job => job.done))
  }
  cancelBackground(): void {
    this.#pending.clear()
    this.#reflections.clear()
    for (const job of this.#jobs.values()) job.controller.abort()
    this.releaseInstallation()
    this.#pump()
  }
  async close(): Promise<void> {
    this.#sourcePrefixes.clear()
    this.#archives.clear()
    this.#aliases.clear()
    this.#closed = true
    this.cancelBackground()
    this.releaseInstallation()
    await this.waitForBackground()
  }
  #trace(row: WorldJsonObject): void {
    appendTrace(
      resolve(this.#directory, 'background-builds.jsonl'),
      JSON.stringify({ ...row, worldVersion: this.#worldVersion }) + '\n',
    )
  }
  #startJobs(entries: readonly (readonly [string, number | undefined, boolean?])[]): void {
    if (entries.length === 0 || this.#closed) return
    if (this.#jobs.size === 0) {
      this.#startedAt = Date.now()
      this.#finishedAt = null
      this.#counts = { completed: 0, failed: 0, discarded: 0, cancelled: 0 }
    }
    for (const [actor, cutoff, reflection] of entries) {
      try {
        this.#enqueue(actor, cutoff, reflection)
      } catch (error: unknown) {
        // Report this role's failed snapshot without suppressing validation in foreground reads.
        this.#counts.failed++
        this.#trace({
          event: 'freeze-failed',
          actor,
          atMs: Date.now(),
          errorType: error instanceof Error ? error.name : 'unknown',
        })
      }
    }
    this.#pump()
  }
  #enqueue(actor: string, cutoff?: number, reflection = false): void {
    if (this.#closed) throw new Error('memory background session is closed')
    const current = this.#snapshot(actor),
      cached = this.#load(actor, current)
    if (cached) this.#validate(cached, current)
    const requested = cutoff ?? Number(current.scope.asOfWorldSeq)
    const archived = this.#prefix(actor, cached)
    const compacted = this.#compacted(actor, cached)
    if (requested <= (reflection ? archived : compacted)) return
    if (!Number.isSafeInteger(requested) || requested > Number(current.scope.asOfWorldSeq))
      throw new Error('invalid compaction prefix')
    const prefix = Math.max(requested, archived)
    const key = actor + ':' + prefix
    if (this.#jobs.has(key)) return
    const snapshot: Snapshot = {
      ...current,
      scope: { ...current.scope, asOfWorldSeq: prefix },
      sources: current.sources.filter(source => Number(source.worldSeq) <= prefix),
    }
    const aliasHistory = this.#restoreAliases(actor, current.scope, cached).filter(
      entry => Number(entry.worldSeq) <= prefix,
    )
    let finish!: () => void
    const id = randomUUID(),
      frozenAt = Date.now()
    const input: WorldJsonObject = structuredClone({
      operation: 'build',
      ...snapshot,
      aliasHistory,
      retainConcurrency: this.#retainConcurrency,
      buildId: id,
      ...(cached === undefined ? {} : { retainedPrefix: cached.archive! }),
    })
    const job: BuildJob = {
      id,
      actor,
      prefix,
      compactedThrough: reflection ? compacted : requested,
      ...(cached && prefix === archived ? { reuse: cached } : {}),
      snapshot,
      checkSources: this.#guard(snapshot),
      input,
      worldVersion: this.#worldVersion,
      frozenAt,
      started: false,
      controller: new AbortController(),
      done: new Promise<void>(done => {
        finish = done
      }),
      finish: () => finish(),
    }
    this.#jobs.set(key, job)
    this.#trace({
      event: 'frozen',
      buildId: id,
      actor,
      prefix,
      atMs: frozenAt,
      sourceCount: snapshot.sources.length,
      priorPrefix: cached ? object(object(cached.archive).scope).asOfWorldSeq! : 0,
    })
  }
  #pump(): void {
    for (const [key, job] of this.#jobs) {
      if (job.started) continue
      if (job.controller.signal.aborted) {
        this.#jobs.delete(key)
        this.#counts.cancelled++
        job.finish()
        this.#trace({ event: 'cancelled', buildId: job.id, actor: job.actor, prefix: job.prefix, atMs: Date.now() })
        continue
      }
      if (this.#active >= this.#roleConcurrency) continue
      job.started = true
      this.#active++
      const startedAt = Date.now(),
        start = performance.now()
      this.#trace({
        event: 'started',
        buildId: job.id,
        actor: job.actor,
        prefix: job.prefix,
        atMs: startedAt,
        queueMs: startedAt - job.frozenAt,
        activeBuilds: this.#active,
      })
      const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(600_000)])
      void Promise.resolve()
        .then(() => {
          signal.throwIfAborted()
          job.checkSources()
          return job.reuse ?? (this.#runFor?.(job.actor)?.build ?? this.#buildRun)(job.input, signal)
        })
        .then(async result => {
          if (this.#installationGate) await this.#installationGate
          signal.throwIfAborted()
          job.checkSources()
          if (job.worldVersion !== this.#worldVersion) throw new Error('memory task world version expired')
          this.#validate(result, job.snapshot)
          if (!same(object(result.archive).scope!, job.snapshot.scope))
            throw new Error('memory build did not cover the requested prefix')
          signal.throwIfAborted()
          const installed = this.#load(job.actor),
            installedPrefix = this.#prefix(job.actor, installed)
          if (
            installedPrefix > job.prefix ||
            (installedPrefix === job.prefix &&
              (!job.reuse || this.#compacted(job.actor, installed) >= job.compactedThrough))
          ) {
            this.#counts.discarded++
            return 'discarded'
          }
          if (installed) this.#validate(installed, job.snapshot)
          // A cache eviction can change object identity without changing the
          // prefix. Promote only the installed copy, never an older summary.
          if (job.reuse && (!installed || installedPrefix !== job.prefix))
            throw new Error('memory archive changed before compaction')
          const data = job.reuse ? installed! : result
          const path = this.#path(job.actor)
          // Comparison and rename contain no await: a late result cannot replace a newer prefix.
          writeFileSync(
            path + '.tmp',
            JSON.stringify({
              schemaVersion: 1,
              compactedThrough: Math.max(job.compactedThrough, this.#compacted(job.actor, installed)),
              archive: data.archive,
              index: data.index,
              aliasHistory: job.input.aliasHistory,
            }),
          )
          renameSync(path + '.tmp', path)
          this.#archives.delete(job.actor)
          this.#aliases.delete(job.actor)
          this.#counts.completed++
          return 'installed'
        })
        .then(event => {
          this.#trace({
            event,
            buildId: job.id,
            actor: job.actor,
            prefix: job.prefix,
            atMs: Date.now(),
            buildWallMs: performance.now() - start,
            frozenWallMs: Date.now() - job.frozenAt,
          })
        })
        .catch((error: unknown) => {
          job.failure = error
          const cancelled = signal.aborted
          if (cancelled) this.#counts.cancelled++
          else this.#counts.failed++
          this.#trace({
            event: cancelled ? 'cancelled' : 'failed',
            buildId: job.id,
            actor: job.actor,
            prefix: job.prefix,
            atMs: Date.now(),
            buildWallMs: performance.now() - start,
            errorType: error instanceof Error ? error.name : 'unknown',
          })
        })
        .finally(() => {
          this.#jobs.delete(key)
          this.#active--
          job.finish()
          this.#pump()
        })
    }
    if (this.#jobs.size === 0 && this.#startedAt !== null && this.#finishedAt === null) {
      this.#finishedAt = Date.now()
      this.#trace({
        event: 'idle',
        atMs: this.#finishedAt,
        wallMs: this.#finishedAt - this.#startedAt,
        ...this.#counts,
      })
    }
  }
}

/** Install a shared node's archives into a directory the game has not opened; no model is called. */
export async function importCoreArchives(
  world: WorldReader,
  directory: string,
  address: WorldAddress,
  archives: WorldJsonObject | undefined,
  actors: readonly string[],
): Promise<void> {
  const memory = new CoreMemoryAdapter(world, directory, address, async () => {
    throw new Error('import must not call a model')
  })
  try {
    if (archives) memory.restoreArchives(archives, actors)
    memory.snapshotAliases(actors)
  } finally {
    await memory.close()
  }
}
