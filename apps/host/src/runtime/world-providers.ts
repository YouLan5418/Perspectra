import { CharacterLoopError } from '@perspectra/core'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { assertServiceRequirements } from '@perspectra/world-pack'
import type {
  CharacterLoopActivation,
  CharacterLoopInstance,
  LlmInstance,
  LlmTransportInstance,
  ActivitiesInstance,
  ActivitySource,
  AutonomyInstance,
  CommunicationInstance,
  DiceInstance,
  KnowledgeInstance,
  PacingInstance,
  StatusInstance,
  StatusSource,
  WorldServices,
  SeamProvider,
} from '@perspectra/sdk'
import { officialWorldOrder, type HostSeams } from '../official-bundle.ts'
import { autonomyCatalog } from '../gameplay/autonomy-state.ts'
import { guardedActivities } from './activity-service.ts'
import { guardedKnowledge, guardedLlm, guardedLlmTransport, type ReportPluginFailure } from './character-decision.ts'
import type { PluginStorageOwners } from './plugin-storage.ts'
import {
  guardedCommunication,
  guardedAutonomy,
  guardedDice,
  guardedPacing,
  guardedStatus,
} from './gameplay-services.ts'
import {
  callPluginForValueAsync,
  callPluginSync,
  clonePluginValue,
  hostCapability,
  hostCapabilityAsync,
  invalidPluginResult,
  isPluginFault,
  type PluginCallContext,
} from './plugin-runtime.ts'
import type { PreparedWorld } from './world-preparation.ts'

interface Instances {
  status: StatusInstance
  activities: ActivitiesInstance
  communication: CommunicationInstance
  autonomy: AutonomyInstance
  pacing: PacingInstance
  dice: DiceInstance
  knowledge: KnowledgeInstance
}

export type OpenedMechanisms = Partial<Instances>
type Sources = Pick<WorldServices, keyof PreparedWorld['sources']>
type OtherProviders = Exclude<(typeof officialWorldOrder)[number], keyof Instances>

/** The Host supplies the world services and hands the raw instance to the scope before validation. */
export type OpenWorldProvider = <T>(
  binding: string,
  provider: SeamProvider<T>,
  source?: () => Sources,
) => Promise<{ opened: T; context: PluginCallContext }>

// Generated modules carry callable hooks. Copy the data passed to plugins, retaining only those hooks.
function copyActivities(source: ActivitySource): ActivitySource {
  return {
    entries: source.entries.map(entry =>
      'source' in entry
        ? structuredClone(entry)
        : {
            key: entry.key,
            activity: {
              ...entry.activity,
              definition: structuredClone(entry.activity.definition),
              ...(entry.activity.phases ? { phases: [...entry.activity.phases] } : {}),
            },
          },
    ),
  }
}

function copyStatus(source: StatusSource): StatusSource {
  return {
    ...(source.script === undefined ? {} : { script: source.script }),
    modules: source.modules.map(entry =>
      'source' in entry
        ? structuredClone(entry)
        : {
            id: entry.id,
            characters: [...entry.characters],
            unavailableCapabilities: [...entry.unavailableCapabilities],
            module: {
              ...entry.module,
              definition: structuredClone(entry.module.definition),
            },
          },
    ),
  }
}

/** Open one instance of each selected provider. The scope owns the raw resource before its guard runs. */
export async function openWorldProviders(
  providers: { readonly [K in keyof Instances]?: SeamProvider<Instances[K]> },
  { sources, generated }: Pick<PreparedWorld, 'sources' | 'generated'>,
  host: {
    open: OpenWorldProvider
    playerId: string
    report: ReportPluginFailure
    inForce: (name: keyof Instances, id: string, version: string) => void
    knowledgeReady: (instance: KnowledgeInstance) => void
  },
  other: Record<OtherProviders, () => Promise<void>>,
): Promise<OpenedMechanisms> {
  const instances: OpenedMechanisms = {}
  async function open<K extends keyof Instances>(
    name: K,
    source: (() => Sources) | undefined,
    guard: (instance: Instances[K], id: string, context: PluginCallContext) => Instances[K],
  ) {
    const provider = providers[name]
    if (!provider) {
      if (source && name !== 'knowledge') throw new TypeError(`世界声明的 ${name} 需要对应机制`)
      return
    }
    const { opened, context } = await host.open(`mechanism:${name}`, provider, source)
    instances[name] = guard(opened, provider.id, context)
    host.inForce(name, provider.id, provider.version)
  }

  const { knowledgeSource, statusSource, activitySource, communicationSource, autonomySource, pacingSource } = sources
  const openers = {
    ...other,
    knowledge: async () => {
      await open(
        'knowledge',
        knowledgeSource && (() => ({ knowledgeSource: structuredClone(knowledgeSource) })),
        (instance, id, context) => {
          if (typeof instance.select !== 'function') throw invalidPluginResult(context, id, 'open:select')
          return guardedKnowledge(instance, id, context, host.report)
        },
      )
      // Later providers may query knowledge while opening their own world instances.
      if (instances.knowledge) host.knowledgeReady(instances.knowledge)
    },
    status: () =>
      open('status', statusSource && (() => ({ statusSource: copyStatus(statusSource) })), (instance, id, context) =>
        guardedStatus(instance, statusSource !== undefined, id, host.playerId, context, host.report),
      ),
    dice: () => open('dice', undefined, guardedDice),
    activities: () =>
      open(
        'activities',
        activitySource && (() => ({ activitySource: copyActivities(activitySource) })),
        (instance, id, context) => guardedActivities(instance, activitySource, id, context, host.report),
      ),
    communication: () =>
      open(
        'communication',
        communicationSource && (() => ({ communicationSource: structuredClone(communicationSource) })),
        (instance, id, context) =>
          guardedCommunication(instance, communicationSource !== undefined, id, context, host.report),
      ),
    autonomy: () =>
      open(
        'autonomy',
        autonomySource &&
          (() => ({ autonomySource: structuredClone(autonomyCatalog(autonomySource, instances.activities)) })),
        (instance, id, context) => guardedAutonomy(instance, autonomySource !== undefined, id, context, host.report),
      ),
    pacing: () =>
      open(
        'pacing',
        pacingSource && (() => ({ pacingSource: structuredClone(pacingSource) })),
        (instance, id, context) =>
          guardedPacing(
            instance,
            {
              pacedRuleIds: generated?.worldEvents?.rules.filter(r => r.trigger === 'paced').map(r => r.id) ?? [],
              hasSource: pacingSource !== undefined,
              id,
              hasStatus: statusSource !== undefined || (generated?.gameplay.length ?? 0) > 0,
              statusKeys: [
                ...((instances.status?.definition as { statuses?: { key: string }[] } | undefined)?.statuses ?? []).map(
                  status => status.key,
                ),
                ...(generated?.gameplay.flatMap(g => g.states?.map(s => s.key) ?? []) ?? []),
              ],
              activities: instances.activities,
              report: host.report,
            },
            context,
          ),
      ),
  }
  for (const name of officialWorldOrder) await openers[name]()
  return instances
}

