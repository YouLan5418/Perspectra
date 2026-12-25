import { createAttention, type AttentionOptions } from '@perspectra/providers/attention'
import {
  connectEmbedding,
  createAttentionEmbedding,
  coreMemoryProvider,
  withEmbedding,
  type EmbeddingTarget,
  type CoreProviderOptions,
} from '@perspectra/memory-core'
import type { SeamProvider, MemoryInstance } from '@perspectra/sdk'
import type { RuntimeRoleModels } from './model-connections.ts'
import { playSettings, type PlaySettings } from './play-settings.ts'

export async function testEmbedding(target: EmbeddingTarget) {
  const { encode, identity } = await connectEmbedding(
    target,
    AbortSignal.timeout(target.parameters.timeoutMs + target.parameters.probeMs + 1000),
  )
  const [vector] = await encode(['示例文本'], false)
  return { message: `${identity.embeddingModel} 已返回 ${vector!.length} 维向量。` }
}

/** Core with the model connections and settings only the entry holds. */
export function assembleCoreMemory(
  options: Omit<CoreProviderOptions, 'models' | 'settings'> & {
    readonly models: RuntimeRoleModels
    readonly playSettings?: Partial<PlaySettings>
  },
): SeamProvider<MemoryInstance> {
  const { playSettings: settings, ...rest } = options
  return coreMemoryProvider({ ...rest, settings: playSettings(settings ?? {}) })
}

export type AttentionConfig = Omit<AttentionOptions, 'embedding' | 'semanticMatch'> & {
  readonly e5Directory?: string | false
  readonly target?: EmbeddingTarget
}

export function assembleAttention({ e5Directory, target, ...options }: AttentionConfig) {
  const embedding =
    e5Directory === false ? undefined : createAttentionEmbedding(e5Directory, target?.parameters.e5BatchSize)
  const semanticMatch: AttentionOptions['semanticMatch'] =
    target && (embedding || target.provider !== 'e5')
      ? (stage, score, current) =>
          withEmbedding(
            target,
            stage,
            async (texts, query) => {
              if (!embedding) throw new Error('本地 E5 资源不完整。')
              return embedding.encode(texts, query, stage)
            },
            encode => score({ encode }),
            { current, primaryMs: target.parameters.timeoutMs },
          )
      : undefined
  return {
    evaluate: createAttention({
      ...options,
      ...(embedding && { embedding }),
      ...(semanticMatch && { semanticMatch }),
      ...(target && { threshold: target.parameters.attentionThreshold, embeddingMs: target.parameters.attentionMs }),
    }),
    async close() {
      await embedding?.close()
    },
  }
}
