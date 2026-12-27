import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setImmediate as yieldToRequests } from 'node:timers/promises'
import { compileWorldPackSource, WorldPackContractError } from '@perspectra/world-pack'
import { loadAuthoringContent } from '../authoring-installation.ts'
import { readActivityMenus } from '../runtime/activity-page-catalog.ts'
import { summarizeCase, type AcceptanceCase } from '../simulation/acceptance.ts'
import { digest } from '../simulation/acceptance-identity.ts'
import {
  parseScenario,
  applyScenario,
  validCheckId,
  type LensScenario,
  type StructuredAssertionDetail,
} from '../simulation/scenario.ts'
import { LensSimulation } from '../simulation/simulation.ts'
import { withDraftActivities } from './activity-pages.ts'
import { editorStatusOperations } from './event-options.ts'
import { buildSource } from './export.ts'
import { interactionSource } from './interaction-compiler.ts'
import { EditConflict, inside, manifestFile, packPath, readProject } from './project.ts'
import { locked, writeAtomic } from './source-files.ts'

const folder = 'creator-tests'
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
function file(id: unknown) {
  if (!validCheckId(id)) throw new TypeError('用例标识需要 1–80 位字母、数字、短横线或下划线，以字母或数字开头')
  return folder + '/' + id + '.json'
}
function readCase(root: string, id: string) {
  const bytes = readFileSync(packPath(root, file(id)))
  return { id, base: digest(bytes), scenario: parseScenario(JSON.parse(bytes.toString('utf8'))) }
}
function snapshot(root: string, ids?: unknown) {
  if (ids !== undefined) {
    if (!Array.isArray(ids) || !ids.every(validCheckId) || new Set(ids).size !== ids.length)
      throw new TypeError('用例列表无效或重复')
    return ids.map(id => readCase(root, id))
  }
  const dir = packPath(root, folder)
  return existsSync(dir)
    ? readdirSync(dir)
        .filter(name => name.endsWith('.json'))
        .sort()
        .map(name => readCase(root, name.slice(0, -5)))
    : []
}
export async function testsBook(source: string) {
  const root = realpathSync(source)
  const cases = snapshot(root)
  const project = readProject(root)
  const { characters, locations, items, scenes } = project
  const pack = await compileWorldPackSource(root, [])
  const content = await loadAuthoringContent(root, pack)
  try {
    const menus = withDraftActivities(root, readActivityMenus(root, pack, content), project)
    const status = editorStatusOperations(root, pack, content)
    const gameplay = (content?.gameplay ?? []).flatMap(definition =>
      definition.operations
        .filter(operation => !operation.activity)
        .map(operation => ({
          id: operation.id,
          label: operation.ui?.label ?? operation.id,
          schema: operation.argumentSchema,
        })),
    )
    const states = status.statuses
    const draft = interactionSource(root).draft
    const candidates = {
      characters,
      locations,
      items,
      scenes,
      playerId: pack.content.playerSlots[0]?.characterId,
      activities: [...menus].map(([key, m]) => ({
        key,
        title: m.title,
        operations: ['start', ...m.operations.filter(o => o.id.startsWith('activity:')).map(o => o.id.slice(9))],
      })),
      interactionParameters: gameplay,
      interactions: [
        ...new Set([
          ...pack.interactions.definitions.map(d => d.ref.id),
          ...gameplay.map(o => o.id),
          ...status.operations.map(o => 'status:' + o.id),
          ...(draft?.interactions.map(o => o.id) ?? []),
        ]),
      ],
      publicKeys: [
        ...new Set([
          ...project.rules.variables.map(v => v.key),
          ...states.filter(s => s.owner === 'public').map(s => s.key),
          ...(draft?.variables?.map(v => v.key) ?? []),
        ]),
      ],
      characterKeys: [...new Set(states.filter(s => s.owner === 'character').map(s => s.key))],
    }
    return { cases, candidates, warning: status.warning }
  } finally {
    content?.close()
  }
}
function checkBase(root: string, body: Record<string, unknown>) {
  const path = file(body.id)
  const target = packPath(root, path)
  const base = existsSync(target) ? digest(readFileSync(target)) : null
  if (base !== body.base) throw new EditConflict(path, body.base, base, body.scenario)
  return { path, target }
}
export function saveTest(source: string, body: Record<string, unknown>) {
  const root = realpathSync(source)
  return locked(root, () => {
    const { path } = checkBase(root, body)
    const scenario = parseScenario(body.scenario)
    writeAtomic(root, path, json(scenario))
    return readCase(root, String(body.id))
  })
}
export function deleteTest(source: string, body: Record<string, unknown>) {
  const root = realpathSync(source)
  return locked(root, () => {
    const { target } = checkBase(root, body)
    unlinkSync(target)
    return { deleted: body.id }
  })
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
  const entries = snapshot(root).map(({ id, scenario }) => checkpoints(id, scenario))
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
    for (const { row, scenario } of entries) if (row.required.length) writeAtomic(target, row.scenario, json(scenario))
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
export async function runTests(source: string, ids?: unknown, signal?: AbortSignal) {
  const started = performance.now()
  const root = realpathSync(source)
  const selected = snapshot(root, ids)
  const cases: TestCase[] = selected.map(({ id, scenario }) => ({
    id,
    title: scenario.title,
    status: 'not-run',
    plannedSteps: scenario.steps.length,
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
        notice = await buildSource(root, dir)
        built = true
      } catch (error) {
        if (error instanceof WorldPackContractError) diagnostics.push(...error.diagnostics)
        else diagnostics.push({ message: error instanceof Error ? error.message : String(error) })
      }
    }
    for (const [i, { id, scenario }] of selected.entries()) {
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
  return { built, notice, diagnostics, cases, summary, durationMs: Math.round(performance.now() - started) }
}
