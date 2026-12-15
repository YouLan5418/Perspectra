import { hashWorldJson, isJsonObject, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type { ActivityHooks } from '@perspectra/sdk'
import type { DirectorActivity } from './director-actions.ts'
import { runtimeCreationDefinition } from './director-definition.ts'

const templates = runtimeCreationDefinition.storyTemplates
export type StoryTemplate = (typeof templates)[number]
type Mode =
  | { template: 'scripted-scene/v1' }
  | { template: 'clue-investigation/v1'; itemId: string }
  | { template: 'exchange-shop/v1'; inputItemId: string; outputItemId: string }
  | { template: 'status-milestone/v1'; itemId: string; rewardKey: string; reward: number }

export type DirectorStoryBinding = WorldJsonObject & {
  id: string
  locationId: string
  characterId: string
  completedFlag: string
  requires: string[]
  text: string
  audience: 'participants' | 'self'
} & Mode
export type StoryOperation = WorldJsonObject & {
  kind: 'instantiate-activity'
  key: string
  title: string
  locationId: string
  characterId: string
  template: StoryTemplate
  resultPoint: string
  /** Previously published or earlier-in-this-batch exact Activity keys. */
  after: string[]
}
export type StoryResultRef = WorldJsonObject & { activityKey: string; id: string; completedFlag: string }
export type ResolvedStory = WorldJsonObject & {
  activityKey: string
  title: string
  characterId: string
  locationId: string
  template: StoryTemplate
  result: DirectorStoryBinding
  after: StoryResultRef[]
}

const scope = 'director-story-template/v1'
const id = /^[a-z][a-z0-9-]{0,63}$/u
const activity = /^director-[a-z][a-z0-9-]{0,22}$/u
const reference = /^[A-Za-z0-9_.:/-]{1,128}$/u
export const storyTemplate = (value: unknown): value is StoryTemplate =>
  typeof value === 'string' && templates.includes(value as StoryTemplate)
const list = (value: unknown, check: (text: string) => boolean): value is string[] =>
  Array.isArray(value) &&
  value.length <= 4 &&
  value.every(v => typeof v === 'string' && check(v)) &&
  new Set(value).size === value.length
const word = (value: unknown, maximum: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= maximum && value.trim() === value
const kindId = (value: unknown, kind: string): value is string =>
  typeof value === 'string' && reference.test(value) && value.startsWith(kind + ':')
const exact = (value: object, fields: string[]) =>
  Object.keys(value).length === fields.length && fields.every(f => Object.hasOwn(value, f))

export function describeStoryOperation(value: Record<string, unknown>): StoryOperation | undefined {
  if (!storyTemplate(value.template)) return undefined
  if (
    !exact(value, ['kind', 'key', 'title', 'locationId', 'characterId', 'template', 'resultPoint', 'after']) ||
    !word(value.title, 80) ||
    !kindId(value.locationId, 'location') ||
    !kindId(value.characterId, 'character') ||
    typeof value.resultPoint !== 'string' ||
    !id.test(value.resultPoint) ||
    !list(value.after, r => activity.test(r))
  )
    throw new TypeError('组合活动只能引用确切的作者结果点和最多四个已先发布的活动 ID')
  return value as StoryOperation
}

/** Program, prose, audience, exact item custody and result targets all come from the immutable author pack. */
export function storyBindings(value: unknown): readonly DirectorStoryBinding[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 16) throw new TypeError('最多声明 16 个导演组合活动结果点')
  const ids = new Set<string>(),
    flags = new Set<string>()
  for (const row of value) {
    if (
      !isJsonObject(row) ||
      !storyTemplate(row.template) ||
      typeof row.id !== 'string' ||
      !id.test(row.id) ||
      ids.has(row.id) ||
      typeof row.completedFlag !== 'string' ||
      !id.test(row.completedFlag) ||
      flags.has(row.completedFlag) ||
      !kindId(row.locationId, 'location') ||
      !kindId(row.characterId, 'character') ||
      !word(row.text, 400) ||
      !list(row.requires, r => id.test(r)) ||
      row.requires.includes(row.id) ||
      (row.audience !== 'participants' && row.audience !== 'self')
    )
      throw new TypeError('director.json 的导演组合活动结果点无效')
    const fields = ['id', 'template', 'locationId', 'characterId', 'completedFlag', 'requires', 'text', 'audience']
    if (row.template === 'clue-investigation/v1' || row.template === 'status-milestone/v1') {
      if (!kindId(row.itemId, 'entity')) throw new TypeError('物证和称号必须引用作者注册的真实物品')
      fields.push('itemId')
    }
    if (row.template === 'exchange-shop/v1') {
      if (
        !kindId(row.inputItemId, 'entity') ||
        !kindId(row.outputItemId, 'entity') ||
        row.inputItemId === row.outputItemId
      )
        throw new TypeError('兑换必须明确两个不同的基础包物品')
      fields.push('inputItemId', 'outputItemId')
    }
    if (row.template === 'status-milestone/v1') {
      if (
        typeof row.rewardKey !== 'string' ||
        !id.test(row.rewardKey) ||
        typeof row.reward !== 'number' ||
        !Number.isSafeInteger(row.reward) ||
        row.reward < 1 ||
        row.reward > 100
      )
        throw new TypeError('里程碑奖励须是已注册状态的 1–100 整数变更')
      fields.push('rewardKey', 'reward')
    }
    if (!exact(row, fields)) throw new TypeError('组合模板不接受程序、额外参数或任意写入')
    ids.add(row.id)
    flags.add(row.completedFlag)
  }
  return value as DirectorStoryBinding[]
}
export function storyItems(binding: DirectorStoryBinding): string[] {
  return binding.template === 'exchange-shop/v1'
    ? [binding.inputItemId, binding.outputItemId]
    : binding.template === 'scripted-scene/v1'
      ? []
      : [binding.itemId]
}

export function storedStory(
  raw: unknown,
  bindings: readonly DirectorStoryBinding[],
  earlier: ReadonlyMap<string, StoryResultRef>,
): ResolvedStory {
  if (
    !isJsonObject(raw) ||
    !exact(raw, ['activityKey', 'title', 'characterId', 'locationId', 'template', 'result', 'after']) ||
    typeof raw.activityKey !== 'string' ||
    !activity.test(raw.activityKey) ||
    !word(raw.title, 80) ||
    !storyTemplate(raw.template) ||
    !isJsonObject(raw.result) ||
    !Array.isArray(raw.after)
  )
    throw new TypeError('运行时组合记录缺少确切模板或前置引用')
  const pinned = bindings.find(binding => binding.id === (raw.result as WorldJsonObject).id)
  if (
    !pinned ||
    pinned.template !== raw.template ||
    pinned.locationId !== raw.locationId ||
    pinned.characterId !== raw.characterId ||
    hashWorldJson(scope, pinned) !== hashWorldJson(scope, raw.result as WorldJsonObject) ||
    pinned.requires.length !== raw.after.length ||
    raw.after.some((value, i) => {
      if (!isJsonObject(value) || typeof value.activityKey !== 'string' || value.id !== pinned.requires[i]) return true
      const ref = earlier.get(value.activityKey)
      return !ref || hashWorldJson(scope, ref) !== hashWorldJson(scope, value as WorldJsonObject)
    })
  )
    throw new TypeError('运行时组合记录与基础包/分支前置记录不一致')
  return raw as ResolvedStory
}
export function storyRef(row: ResolvedStory): StoryResultRef {
  return { activityKey: row.activityKey, id: row.result.id, completedFlag: row.result.completedFlag }
}

const labels = {
  'scripted-scene/v1': '阅读线索',
  'clue-investigation/v1': '核对随身物证',
  'exchange-shop/v1': '交还物件并兑换',
  'status-milestone/v1': '领取里程碑',
} satisfies Record<StoryTemplate, string>
const empty = { type: 'object', properties: {}, additionalProperties: false }

/** Inspection uses the player-authorized current inventory. Settlement rechecks it against the same formal
 * Activity/Rulebook prefix; the normal Core pipeline commits status, point and item effects together. */
export function storyEntry(
  story: ResolvedStory,
  player: string,
  played: (ref: StoryResultRef) => boolean,
): DirectorActivity {
  const binding = story.result
  const present = (world: WorldJsonObject) =>
    world.locationId === story.locationId &&
    world.directorLocationClosed !== true &&
    Array.isArray(world.characterIds) &&
    world.characterIds.includes(story.characterId)
  const eligible = (world: WorldJsonObject, values?: WorldJsonObject | null) => {
    if (
      !present(world) ||
      values?.[binding.completedFlag] !== false ||
      played(storyRef(story)) ||
      !story.after.every(a => values[a.completedFlag] === true && played(a))
    )
      return false
    const visible = isJsonObject(world.items) && Array.isArray(world.items.current) ? world.items.current : []
    const own = (id: string) => visible.some(row => isJsonObject(row) && row.entityId === id && row.holderId === player)
    if (binding.template === 'exchange-shop/v1')
      return (
        own(binding.inputItemId) &&
        visible.some(
          row =>
            isJsonObject(row) &&
            row.entityId === binding.outputItemId &&
            row.holderId === null &&
            row.locationId === story.locationId,
        )
      )
    if (binding.template === 'clue-investigation/v1' || binding.template === 'status-milestone/v1')
      return own(binding.itemId)
    return true
  }
  const activity: ActivityHooks = {
    phases: ['choice', 'ended'],
    definition: {
      title: story.title,
      npcIds: [story.characterId],
      points: [binding.id],
      operations: [
        { id: 'complete', label: labels[story.template], requiresTurn: true, schema: empty },
        { id: 'leave', label: '离开（不结算）', requiresTurn: true, schema: empty },
      ],
    },
    initialize() {
      return {
        active: true,
        turn: player,
        phase: 'choice',
        round: 1,
        public: {},
        private: { [player]: {}, [story.characterId]: {} },
        internal: {},
      }
    },
    policy(_state, actor) {
      return {
        speech: 'none',
        speechChoices: [],
        narration: false,
        move: false,
        interactions: [],
        operations: actor === player ? ['complete', 'leave'] : [],
      }
    },
    resolve(state, actor, operation, _parameters, world, truth) {
      if (actor !== player || !state.game.active || (operation !== 'complete' && operation !== 'leave'))
        return { rejectReason: '该活动不接收这一操作。' }
      const game = { ...state.game, active: false, turn: null, phase: 'ended', round: state.game.round + 1 }
      if (operation === 'leave') return { game, description: '本次离开，没有结算。', audience: 'self' }
      if (!eligible(world, truth?.public)) return { rejectReason: '场景、见证者、前置信息或真实物品已不符合条件。' }
      const changes: WorldJsonObject[] = [{ holderId: null, key: binding.completedFlag, value: true }]
      if (binding.template === 'status-milestone/v1') {
        const value = truth?.public[binding.rewardKey]
        const next = typeof value === 'number' ? value + binding.reward : NaN
        if (!Number.isSafeInteger(next)) return { rejectReason: '里程碑奖励超出允许范围。' }
        changes.push({ holderId: null, key: binding.rewardKey, value: next })
      }
      return {
        game: { ...game, internal: { ...game.internal, directorResult: { version: 1, point: binding.id } } },
        description: binding.text,
        audience: binding.audience,
        points: [{ id: binding.id }],
        status: { changes, reveals: [] },
        ...(binding.template === 'exchange-shop/v1'
          ? {
              items: [
                { entityId: binding.inputItemId, to: { locationId: story.locationId } },
                { entityId: binding.outputItemId, to: { holderId: player } },
              ],
            }
          : {}),
      }
    },
    schedule: () => ({ kind: 'wait' }),
    onOutcome: () => ({ kind: 'wait' }),
  }
  return { key: story.activityKey, generator: 'runtime-director', activity, admission: { canStart: eligible } }
}
