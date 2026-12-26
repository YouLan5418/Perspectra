// Example of replacing the official scheduler: impatient characters get to answer first.
// It uses only the public plugin surface, so it can be copied anywhere and edited freely.
//
// Staying within round.limits is this example's own choice. The host passes the player's limits as
// advice and does not enforce them on a third-party scheduler: spending is the author's responsibility.
export const hostApi = '2.13'

const version = '0.3.1'

// An activation may simulate a decision or invoke the model more than once through
// middleware. Charge the greater count and let the turn enforce the send ceiling.
async function chargedTurn(round, id, options) {
  let sends = 0
  const outcome = await round.turn(id, { ...options, beforeModelCall: () => { sends++ } })
  return { outcome, charge: Math.max(outcome.calls, sends) }
}

async function activity(round) {
  const activations = []
  let calls = 0
  for (let n = 0; n < round.activity.opportunities && round.activity.next(); n++) {
    if (round.signal.aborted) break
    const id = round.activity.next()
    const { outcome, charge } = await chargedTurn(round, id, { signal: round.signal, maxCalls: 2, maxModelCalls: 4,
      stimulusSeqs: round.observationSeqs(id, 0, round.headSeq()).toSorted((a, b) => a - b).slice(-8) })
    calls += charge
    activations.push({ characterId: id, result: outcome })
    if (round.activity.resultUnknown()) return { calls, wave: activations.length, terminalReason: 'result_unknown', activations }
    if (outcome.status === 'budget_exhausted') return { calls, wave: activations.length, terminalReason: 'call_limit', activations }
  }
  return { calls, wave: activations.length, terminalReason: round.signal.aborted ? 'interrupted' : 'quiescent', activations }
}

async function autonomous(round, priority, roles) {
  const rank = id => priority.includes(id) ? priority.indexOf(id) : priority.length
  const activations = []
  const maximum = round.opportunityLimits?.maximumNpcCalls ?? round.limits.maximumNpcCalls
  let calls = 0
  const result = terminalReason => ({calls,wave:activations.length ? 1 : 0,terminalReason,activations})
  for (const role of roles.toSorted((a,b)=>rank(a.characterId)-rank(b.characterId))) {
    for (let n=0;n<role.opportunities;n++) {
      if (round.signal.aborted) return result('interrupted')
      if (maximum-calls<2) return result('call_limit')
      const id=role.characterId
      const {outcome,charge}=await chargedTurn(round,id,{
        signal:round.signal,
        stimulusSeqs:[...new Set([...role.stimulusSeqs,...round.observationSeqs(id, round.afterSeq, round.headSeq())])],
        maxCalls:2, maxModelCalls:maximum-calls,
      })
      calls+=charge
      activations.push({characterId:id,result:outcome})
      if(outcome.status==='budget_exhausted')return result('call_limit')
      if(outcome.status==='failed'||outcome.status==='interrupted')return result(outcome.status)
      if(outcome.status==='inactive'||outcome.status==='stale')break
    }
  }
  return result('quiescent')
}

async function run(round,priority){
  if(round.phase==='activity')return activity(round)
  const nominations=round.wakeups?.()??[]
  if(round.phase==='opportunity')return autonomous(round,priority,nominations)
  // This example runs scene reactions first. A normal response also consumes one
  // opportunity and receives the same character's explicitly nominated stimuli.
  const roles=new Map(nominations.map(role=>[role.characterId,{...role}]))
  const ordinary=await scene(round,priority,roles)
  if(!roles.size||round.signal.aborted||ordinary.terminalReason==='failed'||ordinary.terminalReason==='interrupted')return ordinary
  const result=await autonomous(round,priority,[...roles.values()])
  return {...ordinary, autonomy:{activations:result.activations,autonomousCalls:result.calls,
    reactionCalls:0,terminalReason:result.terminalReason}}
}

async function scene(round, priority, roles) {
  const { maximumWaves, maximumNpcCalls, maximumCallsPerCharacter } = round.limits
  const activations = []
  const counts = new Map(round.initialCounts)
  let calls = 0
  let wave = 0
  let afterSeq = round.afterSeq
  const result = terminalReason => ({ calls, wave, terminalReason, activations })

  while (wave < maximumWaves) {
    const head = round.headSeq()
    // Who has something new to react to. The host only lists what each character was allowed to observe.
    const pending = new Map()
    for (const { seq, characterId, substantive } of round.observationsSince(afterSeq, head)) {
      if (!substantive || !round.characterIds.includes(characterId)) continue
      if ((counts.get(characterId) ?? 0) >= maximumCallsPerCharacter) continue
      pending.set(characterId, [...(pending.get(characterId) ?? []), seq])
    }
    if (pending.size === 0) return result('quiescent')
    afterSeq = head
    wave++

    const rank = id => (priority.includes(id) ? priority.indexOf(id) : priority.length)
    for (const [id, stimulusSeqs] of [...pending].sort(([a], [b]) => rank(a) - rank(b))) {
      if (round.signal.aborted) return result('interrupted')
      if (calls + 2 > maximumNpcCalls) return result('call_limit')
      const role=roles.get(id)
      const { outcome, charge } = await chargedTurn(round, id, {
        signal: round.signal,
        stimulusSeqs:role?[...new Set([...stimulusSeqs,...role.stimulusSeqs.filter(seq=>seq>round.afterSeq)])]:stimulusSeqs,
        maxCalls: 2,
        maxModelCalls: maximumNpcCalls - calls,
      })
      calls += charge
      activations.push({ characterId: id, result: outcome })
      counts.set(id, (counts.get(id) ?? 0) + 1)
      if(role) {
        if(outcome.status==='inactive'||outcome.status==='stale'||role.opportunities<=1) roles.delete(id)
        else roles.set(id,{...role,opportunities:role.opportunities-1,stimulusSeqs:[]})
      }
      if (outcome.status === 'budget_exhausted') return result('call_limit')
      if (outcome.status === 'failed') return result('failed')
      if (outcome.status === 'interrupted') return result('interrupted')
    }
  }
  return result('wave_limit')
}

export default function impulsiveScheduler(ctx, config) {
  const priority = String(config.priority ?? '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean)
  ctx.effect(() =>
    ctx.scheduler.register({
      id: 'impulsive-scheduler',
      version,
      identity: { priority },
      open: async () => ({ run: round => run(round, priority) }),
    }),
  )
}
