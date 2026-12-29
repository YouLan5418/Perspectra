import { includesText, requestIncludes } from './assertion-text.ts'
import { scenarioSteps, scenarioChecks } from './scenario-fields.ts'
import { projectPlayerView } from '../runtime/frontend-adapter.ts'
import { setImmediate as yieldToRequests } from 'node:timers/promises'
import { simulationSource } from './source.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import type { HostState } from '../runtime/http-server.ts'
import {
  LensSimulation,
  matchAction,
  UnmatchedAction,
  type LensNpcPlan,
  type LensStart,
  type LensStep,
  type LensStepTrace,
} from './simulation.ts'

export interface LensScenarioExpect {
  /** Player resolution read from the committed action.resolved event. */
  readonly resolution?: {
    readonly status: 'accepted' | 'rejected'
    readonly code?: string
    readonly operation?: string
  }
  readonly offers?: readonly { operation: string; target?: string; at: 'before' | 'after'; present: boolean }[]
  readonly fault?: { readonly pluginId: string; readonly operation: string; readonly invalidResult: boolean }
  readonly error?: string
  readonly panelsContain?: readonly string[]
  readonly panelsExclude?: readonly string[]
  readonly contextContains?: Record<string, string | readonly string[]>
  readonly contextExcludes?: Record<string, string | readonly string[]>
  readonly started?: string
  readonly notStarted?: string
  /** `"slot"` for a public status, `"character:deepseek.mood-note"` for a character's own. */
  readonly status?: Record<string, unknown>
  /** characterId -> text her authorized view must contain somewhere (one phrase or several), e.g. `"吃得一干二净"`. */
  readonly knows?: Record<string, string | readonly string[]>
  /** characterId -> text her authorized view must not contain anywhere. */
  readonly doesNotKnow?: Record<string, string | readonly string[]>
}
/** Player actions are written the way the game names them; the runner matches them against what is offered now. */
export type LensScenarioStep = (
  | { readonly action: import('../runtime/http-server.ts').HostAction }
  | { readonly say: string }
  | { readonly move: string }
  | {
      readonly interact: string
      readonly target?: string
      readonly variant?: string
      readonly arguments?: WorldJsonObject
    }
  | { readonly activity: string; readonly operation: string; readonly parameters?: WorldJsonObject }
  | { readonly wait: true }
) & { readonly id?: string; readonly expect?: LensScenarioExpect }
export interface LensScenario {
  readonly title: string
  readonly start?: LensStart
  readonly npcPlans?: Record<string, readonly LensNpcPlan[]>
  readonly steps: readonly LensScenarioStep[]
}
export interface LensExpectation {
  readonly text: string
  readonly missing?:
    | 'panel-not-captured'
    | 'no-request'
    | 'no-resolution'
    | 'no-offer-snapshot'
    | 'no-event-snapshot'
    | 'no-character'
  readonly ok: boolean
}
export interface StructuredAssertionDetail {
  stepId?: string
  stepIndex: number
  assertionIndex: number
  kind: keyof LensScenarioExpect
  expected?: unknown
  actual?: unknown
  ok: boolean
  missing?: LensExpectation['missing']
  message: string
}
interface ScenarioOptions {
  signal?: AbortSignal
  onAssertion?: (detail: StructuredAssertionDetail) => void
}
export interface LensScenarioResult {
  readonly timings?: LensSimulation['timings']
  readonly title: string
  /** False when a step errored or an expectation failed; the CLI then exits with 2. */
  readonly passed: boolean
  readonly steps: readonly (LensStepTrace & { readonly expectations?: readonly LensExpectation[] })[]
  /** Per character, NPC plans no chance used: she never got, or never could use, the chance the author meant. */
  readonly unexecutedSteps?: readonly number[]
  readonly unusedNpcPlans?: Record<string, number>
}

type Json = Record<string, unknown>
const fail = (path: string, problem: string): never => {
  throw new TypeError(`${path}：${problem}`)
}
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const record = (value: unknown, path: string): Json => (isObject(value) ? value : fail(path, '需要是对象'))
const text = (value: unknown, path: string): string =>
  typeof value === 'string' && value.length > 0 ? value : fail(path, '需要是非空字符串')
const only = (value: Json, path: string, keys: readonly string[]) => {
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail(`${path}.${key}`, '不认识的字段')
}

