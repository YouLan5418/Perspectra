import { expect, it, vi } from 'vitest'
import type { TestBook } from './scenario-model.ts'
import { useFrameLab } from './use-frame-lab.ts'
import { appendMark } from './frame-model.ts'

const bridge = vi.hoisted(() => vi.fn())
vi.mock('./frame-model.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('./frame-model.ts')>()),
  frameClient: () => bridge,
}))
vi.mock('./editor-api.ts', () => ({ editorRequest: async () => ({}) }))
const key = { branch: 'main', stepId: 'greeting' }
const branch = { ...key, branch: 'alternate' }
const mark = { step: key, check: { kind: 'frames' as const, count: 1 } }
function rig(policy = 'strict') {
  const pack = { packHash: 'same pack', exportDigest: 'same export', plugins: [] }
  const scenario = {
    schemaVersion: 'perspectra/scenario/v1',
    title: '同题',
    pack,
    steps: [{ id: key.stepId, say: '你好' }],
  }
  const status = {
    handle: { instance: 'run1', branch: 'main' },
    pending: [],
    drained: true,
    policy,
    state: 'settled',
  }
  const project = { projectId: 'trial', pack }
  const trace = {
    runId: 'run1',
    route: 'main',
    identity: { scenarioFileDigest: 'v1', pack },
    entries: [{ kind: 'round', step: branch, edge: 'begin' }],
    decisions: [{ prepared: { step: branch } }],
  }
  let instances = [{ status, caseId: 'a', title: '同题' }]
  let version = 'v1'
  bridge.mockImplementation(async (method: string, params: { scenario?: unknown }) => {
    switch (method) {
      case 'describe':
        return { project, instances }
      case 'result':
        return {
          status: instances[0]!.status,
          trace,
          report: {
            runId: 'run1',
            identity: trace.identity,
            status: 'passed',
            routes: [{ route: 'main', status: 'passed' }],
          },
        }
      case 'case.get':
        return { base: version, scenario: structuredClone(scenario) }
      case 'case.validate':
        return { valid: true, diagnostics: [] }
      case 'case.put':
        return { base: 'written', scenario: params.scenario }
      case 'read':
        return instances[0]!.status
      case 'record':
        return { draft: structuredClone(scenario) }
      default:
        throw Error(method)
    }
  })
  return {
    lab: useFrameLab({} as TestBook, () => {}),
    replaceGame: () => {
      project.pack = { ...pack, exportDigest: 'updated export' }
    },
    replaceInstance: () => {
      instances = [
        { status: { ...status, handle: { ...status.handle, instance: 'run2' } }, caseId: 'a', title: '同题' },
      ]
    },
    change: () => {
      version = 'v2'
    },
  }
}
it('外部关闭当前实例后不接管另一份同名录制，保留未保存的用例', async () => {
  const { lab, replaceInstance } = rig()
  await lab.boot('a')
  expect(lab.status.value?.handle.instance).toBe('run1')
  lab.edit(d => {
    d.title = '正在编辑'
  })
  replaceInstance()
  bridge.mockClear()
  for (let i = 0; i < 2; i++) {
    await lab.refresh()
    expect(lab.instances.value[0]?.status.handle.instance).toBe('run2')
    expect(lab.status.value).toBeUndefined()
    expect(lab.notice.value).toContain('run1')
    expect(lab.notice.value).toContain('已关闭')
    expect(lab.trace.value).toBeUndefined()
    expect(lab.doc.value?.title).toBe('正在编辑')
    expect(lab.dirty.value).toBe(true)
  }
  expect(bridge.mock.calls.every(([method]) => method === 'describe')).toBe(true)
})
it('同内容的另一份文件及同文件的新版本都不能接收旧轨迹', async () => {
  const { lab, change } = rig()
  await lab.boot('a')
  expect(lab.binding.value?.flattened).toBe(false)
  await lab.open('b')
  expect(lab.requests.value).toBeUndefined()
  await expect(lab.markObserved(mark)).rejects.toThrow('不匹配')
  expect(lab.doc.value?.steps[0]?.expect).toBeUndefined()
  change()
  await lab.open('a')
  expect(lab.binding.value).toBeUndefined()
  await expect(lab.markObserved(mark)).rejects.toThrow('不匹配')
})
it('本地新断言保持实测关联，输入变化后先复验，另存不继承旧实例', async () => {
  const { lab } = rig()
  await lab.boot('a')
  await lab.markObserved(mark)
  await lab.save()
  expect(lab.binding.value?.runId).toBe('run1')
  expect(lab.doc.value?.steps[0]?.expect?.evidence).toEqual([mark.check])
  lab.edit(doc => {
    doc.steps[0] = { id: key.stepId, say: '再见' }
  })
  expect(lab.binding.value).toBeUndefined()
  await lab.save()
  expect(lab.binding.value).toBeUndefined()
  await lab.open('a')
  expect(lab.binding.value).toBeDefined()
  await lab.save(true)
  expect(lab.binding.value).toBeUndefined()
})
it('只有显式录制的单路径文档可以把分支步骤映射到主线', async () => {
  const { lab } = rig()
  await lab.boot('a')
  expect(() => appendMark(lab.doc.value!, { ...mark, step: branch })).toThrow('没有这个步骤')
  await lab.record()
  expect(lab.requests.value?.[0]?.step).toEqual(key)
  expect(lab.observedStep(key)).toEqual(branch)
  await lab.markObserved({ ...mark, step: branch })
  expect(lab.doc.value?.steps[0]?.expect?.evidence).toEqual([mark.check])
  expect(lab.trace.value?.decisions[0]?.prepared.step).toEqual(branch)
})
it('同名同内容的 A 与 B 各自标明报告归属，未重跑的断言及切换路径不能继承通过', async () => {
  const { lab } = rig()
  await lab.boot('a')
  expect(lab.evaluation.value).toMatchObject({ source: '同题 · a · main', reason: '' })
  lab.route.value = 'other'
  expect(lab.evaluation.value?.reason).toContain('路径')
  lab.route.value = 'main'
  await lab.open('b')
  expect(lab.evaluation.value).toMatchObject({
    source: '同题 · a · main',
    reason: expect.stringContaining('另一份用例'),
  })
  expect(lab.id.value).toBe('b')
  expect(lab.report.value?.status).toBe('passed')
  await lab.open('a')
  await lab.markObserved(mark)
  expect(lab.evaluation.value?.reason).toContain('修改')
  await lab.save()
  expect(lab.evaluation.value?.reason).toContain('版本')
  expect(lab.binding.value?.runId).toBe('run1')
  await lab.record()
  expect(lab.evaluation.value?.reason).toContain('录制')
})
it('刷新后实例过期与外部文件更新需区别提示', async () => {
  const { lab } = rig()
  await lab.boot('a')
  lab.stale.value = true
  expect(lab.evaluation.value?.reason).toContain('刷新')
  lab.stale.value = false
  lab.book.value = { versioned: [{ id: 'a', base: 'edited-by-agent' }] } as unknown as TestBook
  expect(lab.evaluation.value?.reason).toContain('外部')
})

