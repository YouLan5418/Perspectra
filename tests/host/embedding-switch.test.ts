import { defaultEmbeddingParameters } from '../../apps/host/src/play-settings.ts'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { coreAssetDirectory, createCoreWorker } from '@perspectra/memory-core'
import { object, rows } from '../../packages/memory-core/src/node/archive.ts'
import { retain } from '../../packages/memory-core/src/node/episodes.ts'
import { assembleAttention } from '../../apps/host/src/memory-composition.ts'

const scope = {
  worldAddress: { tenantId: 'tenant', worldId: 'world', branchId: 'branch' },
  characterId: 'character:friend',
  asOfWorldSeq: 8,
}
const signal = new AbortController().signal
const assets = existsSync(join(coreAssetDirectory(), 'onnx/model_quantized.onnx'))

it.skipIf(!assets)(
  'switches a real worker between same-width models and E5 without changing the saved index',
  async () => {
    const calls: string[][] = []
    let fail = false
    let failQuery = false
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const part of req) body += String(part)
      if (req.url !== '/v1/embeddings' || req.headers.authorization !== 'Bearer fixture') {
        res.writeHead(403).end()
        return
      }
      const { input } = JSON.parse(body)
      calls.push(input)
      if (fail || (failQuery && input[0] === '偏爱的饮料')) res.writeHead(503).end('sensitive error')
      else res.end(JSON.stringify({ data: input.map((_: string, index: number) => ({ index, embedding: [1, 0, 0] })) }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No port')
    const provider = {
      model: 'embedding-a',
      endpoint: `http://127.0.0.1:${address.port}/v1/embeddings`,
      apiKey: 'fixture',
    }
    const target = {
      provider,
      parameters: {
        ...defaultEmbeddingParameters('memory', false),
        semanticLiftMin: 0.14,
        passageTokens: 180,
        edgeMin: 0.72,
      },
    }
    const first = createCoreWorker({}, { embedding: target })
    const second = createCoreWorker({}, { embedding: { ...target, provider: { ...provider, model: 'embedding-b' } } })
    const attention = assembleAttention({
      target: {
        provider,
        parameters: { ...defaultEmbeddingParameters('attention', false), attentionThreshold: 0.5, attentionMs: 20000 },
      },
    })
    try {
      const sources = [
        {
          sourceId: 'event:8',
          sourceHash: 'hash:8',
          worldSeq: 8,
          knownTick: 8,
          characterId: scope.characterId,
          worldAddress: scope.worldAddress,
          epistemicKind: 'reported_speech',
          text: 'character:player said: 我喜欢桂花热茶。',
        },
      ]
      const archive = {
        ...(await retain({ scope, sources }, async () => ({ atoms: [] }))),
        episodes: [],
        observations: [],
      }
      const built = await first.run(
        { operation: 'build', scope, sources, retainedPrefix: archive, aliasHistory: [] },
        signal,
      )
      expect(object(built.index).stats).toMatchObject({
        embeddingModel: 'embedding-a',
        dimensions: 3,
        passageTokens: 180,
        edgeMin: 0.72,
      })
      const recall = {
        operation: 'recall',
        archive: built.archive!,
        index: built.index!,
        deliveryMode: 'minimal',
        tick: 8,
        observations: true,
        request: {
          context: { character: { characterId: scope.characterId }, scene: {}, stimulus: [] },
          recallEvidence: { query: '桂花热茶' },
        },
      }
      expect(JSON.stringify(built)).not.toMatch(/127\.0\.0\.1|fixture/)
      const saved = JSON.stringify(built.index)
      await expect(
        first.run(
          { ...recall, request: { ...recall.request, context: { character: { characterId: 'other' } } } },
          signal,
        ),
      ).rejects.toThrow('scope mismatch')
      expect(calls).toHaveLength(1)
      const before = await first.run(recall, signal)
      expect(object(before.retrieval).thresholds).toMatchObject({ semanticLiftMin: 0.14 })
      expect(rows(before.delivery).length).toBeGreaterThan(0)
      expect(calls).toHaveLength(2)
      const switched = await second.run(recall, signal)
      expect(object(switched.retrieval).indexStats).toMatchObject({ embeddingModel: 'embedding-b', dimensions: 3 })
      expect(calls).toHaveLength(4)
      await second.run(recall, signal)
      expect(calls).toHaveLength(5)
      const input = {
        text: '喝点茶吧',
        rules: [{ sentinelId: 'tea', summary: '私人摘要', keywords: [], queryText: '偏爱的饮料' }],
        signal,
        current: () => true,
      }
      expect(await attention.evaluate(input)).toMatchObject({ ruleIds: ['tea'] })
      expect(calls.slice(-2)).toEqual([['喝点茶吧'], ['偏爱的饮料']])
      failQuery = true
      expect(await attention.evaluate(input)).toMatchObject({ ruleIds: ['tea'], candidates: 1 })
      expect(calls.slice(-2)).toEqual([['喝点茶吧'], ['偏爱的饮料']])
      fail = true
      const degraded = await first.run(recall, signal)
      expect(object(degraded.retrieval).indexStats).toMatchObject({
        embeddingModel: 'Xenova/multilingual-e5-small',
        dimensions: 384,
      })
      expect(JSON.stringify(degraded.delivery)).toContain('桂花热茶')
      expect(JSON.stringify(degraded)).not.toMatch(/sensitive error|fixture/)
      fail = false
      expect(object((await first.run(recall, signal)).retrieval).indexStats).toMatchObject({
        embeddingModel: 'embedding-a',
      })
      expect(JSON.stringify(built.index)).toBe(saved)
    } finally {
      await Promise.all([first.close(), second.close(), attention.close()])
      server.closeAllConnections()
      server.close()
    }
  },
  60000,
)
