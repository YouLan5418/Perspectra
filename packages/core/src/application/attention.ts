import type { WakeupSource } from '@perspectra/sdk'
import { isJsonObject, type CharacterId, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import { mindPolicyEvent } from '../store/world-store.ts'
import type { WakeMatch } from './deferred-state.ts'
import { observationSource } from './deferred-work.ts'
import { inOrder } from './logical-order.ts'
import { sentinelPolicies, type Sentinel } from './mind-policy.ts'
import { beforeObservation, commitMindPolicy, type ClockInput } from './world-round-execution.ts'

type AttentionInput = ClockInput & {
  readonly signal: AbortSignal
  readonly characterIds: readonly CharacterId[]
  readonly evaluate: (input: {
    text: string
    rules: readonly Pick<Sentinel, 'sentinelId' | 'summary' | 'keywords' | 'queryText'>[]
    current: () => boolean
    signal: AbortSignal
    semanticDeadline: (ms: number) => AbortSignal
  }) => Promise<{
    status: 'hard' | 'miss' | 'reviewed' | 'input_rejected' | 'retry' | 'stale' | 'deferred'
    candidates: number
    ruleIds: readonly string[]
  }>
}

function contentText(content: WorldJsonValue): string {
  if (typeof content === 'string') return content
  if (content && typeof content === 'object') return Object.values(content).map(contentText).filter(Boolean).join('\n')
  return ''
}

// Keep causal pairs local to the request. Only Core can supply earlier, retried grants
// to the bound turn, outside the ordinary plugin nomination window.
type ReadMatches = (actor: CharacterId) => readonly WakeMatch[]
const attentionSources = new WeakMap<WakeupSource, ReadMatches>()
export function retryStimuli(sources: readonly WakeupSource[], actor: CharacterId, afterSeq: number) {
  return sources.flatMap(
    source =>
      attentionSources
        .get(source)?.(actor)
        .map(m => m.source.sourceSeq)
        .filter(seq => seq <= afterSeq) ?? [],
  )
}

export async function settleAttention(input: AttentionInput) {
  const { store, address, signal } = input
  const mounted = store.runtimeGuard(address, signal)
  const readPolicies = (through: number) =>
    sentinelPolicies(store.readEventsRange(address, 0, through, [mindPolicyEvent]))
  if (!mounted()) return
  let head = store.head(address)
  let policies = readPolicies(head.headSeq)
  if (
    !input.characterIds.some(actor => {
      const state = policies.get(actor)
      return state && [...state.rules.values()].some(rule => active(actor, rule.sentinelId, rule.sourceSeq))
    })
  )
    return
  await beforeObservation(input)
  if (!mounted()) return
  const prefix = store.head(address)
  function refresh() {
    const latest = store.head(address)
    if (latest.eventHash !== head.eventHash) {
      head = latest
      policies = readPolicies(head.headSeq)
    }
  }
  refresh()
  const batch = policies
  let deadline: AbortSignal | undefined
  const semanticDeadline = (ms: number) => (deadline ??= AbortSignal.timeout(ms))
  const installed = new Map<CharacterId, { match: WakeMatch; policySeq: number }[]>()
  function active(actor: CharacterId, id: string, seq: number) {
    const rule = policies.get(actor)?.rules.get(id)
    return rule?.sourceSeq === seq && !rule.retired && !store.revokedSources(address).has(seq)
  }
  // Rules and checkpoints describe the same prefix as the observations. Only
  // eligibility, revocations and the commit guard advance while we await work.
  const retryLimit = 2
  const queue: { actor: CharacterId; checkpointSeq: number; ready: number[] }[] = []
  type Backoff = { seq: number; failures: number; wait: number }
  const delays = new Map<number, Backoff>()
  const revokedAtStart = store.revokedSources(address)
  for (const actor of input.characterIds) {
    const state = batch.get(actor)
    if (!state?.checkpoint?.retry.length) continue
    const floor = Math.min(
      ...[...state.rules.values()]
        .filter(rule => active(actor, rule.sentinelId, rule.sourceSeq))
        .map(rule => rule.sourceSeq),
    )
    for (const delay of state.checkpoint.backoff ?? []) delays.set(delay.seq, delay)
    const ready: number[] = []
    for (const seq of state.checkpoint.retry) {
      if (seq <= floor || revokedAtStart.has(seq) || delays.get(seq)?.wait) continue
      ready.push(seq)
      if (ready.length === retryLimit) break
    }
    if (ready.length) queue.push({ actor, checkpointSeq: state.checkpoint.seq, ready })
  }
  // Checkpoint order records the previous pass. Rotate the whole ready queue so
  // the same actor cannot spend the shared deadline before other retries run.
  queue.sort((a, b) => a.checkpointSeq - b.checkpointSeq)
  if (queue.length > 1) queue.push(queue.shift()!)
  const selected = new Set<number>()
  for (let rank = 0; rank < retryLimit && selected.size < retryLimit; rank++) {
    for (const { ready } of queue) {
      const seq = ready[rank]
      if (seq !== undefined) selected.add(seq)
      if (selected.size === retryLimit) break
    }
  }
  const actors = new Set([...queue.map(row => row.actor), ...input.characterIds])
  for (const actorId of actors) {
    if (!mounted(prefix)) return
    refresh()
    const state = batch.get(actorId)
    if (!state) continue
    const rules = [...state.rules.values()].filter(r => active(actorId, r.sentinelId, r.sourceSeq))
    if (!rules.length) continue
    const { checkpoint } = state
    const cursor = checkpoint?.cursor ?? 0
    const pending = new Set(checkpoint?.retry)
    const floor = Math.min(...rules.map(r => r.sourceSeq))
    const revoked = store.revokedSources(address)
    const retry: number[] = []
    const backoff: Backoff[] = []
    for (const seq of pending) {
      if (seq <= floor || revoked.has(seq) || selected.has(seq)) continue
      retry.push(seq)
      const delay = delays.get(seq)
      if (delay) backoff.push({ ...delay, wait: Math.max(0, delay.wait - 1) })
    }
    // Avoid rescanning the whole prefix because a single very old grant has
    // failed. Only look up the selected retries, then stream the new suffix.
    const observations = [
      ...[...selected]
        .filter(seq => pending.has(seq) && seq > floor)
        .sort((a, b) => a - b)
        .flatMap(seq => store.readEventsRange(address, seq - 1, seq, ['observation.upsert'])),
      ...store.readEventsRange(address, Math.max(cursor, floor), prefix.headSeq, ['observation.upsert']),
    ].filter(row => ((row.data as WorldJsonObject).value as WorldJsonObject).observerId === actorId)
    if (!observations.length && !pending.size) continue
    const rejected: number[] = []
    const counts = { l0: 0, l1a: 0, l1b: 0, retries: 0 }
    const matches: { match: WakeMatch; policySeq: number }[] = []
    for (const event of observations) {
      if (!mounted(prefix)) return
      refresh()
      const source = observationSource(event)
      const value = (event.data as WorldJsonObject).value as WorldJsonObject
      // Only Genesis defaults have no observation sources. Do not wake on the NPC's own output.
      const own = isJsonObject(value.content) && value.content.actorId === actorId
      const eligible = rules.filter(
        r => (!own || r.sourceRefs.length > 0) && r.sourceSeq < event.seq && active(actorId, r.sentinelId, r.sourceSeq),
      )
      const current = () => {
        if (!mounted(prefix)) return false
        refresh()
        return (
          !store.revokedSources(address).has(event.seq) &&
          eligible.every(r => active(actorId, r.sentinelId, r.sourceSeq))
        )
      }
      if (!eligible.length || !current()) continue
      const result = await input.evaluate({
        text: contentText(value.content ?? null),
        rules: eligible.map(({ sentinelId, keywords, summary, queryText }) => ({
          sentinelId,
          keywords,
          summary,
          queryText,
        })),
        current,
        signal,
        semanticDeadline,
      })
      if (!mounted(prefix)) return
      if (!current() || result.status === 'stale') {
        if (
          !store.revokedSources(address).has(event.seq) &&
          eligible.some(r => active(actorId, r.sentinelId, r.sourceSeq))
        )
          retry.push(event.seq)
        continue
      }
      if (result.status === 'deferred') {
        retry.push(event.seq)
        const delay = delays.get(event.seq)
        if (delay) backoff.push(delay)
        continue
      }
      counts.l1a += result.candidates
      if (pending.has(event.seq)) counts.retries++
      if (result.status === 'retry') {
        retry.push(event.seq)
        // Retry the first failure on the next scan, then skip 1, 2 or 4
        // scans. Pending evidence remains eligible until withdrawn or handled.
        if (pending.has(event.seq)) {
          const failures = Math.min(4, (delays.get(event.seq)?.failures ?? 1) + 1)
          backoff.push({ seq: event.seq, failures, wait: 2 ** (failures - 2) })
        }
      } else if (result.status === 'input_rejected') rejected.push(event.seq)
      else if (result.status === 'hard' || result.status === 'reviewed') {
        for (const rule of eligible)
          if (result.ruleIds.includes(rule.sentinelId)) {
            counts[result.status === 'hard' ? 'l0' : 'l1b']++
            matches.push({ match: { source, ruleId: rule.sentinelId }, policySeq: rule.sourceSeq })
          }
      }
    }
    if (!mounted(prefix)) return
    // No ordered slot, writer lease or transaction is held during either model stage.
    const saved = await inOrder(input, () =>
      commitMindPolicy(input, ({ events }) => {
        if (!mounted(prefix) || sentinelPolicies(events).get(actorId)?.checkpoint?.seq !== checkpoint?.seq) return
        refresh()
        if (!rules.some(r => active(actorId, r.sentinelId, r.sourceSeq))) return
        const revoked = store.revokedSources(address)
        const liveFloor = Math.min(
          ...rules.filter(r => active(actorId, r.sentinelId, r.sourceSeq)).map(r => r.sourceSeq),
        )
        const held = retry.filter(seq => seq > liveFloor && !revoked.has(seq)).sort((a, b) => a - b)
        const waits = backoff.filter(d => d.seq > liveFloor && !revoked.has(d.seq)).sort((a, b) => a.seq - b.seq)
        return {
          op: 'attention',
          actorId,
          cursor: Math.max(cursor, observations.at(-1)?.seq ?? 0),
          retry: held,
          ...(waits.length ? { backoff: waits } : {}),
          input_rejected: rejected.filter(seq => !revoked.has(seq)),
          counts,
        }
      }),
    )
    if (saved && mounted(prefix) && matches.length) {
      refresh()
      installed.set(
        actorId,
        matches.filter(
          ({ match, policySeq }) =>
            !store.revokedSources(address).has(match.source.sourceSeq) && active(actorId, match.ruleId, policySeq),
        ),
      )
    }
  }
  const read: ReadMatches = actor => {
    if (!mounted(prefix)) return []
    refresh()
    const revoked = store.revokedSources(address)
    return (installed.get(actor) ?? []).flatMap(({ match, policySeq }) =>
      !revoked.has(match.source.sourceSeq) && active(actor, match.ruleId, policySeq) ? [match] : [],
    )
  }
  if (![...installed.keys()].some(actor => read(actor).length)) return
  const source: WakeupSource = {
    id: 'core:attention',
    nominate: ({ characterIds, afterSeq, throughSeq }) =>
      characterIds.flatMap(characterId => {
        const seqs = new Set(
          read(characterId)
            .map(m => m.source.sourceSeq)
            .filter(seq => seq <= throughSeq),
        )
        return seqs.size ? [{ characterId, stimulusSeqs: [...seqs].filter(seq => seq > afterSeq) }] : []
      }),
  }
  attentionSources.set(source, read)
  return { source, read }
}