export const validCheckId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(value)

function parseStart(value: unknown): LensStart {
  const start = record(value, 'start')
  only(start, 'start', ['status', 'scenes', 'skipAutoStart'])
  if (start.status !== undefined) {
    const status = record(start.status, 'start.status')
    only(status, 'start.status', ['public', 'characters'])
    if (status.public !== undefined) record(status.public, 'start.status.public')
    if (status.characters !== undefined)
      for (const [id, values] of Object.entries(record(status.characters, 'start.status.characters')))
        record(values, `start.status.characters.${id}`)
  }
  if (start.scenes !== undefined)
    for (const [id, scene] of Object.entries(record(start.scenes, 'start.scenes'))) text(scene, `start.scenes.${id}`)
  if (start.skipAutoStart !== undefined) {
    if (!Array.isArray(start.skipAutoStart)) fail('start.skipAutoStart', '需要是数组')
    ;(start.skipAutoStart as unknown[]).forEach((key, i) => text(key, `start.skipAutoStart[${i}]`))
  }
  return start as LensStart
}

function parsePlan(value: unknown, path: string): LensNpcPlan {
  const plan = record(value, path)
  if (plan.kind === 'abstain') only(plan, path, ['kind'])
  else if (plan.kind === 'say') {
    only(plan, path, ['kind', 'text'])
    text(plan.text, `${path}.text`)
  } else if (plan.kind === 'perform') {
    const forms = (['move', 'interact', 'action'] as const).filter(key => plan[key] !== undefined)
    if (forms.length !== 1) fail(path, '需要恰好写明一种行动：move、interact 或 action')
    const form = forms[0]!
    only(plan, path, ['kind', form, ...(form === 'interact' ? ['target', 'variant', 'arguments'] : [])])
    if (form === 'action') {
      const action = record(plan.action, `${path}.action`)
      if (action.actionType !== 'move' && action.actionType !== 'interact')
        fail(`${path}.action.actionType`, '需要是 move 或 interact')
      record(action.parameters, `${path}.action.parameters`)
    } else text(plan[form], `${path}.${form}`)
    if (plan.target !== undefined) text(plan.target, `${path}.target`)
    if (plan.variant !== undefined) text(plan.variant, `${path}.variant`)
    if (plan.arguments !== undefined) record(plan.arguments, `${path}.arguments`)
  } else fail(`${path}.kind`, '需要是 abstain、say 或 perform')
  return plan as unknown as LensNpcPlan
}

