import type { PlayerView } from '@perspectra/frontend'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { acceptsVariableValue, conditionLeaves, rulingTargets, type Scalar } from '@perspectra/world-pack/editor-fields'
import { FrontendActions } from '../runtime/frontend-adapter.ts'
import { isJsonObject } from '@perspectra/sdk/contracts'
import { readRulingScript } from './adjudication-files.ts'
import { validateExportedOperations } from './operation-catalog.ts'
import { validateExportedPages } from '../runtime/activity-page-catalog.ts'
import { validateExportedEvents } from './event-options.ts'
import { materializePresets } from './presets.ts'
import { checkKnowledgeActivities, materializeKnowledge } from './knowledge.ts'
import { ruleEdits, materializeRules, ruleSources, managedPacingSettings } from './rule-source.ts'
import { worldValues, checkInitialValues } from './world-values.ts'
import { validateAutonomyStateReferences } from './state-references.ts'
import { materializeInteractions, interactionModuleId, type InteractionsDraft } from './interaction-compiler.ts'
import { checkPacingReferences } from './pacing-settings.ts'
import { materializeTables } from './encounter-tables.ts'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { activityScriptPath } from '../runtime/activity-source.ts'
import type { HostState } from '../runtime/http-server.ts'
import { LensSimulation, matchAction, trialVariant } from '../simulation/simulation.ts'
import { assertStep, playerControls } from './trial-controls.ts'
export { assertStep } from './trial-controls.ts'
import { authoringPlugins } from '../authoring-installation.ts'
import { validateInstalledPack } from '../pack-validation.ts'
import { declaredSourceFiles } from '../pack-source.ts'
import {
  graphPorts,
  graphReferences,
  activityScript,
  generatedActivitySource,
  validateFlowTextLimits,
  type EditorGraph,
  type ParsedGraph,
  type EditorGraphV2,
} from './activity-graph.ts'
import {
  draftFolder,
  inside,
  layoutFolder,
  manifest,
  manifestFile,
  packPath,
  readProject,
  validateReferences,
} from './project.ts'

