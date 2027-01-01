import { isDeepStrictEqual } from 'node:util'
import { recordExecutionModelSend } from '@perspectra/core'
import type { CharacterTurnRequest } from '@perspectra/core'
import { isJsonObject } from '@perspectra/sdk/contracts'
import type { CharacterId, WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import type {
  DecisionInstance,
  KnowledgeInstance,
  LlmInstance,
  LlmTransportInstance,
  MemoryInstance,
  MemoryRequest,
  SeamProvider,
} from '@perspectra/sdk'
import { CharacterPresetError } from '@perspectra/core'
import type { CoreMemoryAdapter } from '@perspectra/memory-core'
import { CORE_MEMORY_ID, isContextForwarder } from '../official-bundle.ts'
import {
  forkSession,
  completeTurnTools,
  type ModelDispatch,
  type TurnSession,
  characterTurnCall,
  prepareCatalog,
  type ChatCall,
} from '@perspectra/providers/chat'
import { decideWithFormatRetry, ProtocolRetry, type FormatFailure } from './decision-format.ts'
import {
  callPluginAsync,
  callPluginForValue,
  callPluginForValueAsync,
  hostCallback,
  hostCapabilityAsync,
  invalidPluginResult,
  isPluginFault,
  type PluginCallContext,
} from './plugin-runtime.ts'

export type Reader = Pick<ModelDispatch, 'check' | 'spend'>
type Dispatch = (signal: AbortSignal, reader: Reader) => Promise<WorldJsonValue>

// Third-party instances retain the four SDK arguments. Only the official channel receives the dispatch.
type Send = (...args: [...Parameters<LlmInstance['send']>, ModelDispatch, boolean]) => Promise<unknown>
type Channel = LlmInstance & { sendGuarded?: Send }
type OfficialSend = (...args: [...Parameters<LlmInstance['send']>, ModelDispatch]) => Promise<unknown>
export function sendModel(llm: Channel, ...args: Parameters<Send>) {
  return llm.sendGuarded ? llm.sendGuarded(...args) : sendAttempt(llm, ...args)
}
function sendAttempt(
  llm: LlmInstance,
  characterId: string,
  call: Parameters<LlmInstance['send']>[1],
  request: MemoryRequest,
  signal: AbortSignal,
  dispatch: ModelDispatch,
  official: boolean,
): Promise<unknown> {
  signal.throwIfAborted()
  dispatch.check()
  dispatch.spend()
  recordExecutionModelSend()
  if (official) return (llm.send as OfficialSend)(characterId, call, request, signal, dispatch)
  return llm.send(characterId, call, request, signal)
}

/** A middleware can return an earlier candidate, a copy, or a new decision. A loop can also replace it at submit. */
export class DecisionHistory {
  session: TurnSession = {}
  selected?: { raw: unknown }
  async decide(
    decisions: readonly DecisionInstance[],
    parts: DecisionParts,
    request: CharacterTurnRequest,
    signal: AbortSignal,
    reserve: (reason?: 'protocol') => boolean,
  ) {
    const candidates: { session: TurnSession; raw?: unknown }[] = []
    const inner = async (visible: CharacterTurnRequest) => {
      const candidate: { session: TurnSession; raw?: unknown } = { session: forkSession(this.session) }
      candidates.push(candidate)
      const raw = await runDecision(parts, visible, signal, reserve, candidate.session)
      candidate.raw = structuredClone(raw)
      return raw
    }
    try {
      const raw = await wrapDecision(decisions, inner, signal)(request)
      const matches = candidates.filter(c => Object.hasOwn(c, 'raw') && isDeepStrictEqual(c.raw, raw))
      const winner = matches.length === 1 ? matches[0] : undefined
      this.session = winner?.session ?? {}
      if (winner) this.selected = { raw: winner.raw }
      return raw
    } finally {
      for (const c of candidates) if (c.session !== this.session) completeTurnTools(c.session, [], true)
    }
  }
  settle(receipts: readonly WorldJsonObject[], invalidate: boolean, submitted?: unknown) {
    const matches = this.selected && isDeepStrictEqual(this.selected.raw, submitted)
    completeTurnTools(this.session, matches ? receipts : [], invalidate || !matches)
    delete this.selected
  }
}

// Host-private bridge for Core. Replacement memories continue to observe only visible text.
interface DecisionMemory extends MemoryInstance {
  observeProviderWindow?(
    request: MemoryRequest,
    window: NonNullable<Parameters<CoreMemoryAdapter['observeContext']>[0]['providerWindow']>,
  ): void
}

export interface DecisionParts {
  readonly onFormatFailure?: ((event: FormatFailure) => void) | undefined
  readonly llm: Channel
  readonly asOfWorldSeq?: number
  readonly memory?: DecisionMemory | undefined
  /** Whether a failed prompt can only be a preset's fault, which is true of the official channel alone. */
  readonly presetsPrepare: boolean
  /** An author's scripted line for this request, which takes the place of a model call. */
  readonly simulate: (request: CharacterTurnRequest) => unknown
  /** Called before each model call; throws when the round has no calls left. */
  readonly checkPrepared?: () => void
  readonly offsceneSend?: (call: ChatCall, reader: Reader, dispatch: Dispatch) => Promise<WorldJsonValue>
  readonly spendCall: () => void
  readonly trace: (characterId: string, request: CharacterTurnRequest, source: 'model' | 'script', raw: unknown) => void
}

/** From a finished request to a raw decision: prompt, model call or script, and one format retry. */
export async function runDecision(
  parts: DecisionParts,
  request: CharacterTurnRequest,
  signal: AbortSignal,
  reserveFormatRetry?: (reason?: 'protocol') => boolean,
  session: TurnSession = {},
): Promise<unknown> {
  const { llm, memory } = parts
  const characterId = String((request.context.character as WorldJsonObject).characterId)
  let prepared: ChatCall
  try {
    prepared = llm.prepare
      ? ((await llm.prepare(characterId, request, signal)) as ChatCall)
      : characterTurnCall(request)
  } catch (error) {
    signal.throwIfAborted()
    if (!parts.presetsPrepare) throw error
    throw new CharacterPresetError('角色预设准备失败。', { cause: error })
  }
  parts.checkPrepared?.()
  const simulated = parts.simulate(request)
  // Only the official channel with its own transport assembles the final payload here.
  // A script, replacement channel or injected transport still uses the prepared text.
  const observeWindow =
    simulated === undefined && parts.presetsPrepare && llm.dispatch ? memory?.observeProviderWindow : undefined
  if (!observeWindow) {
    memory?.observeContext?.(
      request,
      prepared.messages.map(message => message.content).join('\n') +
        JSON.stringify(prepared.toolProtocolMode === 'native_multi' ? prepared.tools : prepared.schema) +
        (llm.promptText?.(characterId) ?? ''),
    )
  }
  const reader: Reader = {
    check: () => {
      signal.throwIfAborted()
      parts.checkPrepared?.()
    },
    spend: parts.spendCall,
  }
  let acceptProtocol: (() => void) | undefined
  const decide = async (call: ChatCall) => {
    if (simulated !== undefined) return simulated as WorldJsonValue
    reader.check()
    let retry: ProtocolRetry | undefined
    const dispatch: Dispatch = async (owner, current) => {
      const invocation: ModelDispatch = {
        session,
        activation: signal,
        ...current,
        retryProtocol(next, accept) {
          current.check()
          if (!reserveFormatRetry?.('protocol')) return false
          retry = new ProtocolRetry(next)
          acceptProtocol = accept
          return true
        },
        ...(parts.asOfWorldSeq !== undefined && { asOfWorldSeq: parts.asOfWorldSeq }),
        ...(observeWindow && {
          observeInput: (inputTokens, inputCapacity, currentWindow) => {
            current.check()
            observeWindow(request, {
              inputTokens,
              ...(inputCapacity !== undefined && { inputCapacity }),
              ...(currentWindow && { currentWindow }),
            })
          },
        }),
      }
      const { catalog: _catalog, rendered: _rendered, inspection: _inspection, ...wire } = call
      return (await sendModel(
        llm,
        characterId,
        parts.presetsPrepare ? call : wire,
        request,
        owner,
        invocation,
        parts.presetsPrepare,
      )) as WorldJsonValue
    }
    const value = await (parts.offsceneSend ? parts.offsceneSend(call, reader, dispatch) : dispatch(signal, reader))
    return retry ?? value
  }
  let validation = prepared
  if (simulated !== undefined) {
    const { toolProtocolMode: _mode, ...rest } = prepared
    const { catalog } = prepareCatalog(request, undefined, { strict: true })
    validation = { ...rest, catalog }
    // A forbidden scripted move is a pack error, not a model format failure.
    if (
      catalog.singleDecision &&
      !catalog.actions.move &&
      isJsonObject(simulated) &&
      simulated.decision === 'perform' &&
      simulated.actionType === 'move'
    )
      throw new TypeError('活动期间禁止移动')
  } else if ((llm.prepare && !parts.presetsPrepare) || !prepared.catalog) {
    validation = { ...prepared, catalog: prepareCatalog(request, undefined, { strict: true }).catalog }
  }
  const raw = await decideWithFormatRetry(
    validation,
    decide,
    signal,
    simulated === undefined && (request.context.activity === undefined || prepared.toolProtocolMode)
      ? (reserveFormatRetry ?? (() => false))
      : undefined,
    llm,
    parts.onFormatFailure,
    session,
  )
  parts.checkPrepared?.()
  parts.trace(characterId, request, simulated === undefined ? 'model' : 'script', raw)
  memory?.recordDecision?.(request, raw)
  signal.throwIfAborted()
  acceptProtocol?.()
  return raw
}

/** How a plugin's failure reaches the log and the player's notice. */
export type ReportPluginFailure = (pluginId: string, characterId: string, error: unknown) => void

/** Knowledge selection is synchronous. Its boundary owns both the request copy and the selected JSON copy. */
export function guardedKnowledge(
  instance: KnowledgeInstance,
  id: string,
  context: PluginCallContext,
  report: ReportPluginFailure,
): KnowledgeInstance {
  const { select } = instance
  return {
    select: input => {
      const character = input.character
      const characterId =
        isJsonObject(character) && typeof character.characterId === 'string' ? character.characterId : 'gameplay'
      try {
        return callPluginForValue(context, id, 'select', () => {
          const value = select.call(instance, structuredClone(input))
          if (value !== undefined && (typeof value !== 'object' || value === null || Array.isArray(value)))
            throw invalidPluginResult(context, id, 'select')
          return value
        })
      } catch (error) {
        if (isPluginFault(error)) report(id, characterId, error)
        throw error
      }
    },
  }
}

export function guardedMemory(
  instance: MemoryInstance,
  id: string,
  context: PluginCallContext,
  report: ReportPluginFailure,
  onRecallUnavailable?: () => void,
): DecisionMemory {
  const asyncGuard = async <T>(
    operation: string,
    actorId: string,
    signal: AbortSignal,
    work: (signal: AbortSignal) => T | PromiseLike<T>,
  ): Promise<T> => {
    try {
      return await callPluginForValueAsync(context, id, operation, signal, work)
    } catch (error) {
      if (isPluginFault(error)) report(id, actorId, error)
      throw error
    }
  }
  const syncGuard = <T>(operation: string, actorId: string, work: () => T): T => {
    try {
      return callPluginForValue(context, id, operation, work)
    } catch (error) {
      if (isPluginFault(error)) report(id, actorId, error)
      throw error
    }
  }
  const { observeContext, recordDecision, shortTermAfterSeq, startPending, cancelBackground, waitForBackground } =
      instance,
    {
      backgroundState,
      startRefresh,
      inspect,
      snapshotAliases,
      snapshotArchives,
      restoreArchives,
      holdInstallation,
      releaseInstallation,
    } = instance
  return {
    project: <T extends MemoryRequest>(request: T, signal: AbortSignal) =>
      asyncGuard(
        'project',
        String((request.context.character as WorldJsonObject).characterId),
        signal,
        async operationSignal => {
          try {
            return await instance.project(structuredClone(request), operationSignal)
          } catch (error) {
            // 在插件边界脱敏前仅识别官方 worker 中断，取消与权限校验错误仍向上传递。
            if (
              !onRecallUnavailable ||
              operationSignal.aborted ||
              !(error instanceof Error) ||
              !/^(?:Core 记忆(?: worker (?:失败|意外退出（-?\d+）)|处理超时)。|Local E5 worker failed)$/.test(
                error.message,
              )
            )
              throw error
            onRecallUnavailable()
            return { ...request, context: { ...request.context, memories: [] } }
          }
        },
      ),
    ...(observeContext
      ? {
          observeContext: (request: MemoryRequest, promptText: string) =>
            syncGuard('observeContext', String((request.context.character as WorldJsonObject).characterId), () =>
              observeContext.call(instance, structuredClone(request), promptText),
            ),
        }
      : {}),
    ...(id === CORE_MEMORY_ID && observeContext
      ? {
          observeProviderWindow: (request: MemoryRequest, providerWindow) =>
            syncGuard('observeContext', String((request.context.character as WorldJsonObject).characterId), () => {
              const measured: Parameters<CoreMemoryAdapter['observeContext']>[0] = {
                ...structuredClone(request),
                providerWindow,
              }
              observeContext.call(instance, measured, '')
            }),
        }
      : {}),
    ...(recordDecision
      ? {
          recordDecision: (request: MemoryRequest, response: unknown) =>
            syncGuard('recordDecision', String((request.context.character as WorldJsonObject).characterId), () =>
              recordDecision.call(instance, structuredClone(request), structuredClone(response)),
            ),
        }
      : {}),
    ...(shortTermAfterSeq
      ? {
          shortTermAfterSeq: (characterId: CharacterId) =>
            syncGuard('shortTermAfterSeq', String(characterId), () => shortTermAfterSeq.call(instance, characterId)),
        }
      : {}),
    ...(startPending
      ? { startPending: () => syncGuard('startPending', 'gameplay', () => startPending.call(instance)) }
      : {}),
    ...(cancelBackground
      ? {
          cancelBackground: () => syncGuard('cancelBackground', 'gameplay', () => cancelBackground.call(instance)),
        }
      : {}),
    ...(waitForBackground
      ? {
          waitForBackground: () =>
            asyncGuard('waitForBackground', 'gameplay', context.scope.signal, () => waitForBackground.call(instance)),
        }
      : {}),
    ...(backgroundState
      ? {
          backgroundState: () => syncGuard('backgroundState', 'gameplay', () => backgroundState.call(instance)),
        }
      : {}),
    ...(startRefresh
      ? {
          startRefresh: (characterIds: readonly CharacterId[]) =>
            syncGuard('startRefresh', 'gameplay', () => startRefresh.call(instance, structuredClone(characterIds))),
        }
      : {}),
    ...(inspect
      ? {
          inspect: (characterId: string, offset: number, limit: number) =>
            syncGuard('inspect', characterId, () => inspect.call(instance, characterId, offset, limit)),
        }
      : {}),
    ...(snapshotAliases
      ? {
          snapshotAliases: (characterIds: readonly CharacterId[]) =>
            syncGuard('snapshotAliases', 'gameplay', () =>
              snapshotAliases.call(instance, structuredClone(characterIds)),
            ),
        }
      : {}),
    ...(snapshotArchives
      ? {
          snapshotArchives: (characterIds: readonly CharacterId[]) =>
            syncGuard('snapshotArchives', 'gameplay', () =>
              snapshotArchives.call(instance, structuredClone(characterIds)),
            ),
        }
      : {}),
    ...(restoreArchives
      ? {
          restoreArchives: (archives: WorldJsonObject, characterIds: readonly CharacterId[]) =>
            syncGuard('restoreArchives', 'gameplay', () =>
              restoreArchives.call(instance, structuredClone(archives), structuredClone(characterIds)),
            ),
        }
      : {}),
    ...(holdInstallation
      ? {
          holdInstallation: () => syncGuard('holdInstallation', 'gameplay', () => holdInstallation.call(instance)),
        }
      : {}),
    ...(releaseInstallation
      ? {
          releaseInstallation: () =>
            syncGuard('releaseInstallation', 'gameplay', () => releaseInstallation.call(instance)),
        }
      : {}),
  }
}

function guard(context: PluginCallContext, id: string, report: ReportPluginFailure, invoke = callPluginForValueAsync) {
  return async <T>(
    operation: string,
    actorId: string,
    signal: AbortSignal,
    work: (signal: AbortSignal) => T | PromiseLike<T>,
  ) => {
    try {
      return await invoke(context, id, operation, signal, work)
    } catch (error) {
      if (isPluginFault(error)) report(id, actorId, error)
      throw error
    }
  }
}

/** A third-party channel, with its failures named and its calls bounded by the signal. */
export function guardedLlm(
  instance: LlmInstance,
  id: string,
  context: PluginCallContext,
  report: ReportPluginFailure,
  displaySignal: AbortSignal = context.scope.signal,
): Channel {
  const guarded = guard(context, id, report),
    prompt = (characterId: string) => {
      try {
        return callPluginForValue(context, id, 'promptText', () => instance.promptText!(characterId))
      } catch (error) {
        if (isPluginFault(error)) report(id, characterId, error)
        throw error
      }
    }
  const { prepare, promptText, dispatch } = instance
  const display = instance.display?.bind(instance)
  const sendGuarded: Send = (characterId, call, request, signal, dispatch, official) =>
    guarded('send', characterId, signal, operationSignal => {
      const protect = (work: () => void) => () =>
        hostCallback(context.callbacks, () => {
          operationSignal.throwIfAborted()
          work()
        })
      return sendAttempt(
        instance,
        characterId,
        structuredClone(call),
        structuredClone(request),
        operationSignal,
        { ...dispatch, check: protect(dispatch.check), spend: protect(dispatch.spend) },
        official,
      )
    })
  return {
    sendGuarded,
    send: (id, call, request, signal) =>
      sendGuarded(
        id,
        call,
        request,
        signal,
        { activation: signal, session: {}, check: () => signal.throwIfAborted(), spend: () => {} },
        false,
      ),
    ...(prepare
      ? {
          prepare: (characterId: string, request: MemoryRequest, signal: AbortSignal) =>
            guarded('prepare', characterId, signal, operationSignal =>
              prepare.call(instance, characterId, structuredClone(request), operationSignal),
            ),
        }
      : {}),
    ...(promptText ? { promptText: prompt } : {}),
    ...(display
      ? {
          display: <T>(view: T) =>
            guarded<T>('display', 'gameplay', displaySignal, () => display<T>(structuredClone(view))),
        }
      : {}),
    ...(dispatch
      ? {
          dispatch: (request: WorldJsonValue, profile: WorldJsonObject, signal: AbortSignal): Promise<WorldJsonValue> =>
            guarded('dispatch', 'gameplay', signal, operationSignal => {
              recordExecutionModelSend()
              return dispatch.call(instance, structuredClone(request), structuredClone(profile), operationSignal)
            }),
        }
      : {}),
  }
}

function isTransportResponse(value: unknown): value is { readonly value: unknown; readonly httpStatus?: number } {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !Object.hasOwn(value, 'value'))
    return false
  const status = Reflect.get(value, 'httpStatus')
  return status === undefined || (typeof status === 'number' && Number.isInteger(status))
}

