import { scriptedSend, type ScriptedPeer } from '../scripted-model/decision.ts'
import { toolProtocolMode, type ModelDispatch, type ToolProtocolMode } from '../chat/turn-proposal.ts'
import { ToolProtocolError } from '../chat/provider.ts'
import { ChoiceSequence } from '../chat/tool-catalog.ts'
import { transportSend } from './transport.ts'
import {
  characterTurnCall,
  presetCall,
  presetContext,
  presetDisplay,
  presetOutput,
  type ChatCall,
  type ChatProvider,
  type RequestInspector,
} from '@perspectra/providers/chat'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import type { LlmInstance, LlmTransportInstance, SeamProvider } from '@perspectra/sdk'
import { prepareToolCall } from '../chat/character-turn-call.ts'
import {
  createRoleProviders,
  resolveRolePresets,
  llmTimeoutMs,
  type ChatObservers,
  type LlmSettings,
  type ModelOptions,
} from './role-providers.ts'

export { llmTimeoutMs, type ModelOptions } from './role-providers.ts'

type TurnRequest = Parameters<typeof characterTurnCall>[0]

/** Model calls with the player's presets and per-character connections. Assembled by the host, which holds both. */
export function officialLlmProvider(
  options: ModelOptions &
    ChatObservers & {
      readonly scriptedPeer?: ScriptedPeer
      readonly settings: LlmSettings
      readonly inspector: RequestInspector
      readonly cachedQueries?: ChatCall['tools']
      readonly transport?: {
        readonly id: string
        readonly instance: LlmTransportInstance
        readonly combineSignals?: (signals: AbortSignal[]) => AbortSignal
        readonly failure: (characterId: string, error: unknown) => void
      }
    },
): SeamProvider<LlmInstance> {
  return {
    id: 'official-llm',
    version: '1.0.0',
    open: async world => {
      const { cast } = world
      const menus = new Map<string, ChoiceSequence>()
      const negotiated = new Map<string, ToolProtocolMode>()
      const connectionFor = (id: string) => options.models.characters[id]?.decision ?? options.models.default.decision
      const transport = options.transport
      const scripted = options.scriptedPeer
      if (scripted && transport?.id !== 'lens-scripted-transport') throw new TypeError('仅支持隔离的本地测试通道。')
      const models = transport
        ? undefined
        : createRoleProviders(
            options,
            options.settings,
            cast.characterIds.map(actorId => ({ actorId })),
            options.inspector,
            options.onCall,
            options.onRoleCall,
            options.onAttempt,
            options.epoch,
          )
      const portrayal =
        models ??
        resolveRolePresets(
          options,
          cast.characterIds.map(actorId => ({ actorId })),
        )
      const sendFor = (characterId: string) =>
        transport
          ? transportSend({
              ...transport,
              inspector: options.inspector,
              timeoutMs: llmTimeoutMs(options, options.settings),
              onCall: observation => {
                options.onCall(observation)
                options.onRoleCall(characterId, observation)
              },
            })
          : undefined
      const providerFor = (characterId: string): ChatProvider => {
        const provider = models?.byCharacter.get(characterId)
        if (!provider) throw new TypeError('当前角色没有可调用的预设配置。')
        return provider
      }
      const prepare = async (
        characterId: string,
        request: Parameters<NonNullable<LlmInstance['prepare']>>[1],
        signal: AbortSignal,
        trial?: ToolProtocolMode,
      ) => {
        if (!transport) providerFor(characterId)
        const preset = portrayal.presets.get(characterId)
        if (!preset) throw new TypeError('当前角色没有可调用的预设配置。')
        let projected = await presetContext(request as TurnRequest, preset, cast.playerId, signal)
        const locationId = (projected.context.scene as WorldJsonObject | undefined)?.locationId
        const connection = connectionFor(characterId)
        const mode =
          !scripted && (transport?.id === 'lens-scripted-transport' || (transport && !connection.toolProtocolMode))
            ? 'legacy_single'
            : (trial ?? negotiated.get(characterId) ?? toolProtocolMode(connection.toolProtocolMode))
        if (mode === 'legacy_single') {
          // A single decision has no query tools or batch budget.
          const {
            turnQueries: _queries,
            turnLimits: _limits,
            remainingReadSteps: _reads,
            ...context
          } = projected.context
          projected = { ...projected, context }
        }

        const strict =
          transport && !scripted
            ? mode !== 'batch_single' && transport.instance.schemaMode !== 'gateway'
            : !transport &&
              mode === 'legacy_single' &&
              models!.protocols.get(characterId) === 'google' &&
              (!options.epoch || !!options.epoch.automatic)
        const numbered = !transport && !!options.epoch && !options.epoch.automatic
        const sequence = menus.get(characterId) ?? new ChoiceSequence()
        const window = prepareToolCall(
          {
            ...projected,
            toolProtocolMode: transport && !scripted && mode !== 'batch_single' ? 'legacy_single' : mode,
          },
          sequence,
          {
            frozen:
              numbered || (!transport && mode !== 'legacy_single' && options.epoch?.automatic?.(characterId) === true),
            ...((!transport || scripted) &&
              mode !== 'legacy_single' &&
              options.cachedQueries && { cachedQueries: options.cachedQueries }),
            strict,
            numbered,
          },
        )
        if (window.catalog?.bindings) menus.set(characterId, sequence)
        else if (projected.canPerform ?? !projected.continuation) sequence.withdraw()
        const prepared = presetCall(window, preset, projected, cast.playerName, {
          character: cast.characterNames.get(characterId) ?? characterId,
          scene: cast.locationNames.get(String(locationId)) ?? String(locationId ?? ''),
        })
        if (transport && prepared.inspection)
          prepared.inspection.preset = {
            origin: (portrayal as ReturnType<typeof resolveRolePresets>).origins.get(characterId)!,
            value: preset,
          }
        return prepared
      }
      const instance: LlmInstance = {
        prepare,
        send: async (characterId, call, request, signal, dispatch?: ModelDispatch) => {
          let raw
          if (scripted && call.purpose !== 'reflection') {
            raw = await scriptedSend(
              scripted,
              characterId,
              call as ChatCall,
              request.context,
              signal,
              portrayal.presets.get(characterId)?.prompt,
              dispatch,
            )
          } else if (transport) {
            raw = await sendFor(characterId)!(
              characterId,
              call as ChatCall,
              portrayal.presets.get(characterId)!,
              signal,
              dispatch?.check,
            )
          } else {
            const prepared = call as ChatCall
            try {
              raw = await providerFor(characterId).decide(prepared, signal, dispatch)
            } catch (error) {
              signal.throwIfAborted()
              if (
                !(error instanceof ToolProtocolError) ||
                !dispatch?.retryProtocol ||
                !prepared.toolProtocolMode ||
                prepared.formatRepair ||
                connectionFor(characterId).toolProtocolMode !== undefined
              )
                throw error
              const next = prepared.toolProtocolMode === 'native_multi' ? 'batch_single' : 'legacy_single'
              const retry = await prepare(characterId, request, signal, next)
              if (!dispatch.retryProtocol(retry, () => negotiated.set(characterId, next))) throw error
              return undefined
            }
          }
          if (call.purpose === 'reflection') return raw
          return presetOutput(
            raw as WorldJsonValue,
            portrayal.presets.get(characterId)!,
            signal,
            request.context.expressionPolicy as WorldJsonObject | undefined,
            options.settings.publicationCharacters,
          )
        },
        promptText: characterId => portrayal.presets.get(characterId)?.prompt ?? '',
        ...([...portrayal.presets.values()].some(p =>
          p.textRules?.some(rule => rule.enabled && rule.stage === 'display'),
        )
          ? { display: async <T>(view: T) => (await presetDisplay(view as never, portrayal.presets)) as T }
          : {}),
        ...(transport
          ? { close: async () => transport.instance.close?.() }
          : {
              dispatch: (
                request: Parameters<NonNullable<LlmInstance['dispatch']>>[0],
                profile: WorldJsonObject,
                signal: AbortSignal,
              ) => models!.shared.dispatch(request, profile as never, signal),
            }),
      }
      return instance
    },
  }
}
