import { freshLife } from './activities.js'
import { freeEvening, eveningCondition, activityMenu, doActivity } from './social.js'
import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { WorldApplication, actionObservations } from '@perspectra/core'
import { createWorldReader } from '../../apps/host/src/runtime/world-reader.ts'
import { SpeakMoveRulebook, interactionFacts } from '@perspectra/core/kernel'
import { knownStatusView } from '@perspectra/sdk/contracts'
import { StatusState } from '../../apps/host/src/gameplay/status-state.ts'
import { compileWalk } from '../sola-three-walk/world.mjs'
import { begin, step, visible, finishAfternoon } from './week.js'
import { rememberArrival, readOpeningSlip } from './arrival.js'
import { names, places, spawns } from '../sola-three-walk/encounters.js'
import { friends, stamp } from './coast.js'
import { payWeek, afternoon, condition } from './people.js'
import { learnRoutes, settleRoutes } from './habits.mjs'
import { recent, openMemory, project, memoryActors, utilityCounts } from './minds.mjs'

const rule = new SpeakMoveRulebook()
let compiled
const character = who => 'character:' + who
function observation(owner, index, who, audience, { text, to, ...details }) {
  const actorId = character(who)
  return actionObservations({
    roundId: owner,
    actionId: owner + ':' + index,
    actorId,
    actionType: to ? 'speak' : 'interact',
    status: 'accepted',
    audience: { fullContentCharacterIds: audience.map(character), occurrenceOnlyCharacterIds: [] },
    shared: to
      ? { speech: { characterId: actorId, text, addresseeIds: [character(to)] } }
      : {
          resultDescription: text,
          walk: details,
          ...(details.opening ? { interaction: { characterId: character('player') } } : {}),
        },
    playerBindings: [],
  }).events
}
const actors = ['player', ...friends].map(character)
const owner = { owner: 'character', alwaysKnown: false, playerTruth: false, bar: false }
const status = new StatusState(
  {
    statuses: [
      { ...owner, key: 'life', label: '个人生活', type: 'string', schema: { type: 'string' } },
      { ...owner, key: 'evening', label: '晚间安排', type: 'string', schema: { type: 'string' } },
      { ...owner, key: 'afternoon', label: '下午空档', type: 'string', schema: { type: 'string' } },
      { ...owner, key: 'tokens', label: '学院徽记零花钱', type: 'number', schema: { type: 'number', minimum: 0 } },
      {
        ...owner,
        key: 'allowance-week',
        label: '生活费发放周',
        type: 'number',
        schema: { type: 'number', minimum: 0 },
      },
    ],
    operations: [],
  },
  actors,
  [],
)

function replay(events) {
  const s = begin()
  const truth = status.truth(events)
  for (const [key, value] of Object.entries(truth.public)) {
    if (!key.startsWith('spring.')) continue
    const name = key.slice(7)
    s[name] = name === 'pos' || name === 'people' ? JSON.parse(value) : value
  }
  // Older books counted local defaults. Count only confirmed engine actions.
  s.stats = {
    ...s.stats,
    habits: events.filter(
      e => e.eventType === 'character.mind-policy' && e.data.op === 'habit_result' && e.data.outcome === 'completed',
    ).length,
  }
  // The original walk stored only scene changes and nested wallets. Recover only
  // choices evidenced by those commits. No dialogue inference or blanket notes.
  if (!truth.characters[character('abu')] && s.scene !== 'train') {
    const history = begin()
    for (const e of events)
      if (e.eventType === 'status.updated') {
        const prior = history.scene
        for (const row of e.data.changes) {
          if (['spring.scene', 'spring.met', 'spring.display', 'spring.bag'].includes(row.key))
            history[row.key.slice(7)] = row.value
        }
        if (prior !== history.scene) rememberArrival(history, prior)
      }
    s.opening = history.opening
  }
  for (const who of friends) {
    const id = character(who)
    const self = knownStatusView(status.known(events, id), id).self
    const p = s.people[who]
    if (self.tokens !== undefined) {
      p.money = self.tokens
      p.paidThrough = self['allowance-week']
    }
    // Only unsaved observations from the current action are staged here.
    p.life = self.life ? JSON.parse(self.life) : freshLife()
    p.memory ??= []
  }
  return s
}

