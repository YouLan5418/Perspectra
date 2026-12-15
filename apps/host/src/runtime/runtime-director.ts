import { Context, Service } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import { planComposition, mountComposedAction, linkPlacementOffers, type DirectorActivity } from './director-actions.ts'
import { committedStatusTruth, type WorldRoundSnapshot } from '@perspectra/core'
import type { WorldStore } from '@perspectra/core/store'
import {
  hashWorldJson,
  isJsonObject,
  worldAddressKey,
  type WorldAddress,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import type { PackTimeThreshold } from '@perspectra/sdk'
import { runtimeCreationDefinition } from './director-definition.ts'
import type { CompiledWorldPackV5 } from '@perspectra/world-pack'
import { tableActivity } from './encounter-tables.ts'
import { lockedPackAsset } from './pack-modules.ts'
import { directorAssetBindings, type DirectorAssetBinding } from './director-assets.ts'
import { storyBindings, type DirectorStoryBinding, type StoryResultRef } from './runtime-director-templates.ts'
import {
  batchIds,
  archetypeId,
  checkedDirectorBatch,
  mountDirectorBatch,
  questBindings,
  type DirectorBatch,
  type DirectorQuestBinding,
} from './runtime-director-batch.ts'

const limitedId = /^[a-z][a-z0-9-]{0,22}$/u
const requestId = /^[A-Za-z0-9_:-]{1,100}$/u
const { template, policyAsset, maxBatches, textLimits } = runtimeCreationDefinition
const source = 'runtime-content/v1'
export { archetypeId }
export type DirectorVisualArchetype = { id: string; kind: 'location' | 'character' }
export type DirectorVisual = { entityId: string; kind: DirectorVisualArchetype['kind']; visualArchetypeId: string }

function archetypes(value: unknown): readonly DirectorVisualArchetype[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 16) throw new TypeError('原型池最多 16 项')
  const used = new Set<string>()
  return value.map(row => {
    if (
      !isJsonObject(row) ||
      Object.keys(row).length !== 2 ||
      typeof row.id !== 'string' ||
      !archetypeId.test(row.id) ||
      used.has(row.id) ||
      (row.kind !== 'location' && row.kind !== 'character')
    )
      throw new TypeError('原型只能是唯一的本地预编译 ID，且须声明地点或角色类别')
    used.add(row.id)
    return { id: row.id, kind: row.kind }
  })
}

export interface DirectorPolicy {
  readonly composition?: boolean
  readonly dayKey: string
  readonly slotKey: string
  readonly slots: readonly string[]
  readonly questBindings: readonly DirectorQuestBinding[]
  readonly portraitBindings: readonly DirectorAssetBinding[]
  readonly storyBindings: readonly DirectorStoryBinding[]
  readonly allowPrivateDefaults: boolean
  readonly visualArchetypes: readonly DirectorVisualArchetype[]
}
export interface LegacyDirectorProposal extends WorldJsonObject {
  id: string
  key: string
  locationName: string
  characterName: string
  portrayal: string
  activityTitle: string
  quest: string
  day: number
  slot: string
  announcement: string
}
export type DirectorProposal = LegacyDirectorProposal | DirectorBatch
export function isDirectorBatch(proposal: DirectorProposal): proposal is DirectorBatch {
  return proposal.version === 2
}
export interface DirectorTarget extends WorldJsonObject {
  address: string
  instance: string
  headSeq: number
  headHash: string
  revision: string
}
export interface DirectorCommitRequest {
  readonly target: DirectorTarget
  readonly proposal: DirectorProposal
}
export interface DirectorPublicationReceipt {
  readonly requestId: string
  readonly proposalHash: string
  readonly headSeq: number
  readonly revision: string
}
export type DirectorPublicationResult = DirectorPublicationReceipt & {
  readonly status: 'loaded' | 'committed-pending-load' | 'load-failed'
}
export function directorVisualIndex(
  entries: readonly StoredDefinition[],
  policy: DirectorPolicy,
): ReadonlyMap<string, DirectorVisual> {
  const index = new Map<string, DirectorVisual>()
  for (const { definition } of entries) {
    const visuals = definition.resolved?.visuals
    if (visuals === undefined) continue
    if (definition.resolved?.version !== 2 || !Array.isArray(visuals) || visuals.length > 8)
      throw new TypeError('运行时表现引用记录无效')
    for (const visual of visuals) {
      if (
        !isJsonObject(visual) ||
        Object.keys(visual).length !== 3 ||
        typeof visual.entityId !== 'string' ||
        typeof visual.visualArchetypeId !== 'string' ||
        index.has(visual.entityId) ||
        !policy.visualArchetypes.some(p => p.id === visual.visualArchetypeId && p.kind === visual.kind) ||
        !(visual.kind === 'location'
          ? definition.locations.some(r => r.locationId === visual.entityId)
          : visual.kind === 'character' && definition.characters.some(r => r.characterId === visual.entityId))
      )
        throw new TypeError('运行时表现引用必须精确匹配已开放的包原型与当批实体')
      index.set(visual.entityId, visual as DirectorVisual)
    }
  }
  return index
}

