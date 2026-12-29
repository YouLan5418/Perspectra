import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { CaseV1, RunReport, RunStatus, RunRef } from '@perspectra/sdk/debug'
import type { AcceptanceCase } from '../acceptance.ts'
import { CheckpointStore } from './checkpoints.ts'
import { WorldTestSession } from './session.ts'
import { routePlan } from './routes.ts'
import { BudgetLedger } from './experiment.ts'
import { validateReport } from './validate.ts'

const refId = ({ branch, stepId }: RunRef) => (branch === 'main' ? stepId : branch + '/' + stepId)
const routes = (doc: CaseV1) => ['main', ...(doc.branches ?? []).map(b => b.id)]
function points(doc: CaseV1) {
  return routes(doc).flatMap(route => routePlan(doc, route).filter(row => row.ref.branch === route))
}
export function requiredSteps(doc: CaseV1) {
  return points(doc)
    .filter(({ step }) => Object.values(step.expect ?? {}).some(v => typeof v !== 'object' || Object.keys(v).length))
    .map(r => refId(r.ref))
}
export function verifyCheckpoints(row: AcceptanceCase, doc: CaseV1) {
  const list = points(doc)
  if (
    row.required.some(id => !list.some(item => refId(item.ref) === id)) ||
    row.requiredPlans?.some(actor => !list.some(r => r.step.decisions?.some(d => d.at.actorId === actor)))
  )
    throw new Error('required-check-missing')
}
function aggregate(statuses: RunStatus[]): RunStatus {
  if (statuses.includes('failed')) return 'failed'
  if (!statuses.length || statuses.every(s => s === 'not-run')) return 'not-run'
  return statuses.every(s => s === 'passed') ? 'passed' : 'insufficient'
}
export function summarizeVersioned(row: AcceptanceCase, report: RunReport) {
  const checks = row.required.map(id => {
    const matching = report.routes.flatMap(route => route.checks.filter(c => refId(c.step) === id && c.kind !== 'stop'))
    const executed = report.routes.some(
      r => r.executed.includes(id.split('/').at(-1)!) && r.route === (id.includes('/') ? id.split('/')[0] : 'main'),
    )
    const status: RunStatus = matching.length
      ? aggregate(matching.map(c => c.status))
      : executed
        ? 'insufficient'
        : 'not-run'
    const problem = matching.find(c => c.status !== 'passed')
    return {
      id,
      status,
      ...(status !== 'passed'
        ? { reason: !executed ? 'earlier-step-error' : matching.length ? 'expectation-mismatch' : 'no-assertions' }
        : {}),
      ...(problem ? { assertion: problem.assertionIndex } : {}),
    }
  })
  for (const actor of row.requiredPlans ?? []) {
    const unused = report.routes.some(r => r.unused.some(u => u.at.actorId === actor))
    const incomplete = report.routes.some(r => r.notRun.length)
    checks.push({ id: 'plan/' + actor, status: incomplete ? 'not-run' : unused ? 'insufficient' : 'passed' })
  }
  return {
    id: row.id,
    status: aggregate([report.status, ...checks.map(c => c.status)]),
    checks,
    plannedSteps: report.routes.reduce((n, r) => n + r.executed.length + r.notRun.length, 0),
    executedSteps: report.routes.reduce((n, r) => n + r.executed.length, 0),
  }
}

/** Batch is a client of the same runner. It cannot submit extra inputs or skip a branch.
 * Until a restorable checkpoint is selected, branches use a fresh isolated Host and replay
 * the declared prefix. All actual work (including that replay) counts against one budget. */
export async function runPublished(
  path: string,
  doc: CaseV1,
  base: string,
  signal?: AbortSignal,
  snapshots = new CheckpointStore(path),
) {
  const { bindPublishedCase } = await import('../../editor/debug-project.ts')
  const { engine, hasActivities } = await bindPublishedCase(path, doc)
  const ledger = new BudgetLedger(doc.budget)
  ledger.require('branches', doc.branches?.length ?? 0)
  const results: RunReport[] = []
  for (const route of routes(doc)) {
    signal?.throwIfAborted()
    if (ledger.overrun) {
      // A complete transaction can exceed the remaining bytes. Keep the evidence and
      // do not allocate another Host or relabel previously executed work as a launch failure.
      const previous = results[results.length - 1]!
      previous.routes.push({
        route,
        status: 'not-run',
        executed: [],
        notRun: routePlan(doc, route).map(r => r.step.id),
        unused: [],
        checks: [],
      })
      continue
    }
    if (route !== 'main') {
      ledger.require('branches')
      ledger.charge('branches')
    }
    const session = await WorldTestSession.open(path, {
      doc,
      engine,
      hasActivities,
      route,
      policy: 'strict',
      base,
      ledger,
      snapshots,
    })
    try {
      for (const row of routePlan(doc, route)) {
        signal?.throwIfAborted()
        const reply = await session.execute({
          apiVersion: 'perspectra/debug/v1',
          requestId: randomUUID(),
          method: 'advance',
          params: { expected: session.status().handle, stepId: row.step.id, to: { unit: 'round' } },
        })
        if ('stopped' in reply && ['failed', 'budget', 'ended'].includes(reply.stopped)) break
      }
      results.push(session.report())
    } finally {
      await session.close()
    }
  }
  const merged: RunReport = {
    ...results[0]!,
    status: aggregate(results.map(r => r.status)),
    routes: results.flatMap(r => r.routes),
    diagnostics: results.flatMap(r => r.diagnostics),
    spent: ledger.spent,
  }
  return validateReport(merged)
}
export async function simulateVersioned(source: string, doc: CaseV1, base: string) {
  const { buildPublication } = await import('../../editor/export.ts')
  const path = mkdtempSync(join(tmpdir(), 'frame-simulation-'))
  try {
    await buildPublication(source, path)
    return await runPublished(path, doc, base, undefined, new CheckpointStore(source))
  } finally {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 })
  }
}