function personalStatus(snapshot, s, source, existing) {
  const changes = []
  for (const who of friends) {
    const p = s.people[who],
      holderId = character(who)
    const values = {
      life: JSON.stringify(p.life),
      evening: eveningCondition(s, p),
      afternoon: condition(s, p),
      tokens: p.money,
      'allowance-week': p.paidThrough ?? 0,
    }
    for (const [key, value] of Object.entries(values)) {
      if (existing[holderId]?.[key] !== value) changes.push({ holderId, key, value })
    }
  }
  if (!changes.length) return []
  const recipients = changes.map(({ holderId, key }) => ({ observerId: holderId, holderId, key }))
  const reveals = status.reveals(snapshot.events, changes, recipients, character('player'))
  const data = { source, changes, reveals }
  status.validate(snapshot.events, data, [...new Set(changes.map(r => r.holderId))])
  return [{ eventType: 'status.updated', eventVersion: 1, data }]
}

function changes(snapshot, s, prior, owner, cmd, notice, location) {
  const truth = status.truth(snapshot.events)
  const rows = []
  for (const key of Object.keys(s)) {
    if (key === 'opening' || key === 'people') continue
    if (prior.scene === 'train' || JSON.stringify(s[key]) !== JSON.stringify(prior[key]))
      rows.push({ holderId: null, key: 'spring.' + key, value: key === 'pos' ? JSON.stringify(s[key]) : s[key] })
  }
  // Floating point locations need a lossless string. Private economic status
  // and observations are owned by the engine, not duplicated in this snapshot.
  const bodies = JSON.stringify(s.people, (k, v) =>
    ['money', 'paidThrough', 'memory', 'life'].includes(k) ? undefined : v,
  )
  if (truth.public['spring.people'] !== bodies) rows.push({ holderId: null, key: 'spring.people', value: bodies })
  const source = { kind: 'cycle', cycleId: owner }
  const events = personalStatus(snapshot, s, source, truth.characters)
  if (rows.length)
    events.push({ eventType: 'status.updated', eventVersion: 1, data: { source, changes: rows, reveals: [] } })
  const facts = interactionFacts(snapshot.events)
  for (const [who, { place, site }] of Object.entries({ ...s.people, player: s })) {
    const id = character(who)
    const locationId = site ? 'location:spot-' + site : location(place)
    if (facts.location(id) === locationId) continue
    const result = rule.resolve(snapshot.manifest, [...snapshot.events, ...events], id, {
      actionType: 'move',
      parameters: { locationId },
    })
    if (result.status !== 'accepted') throw Error('换场未能提交')
    events.push(...result.events)
  }
  const conversation = cmd.id === 'say' && !s.warning
  if (conversation) {
    const who = cmd.point
    for (const [i, m] of s.messages[who].slice(-2).entries()) {
      const actor = i ? who : 'player',
        to = i ? 'player' : who
      events.push(...observation(owner, i, actor, [actor, to], { actor, to, place: s.place, text: m.text }))
    }
  } else if (notice) {
    events.push(...observation(owner, 0, 'player', ['player'], { actor: 'player', place: s.place, text: notice }))
  }
  let index = 2
  for (const who of friends) {
    const notes = s.people[who].memory
    for (const text of conversation && cmd.point === who ? notes.slice(0, -2) : notes) {
      events.push(...observation(owner, index++, who, [who], { actor: who, text }))
    }
  }
  for (const [who, entries] of Object.entries(s.opening)) {
    // Earlier four-person notebooks have no character slot for the two guests.
    if (!snapshot.manifest.characters.some(c => c.characterId === character(who))) continue
    for (const text of entries) {
      events.push(...observation(owner, index++, who, [who], { actor: who, opening: true, text }))
    }
  }
  if (!events.length) throw Error('操作已经完成')
  return events
}

