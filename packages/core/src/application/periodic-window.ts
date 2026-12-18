type WindowSpec = { readonly period?: unknown; readonly from?: unknown; readonly until?: unknown }

const natural = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** The initial tail of a wrapping window owns cycle zero. Its first full opening
 * owns cycle one, so clamping a negative cycle never merges two openings. */
export function periodicWindow({ period = 1, from = 0, until = period }: WindowSpec, now: number) {
  if (
    !natural(now) ||
    !natural(period) ||
    !natural(from) ||
    !natural(until) ||
    from >= period ||
    !until ||
    until > period ||
    from === until
  )
    return
  const offset = now % period
  const wraps = from > until
  const open = wraps ? offset >= from || offset < until : offset >= from && offset < until
  const cycle = Math.floor(now / period) + Number(wraps && offset >= from)
  const nextOpening = now - offset + from + (offset >= from ? period : 0)
  return { period, open, cycle, nextOpening }
}
