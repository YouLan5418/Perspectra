import type { SceneDecisionService, WorldApplication } from '@perspectra/core'
import type { RulebookEvent } from '@perspectra/core/kernel'
import type { WorldInstanceScope } from '@perspectra/core/runtime'
import type { ReflectionConfig } from '@perspectra/providers/mind'
import { bindNativeGameplay, type ActivityInstance } from '@perspectra/sdk'
import {
  hashWorldJson,
  knownStatusView,
  isJsonObject,
  MESSAGE_DEFINITION_ID,
  statusOperationId,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import { ActivityStateRules } from '../gameplay/activity-state.ts'
import { autonomyCatalog } from '../gameplay/autonomy-state.ts'
import { validateStatusTriggers } from '../gameplay/status-trigger.ts'
import { validateStateReferences } from '../gameplay/state-bindings.ts'
import { createGameplayRuntime } from '../gameplay/index.ts'
import { gameplayWorldView } from '../gameplay/world-view.ts'
import type { GameplayRuntimeOptions } from '../gameplay/gameplay-runtime.ts'
import { availableGameplayServices } from '../gameplay/required-services.ts'
import { ActivitiesRuntime } from './activities-runtime.ts'
import { AutonomyRuntime } from './autonomy-runtime.ts'
import { CommunicationRuntime } from './communication-runtime.ts'
import { PacingRuntime } from './pacing-runtime.ts'
import { StatusRuntime } from './status-runtime.ts'
import type { WorldAdapters } from './world-adapters.ts'
import type { PreparedWorld } from './world-preparation.ts'
import type { OpenedMechanisms } from './world-providers.ts'

/** Apply the same operation ownership, grants and state links before a cold upgrade and at mount. */
export function prepareOperationDeclarations(
  operations: WorldAdapters['operations'],
  pack: PreparedWorld['pack'],
  generated: PreparedWorld['generated'],
  status: Pick<StatusRuntime, 'statuses' | 'operations'> | undefined,
  playerId: WorldAdapters['world']['playerId'],
  communication: boolean,
  activitySource: PreparedWorld['sources']['activitySource'],
  entries: readonly Pick<ActivityInstance, 'key' | 'definition' | 'phases' | 'settle'>[],
) {
  const nativeIds = new Set(generated?.gameplay.flatMap(module => module.operations.map(operation => operation.id)))
  // Mirrors of generated handlers share their native entry. Legacy controls keep their own rulebook.
  for (const op of status?.operations ?? []) {
    const id = statusOperationId(op.id)
    if (!nativeIds.has(id))
      operations.delegate({ id, label: op.label, kind: 'status', version: 1, owner: 'status', ownerVersion: '1' })
  }
  if (communication && !operations.known(MESSAGE_DEFINITION_ID) && !nativeIds.has(MESSAGE_DEFINITION_ID))
    operations.delegate({
      id: MESSAGE_DEFINITION_ID,
      label: '发送消息',
      kind: 'interaction',
      version: 1,
      owner: 'communication',
      ownerVersion: '1',
    })
  const nativeActivities = new Set(generated?.gameplay.flatMap(module => (module.activities ?? []).map(a => a.key)))
  // A generated activity can be installed without a matching gameplay module. Its source still owns the bindings.
  const sourcesByKey = new Map(activitySource?.entries.map(entry => [entry.key, entry]))
  for (const entry of entries) {
    const definition = entry.definition
    const source = sourcesByKey.get(entry.key)
    if (source && 'activity' in source && isJsonObject(definition)) {
      const original = source.activity.definition.bindings
      const selected = (definition as WorldJsonObject).bindings
      if (
        (original !== undefined || selected !== undefined) &&
        hashWorldJson('activity-bindings', original === undefined ? [] : original) !==
          hashWorldJson('activity-bindings', selected === undefined ? [] : selected)
      )
        throw new TypeError('GAMEPLAY_BINDING_MISMATCH: ' + entry.key)
    }
    if (!isJsonObject(definition) || !Array.isArray(definition.operations)) continue
    if (definition.bindings !== undefined && !nativeActivities.has(entry.key)) {
      const rules = new ActivityStateRules(definition, playerId, entry.key, entry.phases)
      if (rules.bindings.length) operations.mountActivity(entry.key, rules, entry.settle?.bind(entry))
    }
    for (const op of definition.operations) {
      if (!isJsonObject(op) || typeof op.id !== 'string' || typeof op.label !== 'string') continue
      const id = 'activity:' + entry.key + ':' + op.id
      if (!nativeIds.has(id))
        operations.delegate({ id, label: op.label, kind: 'activity', version: 1, owner: entry.key, ownerVersion: '1' })
    }
  }

  for (const definition of generated?.gameplay ?? [])
    operations.validateRestrictions(definition, id => nativeIds.has(id))

  if (pack.operationGrants) {
    operations.configureGrants(pack.operationGrants)
    operations.validateGrants(nativeIds)
  }
  validateStateReferences(generated?.gameplay ?? [], status?.statuses ?? [], {
    scriptDefinitions: generated?.scriptDefinitions,
    scriptEntry: pack.scripts?.gameplay.entry,
  })
}

/** Validate declarations before capability attachment or Genesis. Bind status only after devices are ready. */
export function prepareGameplayAdapters(
  gameplay: WorldAdapters,
  { pack, compiled, generated, modules, recovered, initializing, sources }: PreparedWorld,
  opened: OpenedMechanisms,
  reflection: ReflectionConfig,
) {
  const { address, playerId, coreRules } = gameplay.world
  gameplay.communication =
    opened.communication?.definition === undefined
      ? undefined
      : new CommunicationRuntime(
          opened.communication,
          compiled.manifest,
          coreRules().resolve('builtin:speak-move', 2, 'communication', address),
          (events, actorId) =>
            gameplay.status || gameplay.native
              ? (knownStatusView(gameplay.known(events, actorId), actorId) as unknown as WorldJsonObject)
              : {},
        )
  gameplay.autonomy =
    sources.autonomySource === undefined
      ? undefined
      : new AutonomyRuntime(
          opened.autonomy!,
          autonomyCatalog(sources.autonomySource, opened.activities),
          String(playerId),
        )
  const status =
    sources.statusSource === undefined
      ? undefined
      : new StatusRuntime(
          opened.status!,
          pack.content.characters.map(character => character.characterId),
          pack.content.entities ?? [],
          pack.content.locations.map(location => location.locationId),
        )
  const operations = gameplay.operations
  prepareOperationDeclarations(
    operations,
    pack,
    generated,
    status,
    playerId,
    !!gameplay.communication,
    sources.activitySource,
    opened.activities?.entries ?? [],
  )
  validateStatusTriggers(
    gameplay.autonomy?.roles ?? [],
    [...(status?.statuses ?? []), ...(generated?.gameplay.flatMap(def => def.states ?? []) ?? [])],
    { provider: status },
  )
  if (modules && status) {
    modules.describe(status)
    for (const op of status.operations) if (modules.has(op.id)) operations.markExternal(statusOperationId(op.id))
  }
  // On a marked first open, native and legacy state can be two separate commits. ensureInitial below
  // validates their combined snapshot, including any already committed native keys.
  if (recovered && initializing === 'activated' && recovered.manifest.contentPack?.packHash !== pack.packHash)
    throw new Error('初始化中的世界须使用创建时的世界包。')
  if (recovered && !initializing) status?.validateRecovered(recovered.events)
  for (const trigger of reflection.triggers)
    if (trigger.kind === 'beat' && !opened.pacing?.beats.includes(trigger.key!))
      throw new TypeError('认知反思引用了未声明的剧情节拍：' + trigger.key)
  gameplay.modules = modules
  return status
}

/** A marked first open can resume between the native and legacy commits. */
export async function initializeGameplay(
  gameplay: WorldAdapters,
  generated: PreparedWorld['generated'],
  opened: OpenedMechanisms,
  {
    application,
    scenes,
    drawRandom,
    initializationRandom,
    ...execution
  }: Required<Pick<GameplayRuntimeOptions, 'engine' | 'scope' | 'validatePresentation'>> & {
    application: WorldApplication
    scenes: SceneDecisionService
    drawRandom: () => number
    initializationRandom?: () => number
  },
) {
  const { address, playerId, worldPath } = gameplay.world
  const { dice } = opened
  const status = gameplay.status
  const operations = execution.scope.own('instance:operations', gameplay.operations, () =>
    gameplay.operations.dispose(),
  )
  if (generated?.gameplay.length || operations.hasGrants || operations.hasBindings) {
    const communication = gameplay.communication
    const native = await createGameplayRuntime(application, {
      ...execution,
      operations,
      projectWorld: (events, actorId) => gameplayWorldView(scenes, address, gameplay.world.manifest, events, actorId),
      activityPolicy: (key, state, actor, events) =>
        gameplay.activity?.operationPolicy(key, state, actor, events, gameplay.world.manifest),
      address,
      ...(communication
        ? {
            messageChannel: {
              contacts: (events, actorId) => communication.activeContacts(events, actorId),
              resolve: context =>
                gameplay
                  .rulebooks(worldPath, false)
                  .resolve('builtin:speak-move', 2, 'gameplay-message', address)
                  .resolve(context),
            },
          }
        : {}),
      availableServices: availableGameplayServices(opened),
      ...(status
        ? {
            sharedStatus: status,
            projectKnownStatus: (events: readonly RulebookEvent[], actorId: string) =>
              knownStatusView(gameplay.known(events, actorId), actorId) as unknown as WorldJsonObject,
          }
        : {}),
      ...(initializationRandom ? { drawRandom: initializationRandom } : {}),
      rollDice: expression => {
        if (!dice) throw new TypeError('当前组合没有骰子机制')
        return dice.roll(expression, drawRandom)
      },
    })
    gameplay.native = native
    for (const definition of generated?.gameplay ?? [])
      native.register(
        generated!.scriptDefinitions.has(definition) ? definition : bindNativeGameplay(definition, opened),
        generated!.configs.get(definition) ?? {},
      )
  }
  if (gameplay.native) {
    await gameplay.native.initialize()
    if (status) status.native = gameplay.native
  } else operations.seal()
  await status?.ensureInitial(
    worldPath,
    address,
    playerId,
    generated?.gameplay.flatMap(def => def.states?.map(state => state.key) ?? []) ?? [],
  )
}

/** Activities see both initial states. The event reader resolves lazily after world events have mounted. */
export function mountActivitiesAndPacing(
  gameplay: WorldAdapters,
  { activities, dice, pacing }: OpenedMechanisms,
  {
    scope,
    scenes,
    activitiesId,
    isCoreError,
    eventTables,
    witnessedRules,
    drawRandom,
  }: {
    scope: WorldInstanceScope
    scenes: SceneDecisionService
    activitiesId: string | undefined
    isCoreError: (error: unknown) => boolean
    eventTables: readonly string[] | undefined
    witnessedRules: (actor: string, through: number) => string[]
    drawRandom: () => number
  },
) {
  const { address, playerId, worldPath, coreRules } = gameplay.world
  const { status, native, modules } = gameplay
  if (activities) {
    const activity = ActivitiesRuntime.open(
      activities,
      worldPath,
      address,
      playerId,
      status,
      coreRules(),
      dice,
      activitiesId,
      isCoreError,
      native,
      key => (eventTables?.includes(key) ? witnessedRules : undefined),
      drawRandom,
      scenes,
    )
    if (activity) {
      gameplay.activity = scope.own('instance:activitiesRuntime', activity, () => activity.close())
      if (modules)
        activity.setActionResolver((context, adjudicate) =>
          modules.resolveAction(context, worldPath, address, activity.signal, adjudicate),
        )
    }
  }
  if (pacing && (pacing.managedActivities.length || pacing.beats.length || pacing.worldEvents?.length))
    gameplay.pacing = new PacingRuntime({
      mechanism: pacing,
      drawRandom,
      worldPath,
      address,
      playerId: String(playerId),
      activities: gameplay.activity,
      status,
      ...(native ? { nativeTruth: events => native.truth(events) } : {}),
    })
}
