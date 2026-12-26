import { executionInstruction } from '@perspectra/providers/chat'
import { characterExecutionResult } from './execution-feedback.ts'
import { isMessageAction, mergeKnownStatus, type RulebookEvent } from '@perspectra/sdk/contracts'
import type { MemoryRequest } from '@perspectra/sdk'
import type { CharacterTurnRequest } from '@perspectra/core'
import type { CharacterId, WorldAddress, WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  RulebookRegistry,
  type RulebookResolution,
  type RulebookResolutionContext,
  type RulebookResolver,
} from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import { ActivitiesRuntime } from './activities-runtime.ts'
import { AutonomyRuntime } from './autonomy-runtime.ts'
import { CommunicationRuntime } from './communication-runtime.ts'
import type { PackModules } from './pack-modules.ts'
import type { StatusRuntime } from './status-runtime.ts'
import { KNOWN_STATUS_NOTE, publicStatusChanges } from '../gameplay/status-state.ts'

/** The events that place a character, which `StatusState.known` reads for statuses limited to locations. */
const LOCATION_EVENTS: readonly string[] = ['character.created', 'character.upsert', 'character.moved']

/** Host rule and context projections over already assembled execution adapters. No mechanism selection. */
export class WorldAdapters {
  native: import('../gameplay/gameplay-runtime.ts').GameplayRuntime | undefined
  activity: ActivitiesRuntime | undefined
  modules: PackModules | undefined
  autonomy: AutonomyRuntime | undefined
  communication: CommunicationRuntime | undefined
  pacing: import('./pacing-runtime.ts').PacingRuntime | undefined
  status: StatusRuntime | undefined

  constructor(
    private readonly world: {
      readonly address: WorldAddress
      readonly playerId: CharacterId
      readonly worldPath: string
      readonly coreRules: () => RulebookRegistry
    },
  ) {}

  known(events: readonly RulebookEvent[], actorId: string) {
    return mergeKnownStatus(this.status?.known(events, actorId) ?? [], this.native?.known(events, actorId) ?? [])
  }

  /** Apply the role last, whether gameplay is handled by the foreground activity or the ordinary world. */
  rulebooks(worldPath: string, includeGameplay = true): RulebookRegistry {
    const address = this.world.address
    const core = this.communication?.registry() ?? this.world.coreRules()
    const native = includeGameplay ? this.native : undefined
    if (!this.status && !this.activity && !this.autonomy && !native) return core
    const rules = core.resolve('builtin:speak-move', 2, 'host', address)
    const base = this.status?.resolver(rules, worldPath, address, this.world.playerId) ?? rules
    const permissions = (ordinary: RulebookResolver) => {
      const selected =
        this.activity
          ?.rulebooks(base, includeGameplay, ordinary)
          .resolve('builtin:speak-move', 2, 'activities', address) ?? ordinary
      return (
        this.autonomy?.rulebooks(selected).resolve('builtin:speak-move', 2, 'role-permissions', address) ?? selected
      )
    }
    const registry = new RulebookRegistry()
    registry.register('builtin:speak-move', 2, native ? native.resolver(base, { permissions }) : permissions(base))
    return registry
  }

  /** What this character knows of the pack's state and author knowledge, ahead of a decision. */
  statusContext<T extends MemoryRequest>(request: T, characterId: string): T {
    if (this.status) {
      const store = new WorldStore(this.world.worldPath)
      let events
      try {
        events = store.readEventsRange(this.world.address, 0, store.head(this.world.address).headSeq, [
          'status.updated',
          'action.resolved',
          ...LOCATION_EVENTS,
        ])
      } finally {
        store.close()
      }
      const updates = events.filter(event => event.eventType === 'status.updated')
      // A status shown only at some locations needs to know where she is now.
      const known = this.status.known(
        events.filter(event => event.eventType !== 'action.resolved'),
        characterId,
      )
      const statusChanges = publicStatusChanges(this.status, updates, events, characterId, known)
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
    return request
  }

  projectContext(context: WorldJsonObject, canPerform: boolean): WorldJsonObject {
    const activityContext = this.activity?.projectContext(context, canPerform) ?? context
    const projected = this.communication
      ? { ...activityContext, communicationInstruction: this.communication.instruction }
      : activityContext
    const character = context.character as WorldJsonObject | undefined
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
