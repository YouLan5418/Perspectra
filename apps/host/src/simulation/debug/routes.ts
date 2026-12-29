import type {
  CasePoint,
  CaseReply,
  CaseStep,
  CaseV1,
  DebugPending,
  DebugSubmitInput,
  RunRef,
} from '@perspectra/sdk/debug'
import { DebugFault, parseVersioned, pointKey } from './validate.ts'

export interface RouteStep {
  ref: RunRef
  step: CaseStep
  pointer: string
}

export function requireRecordedTime({ profile }: CaseV1['determinism']) {
  if (profile !== 'recorded')
    throw new DebugFault(
      'identity',
      'UNSUPPORTED_DETERMINISM',
      '/determinism/profile',
      '当前只能复核记录的时间与抽样，无法保证所有包脚本都使用虚拟时间。请显式选择 recorded 再运行。',
    )
}

type Connection = Exclude<CaseReply['protocol'], 'reflection'>
export type SavedConnections = [string, Connection][]
/** The provider can narrow an activity window to legacy_single without changing
 * the actor's connection. The real window still has to match on dispatch. */
export function connectionModes(plan: RouteStep[], hasActivities: boolean, saved?: SavedConnections) {
  const modes = new Map<string, Connection>(saved)
  for (const { step, pointer } of plan) {
    for (const [i, { at, reply }] of (step.decisions ?? []).entries()) {
      const mode = reply.protocol
      if (mode === 'reflection') continue
      const previous = modes.get(at.actorId) ?? (saved ? 'native_multi' : undefined)
      if (previous && previous !== mode) {
        if (hasActivities && mode === 'legacy_single') continue
        if (saved || !hasActivities || previous !== 'legacy_single')
          throw new DebugFault(
            'tool-protocol',
            'INCOMPATIBLE_PROFILE',
            pointer + '/decisions/' + i + '/reply/protocol',
            '同一角色的连接不能按步骤切换协议。活动的单次决策以实际窗口为准。',
          )
      }
      modes.set(at.actorId, mode)
    }
  }
  return modes
}

export function routePlan(scenario: CaseV1, route: string): RouteStep[] {
  const main = scenario.steps.map((step, i) => ({
    step,
    ref: { branch: 'main', stepId: step.id },
    pointer: '/steps/' + i,
  }))
  if (route === 'main') return main
  const index = scenario.branches?.findIndex(item => item.id === route) ?? -1
  const branch = scenario.branches?.[index]
  if (!branch) throw new DebugFault('schema', 'UNKNOWN_ROUTE', '/params/route', '不存在这个用例分支。')
  const at = main.findIndex(item => item.step.id === branch.after)
  if (at < 0)
    throw new DebugFault('schema', 'UNKNOWN_PREFIX', '/branches/' + index + '/after', '缺少分支的真实前置步骤。')
  return [
    ...main.slice(0, at + 1),
    ...branch.steps.map((step, i) => ({
      step,
      ref: { branch: route, stepId: step.id },
      pointer: '/branches/' + index + '/steps/' + i,
    })),
  ]
}

export function checkIntent({ intent, expectedFailure }: DebugSubmitInput) {
  if (intent === 'negative' && !expectedFailure)
    throw new DebugFault(
      'schema',
      'MISSING_EXPECTED_FAILURE',
      '/params/proposal/expectedFailure',
      '请指定本次要验证的失败层、代码和允许的副作用。',
    )
  if (intent !== 'negative' && expectedFailure)
    throw new DebugFault('schema', 'UNEXPECTED_FAILURE', '/params/proposal/intent', '要断言失败，请启用负测模式。')
}

export function plannedPlayerStep(proposal: Extract<DebugSubmitInput, { kind: 'player' }>): CaseStep {
  checkIntent(proposal)
  return {
    id: proposal.id,
    ...proposal.input,
    ...(proposal.expectedFailure ? { intent: 'negative', expect: { evidence: [proposal.expectedFailure] } } : {}),
  }
}

export function plannedCalls(step: CaseStep) {
  const plan = new Map((step.decisions ?? []).map(stub => [pointKey(stub.at), stub]))
  const answered = new Set<string>()
  return {
    match: (at: CasePoint) => plan.get(pointKey(at))?.reply,
    markUsed: (at: CasePoint) => {
      const key = pointKey(at)
      if (answered.has(key)) throw new DebugFault('session', 'DUPLICATE_DECISION', '', '本窗口已收到回答。')
      answered.add(key)
    },
    unused: () => [...plan.values()].filter(stub => !answered.has(pointKey(stub.at))).map(stub => stub.at),
  }
}

/** This is deliberately an allow-list. Session handles, protocol IDs and diagnostics
 * are evidence for the run only. A user replaying a draft will receive new ones. */
export function recordedStep(
  step: CaseStep,
  answers: readonly { pending: DebugPending; reply: CaseReply }[],
): CaseStep {
  const decisions = new Map((step.decisions ?? []).map(stub => [pointKey(stub.at), stub]))
  for (const { pending, reply } of answers) decisions.set(pointKey(pending.at), { at: pending.at, reply })
  return structuredClone({ ...step, ...(decisions.size ? { decisions: [...decisions.values()] } : {}) })
}

export type CaseHeader = Omit<CaseV1, 'steps' | 'branches'>
/** An observed path becomes a self-contained, linear draft. Editing an existing
 * multi-route document is done through case.put; a recording never edits the source. */
export function recordDraft(header: CaseHeader, steps: readonly CaseStep[]) {
  if (!steps.length) throw new DebugFault('session', 'EMPTY_RECORDING', '', '先执行一条完整输入再录制。')
  const { schemaVersion, $schema, title, pack, start, determinism, budget, unmatched, extensions } = header
  return parseVersioned(
    structuredClone({
      schemaVersion,
      ...($schema ? { $schema } : {}),
      title,
      pack,
      start,
      determinism,
      budget,
      unmatched,
      ...(header.mind ? { mind: header.mind } : {}),
      steps,
      ...(extensions ? { extensions } : {}),
    }),
  )
}
