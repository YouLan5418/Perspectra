import { brandId, type StatusTruth, type WorldAddress, type WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  currentLocation,
  currentSceneStates,
  interactionFacts,
  MAX_CONTAINER_DEPTH,
  type ObjectAccess,
  type ObjectParent,
  worldFactIndex,
  type CompiledWorldManifest,
  type RulebookEvent,
} from '@perspectra/core/kernel'
import { activityProgress, characterVisibleItems, SceneDecisionService } from '@perspectra/core'
import { WorldStore, CharacterRuntimeAvailabilityService, type ComponentTarget } from '@perspectra/core/store'

export interface GameplayObject {
  readonly parent: ObjectParent
  readonly access?: ObjectAccess
  readonly templateId?: string
}

/** 保持旧世界视图的字段不变，组件视野独立沿父链检查。透明仅授予视野。 */
export function componentVisibility(
  object: (id: string) => GameplayObject | undefined,
  observerId: string,
  locationId: string | undefined,
  mode: 'visible' | 'reachable' = 'visible',
) {
  return (target: ComponentTarget) => {
    let parent: ObjectParent = target
    for (let depth = 0; parent.kind === 'entity'; depth++) {
      if (depth > MAX_CONTAINER_DEPTH) return false
      const entity = object(parent.id)
      if (!entity || (depth && !entity.access?.open && !(mode === 'visible' && entity.access?.transparent)))
        return false
      parent = entity.parent
    }
    return parent.kind === 'location' ? parent.id === locationId : parent.id === observerId
  }
}

/** Anything that can fold status truth from a prefix. */
export interface StatusTruthReader {
  truth(events: readonly RulebookEvent[]): StatusTruth
}

/** Status policy sees only the actor's own or grounded reachable items, never another holder's inventory. */
export function statusPlaceView(
  events: readonly RulebookEvent[],
  actorId: string,
  entityIds: readonly string[],
): WorldJsonObject {
  const facts = worldFactIndex(events)
  const locationId = facts.location(actorId) ?? null
  return {
    locationId,
    items: entityIds.flatMap(id => {
      const item = facts.object(id)
      return item && facts.isObjectReachableBy(actorId, id, [])
        ? [{ entityId: id, kind: item.kind, holderId: item.holderId, locationId: item.locationId }]
        : []
    }),
  }
}

/** A mounted Host lends its world-scoped readers. Standalone projections own temporary ones. */
export function withSceneDecisions<T>(
  source: string | SceneDecisionService,
  work: (scene: SceneDecisionService) => T,
): T {
  if (typeof source !== 'string') return work(source)
  const store = new WorldStore(source),
    availability = new CharacterRuntimeAvailabilityService(source)
  try {
    return work(new SceneDecisionService(store, availability))
  } finally {
    availability.close()
    store.close()
  }
}

/** Actor-scoped facts from the same candidate prefix; never a global inventory.
 * Shared by activity and status script hooks as their `world` argument. */
export function actorWorldView(
  source: string | SceneDecisionService,
  address: WorldAddress,
  manifest: CompiledWorldManifest,
  events: readonly RulebookEvent[],
  actorId: string,
  asOfWorldSeq: number | undefined,
): WorldJsonObject {
  if (asOfWorldSeq === undefined) throw new TypeError('活动世界视图缺少提交前缀')
  const actor = brandId(actorId, 'CharacterId')
  const scene = withSceneDecisions(source, service => service.decideFromEvents(address, actor, events, asOfWorldSeq))
  return {
    locationId: currentLocation(events, actorId) ?? null,
    arrivedAtSeq: arrivedAtSeq(events, actorId),
    characterIds: [...scene.observerIds],
    items: characterVisibleItems(manifest, events, actor, scene.observerIds),
  }
}

