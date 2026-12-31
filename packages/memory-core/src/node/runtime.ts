import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import {
  atomText,
  checkScope,
  checkSources,
  episodeText,
  list,
  object,
  rows,
  same,
  segments,
  text,
  validateUnits,
} from './archive.ts'
import { admit } from './admission.ts'
import { consolidate, group, updateWindow } from './episodes.ts'
import { aliasTable, clean, contentLength, queryProjection } from './queries.ts'
import { atomSearchText, bindActivity, retrievalProjection } from './projections.ts'
import { buildIndex, readIndex, recallQuality, type Encode } from './retrieval.ts'
import { withEmbedding, type EmbeddingTarget } from './embedding.ts'
import { retainPrefix, validateRetainedPrefix } from './retain-prefix.ts'
import { createUtility, type MemoryModel } from './utility.ts'
import { deliver, understandings } from './delivery.ts'
import { localText, type localTextClient } from './shared-e5.ts'
import { coreE5WorkerEntry } from '../node-paths.ts'

const OBSERVATIONS_MISSION =
  '只形成证据支持的可修正认识，不把主持人的裁决改成独立核实的数值事实；不从一次猜错推断性格、智力或动机。视角固定属于归档主体 ownerCharacterId：写明具体是谁说了或做了什么、保留明确的偏好口味/物件名称/约定时间地点，绝不把对方（例如玩家）写成“我”。'

export interface CoreRuntimeConfig {
  readonly model: MemoryModel
  readonly assetDirectory: string
  readonly embedding?: EmbeddingTarget
  readonly e5WorkerEntry?: string
  readonly utilityAttemptsFile?: string
}

export interface CoreRuntime {
  run(input: WorldJsonObject, signal: AbortSignal): Promise<WorldJsonObject>
  close(): Promise<void>
}

function countKnownTicks(doc: WorldJsonObject): void {
  const known = new Map(checkSources(doc).map(source => [text(source.sourceId), Number(source.knownTick)]))
  for (const key of ['facts', 'episodes', 'observations'])
    for (const unit of rows(doc[key] ?? [])) {
      const ticks = rows(unit.sourceRefs).map(ref => {
        const tick = known.get(text(ref.sourceId))
        if (tick === undefined || !Number.isSafeInteger(tick) || tick < 0)
          throw new Error('Unit references a Source without a valid knowledge tick')
        return tick
      })
      if (!ticks.length) throw new Error('Unit without source knowledge ticks')
      unit.knownTickStart = Math.min(...ticks)
      unit.knownTickEnd = Math.max(...ticks)
    }
}

export function reprojectArchive(archive: WorldJsonObject): WorldJsonObject {
  const data = structuredClone(archive),
    sources = new Map(checkSources(data).map(source => [text(source.sourceId), source]))
  for (const atom of rows(data.facts)) {
    const evidence = object(atom.evidence)
    if (evidence.channel !== 'action') continue
    const source = sources.get(text(evidence.sourceId))
    if (!source) throw new Error('Action evidence source is missing')
    const part = segments(source).find(candidate => candidate.id === evidence.id)
    if (!part) throw new Error('Frozen action segment missing')
    atom.evidence = { ...part, sourceId: source.sourceId!, quote: part.context! }
    atom.evidenceQuote = part.context!
    atom.text = atomText(atom)
  }
  const canonical = new Map(rows(data.facts).map(atom => [text(atom.id), atom]))
  for (const unit of [...rows(data.episodes ?? []), ...rows(data.observations ?? [])]) {
    unit.eventAtoms = rows(unit.eventAtoms ?? []).map(atom => {
      const current = canonical.get(text(atom.id))
      if (!current) throw new Error('Aggregate evidence atom is missing')
      return structuredClone(current)
    })
    if (unit.memoryLevel === 'episode') unit.text = episodeText(rows(unit.eventAtoms))
  }
  const projected = bindActivity(data)
  validateUnits(projected)
  return projected
}

export function createCoreRuntime(config: CoreRuntimeConfig): CoreRuntime {
  return createWorkerRuntime(config)
}