export interface DirectorSchedule {
  readonly id: string
  readonly location: string
  readonly npcId?: string
  readonly observation: string
  readonly clock: PackTimeThreshold
  readonly activation: { readonly afterWorldSeq: number; readonly day: number; readonly slot: string }
}
type StoredDefinition = ReturnType<WorldStore['runtimeContent']>[number]

function wording(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= max
}
export function directorPolicy(
  packPath: string,
  pack: CompiledWorldPackV5,
  labPackHash?: string,
): DirectorPolicy | undefined {
  if (!pack.assets.some(asset => asset.path === policyAsset)) return undefined
  const p: unknown = JSON.parse(lockedPackAsset(packPath, pack, policyAsset))
  if (
    !isJsonObject(p) ||
    Object.keys(p).some(
      key =>
        ![
          'dayKey',
          'slotKey',
          'slots',
          'template',
          'questBindings',
          'portraitBindings',
          'storyBindings',
          'allowPrivateDefaults',
          'visualArchetypes',
        ].includes(key),
    ) ||
    (p.allowPrivateDefaults !== undefined && typeof p.allowPrivateDefaults !== 'boolean') ||
    p.template !== template ||
    !wording(p.dayKey, 80) ||
    !wording(p.slotKey, 80) ||
    p.dayKey === p.slotKey ||
    !Array.isArray(p.slots) ||
    !p.slots.length ||
    p.slots.length > 16 ||
    p.slots.some(s => !wording(s, 64)) ||
    new Set(p.slots).size !== p.slots.length
  )
    throw new TypeError('无效的 director.json：需要明确日历与已安装的委托模板')
  const quests = questBindings(p.questBindings)
  const stories = storyBindings(p.storyBindings)
  const pointIds = new Set([...quests, ...stories].map(binding => binding.id))
  if (
    pointIds.size !== quests.length + stories.length ||
    new Set([...quests, ...stories].map(binding => binding.completedFlag)).size !== pointIds.size ||
    stories.some(binding => binding.requires.some(id => !pointIds.has(id)))
  )
    throw new TypeError('导演模板的结果点与完成标志不得重复，前置结果必须在基础包声明')
  return {
    dayKey: p.dayKey,
    ...(labPackHash && labPackHash === pack.packHash ? { composition: true } : {}),
    slotKey: p.slotKey,
    slots: p.slots as string[],
    allowPrivateDefaults: p.allowPrivateDefaults === true,
    questBindings: quests,
    portraitBindings: directorAssetBindings(p.portraitBindings),
    storyBindings: stories,
    visualArchetypes: archetypes(p.visualArchetypes),
  }
}
const calendarPolicy = (policy: DirectorPolicy) => ({
  dayKey: policy.dayKey,
  slotKey: policy.slotKey,
  slots: [...policy.slots],
})
export function directorStatusHidden(
  policy: DirectorPolicy,
  privateStatuses: readonly { alwaysKnown: boolean; playerTruth: boolean }[],
) {
  return (
    privateStatuses.length > 0 &&
    (!policy.allowPrivateDefaults || privateStatuses.some(s => s.alwaysKnown || s.playerTruth))
  )
}