it('快照续录与主线使用同名后续步骤时，断言和桩回复只指向新分支，外部冲突保留改稿', async () => {
  const pack = { packHash: 'pack', exportDigest: 'source', plugins: [] }
  const prefix = { id: 'a', say: '出门吗' }
  const main = {
    schemaVersion: 'perspectra/scenario/v1',
    title: '试航',
    pack,
    start: {},
    steps: [prefix, { id: 'b', say: '向西' }],
  }
  const current = { branch: 'main', stepId: 'b' }
  const status = {
    handle: { instance: 'trial2', branch: 'main' },
    state: 'settled',
    drained: true,
    policy: 'interactive',
    pending: [],
  }
  const trace = {
    complete: true,
    fromSnapshot: { digest: 'snapshot' },
    identity: { scenarioFileDigest: 'new', pack },
    runId: 'trial2',
    route: 'main',
    entries: ['begin', 'drained'].map(edge => ({ kind: 'round', edge, step: current })),
    decisions: [{ prepared: { step: current } }],
  }
  let valid = false
  bridge.mockImplementation(async (method: string) => {
    if (method === 'describe') return { project: { projectId: 'branch', pack }, instances: [{ title: '试航', status }] }
    if (method === 'result')
      return {
        status,
        trace,
        report: { runId: trace.runId, identity: trace.identity, status: 'insufficient', routes: [] },
      }
    if (method === 'case.get') return { base: 'saved', scenario: structuredClone(main) }
    if (method === 'read') return status
    if (method === 'record') return { draft: { ...main, steps: [prefix, { id: 'b', say: '向东' }] } }
    if (method === 'case.validate') return { valid, diagnostics: [] }
    if (method === 'case.put') throw Error('文件已改变')
    throw Error(method)
  })
  const lab = useFrameLab({} as TestBook, () => {})
  await lab.boot('trial')
  await expect(lab.recordBranch()).rejects.toThrow()
  expect(lab.doc.value).toEqual(main)
  valid = true
  const original = bridge.getMockImplementation()!
  bridge.mockImplementation(async (method: string, params: unknown) =>
    method === 'read' ? { ...status, handle: { ...status.handle, revision: 7 } } : original(method, params),
  )
  await expect(lab.recordBranch()).rejects.toThrow('实例已发生变化')
  expect(lab.doc.value).toEqual(main)
  bridge.mockImplementation(original)
  await lab.refresh()
  await lab.recordBranch()
  const saved = lab.doc.value!.branches![0]!
  const forked = { branch: saved.id, stepId: 'b' }
  expect(saved.steps).toEqual([{ id: 'b', say: '向东' }])
  expect(lab.route.value).toBe(saved.id)
  expect(lab.requests.value![0]?.step).toEqual(forked)
  expect(lab.observedStep(current)).toBeUndefined()
  expect(lab.observedStep(forked)).toEqual(current)
  await lab.markObserved({ step: current, check: mark.check })
  expect(lab.doc.value?.steps).toEqual(main.steps)
  expect(lab.doc.value!.branches![0]?.steps[0]?.expect?.evidence).toEqual([mark.check])
  await expect(lab.save()).rejects.toThrow('文件已改变')
  expect(lab.doc.value!.branches).toHaveLength(1)
  expect(lab.dirty.value).toBe(true)
})

