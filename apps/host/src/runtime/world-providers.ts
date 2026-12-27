import type {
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
import { officialWorldOrder } from '../official-bundle.ts'
import { guardedActivities } from './activity-service.ts'
import { guardedKnowledge, type ReportPluginFailure } from './character-decision.ts'
import {
  guardedCommunication,
  guardedAutonomy,
  guardedDice,
  guardedPacing,
  guardedStatus,
} from './gameplay-services.ts'
import {
  callPluginOpen,
  createPluginCallContext,
  invalidPluginResult,
  requirePluginObject,
  type HostCallbackErrors,
  type PluginCallContext,
  type WorldInstanceScope,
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
    scope: WorldInstanceScope
    callbacks: HostCallbackErrors
    playerId: string
    services: (id: string, context: PluginCallContext) => WorldServices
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
    const context = createPluginCallContext(host.scope, host.callbacks)
    const raw = await callPluginOpen(
      context,
      `mechanism:${name}`,
      provider.id,
      provider,
      { ...host.services(provider.id, context), ...source?.() },
      AbortSignal.timeout(30_000),
    )
    instances[name] = guard(requirePluginObject(context, provider.id, 'open', raw), provider.id, context)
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
        autonomySource && (() => ({ autonomySource: structuredClone(autonomySource) })),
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
