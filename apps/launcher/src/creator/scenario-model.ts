import type { TrialInput } from './activity-flow-model.ts'
import type { LensScenario, LensScenarioStep, LensScenarioExpect } from '../../../host/src/simulation/scenario.ts'
import type { Scalar } from '@perspectra/world-pack/editor-fields'
import type { EditorGraph, EditorGraphV2 } from '../../../host/src/editor/activity-graph.ts'
import type { runTests, testsBook } from '../../../host/src/editor/tests.ts'

export type TestBook = Awaited<ReturnType<typeof testsBook>>
export type TestReport = Awaited<ReturnType<typeof runTests>>
export const outcomes = {
  passed: '通过',
  failed: '失败',
  insufficient: '证据不足',
  'not-run': '未运行',
  cancelled: '已取消',
}
export const stepKinds = { say: '发言', move: '移动', interact: '交互', activity: '活动', wait: '静观' }
export function stepLabel(step: LensScenarioStep) {
  if ('action' in step) return '原始行动 · ' + step.action.actionType
  if ('activity' in step) return '活动 · ' + step.activity + ' / ' + step.operation
  if ('wait' in step) return '静观'
  if ('say' in step) return '发言 · ' + step.say
  if ('move' in step) return '移动 · ' + step.move
  return '交互 · ' + step.interact
}
export function patchStep(source: LensScenario, index: number, patch: Partial<LensScenarioStep>) {
  const steps = source.steps.slice()
  steps[index] = { ...steps[index]!, ...patch } as LensScenarioStep
  return { ...source, steps }
}
export function patchAssertion(source: LensScenario, index: number, key: keyof LensScenarioExpect, value: unknown) {
  const expect = { ...source.steps[index]!.expect, [key]: value }
  if (value === undefined) delete expect[key]
  return patchStep(source, index, { expect })
}

interface TrialRecord {
  graph: { key: string; title: string; nodes?: EditorGraphV2['nodes']; choices?: EditorGraph['choices'] }
  scenes: Record<string, string>
  startedOnTake?: boolean
  steps: readonly (TrialInput & {
    operation: string
    error?: string
    rejectReason?: string
    rejectionCode?: string
    nextActivity?: string
  })[]
}
export function scenarioFromTrial(
  trial: TrialRecord,
  world: Record<string, Scalar>,
  take: readonly string[],
): LensScenario {
  const activity = trial.graph.key
  const steps: LensScenarioStep[] = take.map((target, i) => ({
    id: 'take-' + (i + 1),
    interact: 'status:take',
    target,
    expect: {
      resolution: { operation: 'status:take', status: 'accepted' },
      ...(trial.startedOnTake && i === take.length - 1 ? { started: activity } : {}),
    },
  }))
  if (!trial.startedOnTake) steps.push({ id: 'start', activity, operation: 'start', expect: { started: activity } })
  const ports = trial.graph.nodes?.flatMap(n => (n.kind === 'stage' ? n.ports : [])) ?? trial.graph.choices
  for (const [i, s] of trial.steps.entries()) {
    const binding = ports?.find(p => p.id === s.operation)?.operation
    const rejected = !!(s.rejectReason || s.rejectionCode)
    const expect: LensScenarioExpect = s.error
      ? { error: s.error }
      : {
          ...(s.nextActivity ? { started: s.nextActivity } : {}),
          resolution: {
            status: rejected ? 'rejected' : 'accepted',
            ...(binding ? { operation: binding.id } : {}),
            ...(s.rejectionCode ? { code: s.rejectionCode } : {}),
          },
        }
    const action = binding
      ? {
          interact: binding.id,
          ...(s.target ? { target: s.target } : {}),
          ...(s.variant ? { variant: s.variant } : {}),
          ...(s.arguments ? { arguments: s.arguments } : {}),
        }
      : { activity, operation: s.operation }
    steps.push({ id: 'operation-' + (i + 1), ...action, expect })
    if (s.error || rejected) break
  }
  return {
    title: trial.graph.title + ' · 路径推演',
    start: { scenes: { ...trial.scenes }, ...(Object.keys(world).length ? { status: { public: { ...world } } } : {}) },
    steps,
  }
}