/** An adapter's own call boundary. The envelope is rebuilt so private fields or raw causes cannot reach the player. */
export function guardedLlmTransport(
  instance: LlmTransportInstance,
  id: string,
  context: PluginCallContext,
  report: ReportPluginFailure,
): LlmTransportInstance {
  return {
    model: instance.model,
    schemaMode: instance.schemaMode,
    send: async (characterId, call, signal) => {
      try {
        return await callPluginForValueAsync(context, id, 'send', signal, async operationSignal => {
          const response = await instance.send(characterId, structuredClone(call), operationSignal)
          if (!isTransportResponse(response)) throw invalidPluginResult(context, id, 'send')
          return {
            value: response.value,
            ...(response.httpStatus === undefined ? {} : { httpStatus: response.httpStatus }),
          }
        })
      } catch (error) {
        if (isPluginFault(error)) report(id, characterId, error)
        throw error
      }
    },
  }
}

/** A plugin's decision implementation, with its own failures named. A failure inside `next` is not the plugin's. */
export function guardedDecision(
  instance: DecisionInstance,
  provider: SeamProvider<DecisionInstance>,
  context: PluginCallContext,
  report: ReportPluginFailure,
): DecisionInstance {
  const { id } = provider
  const forward = isContextForwarder(provider)
  const guarded = guard(context, id, report),
    guardedContext = forward ? guard(context, id, report, callPluginAsync) : guarded,
    reportSync = <T>(operation: string, work: () => T): T => {
      try {
        return callPluginForValue(context, id, operation, work)
      } catch (error) {
        if (isPluginFault(error)) report(id, 'gameplay', error)
        throw error
      }
    }
  const { serial, committed, debug, shortTermAfterSeq } = instance
  return {
    ...(instance.context
      ? {
          context: <T extends MemoryRequest>(request: T, signal: AbortSignal) =>
            guardedContext(
              'context',
              String((request.context.character as WorldJsonObject).characterId),
              signal,
              operationSignal => instance.context!(forward ? request : structuredClone(request), operationSignal),
            ),
        }
      : {}),
    ...(instance.decide
      ? {
          decide: <T extends MemoryRequest>(request: T, next: (request: T) => Promise<unknown>, signal: AbortSignal) =>
            guarded(
              'decide',
              String((request.context.character as WorldJsonObject).characterId),
              signal,
              operationSignal =>
                instance.decide!(
                  structuredClone(request),
                  hostCapabilityAsync(context, operationSignal, revised => next(structuredClone(revised))),
                  operationSignal,
                ),
            ),
        }
      : {}),
    ...(shortTermAfterSeq
      ? {
          shortTermAfterSeq: (characterId: CharacterId) =>
            reportSync('shortTermAfterSeq', () => shortTermAfterSeq.call(instance, characterId)),
        }
      : {}),
    ...(serial ? { serial } : {}),
    ...(committed
      ? { committed: (headSeq: number) => reportSync('committed', () => committed.call(instance, headSeq)) }
      : {}),
    ...(debug ? { debug: () => reportSync('debug', () => debug.call(instance)) } : {}),
  }
}

/** Wraps `inner` with each implementation's `decide`; the first registered is outermost. */
export function wrapDecision(
  decisions: readonly DecisionInstance[],
  inner: (request: CharacterTurnRequest) => Promise<unknown>,
  signal: AbortSignal,
): (request: CharacterTurnRequest) => Promise<unknown> {
  return decisions.reduceRight(
    (next, decision) => (decision.decide ? request => decision.decide!(request, next, signal) : next),
    inner,
  )
}