it('从整体验收的失败进入调试器时只显示对应路径和文件，保留可切回的旧实例，文件已更新时不伪定位', async () => {
  const { lab, change } = rig()
  await lab.boot('a')
  expect(lab.report.value?.status).toBe('passed')
  const target = { id: 'a', base: 'v1', route: 'main', step: key, summary: '本步第 3 帧 · 预期 1 次，实际 0 次' }
  await lab.open('a', false, target)
  expect(lab.report.value).toBeUndefined()
  expect(lab.status.value).toBeUndefined()
  expect(lab.trace.value).toBeUndefined()
  expect(lab.evaluation.value).toBeUndefined()
  expect(lab.instances.value).toHaveLength(1)
  expect(lab.selection.value).toEqual(key)
  expect(lab.notice.value).toContain(target.summary)
  expect(bridge.mock.calls.some(([method]) => method === 'stop' || method === 'advance')).toBe(false)
  change()
  await lab.open('a', false, target)
  expect(lab.notice.value).toContain('已变化')
  expect(lab.notice.value).not.toContain(target.summary)
})
it('直接查看分支失败时不预先载入任何无关实例，准确选中失败步骤', async () => {
  const { lab } = rig()
  bridge.mockClear()
  const standard = bridge.getMockImplementation()!
  bridge.mockImplementation(async (method: string, params: unknown) => {
    const reply = await standard(method, params)
    if (method === 'case.get')
      reply.scenario.branches = [{ id: 'alternate', after: key.stepId, steps: [{ id: key.stepId, wait: true }] }]
    return reply
  })
  await lab.boot('a', { id: 'a', base: 'v1', route: 'alternate', step: branch, summary: '分支未到达' })
  expect(lab.route.value).toBe('alternate')
  expect(lab.selection.value).toEqual(branch)
  expect(bridge.mock.calls.map(([method]) => method)).toEqual(['describe', 'case.get'])
})