export async function notebook(dir, ask, options = {}) {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'world.sqlite'),
    memoryPath = join(dir, 'memory.sqlite')
  const spec = await (compiled ??= compileWalk({
    roster: { ...names, roccia: '洛可可', changli: '长离' },
    locations: { ...places, store: '学院商店', classroom: '教学楼', plaza: '中央广场' },
    starts: { ...spawns, roccia: { place: 'store' }, changli: { place: 'classroom' } },
  }))
  const address = spec.manifest.address
  let memory
  const app = new WorldApplication({ worldPath: path, sessionPath: join(dir, 'session.sqlite'), memoryPath })
  try {
    if (!existsSync(path)) app.activate(spec)
    const scope = await app.createInstanceScope()
    const engine = await app.createExecutionEngine({ scope, address })
    const { store } = await app.withExecutionResources({ scope, address }, async resources => resources)
    // Pre-campus books have only a coarse outdoor location. Keep their exact
    // subscene and coordinates in the spring status without changing the manifest.
    const locations = new Set(store.readManifest(address).manifest.locations.map(l => l.locationId))
    const location = place => (locations.has('location:' + place) ? 'location:' + place : 'location:lane')
    const env = { app, address, store, engine, path, location, life: !!options.life }
    const reader = createWorldReader(path, address)
    const head = () => store.head(address).headSeq
    const observe = options.observe ?? (() => {})
    const useHabits = options.habits !== false
    let seq, state
    function load() {
      seq = head()
      state = replay(store.readEventPrefix(address))
    }
    load()
    function view() {
      const result = visible(state)
      if (options.memory) {
        const { attempts, failures } = utilityCounts(dir)
        result.stats = { ...state.stats, archiveCalls: attempts, archiveMisses: failures }
      }
      return { seq, state: result }
    }
    async function ensureMemory() {
      if (options.memory && !memory) {
        memory = await openMemory(dir, reader, address)
        scope.own('spring:memory', memory, () => memory.close())
      }
    }
    const send =
      ask &&
      Object.assign((who, input) => ask(who, input), {
        ...(options.life ? { life: true, activityMenu, doActivity } : {}),
        prepare: async (who, input) => {
          await ensureMemory()
          return project(memory, reader, who, seq, input, observe)
        },
      })
    async function commit(revision, s, cmd, notice) {
      const unregister = engine.registerCoreCycleEndHook({
        pluginId: 'sola-spring',
        hookId: 'school-calendar',
        resolve(snapshot, cycleId) {
          if (snapshot.head.headSeq !== revision) throw Error('进度已经改变，请刷新')
          payWeek(s)
          if (s.scene === 'play' && (state.scene !== 'play' || cmd === null)) readOpeningSlip(s)
          const action = cmd ?? { id: 'resume' }
          return {
            events: changes(snapshot, s, state, cycleId, action, notice, location),
            authority: { source: 'sola-spring', operation: String(action.id) },
          }
        },
      })
      const request = engine.beginRequest()
      try {
        const result = await request.openCycle().complete()
        if (result.status !== 'completed' || head() === revision) throw Error('本次行动没有提交，请刷新手账。')
      } finally {
        request.close()
        unregister()
        await app.yieldWriter(address)
      }
      load()
    }
    async function resume() {
      while (state.afternoon) {
        const routes = await settleRoutes(env, status, useHabits, state)
        load()
        const s = structuredClone(state)
        const after = seq
        const choices = s.afternoon.evening ? await freeEvening(s, send, routes) : await afternoon(s, send, routes)
        await finishAfternoon(s, send)
        await commit(after, s, { id: state.afternoon.evening ? 'evening' : 'afternoon' }, '')
        if (useHabits && choices.length) {
          await learnRoutes(env, choices, after)
          load()
        }
      }
    }
    async function maintainMemory(night) {
      if (!options.memory || !state.ai) return
      if (night) await ensureMemory()
      if (!memory) return
      memory.startPending()
      if (!night) return
      // First AI night for each actor, including a late start or interrupted build.
      const missing = memoryActors.filter(id => {
        const info = memory.inspect(id, 0, 0)
        return info.archivePrefix === null && !info.maintenance.jobs.length
      })
      if (missing.length) memory.startRefresh(missing)
    }
    async function run(revision, cmd) {
      if (revision !== seq) throw Error('另一页已更新进度，请刷新再试')
      if (state.afternoon) {
        await resume()
        return view()
      }
      const day = state.day
      const { s, notice } = cmd === null ? { s: structuredClone(state), notice: '' } : await step(state, cmd, send)
      await commit(revision, s, cmd, s.afternoon?.night ? '' : notice)
      await resume()
      await maintainMemory(state.day > day)
      return {
        ...view(),
        notice: cmd?.id === 'sleep' ? (state.end ? '周日夜 · 已保存' : stamp(state.day) + ' 早安') : notice,
      }
    }
    if (!state.end && state.people.abu.paidThrough === undefined) {
      // The old notebook also copied two opening lines and recent speech into
      // the wallet snapshot. Only import entries with no existing evidence.
      for (const p of Object.values(state.people)) {
        const covered = new Set(recent(reader, p.id, seq).entries)
        if (p.id === 'abu') {
          covered.add('在站台第二根柱子旁与漂泊者碰面。')
          covered.add('漂泊者亲手把咖啡饼干交给了我。')
        }
        p.memory = p.memory.filter(text => !covered.has(text))
      }
      if (state.scene === 'play') await run(seq, null)
    }
    await resume()
    return {
      view,
      run,
      address,
      waitMemory: async () => {
        await memory?.waitForBackground()
        return memory?.backgroundState()
      },
      close: () => app.close(),
    }
  } catch (error) {
    await app.close()
    throw error
  }
}
