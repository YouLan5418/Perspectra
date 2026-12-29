import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import type { CasePack, CaseV1, DebugCaseRef, DebugCaseResult, DebugParams, RunEngine } from '@perspectra/sdk/debug'
import { digest, engineIdentity, exportDigest } from '../simulation/acceptance-identity.ts'
import { decodeCase, readCaseValue } from '../simulation/debug/case-file.ts'
import type { DebugProject } from '../simulation/debug/service.ts'
import { DebugFault } from '../simulation/debug/validate.ts'
import { WorldTestSession, type RunSource } from '../simulation/debug/session.ts'
import { CheckpointStore } from '../simulation/debug/checkpoints.ts'
import { BudgetLedger } from '../simulation/debug/experiment.ts'
import { connectionModes, requireRecordedTime, routePlan, type SavedConnections } from '../simulation/debug/routes.ts'
import { deliverable } from './knowledge.ts'
import { EditConflict } from './project.ts'
import { buildPublication } from './export.ts'
import { capabilityContent } from './capability-content.ts'
import { readTest, saveTest } from './test-files.ts'

type Catalog = Awaited<ReturnType<typeof capabilityContent>>
function identity(): RunEngine {
  const result = engineIdentity()
  if ((result.kind !== 'cli-bundle' && result.kind !== 'source-and-lockfile') || !result.digest)
    throw new DebugFault(
      'identity',
      'UNKNOWN_ENGINE',
      '/pack/engineDigest',
      '不能核实当前引擎的来源。请使用发行版或完整的开发工作区。',
    )
  return { ...result, kind: result.kind, digest: result.digest }
}

