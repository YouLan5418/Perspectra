// A short-lived four-person world. Only committed observations feed the next decision.
// The academic-year pack remains read-only. Positions between doorways are simulation data.
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { actionObservations, executeWorldRound, WorldApplication, createCausalLod, inspectMind } from '@perspectra/core'
import { createCoreRulebookRegistry, interactionFacts, SpeakMoveRulebook } from '@perspectra/core/kernel'
import { CharacterRuntimeAvailabilityService, WriterLeaseService } from '@perspectra/core/store'
import { evaluateHabit, reflectionPolicy } from '@perspectra/providers/mind'
import { sites, activities, landmark, spotAt, localVisit, describe } from './sites.mjs'
import { WorldPackCompilerV5 } from '@perspectra/world-pack'
import { names, places, spawns } from './encounters.js'

const address = { tenantId: 'tenant:local', worldId: 'world:sola-walk', branchId: 'branch:summer' }
const character = id => 'character:' + id
const location = id => 'location:' + id
const rules = new SpeakMoveRulebook()

export async function compileWalk({
  roster = names,
  locations = places,
  starts = spawns,
  points = sites,
  portrayals = {},
} = {}) {
  const source = mkdtempDisposableSync(join(tmpdir(), 'sola-map-'))
  try {
    const files = {
      'worldpack.source': {
        sourceSchemaVersion: 'worldpack-source/v5',
        packId: 'pack:summer-walk',
        packVersion: '1.0.0',
        worldFile: 'world.json',
        characterFiles: ['characters.json'],
        locationFiles: ['locations.json'],
        entityFiles: ['entities.json'],
        sceneFiles: ['scenes.json'],
        playerSlotFiles: ['player-slots.json'],
        presentationFiles: ['presentation.json'],
        cognitionFiles: ['cognition.json'],
        memoryFiles: [],
        documentFiles: [],
        markdownFiles: [],
        assetFiles: [],
        assertionFiles: [],
        reactionFile: 'reaction.json',
        manifestationFile: 'manifestation.json',
        interactionFile: 'interactions.json',
      },
      world: {
        schemaVersion: 'worldpack-world/v1',
        title: '夏日漫游',
        description: '从阿布家到排练室，沿着海边的小路自由漫游。',
        timeMode: 'TURN_DRIVEN',
        roundQueueLimit: 16,
        coreProfiles: {
          rulebook: { rulebookId: 'builtin:speak-move', version: 2 },
          sceneDecision: { pluginId: 'builtin:scene-decision', version: '2.0.0' },
          agentContext: { pluginId: 'builtin:agent-context', version: '2.0.0' },
          presentation: { profileId: 'builtin:deterministic-presentation', version: '1.0.0' },
        },
        initialFacts: [],
      },
      characters: {
        schemaVersion: 'worldpack-characters/v3',
        characters: Object.entries(roster).map(([id, displayName]) => ({
          characterId: character(id),
          displayName,
          controllerClass: id === 'player' ? 'manual' : 'scripted',
          pronouns: id === 'player' ? '你' : displayName,
          initialLocationId: location(starts[id].place),
          portrayal: portrayals[id] ?? {
            summary: displayName + '在海边度过一个自由的午后。',
            speakingStyle: id === 'player' ? '由玩家决定。' : '沿用本人在学年日历中的说话方式。',
          },
        })),
      },
      locations: {
        schemaVersion: 'worldpack-locations/v1',
        locations: [
          ...Object.entries(locations).map(([id, name]) => ({ locationId: location(id), name })),
          ...Object.entries(points).map(([id, spot]) => ({
            locationId: landmark(id),
            name: places[spot.place] + ' · ' + spot.text,
          })),
        ],
      },
      entities: { schemaVersion: 'worldpack-entities/v2', entities: [] },
      scenes: { schemaVersion: 'worldpack-scenes/v2', scenes: [] },
      'player-slots': {
        schemaVersion: 'worldpack-player-slots/v1',
        playerSlots: [{ slotId: 'slot:visitor', characterId: character('player'), controlMode: 'manual' }],
      },
      presentation: { schemaVersion: 'worldpack-presentation/v1', locale: 'zh-CN', style: 'plain' },
      cognition: { schemaVersion: 'worldpack-cognition/v2', characters: [] },
      reaction: { schemaVersion: 'worldpack-reaction/v1', mode: 'disabled' },
      manifestation: { schemaVersion: 'worldpack-manifestation/v1', mode: 'enabled' },
      interactions: { schemaVersion: 'worldpack-interactions/v1', packages: [], definitions: [], relationBindings: [] },
    }
    for (const [name, data] of Object.entries(files))
      writeFileSync(join(source.path, name + '.json'), JSON.stringify(data))
    const compiler = new WorldPackCompilerV5()
    const pack = await compiler.compile(source.path)
    return compiler.adaptToWorldSpec(pack, { address, principalId: 'principal:player', sessionId: 'session:player' })
  } finally {
    source.remove()
  }
}

