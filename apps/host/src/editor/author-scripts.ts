import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SCRIPT_SOURCE_LIMIT } from '@perspectra/sdk/contracts'
import { PacingScript, statusAuthorFields } from '../official-pack-metadata.ts'
import { LensSimulation } from '../simulation/simulation.ts'
import { buildSource } from './export.ts'
import { checkKnowledgeVariable, knowledgeReferences } from './knowledge.ts'
import { EditConflict, readProject, validateReferences } from './project.ts'
import { authorScriptSource, isAuthorCode, type AuthorScriptKind } from './rule-source.ts'
import { acquireSourceLock, writeAtomic } from './source-files.ts'
import { worldValues } from './world-values.ts'
import { interactionSource, interactionStatePlan } from './interaction-compiler.ts'
import { checkStatusTriggers } from './status-triggers.ts'

const labels = { status: '状态脚本', pacing: '节奏脚本' }
function current(root: string, kind: AuthorScriptKind, key: unknown) {
  const script = authorScriptSource(root, kind)
  if (!script || key !== kind) throw new TypeError('请选择包内已启用且有作者源码的' + labels[kind])
  return script
}
export function readAuthorScript(root: string, kind: AuthorScriptKind, key: unknown) {
  const { path, source } = current(realpathSync(root), kind, key)
  if (kind === 'pacing') return { key: kind, path, source, beats: new PacingScript({ script: source }).beats }
  const { statuses, operations } = statusAuthorFields({ script: source, modules: [] })
  return { key: kind, path, source, statuses, operations }
}

export async function saveAuthorScript(
  source: string,
  kind: AuthorScriptKind,
  body: Record<string, unknown>,
  signal?: AbortSignal,
) {
  const { base, key, source: next } = body
  if (typeof base !== 'string' || typeof next !== 'string' || !isAuthorCode(kind, next))
    throw new TypeError('请填写' + labels[kind] + '作者源码，不要包含自动生成的声明')
  const root = realpathSync(source)
  const release = acquireSourceLock(root)
  try {
    const before = current(root, kind, key)
    if (before.source === next) return readAuthorScript(root, kind, key)
    if (before.source !== base) throw new EditConflict(before.path, base, before.source, next)
    if (Buffer.byteLength(next + before.suffix) > SCRIPT_SOURCE_LIMIT) throw new TypeError(labels[kind] + '过大')
    const project = readProject(root)
    const temp = mkdtempSync(join(tmpdir(), 'perspectra-' + kind + '-script-'))
    try {
      // Draft rules can change the exported suffix. Never publish that suffix back to the source.
      await buildSource(root, temp, project, stage => {
        const staged = current(stage, kind, key)
        if (staged.source !== base) throw new EditConflict(before.path, base, staged.source, next)
        writeAtomic(stage, before.path, next + staged.suffix)
        if (kind !== 'status') return
        checkStatusTriggers(
          root,
          statusAuthorFields({ script: before.source, modules: [] }).statuses,
          statusAuthorFields({ script: next, modules: [] }).statuses,
        )
        const candidate = readProject(stage)
        const check = worldValues(stage, candidate.rules.variables)
        for (const graph of candidate.graphs) validateReferences(graph, candidate, check)
        const { mode, activeDraft } = interactionSource(stage)
        if (mode === 'managed' && activeDraft)
          interactionStatePlan(stage, activeDraft, candidate.rules.variables, check)
        for (const field of project.rules.variables) {
          if (field.editable) continue
          const after = candidate.rules.variables.find(v => v.key === field.key)
          if (isDeepStrictEqual(field, after)) continue
          if (!after && knowledgeReferences(stage, 'world', field.key).length)
            throw new TypeError('知识条件仍引用状态：' + field.key)
          checkKnowledgeVariable(stage, field.key, candidate.rules.variables)
        }
      })
      signal?.throwIfAborted()
      const sim = await LensSimulation.open(temp)
      await sim.close()
    } finally {
      rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
    }
    signal?.throwIfAborted()
    const latest = current(root, kind, key)
    if (latest.source !== base || latest.suffix !== before.suffix)
      throw new EditConflict(before.path, base, latest.source, next)
    writeAtomic(root, before.path, next + before.suffix)
    return readAuthorScript(root, kind, key)
  } finally {
    release()
  }
}