/** Reserve the final channel identity only after its selected transport has opened. */
export async function openWorldModel(
  { llm: full, llmTransport: adapter }: HostSeams,
  {
    open,
    compose,
    report,
    storage,
    requiredLlmId,
    displaySignals,
  }: {
    open: OpenWorldProvider
    compose: (transport: LlmTransportInstance | undefined) => SeamProvider<LlmInstance>
    report: ReportPluginFailure
    storage: PluginStorageOwners
    requiredLlmId: string | undefined
    displaySignals: AbortSignal[]
  },
) {
  if (full && adapter) throw new TypeError('完整模型通道与发送适配器不能同时启用。')
  let transport: LlmTransportInstance | undefined
  if (adapter) {
    const { opened, context } = await open('llmTransport', adapter)
    if (
      typeof opened.model !== 'string' ||
      !opened.model.trim() ||
      !['native', 'gateway'].includes(opened.schemaMode) ||
      typeof opened.send !== 'function'
    )
      throw invalidPluginResult(context, adapter.id, 'open')
    transport = guardedLlmTransport(opened, adapter.id, context, report)
  }
  const provider = full ?? compose(transport)
  if (!full) storage.reserve('llm', provider)
  if (requiredLlmId) assertServiceRequirements({ services: { llm: requiredLlmId } }, { llm: provider })
  // guardedLlmTransport lends only send and metadata. Open the original channel so
  // prototype methods keep their receiver and its own close remains registered.
  const { opened, context } = await open('llm', provider)
  if (typeof opened.send !== 'function') throw invalidPluginResult(context, provider.id, 'open')
  const displaySignal = AbortSignal.any([context.scope.signal, ...displaySignals])
  return {
    channel: guardedLlm(opened, provider.id, context, report, displaySignal),
    model: transport?.model,
    inForce: [
      { id: provider.id, version: provider.version },
      ...(adapter ? [{ id: adapter.id, version: adapter.version }] : []),
    ],
  }
}

export async function openCharacterLoop(
  open: OpenWorldProvider,
  provider: SeamProvider<CharacterLoopInstance>,
): Promise<CharacterLoopInstance> {
  const { opened, context } = await open('characterLoop', provider)
  if (typeof opened.run !== 'function') throw invalidPluginResult(context, provider.id, 'open:run')
  return {
    run: async activation => {
      const source = activation as CharacterLoopActivation & {
        readonly context?: WorldJsonObject
        readonly result?: WorldJsonObject
      }
      try {
        const status = await callPluginForValueAsync(context, provider.id, 'run', activation.signal, operationSignal =>
          opened.run({
            ...activation,
            ...(source.context === undefined ? {} : { context: structuredClone(source.context) }),
            ...(source.result === undefined ? {} : { result: structuredClone(source.result) }),
            signal: operationSignal,
            get calls() {
              return activation.calls
            },
            get performResult() {
              return structuredClone(activation.performResult)
            },
            prepare: options =>
              clonePluginValue(
                context,
                provider.id,
                'prepare',
                hostCapability(context, activation.prepare)(structuredClone(options)),
              ),
            decide: reserve =>
              hostCapabilityAsync(
                context,
                operationSignal,
                activation.decide,
              )(
                reserve === undefined
                  ? undefined
                  : () => {
                      context.scope.assertActive(operationSignal)
                      return callPluginSync(context, provider.id, 'reserveFormatRetry', reserve)
                    },
              ),
            submit: decision =>
              hostCapabilityAsync(
                context,
                operationSignal,
                activation.submit,
              )(clonePluginValue(context, provider.id, 'submit', decision)),
          }),
        )
        if (!['published', 'abstained', 'budget_exhausted', 'failed'].includes(status))
          throw invalidPluginResult(context, provider.id, 'run')
        return status
      } catch (error) {
        if (activation.signal.aborted || !isPluginFault(error)) throw error
        throw new CharacterLoopError('character loop failed', { cause: error })
      }
    },
  }
}