function copyEntry(source: string, target: string, name: string): void {
  if (/^creator-flow\.json$/i.test(name)) throw new TypeError('流程清单不能声明为玩家包资源')
  if (/^creator-tests(?:\/|$)/i.test(name)) throw new TypeError('验收用例不能声明为玩家包资源')
  const from = packPath(source, name),
    to = packPath(target, name),
    stat = lstatSync(from)
  if (stat.isDirectory()) {
    mkdirSync(to, { recursive: true })
    for (const file of readdirSync(from)) copyEntry(source, target, name + '/' + file)
  } else if (stat.isFile()) {
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(from, to)
  } else throw new TypeError('资源不是普通文件：' + name)
}
export function materializeSource(
  root: string,
  target: string,
  snapshot = readProject(root),
  prepare?: (stage: string) => void,
  overrides?: { interactions?: InteractionsDraft; createAsset?: string },
) {
  const m = manifest(root),
    files = declaredSourceFiles(m)
  for (const name of [
    'frontend',
    'model-preset.json',
    'role-presets.json',
    'cover.png',
    'cover.jpg',
    'cover.jpeg',
    'cover.webp',
  ]) {
    if (existsSync(packPath(root, name))) files.add(name)
  }
  for (const module of snapshot.adjudications) files.add(module.path)
  for (const name of files) {
    // A selected plugin may name a missing config. Its enable form supplies that one file before validation.
    if (name === overrides?.createAsset && m.assetFiles.includes(name) && !existsSync(packPath(root, name))) continue
    copyEntry(root, target, name)
  }
  const assets = new Set(m.assetFiles)
  for (const module of snapshot.adjudications) assets.add(module.path)
  const originalManifest = readFileSync(packPath(root, manifestFile), 'utf8')
  const raw = JSON.parse(originalManifest)
  // readProject also decodes dormant generated assets for editing. Only an explicit draft
  // can opt into enabling pack-scripts, and it cannot opt unrelated assets in with it.
  if (!raw.plugins?.['pack-scripts']) {
    const graphs = snapshot.graphs.filter(g => existsSync(packPath(root, draftFolder + '/' + g.key + '.json')))
    if (graphs.length && graphs.length !== snapshot.graphs.length)
      throw new TypeError('启用活动也会启用已有的活动脚本。请先核对并在源清单显式启用 pack-scripts。')
    snapshot = { ...snapshot, graphs }
  }
  const targets = new Set<string>()
  const previousTargets = new Set<string>()
  const receivers = new Map<string, string>()
  const opaque = !!raw.plugins?.['pack-scripts'] && snapshot.scripts.length > 0
  function collect(graph: ParsedGraph, result: Set<string>) {
    if (graph.graphVersion === 2)
      for (const node of graph.nodes) if (node.kind === 'end' && node.nextActivity) result.add(node.nextActivity)
  }
  const check = worldValues(root, snapshot.rules.variables)
  checkInitialValues(snapshot.rules.variables, check)
  for (const graph of snapshot.graphs) {
    validateReferences(graph, snapshot, check)
    if (graph.graphVersion === 2) validateFlowTextLimits(graph)
    collect(graph, targets)
    if (!opaque) continue
    const file = activityScriptPath(graph.key)
    if (!assets.has(file)) continue
    const prior = generatedActivitySource(readFileSync(packPath(root, file), 'utf8'))
    if (!prior || prior.graph.key !== graph.key) continue
    collect(prior.graph, previousTargets)
    if (prior.bindings.receives && prior.bindings.handoffKey) receivers.set(graph.key, prior.bindings.handoffKey)
  }
  // An edited sender is author-owned. Keep its independently verified receiving
  // hooks. An explicit unlink on an intact sender still retires the old binding.
  let preserveSlot = opaque && !previousTargets.size
  for (const [key] of receivers) {
    if (previousTargets.has(key)) continue
    preserveSlot = true
    targets.add(key)
  }
  // Start hooks receive the player's world view without an actor ID. Use the same slot as reference checks.
  const playerId = snapshot.playerId
  const edits = ruleEdits(root)
  checkPacingReferences(snapshot, managedPacingSettings(root, edits)?.config)
  const plan = materializeInteractions(root, target, raw, assets, snapshot, check, overrides?.interactions)
  const handoffKey = materializeRules(
    root,
    target,
    assets,
    raw,
    edits,
    {
      reserved: plan.owned,
      preserveSlot,
      consumer: interactionModuleId,
      ...(plan.stateReferences
        ? { writes: new Set(plan.stateReferences.filter(ref => ref.access !== 'read').map(ref => ref.key)) }
        : {}),
    },
    targets.size > 0,
  )
  for (const [key, slot] of receivers)
    if (
      !previousTargets.has(key) &&
      (slot !== handoffKey || snapshot.graphs.find(g => g.key === key)?.graphVersion !== 2)
    )
      throw new TypeError(
        activityScriptPath(key) + ' 的接力来源已转为手写脚本，请核对 scripts/status.js 与接收活动后再导出',
      )
  materializeTables(root, target, assets, raw)
  materializeKnowledge(root, target, raw, assets)
  if (snapshot.graphs.length && assets.has('knowledge.json')) checkKnowledgeActivities(root, snapshot.graphs)
  materializePresets(root, target, assets)
  for (const graph of snapshot.graphs) {
    const name = activityScriptPath(graph.key),
      original = packPath(root, name)
    const keys = new Set(graphReferences(graph).flatMap(c => (c.ruling?.kind === 'script' ? [c.ruling.script] : [])))
    const sources = Object.fromEntries(
      [...keys].sort().map(k => [k, readRulingScript(target, k).source.replaceAll('\r\n', '\n')]),
    )
    const prior = existsSync(original) ? { name, source: readFileSync(original, 'utf8') } : undefined
    const output = activityScript(
      graph,
      sources,
      {
        ...(playerId ? { playerId } : {}),
        ...(handoffKey ? { handoffKey } : {}),
        receives: targets.has(graph.key),
      },
      prior,
    )
    if (assets.has(name) && prior?.source === output) continue
    const script = packPath(target, name)
    mkdirSync(dirname(script), { recursive: true })
    writeFileSync(script, output)
    assets.add(name)
  }
  if (snapshot.graphs.length) {
    if (
      !raw.plugins?.['pack-scripts'] &&
      (snapshot.scripts.length || assets.has('scripts/status.js') || assets.has('plugins.json'))
    )
      throw new TypeError('启用活动也会启用这个包里已有的脚本。请先核对脚本并在源清单显式启用 pack-scripts。')
    raw.plugins = { ...raw.plugins, 'pack-scripts': raw.plugins?.['pack-scripts'] ?? {} }
  }
  if (assets.size !== m.assetFiles.length || m.assetFiles.some(f => !assets.has(f))) raw.assetFiles = [...assets]
  writeFileSync(
    join(target, manifestFile),
    JSON.stringify(raw) === JSON.stringify(JSON.parse(originalManifest))
      ? originalManifest
      : JSON.stringify(raw, null, 2) + '\n',
  )
  prepare?.(target)
  return snapshot
}

