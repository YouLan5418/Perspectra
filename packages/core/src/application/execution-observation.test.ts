import { expect, it } from 'vitest'
import { ExecutionModelAccount } from './execution-observation.ts'

it('requires affirmative local evidence for every reservation before a wake can retry', () => {
  const account = new ExecutionModelAccount()
  expect(account.confirmsNoDispatch(0)).toBe(true)
  const local = { httpAttempts: 0, capacityRejected: true }
  account.send()
  expect(account.confirmsNoDispatch(1)).toBe(false)
  account.report(local)
  expect(account.confirmsNoDispatch(1)).toBe(true)
  expect(account.confirmsNoDispatch(2)).toBe(false)
  account.send()
  account.report(local)
  expect(account.confirmsNoDispatch(2)).toBe(true)
  account.send()
  account.report({ httpAttempts: 0 })
  expect(account.confirmsNoDispatch(3)).toBe(false)
  account.send()
  account.report(local)
  expect(account.confirmsNoDispatch(4)).toBe(false)
  const prior = new ExecutionModelAccount()
  prior.send()
  prior.attempt(1)
  prior.send()
  prior.report(local)
  expect(prior.confirmsNoDispatch(2)).toBe(false)
})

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