export function checkedDirectorProposal(value: unknown): DirectorProposal {
  if (isJsonObject(value) && Object.hasOwn(value, 'version')) return checkedDirectorBatch(value)
  const keys = [...Object.keys(textLimits), 'day']
  if (
    !isJsonObject(value) ||
    Object.keys(value).sort().join() !== keys.sort().join() ||
    Object.entries(textLimits).some(([name, max]) => !wording(value[name], max)) ||
    !requestId.test(String(value.id)) ||
    !limitedId.test(String(value.key)) ||
    !Number.isSafeInteger(value.day) ||
    Number(value.day) < 1
  )
    throw new TypeError('导演提案只接受四类新增内容；请检查标识、名称、文案和日期')
  return structuredClone(value) as LegacyDirectorProposal
}
export const directorIds = batchIds
export function directorTarget(
  address: WorldAddress,
  instance: string,
  snapshot: Pick<WorldRoundSnapshot, 'head' | 'manifestHash'>,
  revision: string = snapshot.manifestHash,
): DirectorTarget {
  return {
    address: worldAddressKey(address),
    instance,
    headSeq: snapshot.head.headSeq,
    headHash: snapshot.head.eventHash,
    revision,
  }
}
export function directorOwner(address: WorldAddress, id: string) {
  return 'runtime-content:' + hashWorldJson(source, [address, id]).slice(7)
}
export function directorHash(value: WorldJsonObject) {
  return hashWorldJson(source, value)
}
export function sameDirectorData(a: WorldJsonObject, b: WorldJsonObject) {
  return directorHash(a) === directorHash(b)
}
/** The runtime content revision includes activity/event-only batches without redefining the Core manifest hash. */
export function directorContentRevision(manifestHash: string, rows: readonly StoredDefinition[]): string {
  if (!rows.some(row => row.definition.resolved?.version === 2)) return manifestHash
  return hashWorldJson('runtime-director-content/v2', [
    manifestHash,
    ...rows.map(({ headSeq, definition }) => [headSeq, definition.proposalHash ?? directorHash(definition.proposal)]),
  ])
}
/** Scope and replay come from the chosen SQLite branch prefix, not a process-local ticket. */
export function directorReceipt(
  store: WorldStore,
  address: WorldAddress,
  row: StoredDefinition,
): DirectorPublicationReceipt {
  return {
    requestId: row.definition.requestId,
    proposalHash: row.definition.proposalHash ?? directorHash(row.definition.proposal),
    headSeq: row.headSeq,
    revision: directorContentRevision(
      store.readManifest(address, row.headSeq)!.manifestHash,
      store.runtimeContent(address, row.headSeq),
    ),
  }
}

export function directorPublication(
  proposal: LegacyDirectorProposal,
  policy: DirectorPolicy,
  snapshot: WorldRoundSnapshot,
  entries: readonly StoredDefinition[],
) {
  const ids = directorIds(proposal.key)
  if (
    entries.length >= maxBatches ||
    snapshot.manifest.locations.some(row => row.locationId === ids.location) ||
    snapshot.manifest.characters.some(row => row.characterId === ids.character) ||
    snapshot.manifest.scenes.some(row => row.sceneId === ids.scene)
  )
    throw new TypeError('导演内容标识已存在，或已用满 8 项额度')
  const clock = committedStatusTruth(snapshot.events).public
  const day = clock[policy.dayKey],
    slot = clock[policy.slotKey]
  if (
    typeof day !== 'number' ||
    !Number.isSafeInteger(day) ||
    typeof slot !== 'string' ||
    !policy.slots.includes(slot) ||
    !policy.slots.includes(proposal.slot) ||
    proposal.day < day ||
    (proposal.day === day && policy.slots.indexOf(proposal.slot) <= policy.slots.indexOf(slot))
  )
    throw new TypeError('必须按当前包日历安排未来事件')
  const location = { locationId: ids.location, name: proposal.locationName }
  const character = {
    characterId: ids.character,
    name: proposal.characterName,
    locationId: ids.location,
    controllerClass: 'scripted',
    pronouns: 'ta',
    lifecycle: 'active',
    portrayal: { summary: proposal.portrayal, speakingStyle: '自然、简洁。不假定已经认识玩家。' },
  }
  const scene = { sceneId: ids.scene, lifecycle: 'active', locationId: ids.location, participantIds: [ids.character] }
  return {
    authority: {
      source,
      previousRevision: snapshot.manifestHash,
      requestId: proposal.id,
      proposal,
      proposalHash: directorHash(proposal),
      activation: { day, slot },
      resolved: {
        version: 1,
        template,
        clock: { ...calendarPolicy(policy), at: { day: proposal.day, slot: proposal.slot } },
        announcement: proposal.announcement,
        activityTitle: proposal.activityTitle,
        quest: proposal.quest,
      },
      locations: [location],
      characters: [character],
      scenes: [scene],
    },
    events: [
      { eventType: 'location.upsert', eventVersion: 1, data: location },
      { eventType: 'character.created', eventVersion: 1, data: { ...character, lifecycleState: 'active' } },
      {
        eventType: 'scene.upsert',
        eventVersion: 1,
        data: {
          sceneId: ids.scene,
          value: { lifecycle: scene.lifecycle, locationId: ids.location, participantIds: scene.participantIds },
        },
      },
    ],
  }
}

