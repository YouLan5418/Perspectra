import { createHash } from 'node:crypto'
import { DEFAULT_EXECUTION_BUDGET } from '@perspectra/core'
import type { SeamProvider } from '@perspectra/sdk'
import { hashWorldJson, interactionPackageDescription } from '@perspectra/sdk/contracts'
import type { CompiledWorldPackV5 } from '@perspectra/world-pack'
import type { RuntimeModel, RuntimeRole } from '../model-connections.ts'
import { llmTimeoutMs, officialContextOrder, type HostSeams } from '../official-bundle.ts'
import { playSettings } from '../play-settings.ts'
import type { PackContent } from './pack-content.ts'
import { DEFAULT_RUNTIME_TUNING } from './runtime-tuning.ts'
import type { WorldHostOptions } from './world-runtime.ts'

function provider({ id, version, identity }: SeamProvider<unknown>) {
  return { id, version, identity: identity === undefined ? null : hashWorldJson('tail/provider', identity) }
}

function mechanisms(
  {
    // The selected generators are covered by PackContent. The composed decisions
    // already have their final order, including disabled and replaced steps.
    content: _content,
    packPlugins = [],
    decisionOrder,
    decisions = [],
    wakeups = [],
    rules = [],
    worldEventConsumers = [],
    ...single
  }: HostSeams,
  generated: PackContent | undefined,
) {
  // A caller can keep a reference to its order array after assembly. Guard drift
  // without giving an explicit default order a different replay fingerprint.
  if (
    decisionOrder &&
    (decisionOrder.some((id, index) => decisions[index]?.id !== id) ||
      decisions.slice(decisionOrder.length).some(entry => officialContextOrder.some(id => id === entry.id)))
  )
    throw new TypeError('运行环境中的角色决策顺序已改变，请重新打开故事。')
  return {
    ...Object.fromEntries(Object.entries(single).flatMap(([key, value]) => (value ? [[key, provider(value)]] : []))),
    wakeups: wakeups.map(provider),
    decisions: decisions.map(provider),
    rules: [...rules, ...(generated?.rules ?? [])].map(provider),
    // An installed subscriber receives an occurrence only when the generated book grants
    // its exact mode and type. Record the manifest version even for unpinned selections.
    worldEventConsumers: worldEventConsumers
      .filter(({ plugin, subscription }) =>
        generated?.worldEvents?.grants.some(
          grant => grant.plugin === plugin && grant.type === subscription.type && grant.mode === subscription.mode,
        ),
      )
      .map(({ plugin, subscription }) => ({
        plugin,
        version: packPlugins.find(entry => entry.id === plugin)?.version ?? null,
        type: subscription.type,
        mode: subscription.mode,
      })),
    gameplayDigests: generated?.hashes ?? null,
  }
}

function attentionIdentity(options: WorldHostOptions['attention']) {
  if (!options) return null
  const { target } = options
  return {
    e5Directory: options.e5Directory ?? null,
    reviewer: !!options.reviewer,
    reviewMs: options.reviewMs ?? 3000,
    threshold: target?.parameters.attentionThreshold ?? options.threshold ?? 0.82,
    embeddingMs: target?.parameters.attentionMs ?? options.embeddingMs ?? 5000,
    target: target
      ? {
          provider:
            typeof target.provider === 'string'
              ? target.provider
              : { endpoint: target.provider.endpoint, model: target.provider.model },
          parameters: target.parameters,
        }
      : null,
  }
}

function target({ protocol, endpoint, model, cacheMode, toolProtocolMode, thinkingLevel }: RuntimeModel) {
  return { protocol, endpoint, model, cacheMode, toolProtocolMode, thinkingLevel }
}
function role({ decision, memory }: RuntimeRole) {
  return { decision: target(decision), memory: target(memory) }
}

/** Bind replay to the assembled world and execution settings. Keep UI choices,
 * credentials and live callbacks out of the projection. Pacing is replayed from the round. */
export function tailEnvironmentIdentity(
  options: WorldHostOptions,
  pack: CompiledWorldPackV5,
  generated: PackContent | undefined,
  executable: string,
): string {
  const composition = options.composition!
  const settings = playSettings(options.playSettings ?? {})
  const environment = {
    executable,
    packHash: pack.packHash,
    assets: pack.assets,
    interaction: composition.interactionPackages.map(interactionPackageDescription),
    mechanisms: mechanisms(composition.mechanisms, generated),
    models: {
      default: role(options.models.default),
      characters: Object.fromEntries(Object.entries(options.models.characters).map(([id, r]) => [id, role(r)])),
    },
    preset: options.preset ?? {},
    presetMapping: options.presetMapping ?? {},
    stageExpressions: options.stageExpressions ?? {},
    attention: attentionIdentity(
      options.attention ??
        (pack.content.cognition.some(row => row.initialAttention?.length) ? { e5Directory: false } : undefined),
    ),
    frozenContext: options.frozenContext ?? null,
    queries: Array.from(options.queries ?? [], ([name, { description, schema }]) => ({ name, description, schema })),
    maxReadSteps: options.maxReadSteps ?? 2,
    timeoutMs: llmTimeoutMs(options, settings),
    executionBudget: {
      maxConcurrentActivations: DEFAULT_EXECUTION_BUDGET.maxConcurrentActivations,
      ...options.executionBudget,
    },
    serialScheduling: !!options.serialScheduling,
    stagedAutonomy: !!options.stagedAutonomy,
    habitExecution: options.habitExecution ? (options.habitExecution.lowRiskInteractions ?? []) : null,
    beforeActionExpression: !!options.beforeActionExpression,
    recentExecutionEvidence: !!options.recentExecutionEvidence,
    playSettings: {
      ...settings,
      continueAfterPublish: options.continueAfterPublish ? 1 : settings.continueAfterPublish,
    },
    tuning: options.tuning ?? {
      ...DEFAULT_RUNTIME_TUNING,
      maximumWaves: settings.maximumWaves,
      maximumNpcCalls: settings.maximumNpcCalls,
      maximumCallsPerCharacter: settings.maximumCallsPerCharacter,
      reactionDeadlineSeconds: settings.reactionDeadlineSeconds,
    },
  }
  // Presets and embedding thresholds allow fractions outside the integer-only World JSON profile.
  // Sort object keys, preserve the order of lists and persist only the digest, never paths or prompts.
  const text = JSON.stringify(environment, (_, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value,
  )
  return 'sha256:' + createHash('sha256').update(text).digest('hex')
}
