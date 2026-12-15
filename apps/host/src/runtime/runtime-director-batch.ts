import { committedStatusTruth, type WorldRoundEffects, type WorldRoundSnapshot } from '@perspectra/core'
import { closedDirectorLocations, currentCharacterLifecycle, currentSceneDecisionStates } from '@perspectra/core/kernel'
import { hashWorldJson, isJsonObject, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { runtimeCreationDefinition } from './director-definition.ts'
import type { DirectorActivity } from './director-actions.ts'
import { tableActivity } from './encounter-tables.ts'
import { checkComposition, CompositionError, planComposition, type CompositionOperation } from './director-actions.ts'
import type { DirectorPolicy, DirectorSchedule, DirectorVisual } from './runtime-director.ts'
import {
  describeStoryOperation,
  storyEntry,
  storyRef,
  storyTemplate,
  storedStory,
  type DirectorStoryBinding,
  type ResolvedStory,
  type StoryOperation,
  type StoryResultRef,
} from './runtime-director-templates.ts'

const { operationKinds, operationVersion, maxOperations, template, textLimits } = runtimeCreationDefinition
const shortId = /^[a-z][a-z0-9-]{0,22}$/u
export const archetypeId = /^[a-z][a-z0-9.-]{0,39}$/u
const resultId = /^[a-z][a-z0-9-]{0,63}$/u
const ref = /^[A-Za-z0-9_.:/-]{1,128}$/u
const requestId = /^[A-Za-z0-9_:-]{1,100}$/u
const source = 'runtime-content/v1'

type Location = WorldJsonObject & { kind: 'append-location'; key: string; name: string; visualArchetypeId?: string }
type Character = WorldJsonObject & {
  kind: 'append-character'
  key: string
  name: string
  portrayal: string
  visualArchetypeId?: string
  locationId: string
}
type Schedule = WorldJsonObject & {
  kind: 'schedule-world-event'
  key: string
  locationId: string
  day: number
  slot: string
  observation: string
}
type Commission = WorldJsonObject & {
  kind: 'instantiate-activity'
  key: string
  title: string
  quest: string
  characterId: string
  locationId: string
  template: typeof template
  resultPoint: string
  eventId?: string
}
type Close = WorldJsonObject & { kind: 'update-location-access'; key: string; locationId: string; access: 'closed' }
type Retire = WorldJsonObject & { kind: 'retire-entity'; key: string; characterId: string }
export type DirectorOperation =
  | Location
  | Character
  | Schedule
  | Commission
  | StoryOperation
  | Close
  | Retire
  | CompositionOperation
export type DirectorBatch = WorldJsonObject & { version: 2; id: string; operations: DirectorOperation[] }
export type DirectorQuestBinding = WorldJsonObject & {
  id: string
  keyItemId: string
  completedFlag: string
  rewardKey: string
  reward: number
}

const wording = (value: unknown, n: number): value is string =>
  typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= n
const test = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value)
const exact = (value: Record<string, unknown>, fields: string[]) =>
  Object.keys(value).sort().join(',') === fields.sort().join(',')
const id = (value: unknown, kind: string): value is string => test(value, ref) && value.startsWith(kind)
export const batchIds = (key: string) => ({
  location: 'location:director-' + key,
  scene: 'scene:director-' + key,
  character: 'character:director-' + key,
  event: 'director.' + key,
  activity: 'director-' + key,
})

export function questBindings(value: unknown): readonly DirectorQuestBinding[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 8) throw new TypeError('太多导演结果点')
  const ids = new Set<string>(),
    flags = new Set<string>()
  return value.map(row => {
    if (
      !isJsonObject(row) ||
      !exact(row, ['id', 'keyItemId', 'completedFlag', 'rewardKey', 'reward']) ||
      !test(row.id, resultId) ||
      !id(row.keyItemId, 'entity:') ||
      !test(row.completedFlag, resultId) ||
      !test(row.rewardKey, resultId) ||
      typeof row.reward !== 'number' ||
      !Number.isSafeInteger(row.reward) ||
      row.reward < 1 ||
      row.reward > 100 ||
      ids.has(row.id) ||
      flags.has(row.completedFlag)
    )
      throw new TypeError('director.json 的钥匙或结果点声明无效')
    ids.add(row.id)
    flags.add(row.completedFlag)
    return row as DirectorQuestBinding
  })
}