export function directorContent(
  entries: readonly StoredDefinition[],
  policy: DirectorPolicy,
  player: string,
  occurred: (id: string) => boolean,
  played: (ref: StoryResultRef) => boolean,
) {
  const result = {
    entries: [] as DirectorActivity[],
    schedules: [] as DirectorSchedule[],
  }
  const earlier = new Map<string, StoryResultRef>()
  const priorItems: WorldJsonObject[] = []
  const placementOffers: ReturnType<typeof planComposition>['steps'] = []
  for (const row of entries) {
    const data = checkedDirectorProposal(row.definition.proposal)
    const resolved = row.definition.resolved
    if (isDirectorBatch(data)) {
      if (!resolved) throw new TypeError('V2 运行时存档缺少解析后增量')
      const mounted = mountDirectorBatch(
        resolved,
        row.definition.activation,
        row.headSeq,
        policy,
        player,
        occurred,
        earlier,
        played,
      )
      result.entries.push(...mounted.entries)
      result.schedules.push(...mounted.schedules)
      const plan = planComposition(data.operations, policy.composition === true, priorItems)
      if (!sameDirectorData({ entities: plan.entities }, { entities: row.definition.entities ?? [] }))
        throw new TypeError('创作物品与已提交定义不符。')
      priorItems.push(...plan.entities)
      linkPlacementOffers(placementOffers, plan.steps)
      for (const step of plan.steps) result.entries.push(mountComposedAction(step, player))
      continue
    }
    const ids = directorIds(data.key)
    if (
      resolved &&
      (resolved.version !== 1 ||
        resolved.template !== template ||
        !isJsonObject(resolved.clock) ||
        !wording(resolved.announcement, textLimits.announcement) ||
        !wording(resolved.activityTitle, textLimits.activityTitle) ||
        !wording(resolved.quest, textLimits.quest) ||
        !sameDirectorData(resolved.clock, {
          ...calendarPolicy(policy),
          at: { day: data.day, slot: data.slot },
        }))
    )
      throw new TypeError('未安装这笔运行时增量使用的日历及模板版本')
    const day = row.definition.activation.day,
      slot = row.definition.activation.slot
    if (typeof day !== 'number' || typeof slot !== 'string' || !policy.slots.includes(slot))
      throw new TypeError('创作内容缺少有效日历锚点')
    const schedule: DirectorSchedule = {
      id: ids.event,
      location: ids.location,
      npcId: ids.character,
      observation: resolved ? (resolved.announcement as string) : data.announcement,
      clock: { ...calendarPolicy(policy), at: { day: data.day, slot: data.slot } },
      activation: { afterWorldSeq: row.headSeq, day, slot },
    }
    const activity = tableActivity(
      {
        key: ids.activity,
        title: resolved ? (resolved.activityTitle as string) : data.activityTitle,
        rows: [
          {
            key: 'quest',
            kind: 'quest',
            title: resolved ? (resolved.quest as string) : data.quest,
            location: ids.location,
            limit: 1,
          },
        ],
      },
      { locations: [{ id: ids.location, name: data.locationName }], variables: [], events: [] },
    )
    result.schedules.push(schedule)
    result.entries.push({
      key: ids.activity,
      generator: 'runtime-director',
      activity,
      admission: {
        canStart: (world: WorldJsonObject) =>
          world.locationId === ids.location &&
          world.directorLocationClosed !== true &&
          Array.isArray(world.characterIds) &&
          world.characterIds.includes(ids.character) &&
          occurred(ids.event),
      },
    })
  }
  return {
    schedules: result.schedules,
    entries: result.entries.map(({ key, generator, activity }) => ({ key, generator, activity })),
    guards: new Map(result.entries.map(entry => [entry.key, entry.admission])),
  }
}