it('共用服务的交互实例即便引用同一文件版本，也不能把人工补答认成已保存用例的严格验收', async () => {
  const { lab } = rig('interactive')
  await lab.boot('a')
  expect(lab.report.value?.status).toBe('passed')
  expect(lab.evaluation.value?.reason).toContain('交互')
  expect(lab.binding.value).toBeUndefined()
  expect(lab.requests.value).toBeUndefined()
  await lab.record()
  expect(lab.binding.value?.flattened).toBe(true)
  expect(lab.evaluation.value?.reason).toContain('录制')
})
it('手动增加或切换分支同步回放路线，浏览公共前缀保留所选分支，选择主线独有步骤再切回主线', async () => {
  const { lab } = rig()
  await lab.boot('a')
  lab.edit(d => {
    d.steps.push({ id: 'end', say: '留守' })
    d.branches = [{ id: 'alternate', after: key.stepId, steps: [{ id: 'end', say: '离开' }] }]
  })
  const ending = { branch: 'alternate', stepId: 'end' }
  lab.selectStep(ending)
  expect(lab.selection.value).toEqual(ending)
  expect(lab.route.value).toBe('alternate')
  await lab.save()
  expect(lab.route.value).toBe('alternate')
  lab.selectStep(key)
  expect(lab.route.value).toBe('alternate')
  lab.selectStep({ branch: 'main', stepId: 'end' })
  expect(lab.route.value).toBe('main')
})

it('切换回放路径后打开分叉后的对应步骤，同名步骤不串改，旧轨迹不能把断言加到另一条路径', async () => {
  const { lab } = rig()
  const standard = bridge.getMockImplementation()!
  bridge.mockImplementation(async (method: string, params: unknown) => {
    const reply = await standard(method, params)
    if (method === 'case.get') {
      reply.scenario.steps.push({ id: 'end', say: '向东去' }, { id: 'return', wait: true })
      reply.scenario.branches = [
        { id: 'alternate', after: key.stepId, steps: [{ id: 'end', say: '向西去' }] },
        { id: 'coast', after: 'end', steps: [{ id: 'turn', say: '沿岸停靠' }] },
        { id: 'final', after: 'return', steps: [{ id: 'turn', say: '留到明日' }] },
      ]
    }
    return reply
  })
  await lab.boot('a')
  const unchanged = structuredClone(lab.doc.value)
  const end = { branch: 'main', stepId: 'end' }
  const alt = { branch: 'alternate', stepId: 'end' }
  lab.selectRoute('alternate')
  expect(lab.selection.value).toEqual(alt)
  expect(lab.binding.value).toBeUndefined()
  expect(lab.requests.value).toBeUndefined()
  await expect(lab.markObserved({ ...mark, step: end })).rejects.toThrow('不匹配')
  lab.selectStep(key)
  expect(lab.route.value).toBe('alternate')
  lab.selectRoute('main')
  expect(lab.selection.value).toEqual(end)
  expect(lab.binding.value?.runId).toBe('run1')
  lab.selectRoute('coast')
  expect(lab.selection.value).toEqual({ branch: 'coast', stepId: 'turn' })
  lab.selectRoute('main')
  expect(lab.selection.value).toEqual({ branch: 'main', stepId: 'return' })
  lab.selectRoute('final')
  lab.selectRoute('main')
  expect(lab.selection.value).toEqual({ branch: 'main', stepId: 'return' })
  expect(lab.doc.value).toEqual(unchanged)
  expect(lab.dirty.value).toBe(false)
  lab.selectRoute('alternate')
  await lab.mark({ step: alt, check: mark.check })
  await lab.save()
  expect(lab.selection.value).toEqual(alt)
  expect(lab.doc.value?.steps).toEqual(unchanged!.steps)
  expect(lab.doc.value?.branches?.[0]?.steps[0]?.expect?.evidence).toEqual([mark.check])
})

