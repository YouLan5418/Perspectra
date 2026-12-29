import type { WorldJsonValue } from '@perspectra/sdk/contracts'
import type { RunCheck, RunReport, RunDiagnostic } from '@perspectra/sdk/debug'
import type { HostState } from '../../runtime/http-server.ts'
import { checkScenarioExpectations } from '../scenario.ts'
import type { LensSimulation, LensStepTrace } from '../simulation.ts'
import { assess, assessStops, captured, missing, type StepEvidence } from './evidence.ts'
import type { RouteStep } from './routes.ts'
import { failureSource } from './validate.ts'

function recorded(value: unknown) {
  return value === undefined
    ? missing('没有记录这个值。')
    : captured(JSON.parse(JSON.stringify(value)) as WorldJsonValue)
}
export async function assessRound(
  sim: LensSimulation,
  row: RouteStep,
  before: HostState,
  trace: LensStepTrace,
  events: StepEvidence,
  pluginFaultEntry?: number,
) {
  const { expect = {} } = row.step
  const checks: RunCheck[] = []
  const end = events.entries.at(-1)!.index
  await checkScenarioExpectations(sim, expect, trace, before, trace.index, row.step.id, c => {
    checks.push({
      step: row.ref,
      pointer: row.pointer + '/expect/' + c.kind,
      kind: c.kind,
      status: c.missing ? 'insufficient' : c.ok ? 'passed' : 'failed',
      expected: recorded(c.expected),
      actual: recorded(c.actual),
      evidenceEntries: [c.kind === 'error' || c.kind === 'fault' ? (pluginFaultEntry ?? end) : end],
      assertionIndex: checks.length,
      ...(!c.ok || c.missing ? { reason: c.message } : {}),
    })
  })
  for (const [i, e] of (expect.evidence ?? []).entries()) {
    const check = assess(e, i, row, events)
    checks.push({ ...check, assertionIndex: checks.length })
  }
  checks.push(...assessStops(row, events, checks.length))
  const rejected = events.resolutions.some(r => r.status === 'rejected' && r.actorId === sim.playerId)
  const expected = !!(
    expect.error ||
    expect.fault ||
    expect.resolution?.status === 'rejected' ||
    expect.evidence?.some(
      e =>
        (e.kind === 'failure' && failureSource(e) === 'player') ||
        (e.kind === 'rule' && e.actorId === sim.playerId && e.status === 'rejected' && e.count > 0),
    )
  )
  // A planned refusal cannot satisfy an unrelated plugin failure.
  const unexpected = pluginFaultEntry !== undefined || (!expected && (!!trace.error || rejected)) || !events.complete
  if (unexpected)
    checks.push({
      step: row.ref,
      kind: 'execution',
      pointer: row.pointer,
      assertionIndex: checks.length,
      status: events.complete ? 'failed' : 'insufficient',
      actual: recorded(trace.error ?? (rejected ? 'rejected' : 'incomplete')),
      expected: captured('completed'),
      reason: pluginFaultEntry !== undefined ? '本步发生了未预期的插件异常。' : '本次执行未成功或缺少完整证据。',
      evidenceEntries: [pluginFaultEntry ?? end],
    })
  return { checks, terminal: unexpected || (!!trace.error && checks.some(c => c.status !== 'passed')) }
}
export type Route = RunReport['routes'][number]

export function failureCheck(row: RouteStep, diagnostic: RunDiagnostic, index: number): RunCheck {
  return {
    step: row.ref,
    kind: 'execution',
    pointer: diagnostic.pointer || row.pointer,
    assertionIndex: 0,
    status: 'failed',
    expected: captured('completed'),
    actual: captured(diagnostic.code),
    reason: diagnostic.message,
    evidenceEntries: [index],
  }
}