const STEP_KINDS = Object.keys(scenarioSteps) as (keyof typeof scenarioSteps)[]
function parseStep(value: unknown, path: string): LensScenarioStep {
  const step = record(value, path)
  const kinds = STEP_KINDS.filter(kind => step[kind] !== undefined)
  if (kinds.length !== 1) fail(path, `需要恰好写明一种行动：${STEP_KINDS.join('、')}（现在有 ${kinds.length} 种）`)
  const kind = kinds[0]!
  const extra: Record<(typeof STEP_KINDS)[number], readonly string[]> = {
    action: [],
    say: [],
    move: [],
    interact: ['target', 'variant', 'arguments'],
    activity: ['operation', 'parameters'],
    wait: [],
  }
  only(step, path, [kind, ...extra[kind], 'id', 'expect'])
  if (step.id !== undefined && !validCheckId(step.id)) fail(path + '.id', '需要稳定标识')
  if (kind === 'wait') {
    if (step.wait !== true) fail(`${path}.wait`, '需要是 true')
  } else if (kind === 'action') {
    const action = record(step.action, `${path}.action`)
    only(action, `${path}.action`, ['actionType', 'parameters'])
    text(action.actionType, `${path}.action.actionType`)
    record(action.parameters, `${path}.action.parameters`)
  } else text(step[kind], `${path}.${kind}`)
  if (kind === 'activity') text(step.operation, `${path}.operation`)
  if (step.target !== undefined) text(step.target, `${path}.target`)
  if (step.variant !== undefined) text(step.variant, `${path}.variant`)
  for (const key of ['arguments', 'parameters'] as const)
    if (step[key] !== undefined) record(step[key], `${path}.${key}`)
  if (step.expect !== undefined) {
    const expect = record(step.expect, `${path}.expect`)
    only(expect, `${path}.expect`, Object.keys(scenarioChecks))
    if (expect.offers !== undefined) {
      if (!Array.isArray(expect.offers) || !expect.offers.length) fail(path + '.expect.offers', '需要候选列表')
      for (const item of expect.offers as unknown[]) {
        const offer = record(item, path + '.expect.offers')
        only(offer, path, ['at', 'operation', 'target', 'present'])
        text(offer.operation, path + '.operation')
        if (offer.target !== undefined) text(offer.target, path + '.target')
        if (!['before', 'after'].includes(String(offer.at)) || typeof offer.present !== 'boolean')
          fail(path + '.expect.offers', '需要 before/after 和布尔 present')
      }
    }
    if (expect.resolution !== undefined) {
      const result = record(expect.resolution, `${path}.expect.resolution`)
      only(result, `${path}.expect.resolution`, ['status', 'code', 'operation'])
      if (result.operation !== undefined) text(result.operation, path + '.expect.resolution.operation')
      if (!['accepted', 'rejected'].includes(String(result.status)))
        fail(`${path}.expect.resolution.status`, '需要是 accepted 或 rejected')
      if (result.code !== undefined) text(result.code, `${path}.expect.resolution.code`)
    }
    if (expect.fault !== undefined) {
      const fault = record(expect.fault, `${path}.expect.fault`)
      only(fault, `${path}.expect.fault`, ['pluginId', 'operation', 'invalidResult'])
      text(fault.pluginId, `${path}.expect.fault.pluginId`)
      text(fault.operation, `${path}.expect.fault.operation`)
      if (typeof fault.invalidResult !== 'boolean') fail(`${path}.expect.fault.invalidResult`, '需要是布尔值')
    }
    if (expect.error !== undefined) text(expect.error, `${path}.expect.error`)
    for (const key of ['panelsContain', 'panelsExclude'] as const) {
      const values = expect[key]
      if (values === undefined) continue
      if (!Array.isArray(values) || !values.length) fail(`${path}.expect.${key}`, '需要至少一句')
      for (const [index, value] of (values as unknown[]).entries()) text(value, `${path}.expect.${key}[${index}]`)
    }
    if (expect.started !== undefined) text(expect.started, `${path}.expect.started`)
    if (expect.notStarted !== undefined) text(expect.notStarted, `${path}.expect.notStarted`)
    if (expect.status !== undefined) record(expect.status, `${path}.expect.status`)
    for (const key of ['knows', 'doesNotKnow', 'contextContains', 'contextExcludes'] as const)
      if (expect[key] !== undefined)
        for (const [id, value] of Object.entries(record(expect[key], `${path}.expect.${key}`))) {
          const at = `${path}.expect.${key}.${id}`
          if (Array.isArray(value)) {
            if (value.length === 0) fail(at, '需要至少一句')
            value.forEach((phrase, i) => text(phrase, `${at}[${i}]`))
          } else text(value, at)
        }
  }
  return step as unknown as LensScenarioStep
}

/** Throws a TypeError whose message starts with the JSON path of the first problem. */
export function parseScenario(value: unknown): LensScenario {
  const scenario = record(value, '$')
  only(scenario, '$', ['title', 'start', 'npcPlans', 'steps'])
  text(scenario.title, 'title')
  if (scenario.start !== undefined) parseStart(scenario.start)
  if (scenario.npcPlans !== undefined)
    for (const [id, plans] of Object.entries(record(scenario.npcPlans, 'npcPlans'))) {
      if (!Array.isArray(plans)) fail(`npcPlans.${id}`, '需要是数组')
      ;(plans as unknown[]).forEach((plan, i) => parsePlan(plan, `npcPlans.${id}[${i}]`))
    }
  if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) fail('steps', '需要至少一步')
  const ids = new Set<string>()
  for (const [i, raw] of (scenario.steps as unknown[]).entries()) {
    const { id } = parseStep(raw, `steps[${i}]`)
    if (id && ids.has(id)) fail(`steps[${i}].id`, '重复的步骤标识')
    if (id) ids.add(id)
  }
  return scenario as unknown as LensScenario
}

