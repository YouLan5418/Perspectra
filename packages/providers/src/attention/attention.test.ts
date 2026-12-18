import { expect, it, vi } from 'vitest'
import { attentionRecall, createAttention } from './index.ts'
const input = {
  text: 'weather report',
  rules: ['rain', 'storm', 'snow'].map(sentinelId => ({
    sentinelId,
    keywords: ['alarm'],
    queryText: 'weather',
    summary: 'forecast',
  })),
  signal: new AbortController().signal,
  current: () => true,
}

it('matches an authored phrase or two distinct terms locally without a reviewer', async () => {
  const embedding = { encode: vi.fn() }
  const scan = createAttention({ embedding })
  const check = (text: string) =>
    scan({
      ...input,
      text,
      rules: [{ sentinelId: 'plant', keywords: [], queryText: '幼苗缺水，需要照看', summary: '植物' }],
    })
  expect((await check('有人进了教室')).ruleIds).toEqual([])
  expect((await check('幼苗，幼苗')).ruleIds).toEqual([])
  expect((await check('幼苗，缺。水。')).ruleIds).toEqual([])
  expect((await check('窗台的幼苗好像缺水了')).ruleIds).toEqual(['plant'])
  expect((await check('幼苗缺水，需要照看')).ruleIds).toEqual(['plant'])
  expect(embedding.encode).not.toHaveBeenCalled()
})

it('short circuits hard matches before both stages', async () => {
  const reviewer = { decide: vi.fn() },
    embedding = { encode: vi.fn() }
  const result = await createAttention({ reviewer, embedding })({ ...input, text: 'ALARM' })
  expect(result).toEqual({ status: 'hard', ruleIds: ['rain', 'storm', 'snow'], candidates: 0 })
  expect(embedding.encode).not.toHaveBeenCalled()
  expect(reviewer.decide).not.toHaveBeenCalled()
})

it('combines lexical and semantic candidates and prevents invented ids', async () => {
  const decide = vi.fn(async () => ({ ruleIds: ['snow', 'rain'] }))
  const options = {
    reviewer: { decide },
    embedding: {
      async encode(_: readonly string[], query: boolean) {
        return query
          ? [
              [0, 1],
              [0, 1],
              [1, 0],
            ]
          : [[1, 0]]
      },
    },
  }
  const rules = input.rules.map((r, i) => (i ? { ...r, queryText: 'unrelated' } : r))
  const scan = createAttention(options)
  expect(await scan({ ...input, rules })).toEqual({ status: 'reviewed', candidates: 2, ruleIds: ['snow', 'rain'] })
  expect(decide).toHaveBeenCalledTimes(1)
  decide.mockResolvedValue({ ruleIds: ['storm'] })
  expect(await scan({ ...input, rules })).toMatchObject({ status: 'retry', ruleIds: [] })
  expect(
    attentionRecall([
      { expected: ['rain', 'storm'], ruleIds: ['rain'] },
      { expected: ['snow'], ruleIds: ['rain'] },
    ]),
  ).toEqual({ recall: 1, targetRecall: 1 / 3 })
})

it('cancels a stalled vector stage even when the backend ignores the signal', async () => {
  const reviewer = { decide: vi.fn() }
  let captured: AbortSignal | undefined
  const scan = createAttention({
    reviewer,
    embeddingMs: 5,
    embedding: {
      encode(_texts, _query, stage) {
        captured = stage
        return new Promise<never>(() => {})
      },
    },
  })
  expect(await scan(input)).toMatchObject({ status: 'retry' })
  expect(captured?.aborted).toBe(true)
  expect(reviewer.decide).not.toHaveBeenCalled()
})