async function publishedIdentity(path: string, engine: RunEngine) {
  const catalog = await capabilityContent(path)
  const { pack, selection } = catalog
  const actual: CasePack = {
    id: pack.packId,
    version: pack.packVersion,
    sourceSchemaVersion: 'worldpack-source/v5',
    packHash: pack.packHash,
    exportDigest: await exportDigest(path),
    engineDigest: engine.digest,
    plugins: selection.approved.map(({ manifest, descriptor, setting }) => ({
      id: descriptor.id,
      version: manifest.version,
      artifactDigest: digest(readFileSync(setting.path)),
      ...('dataVersion' in descriptor && typeof descriptor.dataVersion === 'number'
        ? { dataVersion: descriptor.dataVersion }
        : {}),
    })),
  }

  return { actual, catalog }
}
export async function bindPublishedCase(path: string, doc: CaseV1) {
  const engine = identity()
  const { actual, catalog } = await publishedIdentity(path, engine)
  verifyPack(doc.pack, actual)
  resolveReferences(doc, catalog)
  return { engine, hasActivities: catalog.menus.size > 0 }
}
async function publish<T>(
  root: string,
  engine: RunEngine,
  use: (path: string, actual: CasePack, catalog: Catalog) => Promise<T>,
) {
  const path = mkdtempSync(join(tmpdir(), 'frame-pack-'))
  try {
    await buildPublication(root, path)
    const { actual, catalog } = await publishedIdentity(path, engine)
    return await use(path, actual, catalog)
  } finally {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 })
  }
}
function verifyPack(expected: CasePack, actual: CasePack) {
  for (const key of Object.keys(actual) as (keyof CasePack)[]) {
    if (key === 'engineDigest' && !expected.engineDigest) continue
    if (!same(expected[key], actual[key]))
      throw new DebugFault(
        'identity',
        'IDENTITY_MISMATCH',
        '/pack/' + key,
        '用例绑定与本次实际导出不符。请核对改动后再显式更新绑定。',
      )
  }
}
function resolveReferences(
  doc: CaseV1,
  { pack: { content }, registry, menus, status }: Catalog,
  saved?: SavedConnections,
) {
  requireRecordedTime(doc.determinism)
  for (const id of ['main', ...(doc.branches ?? []).map(b => b.id)])
    connectionModes(routePlan(doc, id), menus.size > 0, saved)
  const characters = new Set<string>(content.characters.map(c => c.characterId))
  const places = new Set<string>(content.locations.map(l => l.locationId))
  function exists(ok: boolean, path: string, kind: string) {
    if (!ok) throw new DebugFault('selection', 'UNKNOWN_REFERENCE', path, '当前导出中未找到这个' + kind + '。')
  }
  if ('status' in doc.start && doc.start.status) {
    const checkOwner = (values: object, scope: 'character' | 'world', path: string) => {
      for (const key of Object.keys(values)) {
        const pointer = path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1')
        const def = registry.get('state', key)?.stateDefinition
        exists(def?.ref.scope === scope, pointer, scope + '.' + key)
        if (!status.opening.has(key))
          throw new DebugFault(
            'initialization',
            'INVALID_START',
            pointer,
            scope + '.' + key + ' 由玩法初始化，不支持起点改写。请用操作改变状态后再断言。',
          )
      }
    }
    checkOwner(doc.start.status.public ?? {}, 'world', '/start/status/public')
    for (const [actor, values] of Object.entries(doc.start.status.characters ?? {})) {
      const path = '/start/status/characters/' + actor.replaceAll('~', '~0').replaceAll('/', '~1')
      exists(characters.has(actor), path, '起点角色')
      checkOwner(values, 'character', path)
    }
  }
  function steps(list: CaseV1['steps'], prefix: string) {
    for (const [i, step] of list.entries()) {
      const p = prefix + '/' + i
      const negative =
        step.intent === 'negative' && step.expect?.evidence?.some(e => e.kind === 'failure' && e.layer === 'selection')
      if (!negative) {
        if ('move' in step) exists(places.has(step.move), p + '/move', '地点')
        if ('activity' in step) {
          const options = menus.get(step.activity)
          exists(!!options, p + '/activity', '活动')
          exists(
            ['start', 'suspend', 'resume', 'abandon', 'handoff'].includes(step.operation) ||
              !!options?.operations.some(o => o.id === 'activity:' + step.operation),
            p + '/operation',
            '活动操作',
          )
        }
        if ('interact' in step) {
          const op = registry.get('operation', step.interact)
          exists(!!op, p + '/interact', '操作')
          if (op?.operationRef)
            exists(op.operationRef.version === step.select.version, p + '/select/version', '操作版本')
          const port = step.select.activity
          if (port) {
            const menu = menus.get(port.key)
            exists(!!menu, p + '/select/activity/key', '活动')
            const binding = menu?.operationBindings?.find(
              b =>
                b.id === port.port && b.operation.id === step.interact && b.operation.version === step.select.version,
            )
            exists(!!binding, p + '/select/activity/port', '操作绑定')
            // Script providers may declare phases only on the binding. Never infer an empty menu from absent metadata.
            const phases = binding?.phases?.length ? binding.phases : menu?.phases
            if (phases?.length) exists(phases.includes(port.phase), p + '/select/activity/phase', '活动阶段')
          }
        }
      }
      for (const [j, stub] of (step.decisions ?? []).entries()) {
        const pos = p + '/decisions/' + j
        exists(characters.has(stub.at.actorId), pos + '/at/actorId', '角色')
        if ('habit' in stub.reply) {
          const { destination, trigger } = stub.reply.habit
          exists(places.has(destination), pos + '/reply/habit/destination', '目的地')
          if (typeof trigger.locationId === 'string')
            exists(places.has(trigger.locationId), pos + '/reply/habit/trigger/locationId', '地点')
        }
      }
      for (const [j, e] of (step.expect?.evidence ?? []).entries()) {
        const pos = p + '/expect/evidence/' + j
        if ('actorId' in e) exists(characters.has(e.actorId), pos + '/actorId', '角色')
        if (e.kind === 'knowledge') {
          exists(characters.has(e.at.actorId), pos + '/at/actorId', '角色')
          exists(
            content.documents.some(row => row.documentId === e.documentId && deliverable(row)),
            pos + '/documentId',
            '知识条目',
          )
        }
        if (e.kind === 'state') {
          if (e.ref.scope === 'activity') exists(menus.has(e.ref.activity), pos + '/ref/activity', '活动')
          else {
            const state = registry.get('state', e.ref.key)
            exists(!!state, pos + '/ref/key', '状态')
            exists(
              state?.stateDefinition?.ref.scope === e.ref.scope,
              pos + '/ref/scope',
              '状态作用域 ' + e.ref.scope + '.' + e.ref.key,
            )
          }
          if ('holderId' in e.ref) exists(characters.has(e.ref.holderId), pos + '/ref/holderId', '角色')
          if (e.as !== 'truth') exists(characters.has(e.as), pos + '/as', '角色')
        }
      }
    }
  }
  steps(doc.steps, '/steps')
  for (const [i, branch] of (doc.branches ?? []).entries()) steps(branch.steps, '/branches/' + i + '/steps')
}