export function createWorkerRuntime(
  config: CoreRuntimeConfig,
  shared?: ReturnType<typeof localTextClient>,
): CoreRuntime {
  const target = config.embedding
  const parameters = target?.parameters
  // A switched model or temporary outage must not rewrite a story node. Keep only bounded, scope-keyed rebuilds.
  const rebuilt = new Map<string, WorldJsonObject>()
  const e5Entry = config.e5WorkerEntry
    ? config.e5WorkerEntry.startsWith('file:')
      ? new URL(config.e5WorkerEntry)
      : pathToFileURL(config.e5WorkerEntry)
    : coreE5WorkerEntry()
  const encoder = shared ?? localText(config.assetDirectory, e5Entry, parameters)
  let activeSignal: AbortSignal | undefined,
    closed = false,
    running = false
  const active = () => {
    if (!activeSignal) throw new Error('Core E5 request has no active signal')
    return activeSignal
  }
  const countTokens = (value: string, prefix: 'query' | 'passage') => encoder.count(value, prefix, active())
  const encodeE5: Encode = (values, query) => encoder.encode(values, query, active())

  const utility = (stage: string, input: WorldJsonObject, signal: AbortSignal) => {
    const scope = object(input.scope),
      metadata: WorldJsonObject = {
        stage,
        actor: scope.characterId!,
        asOfWorldSeq: scope.asOfWorldSeq!,
        ...(typeof input.buildId === 'string' ? { buildId: input.buildId } : {}),
      }
    return createUtility(config.model, signal, fetch, {
      ...(config.utilityAttemptsFile ? { tracePath: config.utilityAttemptsFile } : {}),
      metadata,
    })
  }

  const build = async (input: WorldJsonObject, signal: AbortSignal): Promise<WorldJsonObject> => {
    const original = structuredClone(checkSources(input)),
      scope = checkScope(input),
      previous =
        input.retainedPrefix === undefined || input.retainedPrefix === null ? undefined : object(input.retainedPrefix),
      unchanged = previous !== undefined && rows(previous.sources).length === original.length
    signal.throwIfAborted()
    let data: WorldJsonObject,
      grouping: WorldJsonValue[] = [],
      consolidation: WorldJsonValue[] = []
    if (unchanged) {
      validateRetainedPrefix(previous, scope, original)
      data = { ...structuredClone(previous), scope }
    } else {
      const retained = await retainPrefix(input, utility('retain', input, signal))
      signal.throwIfAborted()
      data = {
        ...retained,
        memoryGrain: 'episode',
        episodes: previous?.episodes ?? [],
        observations: previous?.observations ?? [],
      }
      const window = previous ? updateWindow(data, rows(previous.facts).length) : undefined
      const grouped = await group(data, utility('group', input, signal), window)
      grouping = rows(grouped.actions)
      data = { ...data, episodes: grouped.episodes! }
      signal.throwIfAborted()
      const integrated = await consolidate(
        { ...data, observationsMission: OBSERVATIONS_MISSION },
        utility('consolidate', input, signal),
        window,
      )
      consolidation = rows(integrated.actions)
      data = { ...data, observations: integrated.observations! }
    }
    countKnownTicks(data)
    data = bindActivity(data)
    validateUnits(data)
    if (!same(data.sources!, original)) throw new Error('Source evidence changed during Core build')
    signal.throwIfAborted()
    const aliases = aliasTable(data, rows(input.aliasHistory ?? []))
    let projected: WorldJsonObject | undefined
    const index = await withEmbedding(target, signal, encodeE5, async (encode, identity) => {
      // Only after provider selection, including an offline fallback. A zero-row
      // batch parses the ONNX file before allocating the cold tokenizer, without
      // sending any text or running inference. Reuse the projection on a retry.
      if (
        encode === encodeE5 &&
        !projected &&
        rows(data.facts).some(
          atom => atom.memoryLevel === 'event_atom' && contentLength(clean(atomSearchText(atom), aliases)) >= 2,
        )
      ) {
        await encodeE5([], false)
        signal.throwIfAborted()
      }
      projected ??= await retrievalProjection(
        data,
        value => countTokens(value, 'passage'),
        aliases,
        parameters?.passageTokens,
      )
      return buildIndex(projected, encode, identity, parameters)
    })
    signal.throwIfAborted()
    return {
      archive: data,
      index,
      grouping,
      consolidation,
      reusedIdenticalArchive: unchanged,
    }
  }

  const recall = async (input: WorldJsonObject, signal: AbortSignal): Promise<WorldJsonObject> => {
    if (input.deliveryMode !== 'minimal')
      throw new Error(`Unsupported Core delivery mode: ${String(input.deliveryMode ?? 'missing')}`)
    let index = structuredClone(object(input.index))
    const data = object(input.archive),
      request = object(input.request),
      scope = checkScope(data),
      context = object(request.context)
    validateUnits(data)
    if (!same(index.scope!, scope) || object(context.character).characterId !== scope.characterId)
      throw new Error('Core recall scope mismatch')
    const cognition = context.cognition === undefined || context.cognition === null ? {} : object(context.cognition)
    if ('address' in cognition && !same(cognition.address!, scope.worldAddress!))
      throw new Error('Core recall scope mismatch')
    if (input.observations !== true) {
      const units = rows(index.units),
        vectors = list(index.vectors).map(vector => list(vector))
      if (units.length !== vectors.length) throw new Error('Invalid Core index vector mapping')
      const pairs = units
        .map((unit, i) => ({ unit, vector: vectors[i]! }))
        .filter(p => p.unit.projectionLevel !== 'observation')
      if (pairs.length !== units.length) {
        const hidden = new Set(units.filter(u => u.projectionLevel === 'observation').map(u => u.id))
        index.links = list(index.links).filter(link => !hidden.has(list(link)[0]) && !hidden.has(list(link)[1]))
      }
      Object.assign(index, { units: pairs.map(p => p.unit), vectors: pairs.map(p => p.vector) })
    }
    signal.throwIfAborted()
    const aliases =
        index.retrievalAliases === undefined || index.retrievalAliases === null
          ? undefined
          : object(index.retrievalAliases),
      query = await queryProjection(request, aliases, value => countTokens(value, 'query'), parameters?.queryTokens)
    const checked = readIndex(index, query)
    if (!same(index.sources!, data.sources!)) throw new Error('Index sources differ from archive')
    const semantic =
      query.mode !== 'skip' &&
      checked.units.length > 0 &&
      !(query.mode === 'entity' && list(query.requiredEntityIds ?? []).length)
    const baseline = !semantic
      ? await recallQuality(index, scope, query, encodeE5, parameters, checked)
      : await withEmbedding(target, signal, encodeE5, async (encode, identity) => {
          const stats = object(index.stats)
          const queryVectors = await encode([text(query.semanticQuery)], true)
          const width = queryVectors[0]!.length
          if (
            stats.embeddingModel !== identity.embeddingModel ||
            stats.revision !== identity.revision ||
            stats.dimensions !== width ||
            (stats.passageTokens ?? 220) !== (parameters?.passageTokens ?? 220) ||
            (stats.edgeMin ?? 0.8) !== (parameters?.edgeMin ?? 0.8)
          ) {
            // Re-derive passages from the authorized archive. Never send saved index text or a saved URL to a provider.
            const key = createHash('sha256')
              .update(JSON.stringify([data, aliases, input.observations, identity, width]))
              .digest('hex')
            let replacement = rebuilt.get(key)
            if (!replacement) {
              const history = rows(aliases?.people ?? []).map(person => ({
                scope,
                worldSeq: person.knownByWorldSeq!,
                people: [person],
              }))
              const projected = await retrievalProjection(
                data,
                value => countTokens(value, 'passage'),
                aliasTable(data, history),
                parameters?.passageTokens,
              )
              replacement = await buildIndex(
                input.observations === true ? projected : { ...projected, observations: [] },
                encode,
                identity,
                parameters,
              )
              signal.throwIfAborted()
              if (rebuilt.size >= 4) rebuilt.delete(rebuilt.keys().next().value!)
              const { sources: _sources, ...cached } = replacement
              rebuilt.set(key, cached)
            }
            index = { ...replacement, sources: data.sources! }
            return recallQuality(index, scope, query, async () => queryVectors, parameters)
          }
          return recallQuality(index, scope, query, async () => queryVectors, parameters, checked)
        })
    signal.throwIfAborted()
    const admitted = admit(data, index, baseline, request, query),
      budget = input.deliveryBudget === undefined ? { maxItems: 3, maxJsonChars: 4500 } : object(input.deliveryBudget)
    if (
      Object.keys(budget).sort().join(',') !== 'maxItems,maxJsonChars' ||
      !Number.isSafeInteger(budget.maxItems) ||
      !Number.isSafeInteger(budget.maxJsonChars)
    )
      throw new Error('Invalid Core delivery budget')
    const delivered = deliver(
      data,
      admitted.candidates,
      request,
      Number(input.tick),
      query,
      Number(budget.maxItems),
      Number(budget.maxJsonChars),
    )
    return {
      query,
      baselineRetrieval: baseline,
      retrieval: { ...baseline, results: admitted.candidates },
      admission: admitted.trace,
      delivery: delivered.memories!,
      ...(input.observations === true
        ? { understandings: understandings(data, Number(budget.maxItems), Number(budget.maxJsonChars)) }
        : {}),
      deliveryTrace: delivered.trace!,
      gateMode: 'none',
      jevCalls: 0,
    }
  }

  return {
    async run(input, signal) {
      if (closed) throw new Error('Core runtime is closed')
      if (running) throw new Error('Core runtime already has an active request')
      running = true
      try {
        signal.throwIfAborted()
        if (input.operation === 'build') {
          activeSignal = signal
          return await build(input, signal)
        }
        if (input.operation === 'reproject') return { archive: reprojectArchive(object(input.archive)) }
        if (input.operation === 'recall') {
          activeSignal = signal
          return await recall(input, signal)
        }
        throw new Error('Unknown Core operation')
      } finally {
        shared?.close()
        activeSignal = undefined
        running = false
      }
    },
    async close() {
      if (closed) return
      closed = true
      rebuilt.clear()
      await encoder.close()
    },
  }
}

export async function runCore(
  input: WorldJsonObject,
  signal: AbortSignal,
  config: CoreRuntimeConfig,
): Promise<WorldJsonObject> {
  const runtime = createCoreRuntime(config)
  try {
    return await runtime.run(input, signal)
  } finally {
    await runtime.close()
  }
}