export async function buildSource(
  root: string,
  target: string,
  project?: ReturnType<typeof readProject>,
  prepare?: (stage: string) => void,
  overrides?: Parameters<typeof materializeSource>[4],
) {
  const snapshot = materializeSource(root, target, project, prepare, overrides)
  // Check the exact generated declarations, including changes made by a staged save. Handwritten
  // and plugin schemas are checked against their real provider at assembly, without guessing defaults.
  if (manifest(target).plugins?.['official-autonomy'])
    validateAutonomyStateReferences(
      target,
      ruleSources(target).variables.filter(variable => variable.editable),
    )
  const notice = await validateInstalledPack(target, authoringPlugins())
  await validateExportedEvents(target)
  await validateExportedPages(target)
  if (
    manifest(target).operationGrants ||
    snapshot.scripts.length ||
    snapshot.graphs.some(g => graphPorts(g).some(port => port.operation))
  )
    await validateExportedOperations(target)
  return notice
}
/** The exact publication tree. The debugger and delivery hash these bytes, including reusable layout sidecars. */
export async function buildPublication(root: string, stage: string) {
  const snapshot = readProject(root)
  const notice = await buildSource(root, stage, snapshot)
  const flow = join(root, 'creator-flow.json')
  if (lstatSync(flow, { throwIfNoEntry: false })?.isFile()) copyFileSync(flow, join(stage, 'creator-flow.json'))
  for (const graph of snapshot.graphs) {
    if (!graph.layout?.length) continue
    mkdirSync(packPath(stage, layoutFolder), { recursive: true })
    writeFileSync(
      packPath(stage, layoutFolder + '/' + graph.key + '.json'),
      JSON.stringify(graph.layout, null, 2) + '\n',
    )
  }

  return notice
}

