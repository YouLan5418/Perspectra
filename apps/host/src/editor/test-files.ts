import { existsSync, readFileSync, readdirSync, realpathSync, unlinkSync } from 'node:fs'
import { validCheckId, type LensScenario } from '../simulation/scenario.ts'
import { digest } from '../simulation/acceptance-identity.ts'
import { decodeCase, prepareCaseWrite } from '../simulation/debug/case-file.ts'
import { DebugFault } from '../simulation/debug/validate.ts'
import { EditConflict, packPath } from './project.ts'
import { locked, writeAtomic } from './source-files.ts'

const folder = 'creator-tests'
function file(id: unknown) {
  if (!validCheckId(id)) throw new TypeError('用例标识需要 1–80 位字母、数字、短横线或下划线，以字母或数字开头')
  return folder + '/' + id + '.json'
}

function version(root: string, id: string) {
  const bytes = readFileSync(packPath(root, file(id)))
  return { bytes, base: digest(bytes) }
}

export function readTest(root: string, id: string) {
  const { bytes, base } = version(root, id)
  try {
    const parsed = decodeCase(bytes)
    return parsed.mode === 'versioned'
      ? { id, base, mode: parsed.mode, scenario: parsed.scenario }
      : { id, base, mode: parsed.mode, scenario: parsed.scenario as LensScenario }
  } catch (error) {
    if (!(error instanceof DebugFault)) throw error
    return { id, base, mode: 'incompatible' as const, diagnostics: [error.diagnostic], source: bytes.toString('utf8') }
  }
}

export function snapshot(root: string, ids?: unknown) {
  if (ids !== undefined) {
    if (!Array.isArray(ids) || !ids.every(validCheckId) || new Set(ids).size !== ids.length)
      throw new TypeError('用例列表无效或重复')
    return ids.map(id => readTest(root, id))
  }
  const dir = packPath(root, folder)
  return existsSync(dir)
    ? readdirSync(dir)
        .filter(name => name.endsWith('.json'))
        .sort()
        .map(name => readTest(root, name.slice(0, -5)))
    : []
}

function checkBase(root: string, body: Record<string, unknown>) {
  const path = file(body.id)
  const target = packPath(root, path)
  const bytes = existsSync(target) ? readFileSync(target) : undefined
  const base = bytes ? digest(bytes) : null
  if (base !== body.base) throw new EditConflict(path, body.base, base, body.scenario)
  return { path, target, bytes }
}
export function saveTest(source: string, body: Record<string, unknown>) {
  const root = realpathSync(source)
  return locked(root, () => {
    const { path, bytes } = checkBase(root, body)
    const text = prepareCaseWrite(bytes, body.scenario)
    if (text !== undefined) writeAtomic(root, path, text)
    const row = readTest(root, String(body.id))
    if (row.mode === 'incompatible') throw new TypeError('保存后复核失败，请先重新读取用例。')
    return { id: row.id, base: row.base, scenario: row.scenario }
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