function status(owner, key, value) {
  return {
    eventType: 'status.updated',
    eventVersion: 1,
    data: {
      source: { kind: 'cycle', cycleId: owner },
      changes: [{ holderId: null, key, value }],
      reveals: [],
    },
  }
}
export function observation(owner, index, actor, audience, entry) {
  return actionObservations({
    roundId: owner,
    actionId: owner + ':' + index,
    actorId: character(actor),
    actionType: entry.to || entry.segments ? 'speak' : 'interact',
    status: 'accepted',
    audience: { fullContentCharacterIds: audience.map(character), occurrenceOnlyCharacterIds: [] },
    shared: entry.segments
      ? {
          speech: {
            characterId: character(actor),
            segments: entry.segments,
            scope: entry.scope,
            addresseeIds: entry.addresseeIds,
          },
          walkPlace: entry.place,
        }
      : { walk: entry },
    playerBindings: [],
  }).events
}

export class WalkWorld {
  static async open(spec, map = { sites, activities, spotAt, canLink: localVisit, describe }) {
    const world = new WalkWorld()
    world.map = map
    world.dir = mkdtempDisposableSync(join(tmpdir(), 'sola-walk-'))
    const path = join(world.dir.path, 'world.sqlite')
    try {
      world.app = new WorldApplication({
        worldPath: path,
        sessionPath: join(world.dir.path, 'session.sqlite'),
        memoryPath: join(world.dir.path, 'memory.sqlite'),
      })
      world.app.activate(spec)
      const scope = await world.app.createInstanceScope()
      world.engine = await world.app.createExecutionEngine({ scope, address })
      world.store = await world.app.withExecutionResources({ address, scope }, async r => r.store)
      world.leases = new WriterLeaseService(path)
      world.availability = new CharacterRuntimeAvailabilityService(path)
      world.abort = new AbortController()
      world.clock = createCausalLod({
        ...world.context,
        availability: world.availability,
        rulebooks: createCoreRulebookRegistry(),
        evaluateHabit,
        // Arrival is a sensor of this body. A plan alone must never move it.
        knownStatus: (_, id) =>
          world.arrival?.id === id ? [{ holderId: id, key: 'atPoint', value: world.arrival.point }] : [],
      })
      await world.clock.materializeAt(world.store.logicalTime(address))
      world.read()
      return world
    } catch (error) {
      await world.close()
      throw error
    }
  }
  get context() {
    return { store: this.store, leases: this.leases, address, signal: this.abort.signal }
  }
  async close() {
    this.abort?.abort()
    this.leases?.close()
    this.availability?.close()
    await this.app?.close()
    this.dir.remove()
  }
  read() {
    const events = this.store.readEventPrefix(address)
    this.facts = interactionFacts(events)
    this.lastVisit = new Map()
    this.routines = new Map()
    this.habitCount = 0
    this.board = { hand: '', note: '' }
    this.history = Object.fromEntries(Object.keys(names).map(id => [character(id), []]))
    for (const event of events) {
      if (event.eventType === 'status.updated') {
        for (const row of event.data.changes)
          if (row.holderId === null && Object.hasOwn(this.board, row.key)) this.board[row.key] = row.value
      } else if (event.eventType === 'observation.upsert') {
        const { observerId, content } = event.data.value
        if (content.speech?.segments) {
          const { characterId, segments, addresseeIds, scope } = content.speech
          this.history[observerId].push({
            actor: characterId.slice(10),
            to: addresseeIds[0]?.slice(10),
            text: segments.map(s => s.text).join(''),
            place: content.walkPlace,
            scope,
          })
        } else if (content.walk) {
          this.history[observerId].push(content.walk)
          if (content.walk.site) this.lastVisit.set(observerId, event.seq)
        }
      } else if (event.eventType === 'character.mind-policy') {
        const { op, actorId, habitId, actionTemplate, version, outcome } = event.data
        if (!habitId?.startsWith('after:')) continue
        if (!this.routines.has(actorId)) this.routines.set(actorId, new Map())
        const map = this.routines.get(actorId)
        if (op === 'upsert_habit') {
          const to = this.map.spotAt.get(actionTemplate.locationId)
          if (this.map.canLink(habitId.slice(6), to)) map.set(habitId, { habitId, to, version })
        } else if (op === 'retire_habit') map.delete(habitId)
        else if (op === 'habit_result' && outcome === 'completed') {
          // Project the committed receipt. No second action or duplicate observation is submitted.
          const site = map.get(habitId)?.to
          if (!site) continue
          this.habitCount++
          this.history[actorId].push({
            actor: actorId.slice('character:'.length),
            place: this.map.sites[site].place,
            site,
            source: 'habit',
            text: this.map.describe(site, this.board.note),
          })
        }
      }
    }
  }
  place(actor) {
    const point = this.facts.location(character(actor))
    return this.map.sites[this.map.spotAt.get(point)]?.place ?? point.slice('location:'.length)
  }
  memory(actor) {
    return this.history[character(actor)].slice(-16)
  }
  // Keep every receipt in history. Only the context sent to this actor folds
  // identical visits in an uninterrupted run, retaining their last occurrence.
  recall(actor) {
    const history = this.history[character(actor)]
    const recent = []
    const visits = new Map()
    for (let i = history.length - 1; i >= 0 && recent.length < 16; i--) {
      const row = history[i]
      if (row.source !== 'habit') {
        visits.clear()
        recent.push(row)
        continue
      }
      const last = visits.get(row.site)
      if (last?.text === row.text) {
        last.count++
      } else {
        const entry = { ...row, count: 1 }
        visits.set(row.site, entry)
        recent.push(entry)
      }
    }
    return recent.reverse()
  }
  // An adopted preference is backed by one of the actor's own completed, observable actions.
  // A refused or invalid proposal does not roll back the independent visit.
  async visit(actor, site, suggestion, repeat = false) {
    const { sites, activities, describe, canLink } = this.map
    if (!Object.hasOwn(sites, site) || this.place(actor) !== sites[site].place) throw Error('当前无法到达该交互点')
    const id = character(actor),
      point = landmark(site),
      place = sites[site].place
    await this.commit('visit', (snap, owner) => {
      const events = []
      if (this.facts.location(id) !== point) {
        const move = rules.resolve(snap.manifest, snap.events, id, {
          actionType: 'move',
          parameters: { locationId: point },
        })
        if (move.status !== 'accepted') return
        events.push(...move.events)
      }
      return [
        ...events,
        ...observation(owner, 0, actor, [actor], { actor, place, site, text: describe(site, this.board.note) }),
      ]
    })
    if (!canLink(site, suggestion)) return
    const triggerSeq = this.lastVisit.get(id)
    // A round trip is opt-in. Both directions refer to this actor's actual visit to
    // the starting point. Neither the proposal nor its approval counts as a trip.
    const legs = [[site, suggestion]]
    if (repeat === true) legs.push([suggestion, site])
    const habitProposals = []
    for (const [from, to] of legs) {
      const existing = this.usual(actor, from)
      if (existing?.to === to) continue
      habitProposals.push({
        habitId: 'after:' + from,
        version: (existing?.version ?? 0) + 1,
        evidenceSeq: triggerSeq,
        summary: activities[from] + '后，没被打扰时会' + activities[to],
        trigger: {
          period: 1,
          from: 0,
          until: 1,
          ...this.arrivalCondition(from, to),
        },
        actionTemplate: { kind: 'move', locationId: landmark(to) },
      })
    }
    if (!habitProposals.length) return
    const request = this.engine.beginRequest()
    try {
      await request.runCycle(control =>
        this.app.settleReflections({
          address,
          control,
          afterSeq: triggerSeq - 1,
          remainingActivations: 1,
          automaticHabits: true,
          policy: reflectionPolicy({ triggers: [], maxCallsPerCycle: 1 }),
          pending: new Map([[id, { triggerSeq, afterSeq: triggerSeq - 1, anchors: [triggerSeq] }]]),
          lastAttempted: new Map(),
          // The character already offered the routine with its normal decision. Reflection reuses it locally.
          send: async (who, _call, _signal, check) => {
            check()
            if (who !== id) throw Error('不属于该角色的习惯')
            return { updates: [], habitProposals }
          },
        }),
      )
    } finally {
      request.close()
      await this.app.yieldWriter(address)
    }
    this.read()
  }
  usual(actor, site) {
    const id = character(actor)
    const entry = this.routines.get(id)?.get('after:' + site)
    if (!entry) return
    return this.active(actor).some(h => h.habitId === entry.habitId && h.version === entry.version) ? entry : undefined
  }
  active(actor) {
    return inspectMind(this.context, this.store.readEventPrefix(address), character(actor)).activeHabits
  }
  // A walk across town has already committed the exit and the next entrance.
  // Bind the final step to both endpoints so two trips ending at the same
  // chair cannot satisfy one another's arrival sensor.
  arrivalCondition(from, to) {
    const { sites } = this.map
    const travel = sites[from].place !== sites[to].place
    return {
      locationId: travel ? location(sites[to].place) : landmark(from),
      knownStatus: { key: 'atPoint', value: travel ? from + '>' + to : landmark(to) },
    }
  }
  async arrive(actor, from, to, version) {
    const id = character(actor)
    if (!this.map.canLink(from, to)) return false
    const condition = this.arrivalCondition(from, to)
    const entry = this.usual(actor, from)
    if (
      this.facts.location(id) !== condition.locationId ||
      this.history[id].findLast(row => row.site)?.site !== from ||
      entry?.to !== to ||
      (version !== undefined && version !== entry.version)
    )
      return false
    this.arrival = { id, point: condition.knownStatus.value }
    try {
      await this.clock.materializeAt(this.store.logicalTime(address) + 1)
    } finally {
      this.arrival = null
    }
    this.read()
    return this.facts.location(id) === landmark(to)
  }
  async commit(operation, decide) {
    const owner = 'walk:' + operation + ':' + (this.store.head(address).headSeq + 1)
    const result = await executeWorldRound({ ...this.context, owner }, snap => {
      const events = decide(snap, owner)
      if (!events?.length) return
      return { events, authority: { source: 'sola-walk', operation } }
    })
    if (!result) throw Error('行动没有通过裁定')
    this.read()
  }
  async move(actor, place) {
    if (this.place(actor) === place) return
    await this.commit('move', snap => {
      const result = rules.resolve(snap.manifest, snap.events, character(actor), {
        actionType: 'move',
        parameters: { locationId: location(place) },
      })
      if (result.status === 'accepted') return [...result.events]
    })
  }
  async activity(actor, text, change) {
    const place = this.place(actor)
    await this.commit('activity', (_, owner) => [
      ...(change ? [status(owner, change.key, change.value)] : []),
      ...observation(owner, 0, actor, [actor], { actor, place, text }),
    ])
  }
  // Both sides of a face-to-face exchange (including a gift) succeed or fail together.
  async converse(actor, to, lines, gift) {
    const place = this.place(actor)
    if (actor === to || (to !== undefined && this.place(to) !== place)) throw Error('不在一起')
    return this.commit('speak', (snap, owner) => {
      const sceneId = 'scene:meeting-' + (snap.head.headSeq + 1)
      const pair = to === undefined ? [actor] : [actor, to]
      const events = [
        // The pair can stand at different landmarks in the same room. Life has checked hearing distance.
        { eventType: 'scene.created', eventVersion: 1, data: { sceneId, locationId: null } },
        ...pair.map(id => ({
          eventType: 'scene.member_joined',
          eventVersion: 1,
          data: { sceneId, characterId: character(id) },
        })),
        { eventType: 'scene.activated', eventVersion: 1, data: { sceneId } },
      ]
      for (const [i, line] of lines.entries()) {
        const from = line.actor
        if (!pair.includes(from) || !line.text.trim()) return
        const target = from === actor ? to : actor
        const scope = line.scope ?? 'direct'
        const addressed = scope === 'direct' || scope === 'private'
        if (addressed && !target) return
        const addresseeIds = addressed ? [character(target)] : []
        const result = rules.resolve(snap.manifest, [...snap.events, ...events], character(from), {
          actionType: 'speak',
          parameters: { ...(line.segments ? { segments: line.segments } : { text: line.text }), scope, addresseeIds },
        })
        if (result.status !== 'accepted') return
        events.push(
          ...result.events,
          ...observation(
            owner,
            i,
            from,
            scope === 'self' ? [from] : pair,
            line.segments
              ? { actor: from, place, segments: line.segments, scope, addresseeIds }
              : { actor: from, to: target, place, text: line.text },
          ),
        )
      }
      if (gift) {
        if (this.board.hand !== '香柠苏打' || actor !== 'summer' || to !== 'player' || place !== 'hall') return
        events.push(
          status(owner, 'hand', gift.hand),
          ...observation(owner, lines.length, actor, pair, { actor, place, text: gift.note }),
        )
      }
      events.push({ eventType: 'scene.closed', eventVersion: 1, data: { sceneId } })
      return events
    })
  }
}
