// A day ends after the last joint receipt. Publish only changes of state, never cash,
// targets, or other actors' progress. The normal host policy checks both known values.
import { AutonomyRuntime } from '../../apps/host/src/runtime/autonomy-runtime.ts'
import { StatusState } from '../../apps/host/src/gameplay/status-state.ts'
import { periodicWindow } from '../../packages/core/src/application/periodic-window.ts'
import { evaluateTrigger } from '@perspectra/providers/mind'
import { AutonomyPolicy } from '@perspectra/providers/scheduler'
import { names, places } from './encounters.js'
import { sites, landmark } from './sites.mjs'
import { credit } from './month.mjs'
import { band, increased } from './month-pressure.mjs'

const holders = Object.keys(names)
  .filter(id => id !== 'player')
  .map(id => 'character:' + id)
const keys = ['long-0', 'long-1', 'short-0', 'short-1']
const locationIds = [...Object.keys(places).map(id => 'location:' + id), ...Object.keys(sites).map(landmark)]
const catalog = { characterIds: [...holders, 'character:player'], locationIds, targetIds: [], definitionIds: [] }
const saleKey = 'counter-sale'
export function saleCondition(options) {
  return [options.sellLemon && '香柠', options.sellFish && '鱼'].filter(Boolean).join('和') || '无'
}

// If the old action still serves a live purpose, keep it. After three fresh personal
// choices, none of the evidence relies on the ended goal any more.
export function endedReason(ends, actor, learned, month, active) {
  const advances = g => credit(g.metric, { action: learned.action }) > 0
  if (active && advances(active)) return
  if ([...month.long, ...month.short].some(g => g.status === '进行中' && advances(g))) return
  const oldest = Number(learned.evidence[0].split('/')[0])
  return ends.findLast(g => g.actor === actor && g.day >= oldest && advances(g))
}

export class GoalWake {
  ends = []
  constructor(conditional = false, pressure = false) {
    this.conditional = conditional
    this.pressure = pressure
    const triggers = keys.map(statusKey => ({ statusKey, from: '进行中' }))
    if (conditional) triggers.push({ statusKey: saleKey })
    if (pressure) triggers.push({ statusKey: 'pressure-work' }, { statusKey: 'pressure-counter' })
    const characters = holders.map(characterId => ({
      characterId,
      opportunities: 1,
      locationIds,
      interactions: [],
      triggers,
    }))
    const policy = AutonomyPolicy.parse({ characters }, catalog, 'character:player')
    this.autonomy = new AutonomyRuntime(policy, catalog, 'character:player')
    const statuses = triggers.map(({ statusKey: key }) => ({ key, label: key, owner: 'character', type: 'string' }))
    this.status = new StatusState({ statuses, operations: [] }, holders, [])
  }
  reason(actor, learned, month, active) {
    return endedReason(this.ends, actor, learned, month, active)
  }
  async open(world, day) {
    if (day === 29) {
      const initial = Object.fromEntries(keys.map(k => [k, '进行中']))
      if (this.conditional) initial[saleKey] = '尚未到店'
      if (this.pressure) Object.assign(initial, { 'pressure-work': '{}', 'pressure-counter': '{}' })
      const characters = Object.fromEntries(holders.map(id => [id, initial]))
      await world.commit('goal-start', () => [this.status.initialEvent({ public: {}, characters })])
    } else if ((day - 29) % 10 === 0) {
      await this.update(
        world,
        day,
        holders.flatMap(holderId => keys.slice(2).map(key => ({ holderId, key, value: '进行中' }))),
      )
    }
  }
  async update(world, day, changes) {
    const reveals = changes.map(({ holderId, key }) => ({ holderId, key, observerId: holderId }))
    await world.commit('goal-status', ({ events }) => [
      {
        eventType: 'status.updated',
        eventVersion: 1,
        data: this.status.roundResult(events, { changes, reveals }, day),
      },
    ])
  }
  // The same owner-only notification path serves both the counter and pressure.
  async observe(world, day, key, values) {
    const { store, address } = world.context
    const prior = store.readEventPrefix(address)
    const known = (events, id) =>
      this.status.known(events, id).filter(s => s.current && s.holderId === id && s.key === key)
    const previous = {}
    const changes = Object.entries(values).flatMap(([actor, value]) => {
      const holderId = 'character:' + actor
      previous[actor] = known(prior, holderId)[0]?.value
      return previous[actor] === value ? [] : [{ holderId, key, value }]
    })
    if (changes.length) {
      const before = store.head(address).headSeq
      await this.update(world, day, changes)
      const due = this.autonomy.dueForStatus(store, address, before, this.status)
      if (changes.some(c => !due.some(r => r.characterId === c.holderId))) throw Error('条件变化未通知本人')
    }
    const events = changes.length ? store.readEventPrefix(address) : prior
    const observed = {}
    for (const [actor, value] of Object.entries(values)) {
      const rows = known(events, 'character:' + actor)
      if (rows.length !== 1 || rows[0].value !== value) throw Error('条件与本人所知不一致')
      observed[actor] = rows
    }
    return { previous, observed }
  }
  async rising(world, day, slot, levels) {
    const values = Object.fromEntries(Object.entries(levels).map(([id, list]) => [id, JSON.stringify(band(list))]))
    const { previous } = await this.observe(world, day, 'pressure-' + slot, values)
    return Object.fromEntries(
      Object.entries(levels).map(([id, list]) => [id, increased(list, JSON.parse(previous[id]))]),
    )
  }
  // Observe the actual menu after arrival and before the three private choices.
  async counter(world, day, menus) {
    const values = Object.fromEntries(Object.entries(menus).map(([id, options]) => [id, saleCondition(options)]))
    const { observed } = await this.observe(world, day, saleKey, values)
    return Object.fromEntries(
      Object.keys(menus).map(actor => {
        const actorId = 'character:' + actor
        const rows = observed[actor]
        return [
          actor,
          {
            value: rows[0].value,
            matches(value) {
              // Ask the provider only about applicability. The actual transaction
              // is always revalidated and committed by the discrete counter rules.
              const trigger = { period: 1, locationId: landmark('drink'), knownStatus: { key: saleKey, value } }
              return (
                evaluateTrigger(
                  { actorId, trigger },
                  {
                    periodicWindow,
                    now: day,
                    location: world.facts.location(actorId),
                    knownStatus: () => rows,
                  },
                )?.applicable === true
              )
            },
          },
        ]
      }),
    )
  }
  async closeDay(world, { day, month }) {
    const ended = []
    for (const [actor, m] of Object.entries(month)) {
      const goals = [...m.long, ...m.short.slice(-2)]
      goals.forEach(({ metric, met, end, status }, i) => {
        if (met === day || (!met && end === day)) ended.push({ day, actor, key: keys[i], metric, status })
      })
    }
    if (!ended.length) return []
    const { store, address } = world.context
    const before = store.head(address).headSeq
    await this.update(
      world,
      day,
      ended.map(g => ({ holderId: 'character:' + g.actor, key: g.key, value: g.status })),
    )
    const due = new Set(this.autonomy.dueForStatus(store, address, before, this.status).map(r => r.characterId))
    const events = store.readEventPrefix(address)
    const notified = ended.filter(g => {
      const id = 'character:' + g.actor
      return (
        due.has(id) &&
        this.status
          .known(events, id)
          .some(s => s.current && s.holderId === id && s.key === g.key && s.value === g.status)
      )
    })
    this.ends.push(...notified)
    return notified
  }
}
