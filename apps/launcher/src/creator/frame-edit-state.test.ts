import type { CaseSelect } from '@perspectra/sdk/debug'
import { describe, it, expect } from 'vitest'
import { frameEdits, sameProposal } from './frame-edit-state.ts'

describe('世界帧局部草稿', () => {
  it('先定位未应用原文，再定位待应用的整条回复，分别跟随自己的编辑器释放', () => {
    const inbox = frameEdits()
    const visited: string[] = []
    const parent = Symbol(),
      first = Symbol(),
      second = Symbol()
    inbox.set(parent, { kind: 'reply', message: '回复', focus: () => visited.push('回复') })
    inbox.set(first, { kind: 'raw', message: '参数', focus: () => visited.push('参数') })
    inbox.set(second, { kind: 'raw', message: '断言', focus: () => visited.push('断言') })
    expect(inbox.pending.value?.message).toBe('参数')
    inbox.pending.value?.focus()
    inbox.set(first)
    inbox.pending.value?.focus()
    inbox.set(second)
    inbox.pending.value?.focus()
    expect(visited).toEqual(['参数', '断言', '回复'])
    inbox.set(parent)
    expect(inbox.pending.value).toBeUndefined()
  })
  it('不同客户端对固定参数的对象键排序不同，选择器仍匹配。数组顺序、值类型和活动阶段必须一致', () => {
    const select: CaseSelect = {
      version: 1,
      activity: { key: 'reading', port: 'night-desk', phase: 'night', openedAt: 'step' },
      fixed: { b: [false, 1], a: 1 },
    }
    const stub = { kind: 'operation' as const, interact: 'count', target: 'desk', select }
    const check = (changes: Partial<typeof stub> & { arguments?: Record<string, number> }) =>
      sameProposal(stub, { ...stub, ...changes })
    expect(
      check({
        select: {
          fixed: { a: 1, b: [false, 1] },
          activity: { openedAt: 'step', phase: 'night', port: 'night-desk', key: 'reading' },
          version: 1,
        },
      }),
    ).toBe(true)
    expect(check({ target: 'shelf' })).toBe(false)
    expect(check({ select: { ...select, activity: { ...select.activity!, phase: 'day' } } })).toBe(false)
    expect(check({ select: { ...select, fixed: { b: [1, false], a: 1 } } })).toBe(false)
    expect(check({ select: { ...select, fixed: { b: [false, '1'], a: 1 } } })).toBe(false)
    expect(check({ arguments: { newValue: 1 } })).toBe(true)
  })
})
