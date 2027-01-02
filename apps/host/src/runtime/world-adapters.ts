import { OperationRegistry } from '../gameplay/operation-registry.ts'
import { executionInstruction } from '@perspectra/providers/chat'
import { characterExecutionResult } from './execution-feedback.ts'
import { isMessageAction, MESSAGE_DEFINITION_ID, mergeKnownStatus, type RulebookEvent } from '@perspectra/sdk/contracts'
import type { MemoryRequest } from '@perspectra/sdk'
import type { CharacterTurnRequest } from '@perspectra/core'
import type { CharacterId, WorldAddress, WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  RulebookRegistry,
  type RulebookResolution,
  type RulebookResolutionContext,
  type RulebookResolver,
} from '@perspectra/core/kernel'
import { ActivitiesRuntime } from './activities-runtime.ts'
import { AutonomyRuntime } from './autonomy-runtime.ts'
import { CommunicationRuntime } from './communication-runtime.ts'
import type { PackModules } from './pack-modules.ts'
import type { StatusRuntime } from './status-runtime.ts'
import { KNOWN_STATUS_NOTE, publicStatusChanges } from '../gameplay/status-state.ts'
import { PublicStatusBaseline } from '../gameplay/status-window.ts'

/** Host rule and context projections over already assembled execution adapters. No mechanism selection. */
export class WorldAdapters {
  readonly operations: OperationRegistry
  readonly #publicBaseline = new PublicStatusBaseline()
  native: import('../gameplay/gameplay-runtime.ts').GameplayRuntime | undefined
  activity: ActivitiesRuntime | undefined
  modules: PackModules | undefined
  autonomy: AutonomyRuntime | undefined
  communication: CommunicationRuntime | undefined
  pacing: import('./pacing-runtime.ts').PacingRuntime | undefined
  status: StatusRuntime | undefined

  constructor(
    readonly world: {
      readonly manifest: import('@perspectra/core/kernel').CompiledWorldManifest
      readonly address: WorldAddress
      readonly playerId: CharacterId
      readonly worldPath: string
      readonly statusHistory: () => readonly RulebookEvent[]
      readonly coreRules: () => RulebookRegistry
    },
  ) {
    this.operations = new OperationRegistry(world.manifest)
  }

  known(events: readonly RulebookEvent[], actorId: string) {
    if (!this.status) return this.native?.known(events, actorId) ?? []
    const legacy = this.status.known(events, actorId)
    return this.native ? mergeKnownStatus(legacy, this.native.known(events, actorId)) : legacy
  }

  knownComponents(events: readonly RulebookEvent[], actorId: string) {
    return this.native?.knownComponents(events, actorId) ?? []
  }

  rulebooks(worldPath: string, includeGameplay = true): RulebookRegistry {
    const { address, playerId } = this.world
    const native = includeGameplay ? this.native : undefined
    if (!this.status && !this.activity && !this.autonomy && !native)
      return this.communication?.registry() ?? this.world.coreRules()

    const resolve = (registry: RulebookRegistry, source: string) =>
      registry.resolve('builtin:speak-move', 2, source, address)
    const core = this.communication?.resolver() ?? resolve(this.world.coreRules(), 'host')
    const base = this.status?.resolver(core, worldPath, address, playerId) ?? core

    // 活动按前缀选择自己的策略或普通玩法，角色权限始终在最外层。
    // 原生玩法需要标记最终的解析器，直接复用提供它的注册表。
    let outer: RulebookRegistry | undefined
    const permissions = (ordinary: RulebookResolver) => {
      let selected = ordinary
      if (this.activity) {
        outer = this.activity.rulebooks(base, includeGameplay, ordinary)
        selected = resolve(outer, 'activities')
      }
      if (this.autonomy) {
        outer = this.autonomy.rulebooks(selected)
        selected = resolve(outer, 'role-permissions')
      }
      return selected
    }
    const resolver = native ? native.resolver(base, { permissions }) : permissions(base)
    if (outer) return outer
    const registry = new RulebookRegistry()
    registry.register('builtin:speak-move', 2, resolver)
    return registry
  }

  /** What this character knows of the pack's state and author knowledge, ahead of a decision. */
  statusContext<T extends MemoryRequest>(request: T, characterId: string): T {
    const events = this.status || this.native ? this.world.statusHistory() : undefined
    if (this.status && events) {
      const known = this.status.known(events, characterId)
      const statusChanges = publicStatusChanges(
        this.status,
        this.#publicBaseline.read(events, characterId),
        characterId,
        known,
      )
      request = {
        ...request,
        context: {
          ...request.context,
          knownStatus: known as unknown as WorldJsonObject[],
          knownStatusNote: KNOWN_STATUS_NOTE,
          ...(statusChanges.length ? { statusChanges: statusChanges as unknown as WorldJsonObject[] } : {}),
        },
      }
    }
    if (events) {
      const knownComponents = this.knownComponents(events, characterId)
      if (knownComponents.length) {
        request = {
          ...request,
          context: {
            ...request.context,
            knownComponents: knownComponents as unknown as WorldJsonObject[],
          },
        }
      }
    }
    return request
  }

  projectContext(context: WorldJsonObject, canPerform: boolean): WorldJsonObject {
    const activityContext = this.activity?.projectContext(context, canPerform) ?? context
    const character = context.character as WorldJsonObject | undefined
    const projected =
      this.communication &&
      (typeof character?.characterId !== 'string' ||
        this.operations.granted(character.characterId, MESSAGE_DEFINITION_ID))
        ? { ...activityContext, communicationInstruction: this.communication.instruction }
        : activityContext
    const blocked =
      typeof character?.characterId === 'string' ? this.modules?.blockedWrites(character.characterId) : undefined
    const withReadiness = blocked?.operations.size
      ? { ...projected, externalCapabilityNotice: '你的部分外部工具暂时不能写入，等待核对；仅从当前候选动作中选择。' }
      : projected
    return this.autonomy?.roles.some(role => role.characterId === character?.characterId)
      ? {
          ...withReadiness,
          autonomy: {
            instruction: this.autonomy!.instruction,
          },
        }
      : withReadiness
  }

  /** The turn options that only exist when a pack has the module behind them. */
  turnOptions(worldPath: string) {
    return {
      ...(this.modules
        ? {
            resolveAction: (
              context: RulebookResolutionContext,
              signal: AbortSignal,
              adjudicate: () => RulebookResolution,
            ) => this.modules!.resolveAction(context, worldPath, this.world.address, signal, adjudicate),
          }
        : {}),
      ...(this.activity === undefined
        ? {}
        : {
            validateDecision: (decision: WorldJsonObject, request: CharacterTurnRequest) =>
              this.activity!.validateDecision(decision, request),
          }),
      executionInstruction,
      executionResult: (input: Parameters<typeof characterExecutionResult>[0]) =>
        isMessageAction(input.action.parameters) && this.communication !== undefined
          ? this.communication!.executionResult(input)
          : (this.status?.executionResult(input) ??
            (this.activity?.executionResult ?? characterExecutionResult)(input)),
    }
  }
}
