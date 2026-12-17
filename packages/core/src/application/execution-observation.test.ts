import { expect, it } from 'vitest'
import { ExecutionModelAccount } from './execution-observation.ts'

it('aggregates valid per-send cache splits and excludes a whole invalid report before summing', () => {
  const account = new ExecutionModelAccount()
  account.report({ logicalDecision: true })
  for (const usage of [
    { inputTokens: 10, uncachedInputTokens: 2, cacheReadTokens: 6, cacheWriteTokens: 2 },
    { inputTokens: 5, uncachedInputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 0 },
    { inputTokens: 1, cacheReadTokens: 2 },
    { inputTokens: 1, cacheWriteTokens: 2 },
    { inputTokens: 1, cacheReadTokens: 1, cacheWriteTokens: 1 },
    { inputTokens: 1, uncachedInputTokens: -1 },
    { inputTokens: 1, totalTokens: Infinity },
    { inputTokens: 1, outputTokens: NaN },
  ]) {
    account.send()
    account.report({ usage, httpAttempts: 1 })
  }
  account.send()
  account.report({ invalidUsage: true, httpAttempts: 2 })
  expect(account.snapshot()).toEqual({
    logicalDecisions: 1,
    sends: 9,
    observedHttpAttempts: 10,
    observedHttpRetries: 1,
    opaqueTransportCalls: 0,
    usageReported: 2,
    usageMissing: 7,
    invalidUsageReports: 7,
    inputTokens: 15,
    uncachedInputTokens: 5,
    cacheReadTokens: 8,
    cacheWriteTokens: 2,
  })
})
