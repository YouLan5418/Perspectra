import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  WorldApplication,
  createCausalLod,
  executeWorldRound,
  inspectMind,
  actionObservations,
  adjudicateItemChanges,
  ruledItemChanges,
  type WorldRoundSnapshot,
} from '@perspectra/core'
import {
  createCoreRulebookRegistry,
  interactionFacts,
  SpeakMoveRulebook,
  type CompiledWorldSpec,
  type RulebookEvent,
} from '@perspectra/core/kernel'
import {
  CharacterRuntimeAvailabilityService,
  CharacterViewBuilder,
  CognitionProjectionRebuilder,
  WorldStore,
  WriterLeaseService,
} from '@perspectra/core/store'
import { createAttention } from '@perspectra/providers/attention'
import { evaluateHabit, reflectionPolicy } from '@perspectra/providers/mind'
import { WorldPackCompilerV5 } from '@perspectra/world-pack'
import {
  brandId,
  isJsonObject,
  type CharacterId,
  type StatusEventData,
  type WorldEventDraft,
} from '@perspectra/sdk/contracts'
import {
  character,
  entity,
  location,
  items,
  npcs,
  people,
  places,
  dayLength,
  sailing,
  dusk,
  type Place,
  type Person,
  type Npc,
  type Item,
} from './island.ts'

const address = {
  tenantId: brandId('tenant:local', 'TenantId'),
  worldId: brandId('world:tidewatch', 'WorldId'),
  branchId: brandId('branch:harbor', 'BranchId'),
}
const rules = new SpeakMoveRulebook()
const attention = createAttention({})
const routines: Record<Npc, Place[]> = {
  lin: ['tower', 'works', 'tea'],
  mai: ['garden', 'pier', 'tea', 'square'],
  zhou: ['pier', 'square', 'tea'],
}

export async function compileIsland() {
  const compiler = new WorldPackCompilerV5()
  const pack = await compiler.compile(fileURLToPath(new URL('./pack/', import.meta.url)))
  return compiler.adaptToWorldSpec(pack, {
    address,
    principalId: 'principal:player',
    sessionId: brandId('session:player', 'SessionId'),
  })
}

type Board = {
  lit: boolean
  docked: boolean
  ships: number
  shipped: number
  missed: number
  result: string
  bell: number
}
const initial: Board = { lit: false, docked: false, ships: 0, shipped: 0, missed: 0, result: '', bell: -60 }
function status(source: StatusEventData['source'], changes: Partial<Board>): WorldEventDraft {
  return {
    eventType: 'status.updated',
    eventVersion: 1,
    data: {
      source,
      changes: Object.entries(changes).map(([key, value]) => ({ holderId: null, key, value })),
      reveals: [],
    },
  }
}

export function facts(events: readonly RulebookEvent[]) {
  const board = { ...initial }
  for (const event of events)
    if (event.eventType === 'status.updated') {
      for (const row of (event.data as unknown as StatusEventData).changes) {
        if (row.holderId === null && Object.hasOwn(board, row.key)) Object.assign(board, { [row.key]: row.value })
      }
    }
  const state = interactionFacts(events)
  const held = (person: Person) => items.find(i => state.entity(entity(i))?.holderId === character(person))
  const at = (place: Place) => items.filter(i => state.entity(entity(i))?.locationId === location(place))
  const cargo = at('pier').filter(i => i !== 'wick').length
  return {
    board,
    held,
    at,
    cargo,
    place: (person: Person) => places.find(l => location(l) === state.location(character(person)))!,
  }
}
export type Facts = ReturnType<typeof facts>
export type Action = 'take' | 'light' | 'unload' | 'remove' | 'tea' | 'bell' | 'return'
export function actionFor(f: Facts, who: Person, where: Place, now: number): Action | undefined {
  const hand = f.held(who)
  if (where === 'tea') return 'tea'
  if (where === 'square') return now - f.board.bell >= 12 ? 'bell' : undefined
  if (where === 'tower') {
    if (f.board.lit && !hand && now % dayLength < sailing) return 'remove'
    if (!f.board.lit && (hand === 'wick' || f.at(where).includes('wick'))) return 'light'
  }
  if (where === 'pier' && hand && hand !== 'wick' && now % dayLength < sailing) return 'unload'
  if (where === 'garden' || where === 'works') {
    if (!hand && f.at(where).length) return 'take'
    if (hand && (hand === 'wick') === (where === 'works')) return 'return'
  }
  return undefined
}