/** Finds the offered option for a step in the current state; throws UnmatchedAction, listing what is offered. */
function resolve(step: LensScenarioStep, state: HostState): LensStep {
  if ('action' in step) return { kind: 'action', action: step.action }
  if ('say' in step) return { kind: 'say', text: step.say }
  if ('wait' in step) return { kind: 'wait' }
  if ('move' in step) return { kind: 'action', action: matchAction({ move: step.move }, state.availableActions ?? []) }
  if ('interact' in step) {
    const { interact, target, variant, arguments: values } = step
    const spec = {
      interact,
      ...(target === undefined ? {} : { target }),
      ...(variant === undefined ? {} : { variant }),
      ...(values === undefined ? {} : { arguments: values }),
    }
    return { kind: 'action', action: matchAction(spec, state.availableActions ?? []) }
  }
  const view = (state.activities ?? []).find(a => a.activityKey === step.activity)
  if (!view)
    throw new UnmatchedAction(
      `找不到活动 ${step.activity}；当前活动：${(state.activities ?? []).map(a => String(a.activityKey)).join('、') || '（无）'}`,
    )
  return {
    kind: 'activity',
    request: {
      activityKey: step.activity,
      activityId: step.operation !== 'start' && typeof view.id === 'string' ? view.id : null,
      revision: step.operation !== 'start' && typeof view.revision === 'number' ? view.revision : 0,
      operation: step.operation,
      parameters: step.parameters ?? {},
    },
  }
}

/** What the scenario asked for, unmatched: only the names the author wrote, no invented parameters. */
export function asked(step: LensScenarioStep): LensStep {
  if ('action' in step) return { kind: 'action', action: step.action }
  if ('say' in step) return { kind: 'say', text: step.say }
  if ('wait' in step) return { kind: 'wait' }
  if ('move' in step) return { kind: 'action', action: { actionType: 'move', parameters: { locationId: step.move } } }
  if ('interact' in step) {
    const parameters: WorldJsonObject = {
      definitionRef: { id: step.interact },
      ...(step.target === undefined ? {} : { targetRef: { id: step.target } }),
    }
    return { kind: 'action', action: { actionType: 'interact', parameters } }
  }
  return {
    kind: 'activity',
    request: {
      activityKey: step.activity,
      activityId: null,
      revision: 0,
      operation: step.operation,
      parameters: step.parameters ?? {},
    },
  }
}

const show = (value: unknown) => JSON.stringify(value)
function statusValue(truth: WorldJsonObject, key: string): unknown {
  if (key.startsWith('character:')) {
    const dot = key.indexOf('.')
    if (dot < 0) return undefined
    return (truth.characters as Record<string, WorldJsonObject> | undefined)?.[key.slice(0, dot)]?.[key.slice(dot + 1)]
  }
  return (truth.public as WorldJsonObject | undefined)?.[key]
}

function matchesFault(wanted: NonNullable<LensScenarioExpect['fault']>, actual: LensStepTrace['fault']) {
  return (
    actual !== undefined &&
    actual.pluginId === wanted.pluginId &&
    actual.operation === wanted.operation &&
    actual.invalidResult === wanted.invalidResult
  )
}

export function unexpectedStepError(step: LensStepTrace, expect?: LensScenarioExpect) {
  if (step.error === undefined) return false
  if (expect?.error === undefined && expect?.fault === undefined) return true
  return (
    (expect.error !== undefined && !step.error.includes(expect.error)) ||
    (expect.fault !== undefined && !matchesFault(expect.fault, step.fault))
  )
}