export function openDebugProject(source: string): DebugProject {
  const root = realpathSync(source)
  const snapshots = new CheckpointStore(root)
  const id = 'project-' + randomUUID()
  let engine: RunEngine | undefined
  function inspect<T>(use: (path: string, actual: CasePack, catalog: Catalog) => Promise<T>) {
    return publish(root, (engine ??= identity()), use)
  }
  function get(ref: DebugCaseRef): DebugCaseResult {
    try {
      const row = readTest(root, ref.caseId)
      if (row.mode === 'incompatible') return { ref, mode: row.mode, base: row.base, diagnostics: row.diagnostics }
      return { ref, mode: row.mode, base: row.base, scenario: row.scenario } as DebugCaseResult
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      throw new DebugFault('session', 'CASE_NOT_FOUND', '/params/ref/caseId', '找不到这份测试用例。')
    }
  }
  function readInput(args: DebugParams<'create'>, pack: CasePack, catalog: Catalog): RunSource {
    if (!('ref' in args)) {
      verifyPack(args.pack, pack)
      const { title, start, determinism, budget } = args
      return {
        hasActivities: catalog.menus.size > 0,
        doc: {
          title,
          start,
          determinism,
          budget,
          pack,
          schemaVersion: 'perspectra/scenario/v1',
          ...(args.mind ? { mind: args.mind } : {}),
          unmatched: 'abstain',
          steps: [],
        },
        engine: engine!,
        route: 'main',
        policy: args.policy,
        ledger: new BudgetLedger(budget),
      }
    }
    const row = get(args.ref)
    if (row.base !== args.base)
      throw new DebugFault('session', 'FILE_CONFLICT', '/params/base', '原文件已改变，请重新载入后再运行。')
    if (row.mode === 'incompatible')
      throw new DebugFault('schema', 'INCOMPATIBLE_CASE', '/params/ref', '无法执行这个版本，请保留原文件并检查诊断。')
    if (!('schemaVersion' in row.scenario))
      throw new DebugFault(
        'schema',
        'LEGACY_CASE',
        '/params/ref',
        '旧用例可在原验收入口直接执行。要逐帧调试，请另存为版本化用例。',
      )
    const doc = row.scenario
    verifyPack(doc.pack, pack)
    resolveReferences(doc, catalog)
    const ledger = new BudgetLedger(doc.budget, args.budget)
    if (args.route !== 'main') ledger.reserveBranch()
    return {
      doc,
      hasActivities: catalog.menus.size > 0,
      base: args.base,
      caseId: args.ref.caseId,
      engine: engine!,
      route: args.route,
      policy: args.policy,
      ledger,
    }
  }
  return {
    id,
    liveUnits: ['round', 'frame', 'decision'],
    protocols: ['native_multi', 'batch_single', 'legacy_single', 'reflection'],
    checkpoints: 'drained-only',
    describe: () => inspect(async (_path, pack) => ({ projectId: id, pack, engine: engine! })),
    cases: {
      get,
      put({ ref, base, scenario }) {
        try {
          const updated = saveTest(root, { id: ref.caseId, base, scenario })
          return { ref, base: updated.base, ...readCaseValue(updated.scenario) }
        } catch (error) {
          if (error instanceof EditConflict)
            throw new DebugFault('session', 'FILE_CONFLICT', '/params/base', '原文件已改变，请比较新版本或另存。')
          throw error
        }
      },
      async validate({ mode, scenario }) {
        try {
          // Accept original UTF-8 JSON text for editor/agent validation. Validate tokens
          // before any client-side object conversion can discard duplicate keys or round numbers.
          const parsed =
            typeof scenario === 'string' ? decodeCase(Buffer.from(scenario, 'utf8')) : readCaseValue(scenario)
          if (mode === 'resolve' && parsed.mode === 'versioned')
            await inspect(async (_path, pack, catalog) => {
              const doc = parsed.scenario
              verifyPack(doc.pack, pack)
              const initial = 'snapshot' in doc.start ? snapshots.bind(doc.start.snapshot, doc, engine!) : undefined
              resolveReferences(doc, catalog, initial?.value.modes)
              new BudgetLedger(doc.budget)
            })
          return { valid: true, diagnostics: [] }
        } catch (error) {
          if (error instanceof DebugFault) return { valid: false, diagnostics: [error.diagnostic] }
          throw error
        }
      },
    },
    create: params =>
      inspect(async (path, pack, catalog) =>
        WorldTestSession.open(path, { ...readInput(params, pack, catalog), snapshots }),
      ),
    async derive(request, parent) {
      if (!(parent instanceof WorldTestSession))
        throw new DebugFault('session', 'SESSION_NOT_FOUND', '', '缺少测试实例。')
      if (request.method === 'replay') {
        const { ref, route, base, compareTrace } = request.params
        return inspect(async (path, pack, catalog) => {
          const source = readInput({ ref, route, base, policy: 'strict' }, pack, catalog)
          return WorldTestSession.open(path, {
            ...source,
            snapshots,
            ...parent.replay(request.params.expected, source, compareTrace),
          })
        })
      }
      return inspect(async (path, pack) => parent.derive(path, pack, request))
    },
  }
}