function checkedOperation(value: unknown): DirectorOperation {
  if (isJsonObject(value) && (value.kind === 'append-entity' || value.kind === 'compose-action'))
    return checkComposition(value)
  if (
    !isJsonObject(value) ||
    !test(value.key, shortId) ||
    !operationKinds.includes(value.kind as (typeof operationKinds)[number])
  )
    throw new TypeError('导演操作或标识无效')
  const visualField = Object.hasOwn(value, 'visualArchetypeId') ? ['visualArchetypeId'] : []
  const validVisual = !visualField.length || test(value.visualArchetypeId, archetypeId)
  switch (value.kind) {
    case 'update-location-access':
      if (
        exact(value, ['kind', 'key', 'locationId', 'access']) &&
        id(value.locationId, 'location:') &&
        value.access === 'closed'
      )
        return value as Close
      break
    case 'retire-entity':
      if (exact(value, ['kind', 'key', 'characterId']) && id(value.characterId, 'character:')) return value as Retire
      break
    case 'append-location':
      if (
        exact(value, ['kind', 'key', 'name', ...visualField]) &&
        validVisual &&
        wording(value.name, textLimits.locationName)
      )
        return value as Location
      break
    case 'append-character':
      if (
        exact(value, ['kind', 'key', 'name', 'portrayal', 'locationId', ...visualField]) &&
        validVisual &&
        wording(value.name, textLimits.characterName) &&
        wording(value.portrayal, textLimits.portrayal) &&
        id(value.locationId, 'location:')
      )
        return value as Character
      break
    case 'schedule-world-event':
      if (
        exact(value, ['kind', 'key', 'locationId', 'day', 'slot', 'observation']) &&
        id(value.locationId, 'location:') &&
        typeof value.day === 'number' &&
        Number.isSafeInteger(value.day) &&
        value.day > 0 &&
        wording(value.slot, textLimits.slot) &&
        wording(value.observation, textLimits.announcement)
      )
        return value as Schedule
      break
    case 'instantiate-activity': {
      const story = describeStoryOperation(value)
      if (story) return story
      if (
        exact(value, [
          'kind',
          'key',
          'title',
          'quest',
          'characterId',
          'locationId',
          'template',
          'resultPoint',
          ...(Object.hasOwn(value, 'eventId') ? ['eventId'] : []),
        ]) &&
        value.template === template &&
        wording(value.title, textLimits.activityTitle) &&
        wording(value.quest, textLimits.quest) &&
        id(value.characterId, 'character:') &&
        id(value.locationId, 'location:') &&
        test(value.resultPoint, resultId) &&
        (!Object.hasOwn(value, 'eventId') || test(value.eventId, ref))
      )
        return value as Commission
      break
    }
  }
  throw new TypeError('导演操作字段、模板或引用无效：' + String(value.kind))
}
export function checkedDirectorBatch(value: Record<string, unknown>): DirectorBatch {
  if (
    !exact(value, ['version', 'id', 'operations']) ||
    value.version !== operationVersion ||
    !test(value.id, requestId) ||
    !Array.isArray(value.operations) ||
    !value.operations.length ||
    value.operations.length > maxOperations
  )
    throw new TypeError('预期版本 2 的 1–8 项导演操作')
  return { version: 2, id: value.id, operations: value.operations.map(checkedOperation).map(op => structuredClone(op)) }
}

