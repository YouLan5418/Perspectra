import { isDeepStrictEqual } from 'node:util'
import type { RunCandidate, CaseOperation } from '@perspectra/sdk/debug'
import { DebugFault } from './validate.ts'

function matchesOperation(request: CaseOperation, actual: CaseOperation) {
  const a = request.select,
    b = actual.select
  if (request.interact !== actual.interact || a.version !== b.version) return false
  if (request.target !== undefined && request.target !== actual.target) return false
  if (a.targetKind !== undefined && a.targetKind !== b.targetKind) return false
  if (
    a.fixed &&
    !Object.entries(a.fixed).every(
      ([key, value]) => b.fixed && Object.hasOwn(b.fixed, key) && isDeepStrictEqual(value, b.fixed[key]),
    )
  )
    return false
  if (!a.activity || !b.activity) return !a.activity && !b.activity
  const expected = a.activity,
    port = b.activity
  return (
    expected.key === port.key &&
    expected.phase === port.phase &&
    expected.port === port.port &&
    (expected.openedAt === undefined || expected.openedAt === port.openedAt) &&
    (expected.occurrence === undefined || expected.occurrence === port.occurrence)
  )
}

/** Resolve within this actor's captured menu only. Never consult a refreshed menu
 * or the registry to fill a missing offer. Core rechecks the actual binding on commit. */
export function pickCandidate<T extends RunCandidate>(
  input: RunCandidate['selector'],
  options: readonly T[],
  pointer = '',
): T {
  const matches = options.filter(({ selector }) => {
    if ('move' in input) return 'move' in selector && input.move === selector.move
    if ('activity' in input)
      return 'activity' in selector && input.activity === selector.activity && input.operation === selector.operation
    return 'interact' in selector && matchesOperation(input, selector)
  })
  if (!matches.length)
    throw new DebugFault('selection', 'NO_CANDIDATE', pointer, '本次菜单未提供符合条件的候选。', {
      hint: '核对执行者、当前地点、操作版本和活动阶段。普通操作不匹配活动端口。',
    })
  if (matches.length !== 1)
    throw new DebugFault('selection', 'AMBIGUOUS_CANDIDATE', pointer, '本次菜单中有多项匹配。', {
      hint: '请指定目标、固定业务值，或活动的开启步骤与出现次数。',
    })
  const result = matches[0]!
  if ('interact' in input && 'interact' in result.selector) {
    for (const key of Object.keys(result.selector.select.fixed ?? {})) {
      if (input.arguments && Object.hasOwn(input.arguments, key))
        throw new DebugFault(
          'selection',
          'FIXED_ARGUMENT',
          pointer + '/arguments/' + key.replaceAll('~', '~0').replaceAll('/', '~1'),
          '请移除提供方已固定的参数。',
        )
    }
  }
  return result
}