export async function exportProject(source: string, destination?: string) {
  const root = realpathSync(source),
    target = resolve(destination ?? join(dirname(root), basename(root) + '-export-' + randomUUID()))
  const parent = realpathSync(dirname(target))
  if (inside(root, join(parent, basename(target))) || existsSync(target))
    throw new TypeError('请选择源包以外尚不存在的新目录')
  const stage = mkdtempSync(join(parent, '.perspectra-export-'))
  try {
    await buildPublication(root, stage)
    if (existsSync(target)) throw new TypeError('导出目标已存在')
    renameSync(stage, target)
    return { directory: target }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

interface TrialStep {
  id: string
  variant?: string
  target?: string
  arguments?: WorldJsonObject
}
function readTrialStep(value: unknown): TrialStep {
  if (typeof value === 'string' && value.trim()) return { id: value }
  if (
    !isJsonObject(value) ||
    typeof value.id !== 'string' ||
    !value.id.trim() ||
    Object.keys(value).some(k => k !== 'id' && k !== 'target' && k !== 'variant' && k !== 'arguments') ||
    (value.variant !== undefined && (typeof value.variant !== 'string' || !value.variant.trim())) ||
    (value.target !== undefined && (typeof value.target !== 'string' || !value.target.trim())) ||
    (value.arguments !== undefined && !isJsonObject(value.arguments))
  )
    throw new TypeError('请指定单个选项或操作序列')
  return {
    id: value.id,
    ...(value.variant !== undefined ? { variant: value.variant } : {}),
    ...(value.target !== undefined ? { target: value.target } : {}),
    ...(value.arguments !== undefined ? { arguments: value.arguments as WorldJsonObject } : {}),
  }
}

/** The preview consumes the current role's offers. A port is not an independent executable. */
function trialBindings(state: HostState, key: string) {
  const index = new Map<string, WorldJsonObject[]>()
  for (const action of state.availableActions ?? []) {
    if (action.actionType !== 'interact') continue
    for (const row of action.interactions ?? []) {
      const b = row.activityBinding
      if (!isJsonObject(b) || b.key !== key || typeof b.id !== 'string') continue
      const options = index.get(b.id) ?? []
      options.push(row)
      index.set(b.id, options)
    }
  }
  return index
}

export async function playActivity(
  source: string,
  key: string,
  scenes: Record<string, string> = {},
  operation?: string | string[],
  expected?: EditorGraph | EditorGraphV2,
  start: { take?: unknown; world?: unknown; operations?: unknown } = {},
) {
  const root = realpathSync(source),
    snapshot = readProject(root),
    graph = snapshot.graphs.find(g => g.key === key)
  if (!graph) throw new TypeError('找不到可编辑活动：' + key)
  if (expected && JSON.stringify(expected) !== JSON.stringify(graph))
    throw new TypeError('草稿刚有更新，请重新读取后试玩')
  const path =
    start.operations === undefined
      ? operation === undefined
        ? []
        : Array.isArray(operation)
          ? operation
          : [operation]
      : start.operations
  if ((start.operations !== undefined && operation !== undefined) || !Array.isArray(path))
    throw new TypeError('请指定单个选项或操作序列')
  const requests = path.map(readTrialStep)
  const predicates = graphReferences(graph).flatMap(c => conditionLeaves(c.condition))
  const take = start.take === undefined ? [] : start.take
  if (
    !Array.isArray(take) ||
    take.some(id => typeof id !== 'string' || !predicates.some(p => p.kind === 'held' && p.ref === id)) ||
    new Set(take).size !== take.length
  )
    throw new TypeError('试玩拿取物品须来自本活动的持有条件且不能重复')
  const overrides = start.world === undefined ? {} : start.world
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))
    throw new TypeError('试玩世界变量须为键值表')
  const world: Record<string, Scalar> = {}
  for (const [key, value] of Object.entries(overrides)) {
    const def = snapshot.rules.variables.find(v => v.key === key && v.readable)
    if (!def || !predicates.some(p => p.kind === 'world' && p.ref === key) || !acceptsVariableValue(def, value))
      throw new TypeError('试玩世界变量不可用或值不符合声明：' + key)
    world[key] = value
  }
  const dir = mkdtempSync(join(tmpdir(), 'perspectra-editor-play-'))
  try {
    await buildSource(root, dir, snapshot)
    const sim = await LensSimulation.open(dir, {
      scenes,
      ...(Object.keys(world).length ? { status: { public: world } } : {}),
    })
    try {
      if (take.length) {
        const controls = playerControls(sim, sim.playerId)
        for (const id of take)
          await controls.itemAction(id, 'status:take', '起点无法拿起物品，请核对玩家地点和拾取规则：' + id)
      }
      // Taking an item is itself a round and can already have started this activity.
      const startedOnTake =
        take.length > 0 &&
        (await sim.state()).activities?.some(
          a => a.activityKey === key && (a.game as WorldJsonObject | undefined)?.active === true,
        ) === true
      if (!startedOnTake) {
        const started = await sim.step({
          kind: 'activity',
          request: { activityKey: key, activityId: null, revision: 0, operation: 'start', parameters: {} },
        })
        if (started.error?.includes('开始条件尚未满足') && graph.graphVersion === 2)
          throw new TypeError(
            graph.autoStart
              ? '自动开始条件尚未满足，请调整推演起点的场景、物品或世界变量。'
              : '此活动需要接力开始，请从来源活动推演。',
          )
        assertStep(started)
      }
      async function inspect() {
        const state = await sim.state()
        const a = state.activities?.find(a => a.activityKey === key)
        const scene = state.world.currentScene
        const phase = String((a?.game as WorldJsonObject | undefined)?.phase ?? 'ended')
        const offered = new Set(
          Array.isArray(a?.options)
            ? a.options.map(o => String((o as { definitionRef: { id: string } }).definitionRef.id))
            : [],
        )
        const bindings = trialBindings(state, key)
        const checks = graphPorts(graph!, phase).map(c => {
          const options = bindings.get(c.id) ?? []
          const counts = new Map<string, number>()
          for (const { targetRef: t } of options)
            if (isJsonObject(t) && typeof t.id === 'string') counts.set(t.id, 1 + (counts.get(t.id) ?? 0))
          return {
            id: c.id,
            label: c.label,
            condition: c.condition,
            available: c.operation ? options.length > 0 : offered.has('activity:' + c.id),
            ...(c.operation
              ? {
                  targets: options.flatMap(row => {
                    const ref = row.targetRef
                    if (!isJsonObject(ref) || typeof ref.id !== 'string') return []
                    const id = ref.id,
                      name = state.actionNames?.[id] ?? id
                    const to = isJsonObject(row.arguments) ? row.arguments.recipientId : undefined
                    const hint = typeof to === 'string' ? '给 ' + (state.actionNames?.[to] ?? to) : row.label
                    return [
                      {
                        id,
                        name,
                        ...((counts.get(id) ?? 0) > 1
                          ? { variant: trialVariant(row), name: name + ' · ' + String(hint ?? c.label) }
                          : {}),
                      },
                    ]
                  }),
                }
              : {}),
          }
        })
        return {
          bindings,
          id: a?.id,
          revision: a?.revision,
          phase,
          checks,
          // Use the same player-visible names as the stage, including changes made during play.
          scene: scene ? { locationName: scene.locationName, visibleCharacters: scene.presentNpcNames } : null,
        }
      }
      let current = await inspect()
      if (typeof current.id !== 'string') throw new TypeError('活动未能开始，请检查开局和参与者')
      const initial = current.checks
      const ruling = graphReferences(graph).find(c => c.id === operation)?.ruling
      const target =
        ruling &&
        rulingTargets(snapshot.rules.variables, graph.variables ?? [], key).find(
          v => v.kind === ruling.target.kind && v.key === ruling.target.ref,
        )
      const player = target ? new FrontendActions(sim.previewRuntime) : undefined
      function visibleValue(view: PlayerView) {
        if (!target) return null
        const activity = view.activities?.find(a => a.key === key)
        const variables =
          target.kind === 'local' ? activity?.[target.scope === 'private' ? 'private' : 'public'].variables : undefined
        const value =
          target.kind === 'world'
            ? view.statusBar?.find(s => s.key === target.key && s.holderId === null && s.current)?.value
            : (variables as WorldJsonObject | undefined)?.[target.key]
        return typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string' ? value : null
      }
      const before = player ? visibleValue(await player.view()) : null
      const steps = []
      for (const request of requests) {
        const { id } = request
        if (typeof current.id !== 'string' || current.phase === 'ended')
          throw new TypeError('活动已结束，无法继续：' + id)
        const binding = graphPorts(graph, current.phase).find(p => p.id === id)?.operation
        if (
          !binding &&
          (request.target !== undefined || request.variant !== undefined || request.arguments !== undefined)
        )
          throw new TypeError('活动本地选项不接受业务目标或参数：' + id)
        const trace = binding
          ? await sim.step({
              kind: 'action',
              action: matchAction(
                {
                  interact: binding.id,
                  ...(request.target ? { target: request.target } : {}),
                  ...(request.variant ? { variant: request.variant } : {}),
                  ...(request.arguments ? { arguments: request.arguments } : {}),
                },
                [{ actionType: 'interact', interactions: current.bindings.get(id) ?? [] }],
              ),
            })
          : await sim.step({
              kind: 'activity',
              request: {
                activityKey: key,
                activityId: current.id,
                revision: Number(current.revision),
                operation: id,
                parameters: {},
              },
            })
        const rejection = trace.lines.find(line => line.kind === 'rejected' && line.actorId === sim.playerId)
        const resolution = trace.resolutions?.find(r => r.sourceRole === 'player' && r.accepted === false)
        const code = (resolution?.rejection as WorldJsonObject | undefined)?.code
        if (typeof operation === 'string' || trace.fault) assertStep(trace)
        // The activity entrance may return a refusal as an error without committing an action event.
        const rejectReason = trace.error ?? rejection?.text ?? (resolution ? '操作被拒绝' : undefined)
        const fromPhase = current.phase
        const sourceId = current.id
        current = await inspect()
        const nextKey = trace.lines.find(line => line.kind === 'activity' && line.operation === 'start')?.activityKey
        // An independent nomination may also start on this round. Report only this instance's receipt.
        let nextActivity: string | undefined
        if (
          nextKey &&
          graph.graphVersion === 2 &&
          graph.nodes.some(n => n.kind === 'end' && n.nextActivity === nextKey)
        ) {
          const target = (await sim.state()).activities?.find(a => a.activityKey === nextKey)
          const receipt = (target?.game as { private?: { handoff?: string } } | undefined)?.private?.handoff
          if (receipt === nextKey + ':' + sourceId) nextActivity = nextKey
        }
        steps.push({
          ...(nextActivity ? { nextActivity } : {}),
          operation: id,
          ...(request.target ? { target: request.target } : {}),
          ...(request.variant ? { variant: request.variant } : {}),
          ...(request.arguments ? { arguments: request.arguments } : {}),
          fromPhase,
          id: current.id,
          revision: current.revision,
          phase: current.phase,
          checks: current.checks,
          lines: trace.lines,
          ...(trace.error ? { error: trace.error } : {}),
          ...(typeof code === 'string' ? { rejectionCode: code } : {}),
          ...(rejectReason ? { rejectReason } : {}),
        })
        if (rejectReason) break
      }
      const settlement =
        player && target ? { label: target.label, before, after: visibleValue(await player.view()) } : undefined
      return {
        graph,
        ...(startedOnTake ? { startedOnTake } : {}),
        phase: current.phase,
        scene: current.scene,
        steps,
        checks: typeof operation === 'string' ? initial : current.checks,
        currentChecks: current.checks,
        ...(settlement ? { settlement } : {}),
        ...(steps.length ? { lines: steps.flatMap(s => s.lines) } : {}),
        scenes,
        packHash: sim.packHash,
      }
    } finally {
      await sim.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function playRules(root: string, rounds: unknown) {
  if (typeof rounds !== 'number' || !Number.isSafeInteger(rounds) || rounds < 1 || rounds > 16)
    throw new TypeError('试玩回合数应为 1–16')
  const dir = mkdtempSync(join(tmpdir(), 'perspectra-rule-play-'))
  try {
    await buildSource(realpathSync(root), dir)
    const sim = await LensSimulation.open(dir)
    try {
      const timeline = []
      for (let i = 1; i <= rounds; i++) {
        const step = await sim.step({ kind: 'wait' })
        assertStep(step)
        timeline.push({ round: i, lines: step.lines.filter(l => l.kind === 'status'), pacing: step.pacing })
      }
      return { timeline, occurrences: sim.worldOccurrences(), publicStatus: (await sim.statusTruth()).public }
    } finally {
      await sim.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