type ResolvedQuest = WorldJsonObject & {
  activityKey: string
  title: string
  quest: string
  characterId: string
  locationId: string
  template: typeof template
  result: DirectorQuestBinding
  eventId?: string
}
type ResolvedSchedule = WorldJsonObject & {
  id: string
  locationId: string
  day: number
  slot: string
  observation: string
}
type ResolvedBatch = WorldJsonObject & {
  version: 2
  activities: (ResolvedQuest | ResolvedStory)[]
  schedules: ResolvedSchedule[]
  visuals?: DirectorVisual[]
}
type Scene = WorldJsonObject & { sceneId: string; locationId: string; lifecycle: 'active'; participantIds: string[] }
type ModuleCheck = {
  activityExists(key: string): boolean
  eventExists(id: string): boolean
  resolveQuest(point: string): DirectorQuestBinding
  resolveStory(operation: StoryOperation): DirectorStoryBinding
  priorResults: ReadonlyMap<string, StoryResultRef>
  defaultStatus(characters: readonly string[]): WorldJsonObject | undefined
  priorLocations: ReadonlySet<string>
  priorItems: readonly WorldJsonObject[]
  priorCharacters: ReadonlySet<string>
}
const ruleDraft = (eventType: string, data: WorldJsonObject): WorldEventDraft => ({ eventType, eventVersion: 1, data })

