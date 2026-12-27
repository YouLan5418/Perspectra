import { createCausalLod, inspectMind } from '@perspectra/core'
import { CharacterRuntimeAvailabilityService, WriterLeaseService } from '@perspectra/core/store'
import { createCoreRulebookRegistry, interactionFacts } from '@perspectra/core/kernel'
import { evaluateHabit, reflectionPolicy } from '@perspectra/providers/mind'
import { destination } from './people.js'
import { friends } from './coast.js'

const slotId = evening => (evening ? 'spring-evening' : 'spring-afternoon')
const character = id => 'character:' + id
const rulebooks = createCoreRulebookRegistry()
const policy = reflectionPolicy({ triggers: [], maxCallsPerCycle: 1 })

// A clock checkpoint is committed before moving. On restart an already
// completed trip is consumed from its receipt and never requested twice.
export async function settleRoutes(env, status, enabled, s) {
  const evening = s.afternoon.evening === true
  const slot = slotId(evening)
  const { address, store, path } = env
  const before = store.readEventPrefix(address)
  const start = before.findLast(
    e => e.eventType === 'status.updated' && e.data.changes.some(c => c.key === 'spring.afternoon' && c.value),
  )
  if (!start) throw Error('没有已提交的下午时段')
  const receipts = rows =>
    rows.filter(
      e =>
        e.seq > start.seq &&
        e.eventType === 'character.mind-policy' &&
        e.data.op === 'habit_result' &&
        e.data.habitId === slot,
    )
  const done = new Set(receipts(before).map(e => e.data.actorId))
  const leases = new WriterLeaseService(path),
    availability = new CharacterRuntimeAvailabilityService(path)
  const target = env.life ? (s.day - 18) * 2 + (evening ? 2 : 1) : s.day - 17
  try {
    const clock = createCausalLod({
      address,
      store,
      leases,
      availability,
      rulebooks,
      evaluateHabit,
      signal: new AbortController().signal,
      knownStatus: (events, id) =>
        !enabled || done.has(id) || store.logicalTime(address) !== target
          ? []
          : status.known(events, id).filter(r => r.current && r.holderId === id),
    })
    await clock.materializeAt(target)
  } finally {
    availability.close()
    leases.close()
  }
  const events = store.readEventPrefix(address)
  const facts = interactionFacts(events),
    routes = new Map()
  for (const { data } of receipts(events)) {
    if (data.outcome !== 'completed') continue
    const id = friends.find(k => character(k) === data.actorId)
    const choice = evening
      ? s.people[id]?.life.plan?.key
      : ['work', 'walk', 'shift'].find(a => destination(id, a) === facts.location(data.actorId))
    if (evening && choice && env.location(s.people[id].life.plan.place) !== facts.location(data.actorId))
      throw Error('习惯未到达约定地点')
    if (!id || !choice) throw Error('习惯回执与实际到达地点不一致')
    routes.set(id, choice)
  }
  return routes
}

// A proposal uses the same choice the actor just made. No second inference
// or synthetic testimony: Core checks the actor's own committed observation.
export async function learnRoutes(env, choices, after) {
  const { engine, app, address, store } = env
  for (const { id, key, action, text, summary, place } of choices) {
    const slot = slotId(!!place)
    const actorId = character(id)
    const events = store.readEventPrefix(address)
    const evidence = events.findLast(
      e =>
        e.seq > after &&
        e.eventType === 'observation.upsert' &&
        e.data.value.observerId === actorId &&
        e.data.value.content.resultDescription === text,
    )
    if (!evidence) throw Error('习惯缺少本人经历')
    const mind = inspectMind({ store, address }, events, actorId)
    const prev = mind.activeHabits.find(h => h.habitId === slot)
    if (mind.retiredHabits.some(h => h.habitId === slot)) continue
    const triggerSeq = evidence.seq
    const proposal = {
      habitId: slot,
      version: (prev?.version ?? 0) + 1,
      evidenceSeq: triggerSeq,
      summary,
      trigger: { period: 1, from: 0, until: 1, knownStatus: { key: place ? 'evening' : 'afternoon', value: key } },
      actionTemplate: { kind: 'move', locationId: place ? env.location(place) : destination(id, action) },
    }
    const request = engine.beginRequest()
    try {
      await request.runCycle(control =>
        app.settleReflections({
          control,
          policy,
          address,
          afterSeq: triggerSeq - 1,
          remainingActivations: 1,
          automaticHabits: true,
          pending: new Map([[actorId, { triggerSeq, afterSeq: triggerSeq - 1, anchors: [triggerSeq] }]]),
          lastAttempted: new Map(),
          send: async (who, _call, _signal, check) => {
            check()
            if (who !== actorId) throw Error('习惯不属于当前角色')
            return { updates: [], habitProposals: [proposal] }
          },
        }),
      )
    } finally {
      request.close()
      await app.yieldWriter(address)
    }
  }
}