/** Core physical input for trusted gameplay computation. Contains no cognition or private status values. */
export function gameplayWorldView(
  source: string | SceneDecisionService,
  address: WorldAddress,
  manifest: CompiledWorldManifest,
  events: readonly RulebookEvent[],
  actorId: string,
): WorldJsonObject {
  const head = events.reduce((max, event) => Math.max(max, Number((event as { seq?: number }).seq ?? 0)), 0)
  const world = actorWorldView(source, address, manifest, events, actorId, head)
  const state = [...activityProgress(events).values()].find(
    value => value.game.active && value.participants.includes(actorId),
  )
  const facts = interactionFacts(events)
  const sceneIds = new Map<string, string[]>()
  for (const scene of currentSceneStates(events)) {
    if (scene.lifecycle !== 'active') continue
    for (const id of scene.participantIds) {
      const membership = sceneIds.get(id)
      if (membership) membership.push(scene.sceneId)
      else sceneIds.set(id, [scene.sceneId])
    }
  }
  const present = new Set([actorId, ...(world.characterIds as string[])])
  const holders = new Set(state?.participants.filter(id => present.has(id)))
  return {
    ...world,
    characters: Object.fromEntries(
      manifest.characters.map(row => [
        row.characterId,
        {
          locationId: facts.location(row.characterId) ?? null,
          lifecycle: facts.lifecycle(row.characterId) ?? 'active',
          sceneIds: sceneIds.get(row.characterId) ?? [],
        },
      ]),
    ),
    participantHeldItems: holders.size
      ? manifest.entities.flatMap(({ entityId }) => {
          const holderId = facts.entity(entityId)?.holderId
          return holderId && holders.has(holderId) ? [{ entityId, holderId }] : []
        })
      : [],
  }
}

/** Where in history the actor last moved: lets a hook tell a fresh arrival from staying put. 0 if she never moved.
 * Committed events carry their seq; an uncommitted draft counts by its position in the prefix. */
function arrivedAtSeq(events: readonly RulebookEvent[], actorId: string): number {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    const data = event.data as { characterId?: unknown } | null
    if (event.eventType === 'character.moved' && data?.characterId === actorId) {
      const seq = (event as { seq?: unknown }).seq
      return typeof seq === 'number' ? seq : i + 1
    }
  }
  return 0
}

/** One committed prefix read once and shared by every activity in a single views() or autoStart() pass.
 * Actor views and status truth are computed on first use, so activities that need neither pay nothing. */
export interface ActivityWorld {
  readonly headSeq: number
  readonly events: readonly RulebookEvent[]
  readonly manifest: CompiledWorldManifest
  worldView(actorId: string): WorldJsonObject
  truth(status: StatusTruthReader | undefined): StatusTruth | null
}
export function readActivityWorld(worldPath: string, address: WorldAddress): ActivityWorld {
  const store = new WorldStore(worldPath)
  let headSeq: number, events: readonly RulebookEvent[], manifest: CompiledWorldManifest
  try {
    headSeq = store.head(address).headSeq
    events = store.readEvents(address, headSeq)
    manifest = store.readManifest(address)!.manifest as CompiledWorldManifest
  } finally {
    store.close()
  }
  return activityWorldFromEvents(worldPath, address, headSeq, events, manifest)
}

/** Share only this presentation pass's committed history; authorized actor views remain separately projected. */
export function activityWorldFromEvents(
  source: string | SceneDecisionService,
  address: WorldAddress,
  headSeq: number,
  events: readonly RulebookEvent[],
  manifest: CompiledWorldManifest,
): ActivityWorld {
  const views = new Map<string, WorldJsonObject>()
  const truths = new Map<StatusTruthReader | undefined, StatusTruth | null>()
  return {
    headSeq,
    events,
    manifest,
    worldView(actorId) {
      if (!views.has(actorId)) views.set(actorId, actorWorldView(source, address, manifest, events, actorId, headSeq))
      // Script hooks receive their own copy, as with a fresh read.
      return structuredClone(views.get(actorId)!)
    },
    truth(status) {
      if (!truths.has(status)) truths.set(status, status?.truth(events) ?? null)
      return structuredClone(truths.get(status)!)
    },
  }
}
