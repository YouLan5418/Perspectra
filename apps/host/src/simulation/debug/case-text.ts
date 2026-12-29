import { isDeepStrictEqual } from 'node:util'

export class CaseTextError extends TypeError {
  readonly pointer: string
  constructor(pointer: string, message: string) {
    super(message)
    this.pointer = pointer
  }
}

type IntegerPolicy = boolean | ((document: unknown) => boolean)
function located(source: string, policy: IntegerPolicy, edits?: { next: unknown }) {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    throw new CaseTextError('', '测试文件不是有效的 JSON，请检查标点、引号与括号。')
  }
  const strict = typeof policy === 'boolean' ? policy : policy(parsed)
  // The native parser validates the syntax. Walk its tokens once to locate duplicate names,
  // numbers rounded by JSON.parse and the smallest changed spans, including escaped strings.
  const token = /\s*("(?:\\.|[^"\\])*"|[{}[\],:]|[^\s,[\]{}:"]+)/guy
  const take = () => {
    const result = token.exec(source)
    if (!result) throw new CaseTextError('', '无法定位原始字段。')
    return result[1]!
  }
  const changes: { start: number; end: number; text: string }[] = []
  function visit(previous: unknown, next: unknown, pointer: string, depth: number, write: boolean) {
    if (depth > 100) throw new CaseTextError(pointer, '测试用例嵌套过深。')
    const raw = take()
    const start = token.lastIndex - raw.length
    const array = raw === '['
    const object = raw === '{'
    const different = write && !isDeepStrictEqual(previous, next)
    const descend =
      different &&
      (array || object) &&
      !!next &&
      typeof next === 'object' &&
      Array.isArray(next) === array &&
      Object.keys(previous as object).length === Object.keys(next).length &&
      Object.keys(previous as object).every(key => Object.hasOwn(next, key))
    if (object || array) {
      const stop = array ? ']' : '}'
      const names = new Set<string>()
      let index = 0
      const position = token.lastIndex
      if (take() !== stop) {
        token.lastIndex = position
        do {
          const key = array ? String(index++) : (JSON.parse(take()) as string)
          const path = pointer + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1')
          if (names.has(key)) throw new CaseTextError(path, '同一对象中的字段名不能重复。')
          if (!key.isWellFormed()) throw new CaseTextError(pointer, '字段名含无效 Unicode。')
          names.add(key)
          if (object) take() // colon
          visit(
            (previous as Record<string, unknown>)[key],
            descend ? (next as Record<string, unknown>)[key] : undefined,
            path,
            depth + 1,
            descend,
          )
        } while (take() !== stop)
      }
    } else if (typeof previous === 'string' && !previous.isWellFormed()) {
      throw new CaseTextError(pointer, '字符串含无效 Unicode。')
    } else if (
      typeof previous === 'number' &&
      strict &&
      (!Number.isSafeInteger(previous) || Object.is(previous, -0) || raw !== String(previous))
    ) {
      throw new CaseTextError(pointer, '请使用安全整数，不能使用负零、小数或科学记数法。')
    }
    if (different && !descend) changes.push({ start, end: token.lastIndex, text: JSON.stringify(next) })
  }
  visit(parsed, edits?.next, '', 0, !!edits)
  return { parsed, changes }
}

export function decodeCaseText(source: string, strict: IntegerPolicy = true): unknown {
  return located(source, strict).parsed
}

/** Patch the original document, never an editor approximation. Validate before writeAtomic. */
export function patchCaseText(source: string, next: unknown, strict = true): string {
  const { changes } = located(source, strict, { next })
  if (!changes.length) return source
  let result = '',
    offset = 0
  for (const change of changes) {
    result += source.slice(offset, change.start) + change.text
    offset = change.end
  }
  result += source.slice(offset)
  if (!isDeepStrictEqual(decodeCaseText(result, strict), next))
    throw new CaseTextError('', '无法无损写回此用例，已保留原稿。')
  return result
}
