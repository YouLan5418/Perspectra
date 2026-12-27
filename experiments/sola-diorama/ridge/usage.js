// Aggregate per page. No prompts, generated text, credentials or provider response objects.
export function usageTotals() {
  const empty = () => ({
    finished: 0,
    measured: 0,
    hits: 0,
    input: 0,
    cached: 0,
    elapsed: 0,
    attempts: 0,
    failed: 0,
    appended: 0,
    wireAppended: 0,
    last: null,
    output: 0,
  })
  const totals = { decision: empty(), talk: empty() }
  const observe = (kind, result) => {
    const row = totals[kind]
    row.finished++
    row.elapsed += result.durationMs
    row.attempts += result.httpAttempts ?? 1
    if (result.status !== 'ok') row.failed++
    if (result.segments?.rotation === 'append') row.appended++
    if (result.segments?.wireAppended) row.wireAppended++
    row.last = null
    if (!result.usageReported || result.invalidUsage) return
    const input = result.usage?.inputTokens
    const cached = result.usage?.cacheReadTokens
    row.output += result.usage?.outputTokens ?? 0
    if (!Number.isSafeInteger(input) || input < 0 || !Number.isSafeInteger(cached) || cached < 0 || cached > input)
      return
    row.measured++
    row.last = { input, cached }
    if (cached > 0) row.hits++
    row.input += input
    row.cached += cached
  }
  return { totals, observe }
}
export function percentage(row) {
  return row.input ? ((100 * row.cached) / row.input).toFixed(1) + '%' : row.finished ? '未上报' : '暂无'
}
