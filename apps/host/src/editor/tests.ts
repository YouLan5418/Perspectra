import { sessionLimit } from '../simulation/debug/service.ts'
import { CheckpointStore } from '../simulation/debug/checkpoints.ts'
import { randomUUID } from 'node:crypto'
import type { RunReport } from '@perspectra/sdk/debug'
import { requiredSteps, runPublished, summarizeVersioned } from '../simulation/debug/batch.ts'
import { readFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setImmediate as yieldToRequests } from 'node:timers/promises'
import { WorldPackContractError } from '@perspectra/world-pack'
import { exportDigest } from '../simulation/acceptance-identity.ts'
import { summarizeCase, type AcceptanceCase } from '../simulation/acceptance.ts'
import { snapshot } from './test-files.ts'
export { saveTest, deleteTest } from './test-files.ts'
import { applyScenario, type LensScenario, type StructuredAssertionDetail } from '../simulation/scenario.ts'
import { LensSimulation } from '../simulation/simulation.ts'
import { MESSAGE_DEFINITION_ID } from '@perspectra/sdk/contracts'
import { capabilityContent, statusChoices } from './capability-content.ts'
import { buildPublication } from './export.ts'
import { inside, manifestFile, readProject, packPath } from './project.ts'
import { testKnowledge } from './knowledge.ts'
import { writeAtomic } from './source-files.ts'

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
export async function testsBook(source: string) {
  const root = realpathSync(source)
  const entries = snapshot(root)
  const cases = entries.flatMap(row =>
    row.mode === 'legacy' ? [{ id: row.id, base: row.base, scenario: row.scenario }] : [],
  )
  const versioned = entries.filter(row => row.mode === 'versioned')
  const incompatible = entries.filter(row => row.mode === 'incompatible')
  const project = readProject(root)
  const { characters, locations, items, scenes } = project
  const content = await capabilityContent(root, { project })
  const { pack, registry, menus, interactionParameters, status, products } = content
  const states = statusChoices(content).map(row => ({
    ...row,
    ...(status.opening.has(row.key) ? {} : { opening: false as const }),
  }))
  const candidates = {
    characters,
    locations,
    items,
    scenes,
    playerId: pack.content.playerSlots[0]?.characterId,
    statuses: states,
    knowledge: testKnowledge(root),
    // Display labels only. A live decision's tools or envelope members determine availability.
    toolLabels: registry.list('tool').map(({ key, title }) => ({ key, title })),
    plugins: [...new Set([...Object.keys(pack.plugins ?? {}), ...products.map(p => p.id)])],
    activities: [...menus].map(([key, m]) => ({
      key,
      title: m.title,
      parameters: m.operations.flatMap(op => {
        if (!op.id.startsWith('activity:')) return []
        const form = registry.operationForm(op.id, key)
        return form ? [{ id: op.id.slice(9), ...form }] : []
      }),
      operations: ['start', ...m.operations.filter(o => o.id.startsWith('activity:')).map(o => o.id.slice(9))],
    })),
    interactionParameters,
    interactions: registry
      .list('operation')
      .filter(
        o =>
          o.operationKind !== 'activity' &&
          !(o.key === MESSAGE_DEFINITION_ID && o.source.id === 'official-communication'),
      )
      .map(o => o.key),
    publicKeys: states.filter(s => s.owner === 'public').map(s => s.key),
    characterKeys: states.filter(s => s.owner === 'character').map(s => s.key),
  }
  return { cases, versioned, incompatible, candidates, warning: status.warning, sessionLimit }
}
// Assign stable, collision-free checkpoint IDs only on the acceptance copy.
function checkpoints(id: string, input: LensScenario) {
  const used = new Set(input.steps.map(step => step.id))
  const required: string[] = []
  const steps = input.steps.map((step, i) => {
    if (!Object.values(step.expect ?? {}).some(value => typeof value !== 'object' || Object.keys(value).length))
      return step
    let key = step.id ?? 'step-' + (i + 1)
    if (!step.id) {
      let n = 1
      while (used.has(key)) key = 'step-' + (i + 1) + '-' + n++
      used.add(key)
    }
    required.push(key)
    return { ...step, id: key }
  })
  const plans = Object.entries(input.npcPlans ?? {})
    .filter(([, queue]) => queue.length)
    .map(([actor]) => actor)
  const row: AcceptanceCase = {
    id,
    scenario: 'cases/' + id + '.json',
    required,
    ...(plans.length ? { requiredPlans: plans } : {}),
  }
  return { row, scenario: { ...input, steps } }
}
export function exportTests(source: string, destination?: string) {
  const root = realpathSync(source)
  const target = resolve(destination ?? join(dirname(root), basename(root) + '-tests-' + randomUUID()))
  const parent = realpathSync(dirname(target))
  if (inside(root, join(parent, basename(target))) || existsSync(target))
    throw new TypeError('请选择源包以外尚不存在的新目录')
  for (let dir = parent; dirname(dir) !== dir; dir = dirname(dir)) {
    if (existsSync(join(dir, manifestFile))) throw new TypeError('验收套件必须保存在玩家包之外')
  }
  const cases: AcceptanceCase[] = [],
    skipped: string[] = []
  const entries = snapshot(root).map(row => {
    const { id } = row
    if (row.mode === 'incompatible') throw new TypeError(id + ' 的版本或格式不兼容，请先检查原文件。')
    if (row.mode === 'legacy') {
      const entry = checkpoints(id, row.scenario)
      return { row: entry.row, bytes: json(entry.scenario) }
    }
    const check: AcceptanceCase = { id, scenario: 'cases/' + id + '.json', required: requiredSteps(row.scenario) }
    return { row: check, bytes: readFileSync(packPath(root, 'creator-tests/' + id + '.json')) }
  })
  for (const { row } of entries) {
    if (!row.required.length) skipped.push(row.id)
    else {
      if (row.requiredPlans?.some(actor => !/^character:[a-zA-Z0-9_-]+$/.test(actor)))
        throw new TypeError(row.id + ' 的 NPC 标识不符合验收格式')
      cases.push(row)
    }
  }
  if (!cases.length) return { directory: null, skipped, count: 0 }
  mkdirSync(target)
  let complete = false
  try {
    for (const { row, bytes } of entries) if (row.required.length) writeAtomic(target, row.scenario, bytes)
    writeAtomic(target, 'manifest.json', json({ cases }))
    complete = true
    return { directory: target, count: cases.length, skipped }
  } finally {
    if (!complete) rmSync(target, { recursive: true, force: true })
  }
}
type Report = ReturnType<typeof summarizeCase>
type TestCase = Omit<Report, 'status'> & {
  status: Report['status'] | 'cancelled'
  title: string
  durationMs: number
  assertions: StructuredAssertionDetail[]
  report?: RunReport
  stepError?: string
  unusedNpcPlans?: Record<string, number>
}
interface Diagnostic {
  message: string
  file?: string
  jsonPointer?: string
  code?: string
  suggestion?: string
}
export async function runTests(source: string, ids?: unknown, signal?: AbortSignal, includeRevisions = false) {
  const started = performance.now()
  const root = realpathSync(source)
  const selected = snapshot(root, ids)
  // Capture references to exactly what is run. A second read of either the
  // working tree or the case list can already belong to another save.
  const revisions = includeRevisions ? selected.map(({ id, mode, base }) => ({ id, mode, base })) : undefined
  let publication: string | undefined
  const cases: TestCase[] = selected.map(row => ({
    id: row.id,
    title: row.mode === 'incompatible' ? row.id : row.scenario.title,
    status: 'not-run',
    plannedSteps: row.mode === 'incompatible' ? 0 : row.scenario.steps.length,
    executedSteps: 0,
    durationMs: 0,
    checks: [],
    assertions: [],
  }))
  const diagnostics: Diagnostic[] = []
  let notice = '',
    built = false
  const dir = mkdtempSync(join(tmpdir(), 'perspectra-editor-tests-'))
  try {
    if (!signal?.aborted) {
      try {
        notice = await buildPublication(root, dir)
        if (includeRevisions) publication = await exportDigest(dir)
        built = true
      } catch (error) {
        if (error instanceof WorldPackContractError) diagnostics.push(...error.diagnostics)
        else diagnostics.push({ message: error instanceof Error ? error.message : String(error) })
      }
    }
    for (const [i, row] of selected.entries()) {
      const out = cases[i]!
      await yieldToRequests()
      if (signal?.aborted) {
        out.status = 'cancelled'
        continue
      }
      if (!built) {
        out.reason = 'invalid-export'
        continue
      }
      const begin = performance.now()
      let stage = 'host-start-failed'
      try {
        if (row.mode === 'incompatible') {
          out.reason = row.diagnostics[0]?.message ?? '未识别的用例版本'
          continue
        }
        if (row.mode === 'versioned') {
          const report = await runPublished(dir, row.scenario, row.base, signal, new CheckpointStore(source))
          const check = { id: row.id, scenario: row.id, required: requiredSteps(row.scenario) }
          Object.assign(out, summarizeVersioned(check, report), { report })
          continue
        }
        const { id, scenario } = row
        const sim = await LensSimulation.open(dir, scenario.start)
        try {
          stage = 'runner-error'
          const result = await applyScenario(sim, scenario, {
            ...(signal ? { signal } : {}),
            onAssertion: detail => out.assertions.push(detail),
          })
          const plan = checkpoints(id, scenario)
          const report = summarizeCase(plan.row, plan.scenario, result)
          Object.assign(out, report)
          if (result.unusedNpcPlans) out.unusedNpcPlans = result.unusedNpcPlans
          if (report.blockedAt !== undefined) {
            const trace = result.steps[report.blockedAt]!
            // UnmatchedAction lists player offers. Runtime exceptions can contain script data.
            out.stepError = trace.resolutions === undefined && trace.error ? trace.error : '执行出错，请核对操作和起点'
          }
        } finally {
          await sim.close()
        }
      } catch (error) {
        if (signal?.aborted) out.status = 'cancelled'
        else {
          out.status = 'not-run'
          out.reason =
            stage === 'host-start-failed'
              ? '启动失败 · ' + (error instanceof Error ? error.message : String(error))
              : '用例执行异常'
        }
      } finally {
        out.durationMs = Math.round(performance.now() - begin)
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
  const summary = { passed: 0, failed: 0, insufficient: 0, 'not-run': 0, cancelled: 0 }
  for (const row of cases) summary[row.status]++
  return {
    built,
    notice,
    diagnostics,
    cases,
    summary,
    durationMs: Math.round(performance.now() - started),
    ...(revisions
      ? { verifiedAgainst: { files: revisions, ...(publication ? { exportDigest: publication } : {}) } }
      : {}),
  }
}
