// The map supplies perception and physical affordances. The same Host decision
// path as the launcher owns prompts, presets, tool parsing, validation and usage.
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { CharacterTurn, mindProjection } from '@perspectra/core'
import { createCoreRulebookRegistry } from '@perspectra/core/kernel'
import { callPluginOpen, createPluginCallContext } from '@perspectra/core/runtime'
import { CharacterViewBuilder, CognitionProjectionRebuilder } from '@perspectra/core/store'
import { officialCharacterLoop } from '@perspectra/providers/character-loop'
import { completeTurnTools, RequestInspector } from '@perspectra/providers/chat'
import { officialLlmProvider } from '@perspectra/providers/llm'
import { parseExpressionSegments } from '@perspectra/sdk/contracts'
import { assembleCoreMemory } from '../../../apps/host/src/memory-composition.ts'
import { DEFAULT_PLAY_SETTINGS } from '../../../apps/host/src/play-settings.ts'
import { guardedLlm, guardedMemory, runDecision } from '../../../apps/host/src/runtime/character-decision.ts'
import { createWorldReader } from '../../../apps/host/src/runtime/world-reader.ts'
import { places, names } from '../../sola-three-walk/encounters.js'
import { landmark } from '../../sola-three-walk/sites.mjs'
import { endpoint } from '../../sola-three-walk/gemini.mjs'
import { activities } from './town.js'

const who = id => 'character:' + id
const ids = { abu: 'abu', chisa: 'chisa', summer: 'ciaccona' }
const publicationCharacters = 360
const stations = Object.keys(activities)
const person = id => ({ characterId: who(id), name: names[id] })
export async function townRoles(pack) {
  const read = async name => JSON.parse(await readFile(join(pack, name + '.json'), 'utf8'))
  const [people, presets] = await Promise.all([read('characters'), read('role-presets')])
  const portrayals = {},
    characters = {}
  for (const [id, slug] of Object.entries(ids)) {
    const key = who(slug),
      profile = people.characters.find(q => q.characterId === key)
    if (!profile?.portrayal || !presets.characters[key] || profile.displayName !== names[id])
      throw Error('缺少同伴的角色资料或预设')
    portrayals[id] = profile.portrayal
    characters[who(id)] = presets.characters[key]
  }
  return { portrayals, characters }
}

function activity(bindingId, label, properties, required) {
  return {
    targetRef: { kind: 'location', id: bindingId === 'note' ? landmark('case') : 'location:lane' },
    bindingId,
    definitionRef: { id: 'interaction:' + bindingId, version: 1 },
    label,
    arguments: {},
    argumentSchema: { type: 'object', additionalProperties: false, required, properties },
  }
}

function offers(view) {
  const destinations = stations.map(key => ({ locationId: landmark(key), name: view.options['visit:' + key] }))
  const interactions = [
    activity('note', view.options.note, { text: { type: 'string', minLength: 1, maxLength: 120 } }, ['text']),
  ]
  if (view.habits)
    interactions.push(
      activity(
        'routine',
        '走去做一件事，同时安排自己的后续习惯',
        {
          first: { type: 'string', enum: stations, description: '先去的活动点，对应移动列表的 spot- 后缀' },
          next: {
            type: 'string',
            enum: ['keep', ...(view.allowStay ? ['stay'] : []), ...stations],
            description: '在上一项后，通常顺路接着做的另一项。keep 沿用该处已有习惯，stay 原地专注到有新情况',
          },
          repeat: { type: 'boolean', description: '仅在愿意反复往返两处时为 true，默认只接续一次' },
        },
        ['first', 'next'],
      ),
    )
  return [
    { actionType: 'move', destinations },
    { actionType: 'interact', interactions },
  ]
}

