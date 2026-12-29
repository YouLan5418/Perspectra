import { parseScenario } from '../scenario.ts'
import { isDeepStrictEqual } from 'node:util'
import type { CaseLegacy, CaseV1 } from '@perspectra/sdk/debug'
import { CaseTextError, decodeCaseText, patchCaseText } from './case-text.ts'
import { DebugFault, parseVersioned } from './validate.ts'

export type ParsedCase = { mode: 'legacy'; scenario: CaseLegacy } | { mode: 'versioned'; scenario: CaseV1 }

const versioned = (value: unknown) =>
  typeof value === 'object' && value !== null && Object.hasOwn(value, 'schemaVersion')
export function readCaseValue(value: unknown): ParsedCase {
  if (versioned(value)) return { mode: 'versioned', scenario: parseVersioned(value) }
  try {
    return { mode: 'legacy', scenario: parseScenario(value) as CaseLegacy }
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    const [path, message] = error.message.split('：', 2)
    const pointer = message
      ? (path ?? '')
          .replace(/^\$\.?/u, '')
          .replaceAll('~', '~0')
          .replaceAll('/', '~1')
          .replace(/\[(\d+)\]/gu, '.$1')
          .split('.')
          .filter(Boolean)
          .map(part => '/' + part)
          .join('')
      : ''
    throw new DebugFault('schema', 'INVALID_LEGACY', pointer, message ?? '无效的旧版用例。')
  }
}

export function decodeCase(bytes: Uint8Array) {
  let source: string
  try {
    source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new DebugFault('schema', 'INVALID_UTF8', '', '请使用 UTF-8 保存测试文件。原件未更改。')
  }
  try {
    const value = decodeCaseText(source, false)
    if (versioned(value)) decodeCaseText(source, true)
    return { ...readCaseValue(value), source }
  } catch (error) {
    if (error instanceof CaseTextError) throw new DebugFault('schema', 'INVALID_JSON', error.pointer, error.message)
    throw error
  }
}

/** Under the existing source lock, after byte-level CAS. Undefined means don't touch the file. */
export function prepareCaseWrite(original: Uint8Array | undefined, candidate: unknown) {
  const previous = original === undefined ? undefined : decodeCase(original)
  const next = readCaseValue(candidate)
  if (!previous) {
    const text = JSON.stringify(next.scenario, null, 2) + '\n'
    if (!isDeepStrictEqual(decodeCase(Buffer.from(text)).scenario, next.scenario))
      throw new DebugFault('schema', 'LOSSY_WRITE', '', '此用例不能无损保存。')
    return text
  }
  if (previous.mode !== next.mode)
    throw new DebugFault('schema', 'SAVE_AS_REQUIRED', '/schemaVersion', '版本有变化，请另存为新用例并保留原件。')
  if (isDeepStrictEqual(previous.scenario, next.scenario)) return undefined
  return patchCaseText(previous.source, next.scenario, next.mode === 'versioned')
}