it.each(['drained', 'no-frame'])('完整回合返回 %s 时定位本次结束，前次记录不复用', async stopped => {
  const { lab } = rig()
  const standard = bridge.getMockImplementation()!
  const row = { kind: 'round', edge: 'drained', index: 7, step: key }
  let visible = false
  bridge.mockImplementation(async (method: string, params: unknown) => {
    if (method === 'advance') {
      visible = true
      const { status } = await standard('result', {})
      return { status, stopped, committed: [], diagnostics: [] }
    }
    const reply = await standard(method, params)
    if (method === 'result') {
      reply.status = { ...reply.status, lastEntry: visible ? 7 : 5 }
      reply.trace.entries = visible ? [{ ...row, index: 5 }, row] : [{ ...row, index: 5 }]
    }
    return reply
  })
  await lab.boot('a')
  expect(await lab.advance({ unit: 'round' })).toEqual(row)
  expect(await lab.advance({ unit: 'round' })).toBeUndefined()
})
it('不能把另一个客户端刚新增的录制步骤关联到旧轨迹或改写当前用例', async () => {
  const { lab } = rig('interactive')
  await lab.boot('a')
  const before = structuredClone(lab.doc.value)
  const original = bridge.getMockImplementation()!
  bridge.mockImplementation(async (method: string, params: unknown) => {
    const result = await original(method, params)
    if (method === 'read') return { ...result, handle: { ...result.handle, revision: 2 } }
    if (method === 'record') result.draft.steps.push({ id: 'peer', wait: true })
    return result
  })
  await expect(lab.record()).rejects.toThrow('实例已发生变化')
  expect(lab.doc.value).toEqual(before)
  expect(lab.stale.value).toBe(true)
  expect(lab.id.value).toBe('a')
})
it('提交回执已过期时显示最新排队内容并拦住复合按钮的自动推进', async () => {
  const { lab } = rig('interactive')
  await lab.boot('a')
  const original = bridge.getMockImplementation()!
  const initial = lab.status.value!
  bridge.mockClear()
  bridge.mockImplementation(async (method: string, params: unknown) => {
    if (method === 'submit') return { status: { ...initial, handle: { ...initial.handle, revision: 2 } } }
    const result = await original(method, params)
    if (method === 'result')
      result.status = { ...initial, nextStepId: 'peer', queued: true, handle: { ...initial.handle, revision: 4 } }
    return result
  })
  const click = async () => {
    await lab.submit({ kind: 'player', id: 'mine', input: { wait: true } })
    await lab.advance({ unit: 'round' })
  }
  await expect(click()).rejects.toThrow('已由其他客户端')
  expect(lab.status.value?.nextStepId).toBe('peer')
  expect(bridge.mock.calls.map(([method]) => method)).toEqual(['submit', 'result'])
})