// Capture only this actor's current grants. The player cannot supply history,
// present characters, a menu, or somebody else's observation in the request.
export function townRequest(life, view, afterSeq = 0) {
  const { store, address } = life.world.context,
    actor = who(view.actor)
  const events = store.readEventPrefix(address),
    head = events.at(-1).seq
  const fields = new CharacterViewBuilder(store).readFieldsFromEvents(address, actor, head, events)
  const { locationId: _spawn, ...character } = store
    .readManifest(address)
    .manifest.characters.find(c => c.characterId === actor)
  const { activeHabits, activeSentinels } = mindProjection({ store, address }, events, actor, head)
  const talking = !!view.kind
  const partner = talking ? 'player' : view.partner
  const perception = {
    weather: view.weather === 'sun' ? '晴朗的午后' : '日落时分',
    visible: view.near,
    lastSeen: view.sightings ?? [],
  }
  const stimulus = talking
    ? view.kind === 'meet'
      ? [{ content: { eventNotice: '漂泊者走到你面前，还没有开口。' } }]
      : [
          {
            content: {
              speech: {
                characterId: who('player'),
                scope: 'direct',
                addresseeIds: [actor],
                segments: [{ type: 'speech', text: view.text }],
              },
            },
          },
        ]
    : [{ content: { eventNotice: view.notice, place: places[view.place], surroundings: view.setting, ...perception } }]
  const observations = fields.observations
    .filter(
      o => o.sourceSeq > afterSeq && (o.value.content?.actorId !== actor || o.value.content?.actionType !== 'speak'),
    )
    .sort((a, b) => a.sourceSeq - b.sourceSeq)
  const context = {
    // The walking menu covers the whole town. Its targets are independent of
    // the current piece of furniture. Keep the actual position on the scene.
    character,
    locationId: fields.locationId,
    publicationCharacters,
    observations,
    selfObservations: fields.selfObservations.filter(o => o.sourceSeq > afterSeq),
    cognition: new CognitionProjectionRebuilder(store).characterFields(address, actor, head),
    claims: fields.claims,
    goals: fields.goals,
    scene: {
      locationId: fields.locationId,
      people: [person(view.actor), ...(partner ? [person(partner)] : [])],
      ...(talking ? { name: places[view.place], surroundings: view.setting, ...perception } : {}),
    },
    mindPolicies: { activeHabits, activeSentinels },
    affordances: talking ? [] : offers(view),
    turnLimits: { worldActions: talking ? 0 : 1, mindOps: talking ? 0 : 1, readSteps: 0 },
    stimulus,
    ...(talking
      ? {}
      : {
          autonomy: {
            setting: view.town,
            walk: '移动只发起步行，实际到达后才会在该点活动。抵达后若有适用的个人习惯，可照常接着做。若想安排不同的下一项或留在原地专注，可选安排习惯。选择沉默可以在原处停留，直到天气变化或有人来去。',
          },
        }),
  }
  return { continuation: false, canPerform: !talking, ...(talking ? { expressionOnly: true } : {}), context }
}

// Each tab owns its role providers and their frozen windows. Use the Host's
// actual source grants, including invalidation and versioned mind deltas.
function epochFor(world, scope) {
  const { store, address } = world.context
  return {
    // Core measures the rendered request. Leave one recent-history window for
    // the crossing turn so FrozenContext cannot prune it before Core sees it.
    softLimitTokens: DEFAULT_PLAY_SETTINGS.memoryTriggerTokens + DEFAULT_PLAY_SETTINGS.memoryRecentTokens,
    read(actor, through, after) {
      const events = store.readEventPrefix(address, through)
      const grants = new CharacterViewBuilder(store).contextSources(address, actor, events)
      const mind = mindProjection({ store, address }, events, actor, after)
      const revoked = store.revokedSources(address)
      return {
        ...mind,
        scope: JSON.stringify([address, actor]),
        shortTermAfterSeq: scope.getStore().afterSeq,
        dialogue: scope.getStore().dialogue,
        sources: [...grants.sources, ...mind.sources],
        valid: refs =>
          refs.every(r => !revoked.has(r.sourceSeq) && events[r.sourceSeq - 1]?.eventHash === r.sourceHash),
      }
    },
  }
}

const formatted = segments => segments.map(s => (s.type === 'narration' ? '（' + s.text + '）' : s.text)).join('')
export function expression(op, partner) {
  const segments = parseExpressionSegments(op.segments, publicationCharacters)
  const recipients = op.addresseeIds ?? []
  const scope = op.scope ?? (recipients.length ? 'direct' : 'scene_public')
  const target = scope === 'private' || scope === 'direct'
  if (
    !['scene_public', 'direct', 'private', 'self'].includes(scope) ||
    (target ? !partner || recipients.length !== 1 || recipients[0] !== who(partner) : recipients.length !== 0)
  )
    throw Error('当前受众不可达')
  return { scope, segments, text: formatted(segments) }
}

// The Host has validated the expanded tool arguments. No move can set a
// coordinate, fabricate an arrival or publish the outcome of an unfinished trip.
export function proposedAction(view, raw) {
  const quiet = { action: 'wait', words: '', silent: true }
  if (raw.abstain === true) return quiet
  // One pending trip per body. In particular, do not pick a winner from
  // conflicting moves or partially publish an invalid mixed proposal.
  if (raw.ops.length > 1 && raw.ops.some(item => item.kind !== 'express')) throw Error('每次只能发起一项行程或调整')
  const [op] = raw.ops
  if (op.kind === 'mind_op') {
    const policy = view.policies?.find(p => p.habitId === op.habitId)
    if (!policy || (op.expectedVersion !== undefined && op.expectedVersion !== policy.version))
      throw Error('只能停用自己仍生效的习惯')
    return { ...quiet, retire: { ...op, expectedVersion: policy.version } }
  }
  if (op.kind === 'express') {
    const lines = raw.ops.map(item => expression(item, view.partner))
    return { ...quiet, lines, partner: view.partner }
  }
  if (op.kind !== 'world_action') throw Error('不是地图行动')
  const { parameters: p } = op
  if (op.actionType === 'move') {
    const station = stations.find(id => landmark(id) === p.locationId)
    if (station) return { action: 'visit:' + station, words: '', habit: view.habits ? 'keep' : 'none' }
  }
  if (op.actionType === 'interact') {
    const a = p.arguments
    if (p.bindingId === 'note') return { action: 'note', words: a.text }
    if (p.bindingId === 'routine')
      return {
        action: 'visit:' + a.first,
        words: '',
        habit: stations.includes(a.next) ? 'visit:' + a.next : a.next,
        repeat: a.repeat === true,
      }
  }
  throw Error('当前没有该地图行动')
}