export function prepareDirectorBatch(
  proposal: DirectorBatch,
  policy: DirectorPolicy,
  snapshot: WorldRoundSnapshot,
  check: ModuleCheck,
): WorldRoundEffects {
  const plan = planComposition(proposal.operations, policy.composition === true, check.priorItems, snapshot.events)
  if (
    (plan.entities.length || plan.steps.some(step => step.item)) &&
    plan.steps.some(({ op }) => op.effect === 'observe' && !op.item && op.focus !== 'scene')
  )
    throw new CompositionError(
      '观察物品必须绑定 item。原地查看设 focus=placed，拿起后查看设 focus=held。仅与物品无关的环境观察可写 focus=scene。',
    )
  if (plan.entities.some(item => snapshot.manifest.entities.some(entity => entity.entityId === item.entityId)))
    throw new TypeError('物品标识已被占用。')
  const locations: WorldJsonObject[] = [],
    characters: WorldJsonObject[] = [],
    scenes: Scene[] = []
  const memberships: WorldJsonObject[] = []
  const activities: (ResolvedQuest | ResolvedStory)[] = [],
    schedules: ResolvedSchedule[] = []
  const earlier = new Map(check.priorResults)
  const locationIds = new Set(snapshot.manifest.locations.map(row => String(row.locationId)))
  const characterIds = new Set(snapshot.manifest.characters.map(row => String(row.characterId)))
  const sceneIds = new Set(snapshot.manifest.scenes.map(row => String(row.sceneId)))
  const authoredScenes = currentSceneDecisionStates(snapshot.events).filter(row => row.lifecycle !== 'closed')
  const plannedActivation = new Set<string>()
  const visuals: DirectorVisual[] = []
  const addVisual = (kind: DirectorVisual['kind'], entityId: string, visualArchetypeId?: string) => {
    if (!visualArchetypeId) return
    if (!policy.visualArchetypes.some(row => row.kind === kind && row.id === visualArchetypeId))
      throw new TypeError('所选表现原型未在基础包公开，或类别不匹配')
    visuals.push({ entityId, kind, visualArchetypeId })
  }
  const closed = new Set<string>(closedDirectorLocations(snapshot.events))
  const closedHere = new Set<string>(),
    departedHere = new Set<string>()
  const clock = committedStatusTruth(snapshot.events).public
  const day = clock[policy.dayKey],
    slot = clock[policy.slotKey]
  if (
    typeof day !== 'number' ||
    !Number.isSafeInteger(day) ||
    day < 1 ||
    typeof slot !== 'string' ||
    !policy.slots.includes(slot)
  )
    throw new TypeError('包的创作日历必须已初始化')
  for (const operation of proposal.operations) {
    const refs = batchIds(operation.key)
    if (operation.kind === 'update-location-access') {
      if (
        !check.priorLocations.has(operation.locationId) ||
        closed.has(operation.locationId) ||
        characters.some(c => c.locationId === operation.locationId) ||
        activities.some(c => c.locationId === operation.locationId) ||
        schedules.some(s => s.locationId === operation.locationId)
      )
        throw new TypeError('只能关闭已发布且开放、且本批没有新增内容的导演地点')
      closed.add(operation.locationId)
      closedHere.add(operation.locationId)
      continue
    }
    if (operation.kind === 'retire-entity') {
      if (
        !check.priorCharacters.has(operation.characterId) ||
        departedHere.has(operation.characterId) ||
        currentCharacterLifecycle(snapshot.events, operation.characterId) !== 'active' ||
        activities.some(a => a.characterId === operation.characterId)
      )
        throw new TypeError('只能让已经发布、仍活跃且本批无新委托的导演角色退场')
      departedHere.add(operation.characterId)
      continue
    }
    if (operation.kind === 'append-location') {
      if (locationIds.has(refs.location) || sceneIds.has(refs.scene)) throw new TypeError('导演地点或场景标识已存在')
      addVisual('location', refs.location, operation.visualArchetypeId)
      locations.push({ locationId: refs.location, name: operation.name })
      scenes.push({ sceneId: refs.scene, locationId: refs.location, lifecycle: 'active', participantIds: [] })
      locationIds.add(refs.location)
      sceneIds.add(refs.scene)
      continue
    }
    if (closed.has(operation.locationId)) throw new TypeError('已关闭的地点不能接收新的导演内容')
    if (!locationIds.has(operation.locationId))
      throw new TypeError('地点引用不存在或不是前置操作：' + operation.locationId)
    if (operation.kind === 'append-entity') continue
    if (operation.kind === 'compose-action') {
      if (check.activityExists(refs.activity)) throw new TypeError('操作标识已被占用。')
      continue
    }
    if (operation.kind === 'append-character') {
      if (characterIds.has(refs.character)) throw new TypeError('导演角色标识已存在')
      const newScene = scenes.find(row => row.locationId === operation.locationId)
      if (newScene) newScene.participantIds.push(refs.character)
      else {
        const existing = authoredScenes.filter(row => row.locationId === operation.locationId)
        if (existing.length !== 1 || !sceneIds.has(existing[0]!.sceneId))
          throw new TypeError('既有地点必须有唯一已经登记的开放场景')
        const scene = existing[0]!
        const activate = scene.lifecycle === 'created' && !plannedActivation.has(scene.sceneId)
        if (activate) plannedActivation.add(scene.sceneId)
        memberships.push({ sceneId: scene.sceneId, characterId: refs.character, ...(activate ? { activate } : {}) })
      }
      addVisual('character', refs.character, operation.visualArchetypeId)
      characters.push({
        characterId: refs.character,
        name: operation.name,
        locationId: operation.locationId,
        controllerClass: 'scripted',
        pronouns: 'ta',
        lifecycle: 'active',
        portrayal: { summary: operation.portrayal, speakingStyle: '自然、简洁。不假定已经认识玩家。' },
      })
      characterIds.add(refs.character)
      continue
    }
    if (operation.kind === 'schedule-world-event') {
      if (check.eventExists(refs.event) || schedules.some(s => s.id === refs.event))
        throw new TypeError('导演世界事件标识已存在')
      if (
        !policy.slots.includes(operation.slot) ||
        operation.day < day ||
        (operation.day === day && policy.slots.indexOf(operation.slot) <= policy.slots.indexOf(slot))
      )
        throw new TypeError('必须按当前包日历安排未来事件')
      schedules.push({
        id: refs.event,
        locationId: operation.locationId,
        day: operation.day,
        slot: operation.slot,
        observation: operation.observation,
      })
      continue
    }
    if (check.activityExists(refs.activity) || activities.some(a => a.activityKey === refs.activity))
      throw new TypeError('导演活动标识已存在')
    if (
      !characterIds.has(operation.characterId) ||
      departedHere.has(operation.characterId) ||
      (!characters.some(row => row.characterId === operation.characterId) &&
        currentCharacterLifecycle(snapshot.events, operation.characterId) !== 'active') ||
      snapshot.manifest.playerBindings.some(row => row.characterId === operation.characterId)
    )
      throw new TypeError('委托角色引用不存在、是玩家或尚未创建')
    if (operation.template !== template) {
      const result = check.resolveStory(operation)
      const after = operation.after.map(key => earlier.get(key))
      if (
        after.length !== result.requires.length ||
        after.some((value, index) => !value || value.id !== result.requires[index])
      )
        throw new TypeError('前置必须是本分支已发布或同批先声明的精确结果，且与作者规定的顺序一致')
      const story: ResolvedStory = {
        activityKey: refs.activity,
        title: operation.title,
        locationId: operation.locationId,
        characterId: operation.characterId,
        template: operation.template,
        result,
        after: after as StoryResultRef[],
      }
      activities.push(story)
      earlier.set(refs.activity, storyRef(story))
      continue
    }
    if (
      operation.eventId &&
      !check.eventExists(operation.eventId) &&
      !schedules.some(row => row.id === operation.eventId)
    )
      throw new TypeError('世界事件引用不存在或不是前置操作')
    const result = check.resolveQuest(operation.resultPoint)
    earlier.set(refs.activity, { activityKey: refs.activity, id: result.id, completedFlag: result.completedFlag })
    activities.push({
      activityKey: refs.activity,
      title: operation.title,
      quest: operation.quest,
      template: operation.template,
      locationId: operation.locationId,
      characterId: operation.characterId,
      result,
      ...(operation.eventId ? { eventId: operation.eventId } : {}),
    })
  }
  const statusDefaults = check.defaultStatus(characters.map(c => String(c.characterId)))
  const lifecycle =
    closedHere.size || departedHere.size
      ? { closedLocations: [...closedHere], departedCharacters: [...departedHere] }
      : undefined
  const events = [
    ...locations.map(row => ruleDraft('location.upsert', row)),
    ...characters.map(row => ruleDraft('character.created', { ...row, lifecycleState: 'active' })),
    ...scenes.map(({ sceneId, ...value }) => ruleDraft('scene.upsert', { sceneId, value })),
    ...memberships.flatMap(({ sceneId, characterId, activate }) => [
      ...(activate ? [ruleDraft('scene.activated', { sceneId: sceneId! })] : []),
      ruleDraft('scene.member_joined', { sceneId: sceneId!, characterId: characterId! }),
    ]),
    ...plan.entities.map(row => ruleDraft('entity.upsert', row)),
    ...(statusDefaults ? [ruleDraft('status.updated', statusDefaults)] : []),
    ...[...closedHere].map(locationId => ruleDraft('location.upsert', { locationId, directorAccess: 'closed' })),
    ...[...departedHere].map(characterId =>
      ruleDraft('character.lifecycle-changed', { characterId, lifecycleState: 'departed' }),
    ),
  ]
  const resolved: ResolvedBatch = { version: 2, activities, schedules, ...(visuals.length ? { visuals } : {}) }
  return {
    events,
    authority: {
      source,
      previousRevision: snapshot.manifestHash,
      requestId: proposal.id,
      proposal,
      proposalHash: hashWorldJson(source, proposal),
      activation: { day, slot },
      resolved,
      locations,
      characters,
      scenes,
      memberships,
      ...(plan.entities.length ? { entities: plan.entities } : {}),
      ...(statusDefaults ? { statusDefaults } : {}),
      ...(lifecycle ? { lifecycle } : {}),
    },
  }
}