export async function checkScenarioExpectations(
  sim: LensSimulation,
  expect: LensScenarioExpect,
  trace: LensStepTrace,
  before: HostState,
  stepIndex: number,
  stepId?: string,
  observe?: ScenarioOptions['onAssertion'],
): Promise<LensExpectation[]> {
  const startedKeys = new Set(
    trace.lines.filter(l => l.kind === 'activity' && l.operation === 'start').map(l => l.activityKey),
  )
  const results: LensExpectation[] = []
  function record(kind: keyof LensScenarioExpect, expected: unknown, actual: unknown, result: LensExpectation) {
    observe?.({
      stepIndex,
      ...(stepId ? { stepId } : {}),
      assertionIndex: results.length,
      kind,
      expected,
      actual,
      message: result.text,
      ok: result.ok,
      ...(result.missing ? { missing: result.missing } : {}),
    })
    results.push(result)
  }
  if (expect.offers) {
    const after =
      expect.offers.some(o => o.at === 'after') && trace.resolutions !== undefined ? await sim.state() : undefined
    for (const offer of expect.offers) {
      const snapshot = offer.at === 'before' ? before : after
      const present =
        snapshot &&
        projectPlayerView(snapshot).actions.some(option => {
          const definition = option.action.parameters.definitionRef as WorldJsonObject | undefined
          return (
            (definition?.id ?? option.action.actionType) === offer.operation &&
            (offer.target === undefined || option.target?.id === offer.target)
          )
        })
      record('offers', offer, present, {
        text: `玩家候选 ${show(offer)}`,
        ok: present === offer.present,
        ...(snapshot ? {} : { missing: 'no-offer-snapshot' as const }),
      })
    }
  }
  if (expect.resolution) {
    const wanted = expect.resolution
    const player = trace.resolutions?.filter(result => result.sourceRole === 'player') ?? []
    const candidates =
      wanted.operation === undefined ? player : player.filter(result => result.operation === wanted.operation)
    const actual = candidates[0]
    const missing = !player.length || (!actual && player.some(result => result.operation === undefined))
    const describe = (r: WorldJsonObject) => ({
      operation: r.operation,
      status: r.accepted ? 'accepted' : 'rejected',
      code: (r.rejection as WorldJsonObject | undefined)?.code,
    })
    record(
      'resolution',
      wanted,
      actual && (wanted.operation === undefined || candidates.length === 1) ? describe(actual) : player.map(describe),
      {
        text: `正式裁定 ${show(wanted)}`,
        ...(missing ? { missing: 'no-resolution' as const } : {}),
        ok:
          actual !== undefined &&
          (wanted.operation === undefined || candidates.length === 1) &&
          actual.accepted === (wanted.status === 'accepted') &&
          (wanted.code === undefined || (actual.rejection as WorldJsonObject | undefined)?.code === wanted.code),
      },
    )
  }
  if (expect.fault !== undefined)
    record('fault', expect.fault, trace.fault, {
      text: `插件故障 ${show(expect.fault)}`,
      ok: matchesFault(expect.fault, trace.fault),
    })
  if (expect.error !== undefined)
    record('error', expect.error, trace.error?.includes(expect.error) === true, {
      text: `故障包含 ${expect.error}`,
      ok: trace.error?.includes(expect.error) === true,
    })
  for (const [key, contains] of [
    ['panelsContain', true],
    ['panelsExclude', false],
  ] as const)
    for (const phrase of expect[key] ?? []) {
      // Keep existing encoded-fragment assertions and check author text before escaping.
      const hit =
        trace.gameplay === undefined
          ? undefined
          : JSON.stringify(trace.gameplay).includes(phrase) || includesText(trace.gameplay, phrase)
      record(key, phrase, hit, {
        text: `玩家面板${contains ? '包含' : '不含'} ${phrase}`,
        ok: hit === contains,
        ...(trace.gameplay === undefined ? { missing: 'panel-not-captured' as const } : {}),
      })
    }
  for (const [key, contains] of [
    ['contextContains', true],
    ['contextExcludes', false],
  ] as const)
    for (const [id, phrases] of Object.entries(expect[key] ?? {})) {
      const inputs = trace.modelInputs?.filter(entry => entry.characterId === id) ?? []
      for (const phrase of typeof phrases === 'string' ? [phrases] : phrases) {
        const hit = inputs.length
          ? inputs.some(
              entry => JSON.stringify(entry.input).includes(phrase) || requestIncludes(entry.input.messages, phrase),
            )
          : undefined
        record(key, { characterId: id, phrase }, hit, {
          text: `${id} 实际模型请求${contains ? '包含' : '不含'} ${phrase}`,
          ...(inputs.length ? {} : { missing: 'no-request' as const }),
          ok: hit === contains,
        })
      }
    }
  if (expect.started !== undefined)
    record('started', expect.started, startedKeys.has(expect.started), {
      text: `活动 ${expect.started} 开始了`,
      ok: startedKeys.has(expect.started),
      ...(trace.resolutions === undefined ? { missing: 'no-event-snapshot' as const } : {}),
    })
  if (expect.notStarted !== undefined)
    record('notStarted', expect.notStarted, startedKeys.has(expect.notStarted), {
      text: `活动 ${expect.notStarted} 没有开始`,
      ok: trace.resolutions !== undefined && !startedKeys.has(expect.notStarted),
      ...(trace.resolutions === undefined ? { missing: 'no-event-snapshot' as const } : {}),
    })
  if (expect.status !== undefined) {
    const truth = await sim.statusTruth()
    for (const [key, wanted] of Object.entries(expect.status)) {
      const actual = statusValue(truth, key)
      const ok = show(actual) === show(wanted)
      record('status', { key, value: wanted }, actual, {
        text: `状态 ${key} 为 ${show(wanted)}${ok ? '' : `（实际 ${show(actual ?? '（无）')}）`}`,
        ok,
      })
    }
  }
  if (expect.knows !== undefined || expect.doesNotKnow !== undefined) {
    // Everything in her view so far, not just this step: "Ajie knows" stays true after the round it happened.
    const views = sim.perceived()
    const phrases = (value: string | readonly string[]) => (typeof value === 'string' ? [value] : value)
    const known = (id: string, phrase: string) => (views[id] ?? []).some(text => text.includes(phrase))
    for (const key of ['knows', 'doesNotKnow'] as const)
      for (const [id, value] of Object.entries(expect[key] ?? {}))
        for (const phrase of phrases(value)) {
          const hit = Object.hasOwn(views, id) ? known(id, phrase) : undefined
          record(key, { characterId: id, phrase }, hit, {
            text: `${id} ${key === 'knows' ? '知道' : '不知道'}“${phrase}”${hit === undefined ? '（没有这个角色）' : ''}`,
            ok: hit === (key === 'knows'),
            ...(hit === undefined ? { missing: 'no-character' as const } : {}),
          })
        }
  }
  return results
}