type Preview = {
  readonly target: DirectorTarget
  readonly summary: WorldJsonObject
  readonly alreadyCommitted?: true
  readonly publication?: DirectorPublicationResult
}
const ticketLifetimeMs = 10 * 60 * 1000
type Previewer = (proposal: DirectorProposal) => Preview
/** Local read/plan/propose surface. Commit lives on a separate Host owner method. */
export class RuntimeDirector extends Service {
  readonly #plans = new Map<
    string,
    {
      request: DirectorCommitRequest
      summary: WorldJsonObject
      proposed: boolean
      expires: number
    }
  >()
  constructor(
    ctx: Context,
    private readonly look: () => WorldJsonObject,
    private readonly preview: Previewer,
  ) {
    super(ctx, 'director')
  }
  inspect() {
    return structuredClone(this.look())
  }
  prepare(value: unknown) {
    const proposal = checkedDirectorProposal(value)
    const preview = this.preview(proposal)
    if (preview.alreadyCommitted) return { ...preview, ticket: null }
    const now = Date.now()
    for (const [ticket, plan] of this.#plans) if (plan.expires <= now) this.#plans.delete(ticket)
    if (this.#plans.size >= 16) throw new TypeError('未处理的提案已达上限')
    const ticket = randomUUID()
    this.#plans.set(ticket, {
      request: { target: preview.target, proposal },
      summary: structuredClone(preview.summary),
      proposed: false,
      expires: now + ticketLifetimeMs,
    })
    return { ...structuredClone(preview), ticket }
  }
  propose(ticket: string) {
    const plan = this.#plans.get(ticket)
    if (!plan || Date.now() >= plan.expires) {
      this.#plans.delete(ticket)
      throw new TypeError('未知或已过期的预检凭证')
    }
    const current = this.preview(plan.request.proposal)
    if (!sameDirectorData(current.target, plan.request.target)) throw new TypeError('预检前缀已过期，请重新预检')
    plan.proposed = true
    return { ticket, status: 'awaiting-player-confirmation' as const }
  }
  /** Only available through the native Host owner, not to the proposing Cordis service. */
  static hasDraft(service: RuntimeDirector, ticket: string) {
    const plan = service.#plans.get(ticket)
    if (!plan || Date.now() >= plan.expires) {
      service.#plans.delete(ticket)
      return false
    }
    return true
  }
  static reviews(service: RuntimeDirector) {
    const now = Date.now()
    for (const [ticket, plan] of service.#plans) if (plan.expires <= now) service.#plans.delete(ticket)
    return [...service.#plans.entries()].flatMap(([ticket, plan]) =>
      plan.proposed
        ? [
            {
              ticket,
              expires: plan.expires,
              requestId: plan.request.proposal.id,
              summary: structuredClone(plan.summary),
              target: structuredClone(plan.request.target),
            },
          ]
        : [],
    )
  }
  /** Discard an uncommitted plan without modifying the world. */
  static withdraw(service: RuntimeDirector, ticket: string): boolean {
    return service.#plans.delete(ticket)
  }
  /** A closure held by the Host; not part of the Cordis Agent interface. */
  static take(service: RuntimeDirector, ticket: string): DirectorCommitRequest {
    const plan = service.#plans.get(ticket)
    if (!plan?.proposed || Date.now() >= plan.expires) throw new TypeError('提案尚未提交预检，或已失效')
    return structuredClone(plan.request)
  }
  static finish(service: RuntimeDirector, ticket: string) {
    service.#plans.delete(ticket)
  }
}
