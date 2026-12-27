import type { WorldApplication } from '@perspectra/core'
import type { RulebookEvent } from '@perspectra/core/kernel'
import type { WorldInstanceScope } from '@perspectra/core/runtime'
import type { ReflectionConfig } from '@perspectra/providers/mind'
import { bindNativeGameplay } from '@perspectra/sdk'
import { knownStatusView, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { createGameplayRuntime } from '../gameplay/index.ts'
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
      : new AutonomyRuntime(opened.autonomy!, sources.autonomySource, String(playerId))
  const status =
    sources.statusSource === undefined
      ? undefined
      : new StatusRuntime(
          opened.status!,
          pack.content.characters.map(character => character.characterId),
          pack.content.entities ?? [],
          pack.content.locations.map(location => location.locationId),
        )
  const declaredStatusKeys = new Set(status?.statuses.map(definition => definition.key))
  for (const definition of generated?.gameplay ?? []) {
    const mirrorsStatus = generated?.scriptDefinitions.has(definition)
      ? pack.scripts?.gameplay.entry === 'scripts/status.js'
      : definition.statusPolicy !== undefined
    for (const { key } of definition.states ?? []) {
      if (declaredStatusKeys.has(key) && !mirrorsStatus) throw new TypeError('玩法状态键重复：' + key)
      declaredStatusKeys.add(key)
    }
  }
  for (const role of gameplay.autonomy?.roles ?? [])
    for (const trigger of role.triggers)
      if ('statusKey' in trigger && !declaredStatusKeys.has(trigger.statusKey))
        throw new TypeError('自主触发引用了未声明的状态：' + trigger.statusKey)
  if (modules && status) modules.describe(status)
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
    drawRandom,
    ...execution
  }: Required<Pick<GameplayRuntimeOptions, 'engine' | 'scope' | 'validatePresentation'>> & {
    application: WorldApplication
    drawRandom: () => number
  },
) {
  const { address, playerId, worldPath } = gameplay.world
  const { dice } = opened
  const status = gameplay.status
  if (generated?.gameplay.length) {
    const communication = gameplay.communication
    const native = await createGameplayRuntime(application, {
      ...execution,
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
            projectKnownStatus: (events: readonly RulebookEvent[], actorId: string) =>
              knownStatusView(gameplay.known(events, actorId), actorId) as unknown as WorldJsonObject,
          }
        : {}),
      rollDice: expression => {
        if (!dice) throw new TypeError('当前组合没有骰子机制')
        return dice.roll(expression, drawRandom)
      },
    })
    gameplay.native = native
    for (const definition of generated.gameplay)
      native.register(
        generated.scriptDefinitions.has(definition) ? definition : bindNativeGameplay(definition, opened),
        generated.configs.get(definition) ?? {},
      )
    await native.initialize()
    if (status) status.native = native
  }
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
    activitiesId,
    isCoreError,
    eventTables,
    witnessedRules,
    drawRandom,
  }: {
    scope: WorldInstanceScope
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