/** Runs plans and assertions on an open simulation; an unexpected step error stops the scenario. */
export async function applyScenario(
  sim: LensSimulation,
  scenario: LensScenario,
  options: ScenarioOptions = {},
): Promise<LensScenarioResult> {
  const started = performance.now()
  const previousExecutionMs = sim.timings.executionMs
  if (scenario.npcPlans) sim.setNpcPlans(scenario.npcPlans)
  const steps: LensScenarioResult['steps'][number][] = []
  for (const [position, scenarioStep] of scenario.steps.entries()) {
    if (options.signal && position) await yieldToRequests()
    options.signal?.throwIfAborted()
    const before = await sim.state()
    let trace: LensStepTrace
    try {
      trace = await sim.step(resolve(scenarioStep, before))
    } catch (cause) {
      if (!(cause instanceof UnmatchedAction)) throw cause
      trace = {
        index: position,
        step: asked(scenarioStep),
        lines: [],
        autoStart: [],
        activated: [],
        perceived: {},
        error: cause.message,
      }
    }
    const expectations = scenarioStep.expect
      ? await checkScenarioExpectations(
          sim,
          scenarioStep.expect,
          trace,
          before,
          position,
          scenarioStep.id,
          options.onAssertion,
        )
      : undefined
    options.signal?.throwIfAborted()
    steps.push(expectations ? { ...trace, expectations } : trace)
    if (
      trace.error !== undefined &&
      scenarioStep.expect?.error === undefined &&
      scenarioStep.expect?.fault === undefined
    )
      break
  }
  const passed = steps.every(
    (step, index) =>
      !unexpectedStepError(step, scenario.steps[index]?.expect) && (step.expectations ?? []).every(e => e.ok),
  )
  sim.timings.executionMs = previousExecutionMs + performance.now() - started
  const leftover = sim.leftoverPlans()
  return {
    title: scenario.title,
    ...(steps.length < scenario.steps.length
      ? { unexecutedSteps: scenario.steps.slice(steps.length).map((_, i) => steps.length + i) }
      : {}),
    passed,
    steps,
    ...(Object.keys(leftover).length ? { unusedNpcPlans: leftover } : {}),
  }
}

export async function runScenario(packPath: string, scenario: LensScenario): Promise<LensScenarioResult> {
  const source = await simulationSource(packPath)
  try {
    const sim = await LensSimulation.open(source.path, scenario.start)
    let result: LensScenarioResult
    try {
      result = await applyScenario(sim, scenario)
    } finally {
      await sim.close()
    }
    return { ...result, timings: { ...sim.timings } }
  } finally {
    source.close()
  }
}