// A retirement still goes through the normal CharacterTurn submission checks.
// Replay the approved private proposal here, under the tick's serialized slot.
export async function retire(world, id, op) {
  const turn = new CharacterTurn({
    ...world.context,
    availability: world.availability,
    rulebooks: createCoreRulebookRegistry(),
    loop: officialCharacterLoop,
    batchEnabled: () => true,
    decide: async () => ({ abstain: false, ops: [op] }),
  })
  const result = await turn.run(who(id), { signal: world.abort.signal, maxModelCalls: 1 })
  if (!result.mindOpsCommitted) throw Error('未能停用本人的习惯')
  world.read()
}

// Hand back only the correlation IDs. The map calls this after the chosen
// operation has actually finished, never on receipt of a model response.
function confirmation(session, proposal) {
  const receipts = proposal.ops.map(({ kind, callId }) => ({ kind, callId, status: 'accepted' }))
  return () => completeTurnTools(session, receipts)
}

export async function townChannel(life, roles, model) {
  const scope = new AsyncLocalStorage()
  const { world } = life
  const { address, signal } = world.context
  const { manifest } = world.store.readManifest(address)
  const target = { protocol: 'openai', endpoint, model }
  const models = {
    default: {
      memory: target,
      decision: {
        ...target,
        toolProtocolMode: 'native_multi',
        ...(model === 'openai/gpt-6.1-terra' ? { thinkingLevel: 'off' } : {}),
      },
    },
    characters: {},
  }
  const context = createPluginCallContext(world.engine.options.scope)
  const services = {
    address,
    instanceDirectory: world.dir.path,
    worldVersion: randomUUID(),
    world: createWorldReader(join(world.dir.path, 'world.sqlite'), address),
    cast: {
      characterIds: Object.keys(roles.characters),
      playerId: who('player'),
      playerName: names.player,
      characterNames: new Map(manifest.characters.map(c => [c.characterId, c.name])),
      locationNames: new Map(manifest.locations.map(c => [c.locationId, c.name])),
    },
  }
  // The execution scope owns both providers, including the memory workers.
  const open = (binding, provider) => callPluginOpen(context, binding, provider.id, provider, services, signal)
  const report = id => console.warn('同伴引擎调用失败', id)
  const core = assembleCoreMemory({ models })
  const memory = guardedMemory(await open('memory', core), core.id, context, report)
  const channel = officialLlmProvider({
    models,
    presetMapping: { characters: roles.characters },
    settings: { publicationCharacters, modelTimeoutSeconds: 43 },
    epoch: epochFor(world, scope),
    inspector: new RequestInspector(),
    onCall: observation => life.observeUsage(scope.getStore().kind, observation),
    onRoleCall: () => {},
  })
  const llm = guardedLlm(await open('llm', channel), channel.id, context, report)
  // Life reserves one model call before dispatch. Never charge a second
  // repair or transport retry against the same reservation.
  const parts = { llm, memory, presetsPrepare: true, simulate: () => undefined, spendCall: () => {}, trace: () => {} }
  const call = (view, signal, dialogue) => {
    const afterSeq = memory.shortTermAfterSeq(who(view.actor))
    return scope.run({ kind: view.kind ? 'talk' : 'decision', afterSeq, dialogue }, async () => {
      const request = await memory.project(townRequest(life, view, afterSeq), signal)
      try {
        const session = {}
        return { raw: await runDecision(parts, request, signal, () => false, session), session }
      } finally {
        if (!world.abort.signal.aborted) memory.startPending()
      }
    })
  }
  return {
    async decide(view, signal) {
      const policies = life.world.active(view.actor)
      const { raw, session } = await call(view, signal)
      const choice = proposedAction({ ...view, policies }, raw)
      return {
        ...choice,
        confirm: confirmation(session, raw),
        requiresHabit: raw.ops[0]?.parameters?.bindingId === 'routine',
      }
    },
    async talk(view, signal) {
      const dialogue =
        ['meet', 'say'].includes(view.kind) && life.focus?.id === view.actor
          ? {
              session: life.focus.session,
              ...(view.kind === 'meet' ? { openingFor: who('player') } : {}),
            }
          : undefined
      const { raw, session } = await call(view, signal, dialogue)
      if (raw.abstain === true) return { silent: true }
      const lines = raw.ops.map(op => expression(op, 'player'))
      const visible = lines.filter(l => l.scope !== 'self')
      if (!visible.length) return { lines, silent: true }
      const observations = visible.map(({ segments }) => ({
        value: { content: { speech: { characterId: who(view.actor), segments } } },
      }))
      const output = llm.display ? await llm.display({ observations }) : { observations }
      return {
        lines,
        speech: output.observations.map(r => formatted(r.value.content.speech.segments)).join('\n'),
        ...(dialogue && visible.length === lines.length ? { confirm: confirmation(session, raw) } : {}),
      }
    },
  }
}