function heldItem(world: WorldJsonObject, item: string, actor: string) {
  const inventory = isJsonObject(world.items) ? world.items.current : undefined
  return (
    Array.isArray(inventory) &&
    inventory.some(row => isJsonObject(row) && row.entityId === item && row.holderId === actor)
  )
}
function commissionEntry(quest: ResolvedQuest, player: string, occurred: (id: string) => boolean): DirectorActivity {
  const activity = tableActivity(
    {
      key: quest.activityKey,
      title: quest.title,
      rows: [{ key: 'quest', kind: 'quest', title: quest.quest, location: quest.locationId, limit: 1 }],
    },
    { locations: [{ id: quest.locationId, name: quest.locationId }], variables: [], events: [] },
  )
  const allowed = (world: WorldJsonObject, publicStatus?: WorldJsonObject | null) =>
    world.locationId === quest.locationId &&
    world.directorLocationClosed !== true &&
    Array.isArray(world.characterIds) &&
    world.characterIds.includes(quest.characterId) &&
    heldItem(world, quest.result.keyItemId, player) &&
    publicStatus?.[quest.result.completedFlag] === false &&
    (!quest.eventId || occurred(quest.eventId))
  return {
    key: quest.activityKey,
    generator: 'runtime-director',
    admission: { canStart: allowed },
    activity: {
      ...activity,
      definition: { ...(activity.definition as WorldJsonObject), points: [quest.result.id] },
      resolve(state, actor, operation, parameters, world, truth, roll) {
        if (operation === 'claim' && (actor !== player || !allowed(world, truth?.public ?? null)))
          return { rejectReason: '交付须仍持有水阀钥匙、在委托地点，且结果尚未结算。' }
        const response = activity.resolve(state, actor, operation, parameters, world, truth, roll)
        if (operation !== 'claim' || !isJsonObject(response) || Object.hasOwn(response, 'rejectReason')) return response
        const value = truth?.public[quest.result.rewardKey],
          next = typeof value === 'number' ? value + quest.result.reward : NaN
        if (!Number.isSafeInteger(next)) return { rejectReason: '委托奖励超出数值范围。' }
        const game = response.game
        if (!isJsonObject(game) || !isJsonObject(game.internal)) throw new TypeError('委托结算缺少有效活动状态')
        return {
          ...response,
          description: String(response.description) + '。委托结果已解锁。',
          // The generic point hook is transient. Keep this template's settlement evidence with the
          // adjudicated activity and reward, not in a separate mutable replay journal.
          game: { ...game, internal: { ...game.internal, directorResult: { version: 1, point: quest.result.id } } },
          points: [{ id: quest.result.id }],
          status: {
            changes: [
              { key: quest.result.completedFlag, holderId: null, value: true },
              { key: quest.result.rewardKey, holderId: null, value: next },
            ],
            reveals: [],
          },
        }
      },
    },
  }
}

