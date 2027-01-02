/** The committed facts round counting reads. */
export interface RoundCountEvent {
  readonly seq: number
  readonly transactionId: string
  readonly eventType: string
  readonly data: unknown
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('回合记录损坏')
  return value as Record<string, unknown>
}
function roundSource(event: RoundCountEvent): Record<string, unknown> | undefined {
  if (event.eventType === 'player-turn.recorded') {
    const data = record(event.data)
    if (
      typeof data.round !== 'number' ||
      !Number.isSafeInteger(data.round) ||
      data.round < 0 ||
      (data.pause !== undefined && data.pause !== true)
    )
      throw new TypeError('回合记录损坏')
    return data
  }
  if (event.eventType !== 'status.updated') return undefined
  const data = record(event.data)
  if (!Array.isArray(data.changes) || !Array.isArray(data.reveals)) throw new TypeError('状态事件损坏')
  const source = record(data.source)
  return source.kind === 'round' ? source : undefined
}

/** A compound input keeps the same turn identity in every committed step, even if the
 * final status marker never arrives. Legacy records continue to use the transaction. */
function playerTurnKey(event: RoundCountEvent): string {
  const id = record(event.data).playerTurnId
  return typeof id === 'string' ? 'turn:' + id : 'tx:' + event.transactionId
}

/** Which round the player has reached, from committed events. Multiple player actions in one transaction are one
 * input; NPC actions and hook commits do not count, and a round whose hook returned nothing or failed still does. */
export function playerRoundNumber(
  events: readonly RoundCountEvent[],
  turnStartSeq: number,
  pause: boolean,
): { readonly round: number; readonly turnCommits: number } {
  // Counting starts from the latest recorded round, so a turn of several commits counted there stays one.
  const base = events.findLast(event => roundSource(event) !== undefined)
  const since = base === undefined ? 0 : base.seq
  const recorded = base === undefined ? 0 : (roundSource(base)!.round as number)
  const player = events.filter(
    e => e.seq > since && e.eventType === 'action.resolved' && record(e.data).sourceRole === 'player',
  )
  const playerRounds = new Set(player.filter(e => e.seq <= turnStartSeq).map(playerTurnKey))
  // This turn is one round however many commits it took, such as a line said with an action.
  const thisTurn = new Map<string, string>()
  for (const e of player) if (e.seq > turnStartSeq) thisTurn.set(e.transactionId, playerTurnKey(e))
  // A quick activity action starts and executes in two host commits for one player request.
  const starts = new Map<string, RoundCountEvent>()
  for (const event of events) {
    if (event.seq <= since || event.eventType !== 'activity.updated') continue
    const data = record(event.data)
    if (typeof data.requestId !== 'string') continue
    if (data.operation === 'start') {
      // Older records have only the paired keys. A new manual start is never half of a shortcut.
      if (data.quickStart !== false) starts.set(data.requestId, event)
    } else {
      const start = starts.get(data.requestId + ':start')
      if (start && record(record(start.data).state).id === record(data.state).id) {
        playerRounds.delete(playerTurnKey(start))
        thisTurn.delete(start.transactionId)
      }
    }
  }
  // A reader may have taken its cut between the two commits. Preserve the physical
  // transaction count for settlement without counting a turn already in the prefix.
  const next = pause || Array.from(thisTurn.values()).some(id => !playerRounds.has(id))
  return {
    round: recorded + playerRounds.size + Number(next),
    turnCommits: thisTurn.size,
  }
}