export type Notice = {
  actor: Person
  audience: Person[]
  kind: 'say' | 'work' | 'signal' | 'meet' | 'ship'
  text: string
}
type Change = { events: WorldEventDraft[]; notes?: Notice[] }
const all = [...people]

// This demo is a small Core host. Only committed events are used to reconstruct
// ownership, completed visits, the lighthouse and the ferry's ledger.
export class HarborWorld {
  readonly leases: WriterLeaseService
  readonly availability: CharacterRuntimeAvailabilityService
  readonly views: CharacterViewBuilder
  readonly arrivals = new Map<CharacterId, Place>()
  readonly clock
  readonly names: Record<Person, string>
  readonly labels: Record<Place, string>
  readonly #abort = new AbortController()
  #facts: Facts
  #head = 0
  #attentionPending = false
  onNote: (note: Notice) => void = () => {}
  withinReach: (a: Person, b: Person) => boolean = () => false
  private constructor(
    readonly app: WorldApplication,
    readonly store: WorldStore,
    readonly spec: CompiledWorldSpec,
    path: string,
  ) {
    this.leases = new WriterLeaseService(path)
    this.availability = new CharacterRuntimeAvailabilityService(path)
    this.views = new CharacterViewBuilder(store)
    this.names = Object.fromEntries(
      people.map(id => [id, spec.manifest.characters.find(row => row.characterId === character(id))!.name]),
    ) as Record<Person, string>
    this.labels = Object.fromEntries(
      places.map(id => [id, spec.manifest.locations.find(row => row.locationId === location(id))!.name]),
    ) as Record<Place, string>
    this.#facts = facts(this.events)
    this.clock = createCausalLod({
      ...this.context,
      availability: this.availability,
      rulebooks: createCoreRulebookRegistry(),
      evaluateHabit,
      // Arrival is a current sensor reading of this body, never a global position lookup.
      knownStatus: (_events, id) => {
        const place = this.arrivals.get(id)
        return place ? [{ holderId: id, key: 'waypoint', value: location(place) }] : []
      },
    })
  }
  static async open(root: string) {
    const worldPath = join(root, 'world.sqlite')
    const spec = await compileIsland()
    const app = new WorldApplication({
      worldPath,
      sessionPath: join(root, 'session.sqlite'),
      memoryPath: join(root, 'memory.sqlite'),
    })
    let world: HarborWorld | undefined
    try {
      app.activate(spec)
      const scope = await app.createInstanceScope()
      const engine = await app.createExecutionEngine({ scope, address })
      const store = await app.withExecutionResources({ address, scope }, async r => r.store)
      world = new HarborWorld(app, store, spec, worldPath)
      const harbor = world
      await harbor.clock.materializeAt(harbor.time)
      if (!world.events.some(e => e.eventType === 'status.updated')) {
        await world.commit('start', () => ({ events: [status({ kind: 'initial' }, initial)] }))
      }
      // The local character controller proposes familiar walks from the NPC's own
      // first-hand evidence. No clock script can install policies or grant item access.
      const request = engine.beginRequest()
      try {
        await request.runCycle(async control => {
          for (const who of npcs) {
            const id = character(who)
            const view = harbor.view(who)
            const source = view.observations[0]?.sourceSeq
            if (!source || harbor.mind(who).activeHabits.length || harbor.mind(who).retiredHabits.length) continue
            await app.settleReflections({
              address,
              control,
              afterSeq: 0,
              remainingActivations: 1,
              automaticHabits: true,
              policy: reflectionPolicy({ triggers: [], maxCallsPerCycle: 1 }),
              pending: new Map([[id, { triggerSeq: source, afterSeq: 0, anchors: [source] }]]),
              lastAttempted: new Map(),
              send: async (_actor, _call, _signal, check) => {
                check()
                return {
                  updates: [],
                  habitProposals: routines[who].map(place => ({
                    habitId: 'walk:' + place,
                    version: 1,
                    summary: '沿熟悉的小路去' + harbor.labels[place],
                    evidenceSeq: source,
                    trigger: { period: 1, from: 0, until: 1, knownStatus: { key: 'waypoint', value: location(place) } },
                    actionTemplate: { kind: 'move', locationId: location(place) },
                  })),
                }
              },
            })
            if (harbor.mind(who).activeHabits.length !== routines[who].length)
              throw new Error('日常习惯未通过角色证据校验')
          }
        })
      } finally {
        request.close()
      }
      await app.yieldWriter(address)
      return world
    } catch (error) {
      if (world) await world.close()
      else await app.close()
      throw error
    }
  }
  get context() {
    return { store: this.store, leases: this.leases, address, signal: this.#abort.signal }
  }
  get events() {
    return this.store.readEventPrefix(address)
  }
  get time() {
    return this.store.logicalTime(address)
  }
  get current() {
    const head = this.store.head(address).headSeq
    if (head !== this.#head) {
      this.#head = head
      this.#facts = facts(this.events)
    }
    return this.#facts
  }
  view(id: Person) {
    const events = this.events
    return this.views.readFieldsFromEvents(address, character(id), events.length, events)
  }
  mind(id: Npc) {
    return inspectMind(this.context, this.events, character(id))
  }
  goals(id: Npc) {
    const goals = new CognitionProjectionRebuilder(this.store).characterFields(
      address,
      character(id),
      this.events.length,
    ).goals
    return goals.flatMap(row => {
      const objective = isJsonObject(row.value) ? row.value.objective : undefined
      return isJsonObject(objective) && typeof objective.value === 'string' ? [objective.value] : []
    })
  }
  revoked(seqs: number[]) {
    const revoked = this.store.revokedSources(address)
    return seqs.some(seq => revoked.has(seq))
  }
  async close() {
    this.#abort.abort()
    this.leases.close()
    this.availability.close()
    await this.app.close()
  }
  async wakeups() {
    if (!this.#attentionPending) return []
    const wake = await this.app.settleAttention({
      address,
      characterIds: npcs.map(character),
      signal: this.#abort.signal,
      evaluate: attention,
    })
    await this.app.yieldWriter(address)
    this.#attentionPending = false
    return npcs.filter(id => wake?.read(character(id)).length)
  }
  // Short, synchronous adjudication. Network and navigation run outside the lease.
  private async commit(
    operation: string,
    decide: (snap: WorldRoundSnapshot, id: string) => Change | undefined,
    actor?: Person,
  ) {
    const owner = 'harbor:' + operation + ':' + (this.store.head(address).headSeq + 1)
    let published: Notice[] = []
    const result = await executeWorldRound(
      { ...this.context, owner, ...(actor === 'player' ? { actorId: character(actor) } : {}) },
      snap => {
        const change = decide(snap, owner)
        if (!change) return
        const { events, notes = [] } = change
        published = notes
        for (const [index, note] of notes.entries()) {
          const { kind, text, audience } = note
          const recipient = kind === 'say' ? audience.find(id => id !== note.actor) : undefined
          const observations = actionObservations({
            roundId: brandId(owner, 'InteractionRoundId'),
            actionId: owner + ':' + index,
            actorId: character(note.actor),
            actionType: kind === 'say' ? 'speak' : 'interact',
            status: 'accepted',
            audience: { fullContentCharacterIds: audience.map(character), occurrenceOnlyCharacterIds: [] },
            shared: { harbor: kind, text, at: this.time, ...(recipient ? { to: this.names[recipient] } : {}) },
            playerBindings: [],
          })
          events.push(...observations.events)
        }
        return {
          events,
          authority: { source: 'tidewatch', operation, ...(actor ? { actorId: character(actor) } : {}) },
        }
      },
    )
    if (result && published.length) {
      this.#attentionPending = true
      for (const note of published) this.onNote(note)
    }
    return !!result
  }
  async tick(now: number, arrived: Partial<Record<Npc, Place>>) {
    if (now !== this.time + 1) throw new RangeError('港口逐秒结算，不能跳过船期')
    this.arrivals.clear()
    for (const who of npcs) {
      const dest = arrived[who]
      if (dest && this.current.place(who) !== dest && routines[who].includes(dest))
        this.arrivals.set(character(who), dest)
    }
    try {
      await this.clock.materializeAt(now)
    } finally {
      this.arrivals.clear()
    }
    for (const who of npcs) {
      const dest = arrived[who]
      if (dest && !routines[who].includes(dest)) await this.move(who, dest)
    }
    const t = now % dayLength,
      day = Math.floor(now / dayLength) + 1
    if (t === sailing || t === 0 || (day % 2 === 0 && t === dusk)) {
      await this.commit('tide', (snap, id) => {
        const f = facts(snap.events)
        const { board } = f
        const changes: Partial<Board> = {}
        const events: WorldEventDraft[] = []
        let text: string
        if (t === sailing) {
          changes.docked = board.lit
          changes.result = board.lit ? '晚船靠岸，装走了 ' + f.cargo + ' 筐香橘' : '航灯未亮，晚船绕过了海岬'
          changes.ships = board.ships + Number(board.lit)
          changes.missed = board.missed + Number(!board.lit)
          changes.shipped = board.shipped + (board.lit ? f.cargo : 0)
          text = changes.result
        } else if (t === dusk) {
          if (!board.lit) return
          changes.lit = false
          text = '一阵海风吹过，灯塔熄灭，灯芯还在塔上'
        } else {
          changes.lit = false
          changes.docked = false
          changes.result = ''
          const value = [
            ...f.at('tower').map(item => ({ entityId: entity(item), to: { locationId: location('works') } })),
            ...(board.docked
              ? f.at('pier').map(item => ({ entityId: entity(item), to: { locationId: location('garden') } }))
              : []),
          ]
          events.push(
            ...ruledItemChanges({
              events: snap.events,
              manifest: snap.manifest,
              actorId: character('zhou'),
              interactionId: id,
              value,
            }),
          )
          text = '第 ' + day + ' 天，' + (day % 2 === 0 ? '傍晚有强风，留意灯塔' : '海面平静，晚船照常来港')
        }
        events.push(status({ kind: 'cycle', cycleId: id }, changes))
        return { events, notes: [{ actor: 'zhou', kind: 'ship', text, audience: all }] }
      })
    }
  }
  async move(who: Person, where: Place) {
    if (this.current.place(who) === where) return true
    return this.commit(
      'move',
      snap => {
        const result = rules.resolve(snap.manifest, snap.events, character(who), {
          actionType: 'move',
          parameters: { locationId: location(where) },
        })
        if (result.status === 'accepted') return { events: [...result.events] }
        return undefined
      },
      who,
    )
  }
  async notice(note: Notice) {
    return this.commit('notice', () => ({ events: [], notes: [note] }))
  }
  async speak(who: Person, to: Person, text: string) {
    if (!text.trim()) return false
    return this.contact(who, to, text)
  }
  async give(who: Person, to: Person, expected: Item, speech = '') {
    return this.contact(who, to, speech, expected)
  }
  private async contact(who: Person, to: Person, text: string, item?: Item) {
    return this.commit(
      item ? 'give' : 'speak',
      (snap, id) => {
        if (who === to || !this.withinReach(who, to)) return
        const audience = [who, to]
        const notes: Notice[] = []
        // Their last landmarks may differ. Only the two bodies in earshot
        // enter this scene. Speech and any handover share a single commit.
        const sceneId = 'scene:encounter-' + (snap.head.headSeq + 1)
        const events: WorldEventDraft[] = [
          { eventType: 'scene.created', eventVersion: 1, data: { sceneId, locationId: null } },
          ...audience.map(person => ({
            eventType: 'scene.member_joined',
            eventVersion: 1,
            data: { sceneId, characterId: character(person) },
          })),
          { eventType: 'scene.activated', eventVersion: 1, data: { sceneId } },
        ]
        if (text) {
          const result = rules.resolve(snap.manifest, [...snap.events, ...events], character(who), {
            actionType: 'speak',
            parameters: { text, scope: 'direct', addresseeIds: [character(to)] },
          })
          if (result.status !== 'accepted') return
          events.push(...result.events)
          notes.push({ actor: who, kind: 'say', text, audience })
        }
        if (item) {
          const f = facts(snap.events)
          if (f.held(who) !== item || f.held(to)) return
          events.push(
            ...adjudicateItemChanges({
              events: snap.events,
              actorId: character(who),
              interactionId: id,
              sceneIds: audience.map(character),
              entityIds: [entity(item)],
              value: [{ entityId: entity(item), to: { holderId: character(to) } }],
            }),
          )
          notes.push({
            actor: who,
            audience,
            kind: 'work',
            text: this.names[who] + '把' + itemName(item) + '交给了' + this.names[to],
          })
        }
        events.push({ eventType: 'scene.closed', eventVersion: 1, data: { sceneId } })
        return { events, notes }
      },
      who,
    )
  }
  async act(who: Person, where: Place, action: Action, audience: Person[]) {
    return this.commit(
      action,
      (snap, id) => {
        const f = facts(snap.events)
        if (f.place(who) !== where || actionFor(f, who, where, this.time) !== action) return
        const changes: Partial<Board> = {}
        const events: WorldEventDraft[] = []
        const hand = f.held(who)
        const item = action === 'take' || action === 'remove' ? f.at(where)[0] : hand
        let description: string
        if (action === 'bell') {
          changes.bell = this.time
          description = '敲响了广场的集合钟'
        } else if (action === 'tea') {
          description = '在松叶茶铺歇脚喝茶'
        } else {
          const pickup = action === 'take' || action === 'remove'
          if (action === 'light' || action === 'remove') changes.lit = action === 'light'
          if (!(action === 'light' && f.at(where).includes('wick'))) {
            if (!item) return
            events.push(
              ...adjudicateItemChanges({
                events: snap.events,
                actorId: character(who),
                interactionId: id,
                sceneIds: [character(who)],
                entityIds: items.map(entity),
                value: [
                  {
                    entityId: entity(item),
                    to: pickup ? { holderId: character(who) } : { locationId: location(where) },
                  },
                ],
              }),
            )
          }
          description =
            action === 'light'
              ? '点亮了海岬灯塔'
              : action === 'remove'
                ? '取下灯芯匣，灯塔熄灭'
                : action === 'unload'
                  ? '送来一筐香橘，等待装船'
                  : (pickup ? '拿起了' : '放回了') + itemName(item!)
        }
        events.push(status({ kind: 'operation', actorId: character(who), operation: action }, changes))
        const publicSignal = ['bell', 'light', 'remove', 'unload'].includes(action)
        return {
          events,
          notes: [
            {
              actor: who,
              kind: action === 'bell' ? 'signal' : 'work',
              text: this.names[who] + description,
              audience: publicSignal ? all : audience,
            },
          ],
        }
      },
      who,
    )
  }
}

export function itemName(item: Item) {
  return item === 'wick' ? '灯芯匣' : '香橘筐'
}