/** Re-mount only the canonical resolved V2 records under this version of the installed template. */
export function mountDirectorBatch(
  raw: WorldJsonObject,
  activation: WorldJsonObject,
  headSeq: number,
  policy: DirectorPolicy,
  player: string,
  occurred: (id: string) => boolean,
  earlier: Map<string, StoryResultRef>,
  played: (ref: StoryResultRef) => boolean,
): { entries: DirectorActivity[]; schedules: DirectorSchedule[] } {
  if (
    !exact(raw, ['version', 'activities', 'schedules', ...(Object.hasOwn(raw, 'visuals') ? ['visuals'] : [])]) ||
    raw.version !== 2 ||
    !Array.isArray(raw.activities) ||
    !Array.isArray(raw.schedules)
  )
    throw new TypeError('运行时内容批次格式损坏')
  const day = activation.day,
    slot = activation.slot
  if (typeof day !== 'number' || typeof slot !== 'string' || !policy.slots.includes(slot))
    throw new TypeError('运行时增量缺少发布日历锚点')
  const resolved = raw as ResolvedBatch
  const entries = resolved.activities.map(raw => {
    if (!isJsonObject(raw)) throw new TypeError('运行时活动记录无效')
    if (storyTemplate(raw.template)) {
      const story = storedStory(raw, policy.storyBindings, earlier)
      earlier.set(story.activityKey, storyRef(story))
      return storyEntry(story, player, played)
    }
    const quest = raw as ResolvedQuest
    if (
      quest.template !== template ||
      !sameBinding(
        policy.questBindings.find(row => row.id === quest.result?.id),
        quest.result,
      )
    )
      throw new TypeError('运行时委托使用的模板或结果点不再可用')
    earlier.set(quest.activityKey, {
      activityKey: quest.activityKey,
      id: quest.result.id,
      completedFlag: quest.result.completedFlag,
    })
    return commissionEntry(quest, player, occurred)
  })
  return {
    entries,
    schedules: resolved.schedules.map(schedule => ({
      id: schedule.id,
      location: schedule.locationId,
      observation: schedule.observation,
      clock: {
        dayKey: policy.dayKey,
        slotKey: policy.slotKey,
        slots: policy.slots,
        at: { day: schedule.day, slot: schedule.slot },
      },
      activation: { afterWorldSeq: headSeq, day, slot },
    })),
  }
}
function sameBinding(a: DirectorQuestBinding | undefined, b: DirectorQuestBinding) {
  return a !== undefined && b !== undefined && hashWorldJson(source, a) === hashWorldJson(source, b)
}
