import { createHash } from 'node:crypto'

export interface EmbeddingParameters {
  ollamaEndpoint: string
  ollamaModel: string
  timeoutMs: number
  probeMs: number
  batchSize: number
  e5BatchSize: number
  e5TimeoutMs: number
  dimensions: number
  queryPrefix: string
  passagePrefix: string
  queryTokens: number
  passageTokens: number
  semanticMin: number
  semanticLiftMin: number
  keywordCoverageMin: number
  edgeMin: number
  attentionThreshold: number
  attentionMs: number
}
export interface EmbeddingTarget {
  provider: 'auto' | 'e5' | { endpoint: string; model: string; apiKey?: string }
  parameters: EmbeddingParameters
}
export type Encode = (texts: readonly string[], query: boolean) => Promise<number[][]>
export type EmbeddingIdentity = { embeddingModel: string; revision: string }
export const E5 = { embeddingModel: 'Xenova/multilingual-e5-small', revision: '761b726' }

// Only provider failures allow fallback. Never retry cancellation or errors from the archive/authorization layer.
class EmbeddingUnavailable extends Error {}

async function request(url: string, signal: AbortSignal, timeout: number, body?: object, key?: string) {
  signal.throwIfAborted()
  try {
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      ...(body && {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(key && { authorization: 'Bearer ' + key }) },
        body: JSON.stringify(body),
      }),
    })
    if (!response.ok) throw new EmbeddingUnavailable('嵌入接口返回 HTTP ' + response.status)
    return await response.json()
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof EmbeddingUnavailable) throw error
    throw new EmbeddingUnavailable('嵌入接口无法连接、超时或返回了无效数据。')
  }
}

/** Probe only loopback, without sending any text. An Ollama tag may change under the same name. */
async function localRevision(signal: AbortSignal, options: EmbeddingParameters) {
  const result = await request(options.ollamaEndpoint + '/api/tags', signal, options.probeMs)
  const found = Array.isArray(result?.models)
    ? result.models.find((m: { name?: string }) => m?.name === options.ollamaModel)
    : undefined
  if (
    !found ||
    found.remote_host ||
    found.remote_model ||
    !found.capabilities?.includes?.('embedding') ||
    typeof found.digest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(found.digest)
  )
    throw new EmbeddingUnavailable('本机 Ollama 未找到所选的本地嵌入模型。')
  return found.digest as string
}

export async function connectEmbedding(
  { provider, parameters: p }: EmbeddingTarget,
  signal: AbortSignal,
  current?: () => boolean,
) {
  if (provider === 'e5') throw new Error('内置 E5 不使用网络接口。')
  const local = provider === 'auto'
  const model = local ? p.ollamaModel : provider.model
  const endpoint = local ? p.ollamaEndpoint + '/api/embed' : provider.endpoint
  const source = local ? await localRevision(signal, p) : endpoint
  const revision = createHash('sha256')
    .update(JSON.stringify([source, p.dimensions, p.queryPrefix, p.passagePrefix]))
    .digest('hex')
  const identity = { embeddingModel: model, revision }
  let width = p.dimensions
  const encode: Encode = async (texts, query) => {
    const vectors: number[][] = []
    for (let start = 0; start < texts.length; start += p.batchSize) {
      if (current && !current()) throw new Error('Attention request is stale')
      const batch = texts.slice(start, start + p.batchSize)
      const input = batch.map(text => (query ? p.queryPrefix : p.passagePrefix) + text)
      const result = await request(
        endpoint,
        signal,
        p.timeoutMs,
        {
          model,
          input,
          ...(p.dimensions && { dimensions: p.dimensions }),
          ...(local ? { truncate: false } : { encoding_format: 'float' }),
        },
        local ? undefined : provider.apiKey,
      )
      const data = local ? result?.embeddings : result?.data
      if (!Array.isArray(data) || data.length !== batch.length || (local && result.model !== model))
        throw new EmbeddingUnavailable('嵌入接口未返回完整的一批向量。')
      const ordered: number[][] = []
      for (const [i, row] of data.entries()) {
        const position = local ? i : row?.index
        const vector = local ? row : row?.embedding
        if (
          !Number.isInteger(position) ||
          position < 0 ||
          position >= batch.length ||
          ordered[position] ||
          !Array.isArray(vector) ||
          !vector.length ||
          vector.length > 16384 ||
          (width && vector.length !== width) ||
          !vector.every(Number.isFinite)
        )
          throw new EmbeddingUnavailable('嵌入接口返回的顺序、维度或数值无效。')
        const norm = Math.hypot(...vector)
        if (!Number.isFinite(norm) || !norm) throw new EmbeddingUnavailable('嵌入向量无效。')
        width = vector.length
        ordered[position] = vector.map(x => Math.fround(x / norm))
      }
      vectors.push(...ordered)
    }
    signal.throwIfAborted()
    return vectors
  }
  return { identity, encode }
}

/** Retry the whole comparison, including the passage side, with one encoder. */
export async function withEmbedding<T>(
  target: EmbeddingTarget | undefined,
  signal: AbortSignal,
  e5: Encode,
  run: (encode: Encode, identity: EmbeddingIdentity) => Promise<T>,
  attention?: { current: () => boolean; primaryMs: number },
) {
  if (target && target.provider !== 'e5') {
    const primarySignal = attention ? AbortSignal.any([signal, AbortSignal.timeout(attention.primaryMs)]) : signal
    try {
      const primary = await connectEmbedding(target, primarySignal, attention?.current)
      return await run(primary.encode, primary.identity)
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof EmbeddingUnavailable) && !(primarySignal.aborted && primarySignal.reason === error))
        throw error
    }
  }
  signal.throwIfAborted()
  return run(e5, E5)
}