it('作品修改后区分仍在运行的旧录制，允许导出原稿，显式更新绑定也不能沿用旧帧判定', async () => {
  const { lab, replaceGame } = rig('interactive')
  await lab.refresh()
  expect(lab.evaluation.value?.reason).toBe('')
  replaceGame()
  await lab.refresh()
  expect(lab.evaluation.value?.reason).toContain('旧版作品')
  expect(lab.evaluation.value?.reason).toContain('新建录制')
  expect(lab.doc.value).toBeUndefined()
  expect(lab.status.value?.handle.instance).toBe('run1')
  await expect(lab.markObserved(mark)).rejects.toThrow('当前作品版本')
  expect(lab.doc.value).toBeUndefined()
  await lab.record()
  expect(lab.doc.value?.pack.exportDigest).toBe('same export')
  expect(lab.matched.value).toBe(false)
  await lab.rebind()
  expect(lab.matched.value).toBe(true)
  expect(lab.binding.value).toBeUndefined()
  await expect(lab.markObserved(mark)).rejects.toThrow()
  expect(lab.doc.value?.steps[0]?.expect).toBeUndefined()
  expect(lab.evaluation.value?.reason).toContain('旧版作品')
})
it.each(['核对绑定', '导入旧用例'])('%s 后仍可编辑并写入更新后的标题和原步骤', async source => {
  const { lab } = rig()
  if (source === '导入旧用例') {
    const original = bridge.getMockImplementation()!
    bridge.mockImplementation(async (method: string, params: unknown) =>
      method === 'case.get'
        ? { base: 'v0', scenario: { title: '旧用例', steps: [{ say: '你好' }] } }
        : original(method, params),
    )
  }
  await lab.boot('a')
  if (source === '核对绑定') await lab.rebind()
  const before = lab.doc.value!
  lab.edit(d => {
    d.title = '雾前的对照'
  })
  expect(lab.doc.value?.title).toBe('雾前的对照')
  expect(before.title).not.toBe('雾前的对照')
  bridge.mockClear()
  await lab.flush()
  const updated = { ...before, title: '雾前的对照' }
  expect(bridge.mock.calls.map(([method, args]) => [method, args.scenario])).toEqual([
    ['case.validate', updated],
    ['case.put', updated],
  ])
  expect(lab.doc.value).toEqual(updated)
  expect(lab.dirty.value).toBe(false)
})
it.each(['成功', '失败'])('返回列表时锁定编辑和重复提交，写入%s后恢复', async outcome => {
  const { lab } = rig()
  await lab.boot('a')
  lab.edit(d => {
    d.title = '已输入'
  })
  const original = bridge.getMockImplementation()!
  let finish!: () => void
  const response = new Promise<void>(resolve => {
    finish = resolve
  })
  bridge.mockClear()
  bridge.mockImplementation(async (method: string, params: unknown) => {
    if (method === 'case.put') {
      await response
      if (outcome === '失败') throw Error('保存冲突')
    }
    return original(method, params)
  })
  const saving = lab.flush()
  expect(lab.working.value).toBe(true)
  await vi.waitFor(() => expect(bridge.mock.calls.map(([method]) => method)).toEqual(['case.validate', 'case.put']))
  expect(lab.working.value).toBe(true)
  await expect(lab.flush()).rejects.toThrow('尚未完成')
  finish()
  if (outcome === '失败') {
    await expect(saving).rejects.toThrow('保存冲突')
    expect(lab.issues.value).toContain('保存冲突')
  } else await saving
  expect(lab.working.value).toBe(false)
  expect(lab.dirty.value).toBe(outcome === '失败')
  expect(lab.doc.value?.title).toBe('已输入')
  expect(bridge.mock.calls.map(([method]) => method)).toEqual(['case.validate', 'case.put'])
})

it('从已在回看的实例定位别的未启动文件，重新读取发布身份且不附带旧结果或改写文件', async () => {
  const { lab, replaceGame, change } = rig()
  await lab.boot('a')
  expect(lab.trace.value?.entries).toHaveLength(1)
  const failure = { id: 'b', route: 'main', base: 'v1', summary: '启动失败' }
  replaceGame()
  bridge.mockClear()
  await lab.open('b', false, failure)
  expect(bridge.mock.calls.map(([method]) => method)).toEqual(['describe', 'case.get'])
  expect(lab.id.value).toBe('b')
  expect(lab.matched.value).toBe(false)
  expect(lab.trace.value).toBeUndefined()
  expect(lab.report.value).toBeUndefined()
  expect(lab.status.value).toBeUndefined()
  expect(lab.notice.value).toContain(failure.summary)
  change()
  await lab.open('b', false, failure)
  expect(lab.notice.value).toContain('文件已变化')
  expect(lab.notice.value).not.toContain(failure.summary)
  expect(bridge.mock.calls.some(([method]) => method === 'case.put')).toBe(false)
})
