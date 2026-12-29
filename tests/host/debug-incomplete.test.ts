import { expect, it } from 'vitest'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { entry, example, workspace } from '../support/debug-entry.ts'
import { simulateVersioned } from '../../apps/host/src/simulation/debug/batch.ts'

it('never promises strict determinism for unverified pack scripts, but preserves their source and allows explicit rebinding', async () => {
  const root = workspace('status-market')
  const { send, request, server } = await entry(root)
  try {
    const { ref, scenario } = await example(send)
    scenario.steps = [{ id: 'tick', wait: true, expect: { evidence: [{ kind: 'frames', count: 1 }] } }]
    scenario.determinism.profile = 'strict'
    expect((await send('case.validate', { ref, scenario, mode: 'syntax' })).valid).toBe(true)
    const { base } = await send('case.put', { ref, base: null, scenario })
    const plan = { ref, base, route: 'main', policy: 'strict' as const }
    const d = { code: 'UNSUPPORTED_DETERMINISM', pointer: '/determinism/profile' }
    expect
      .soft(await send('case.validate', { ref, scenario, mode: 'resolve' }))
      .toMatchObject({ valid: false, diagnostics: [d] })
    expect.soft(await request('create', plan)).toMatchObject({ ok: false, error: d })
    expect
      .soft(
        await request('create', {
          projectId: ref.projectId,
          start: {},
          policy: 'interactive',
          pack: scenario.pack,
          title: scenario.title,
          budget: scenario.budget,
          determinism: scenario.determinism,
        }),
      )
      .toMatchObject({ ok: false, error: d })
    await expect.soft(simulateVersioned(root, scenario, base)).rejects.toMatchObject({ diagnostic: d })
    expect(await send('case.get', { ref })).toMatchObject({ base, scenario })
    scenario.determinism.profile = 'recorded'
    const copy = await send('case.put', { ref, base, scenario })
    expect((await send('create', { ...plan, base: copy.base })).policy).toBe('strict')
  } finally {
    await server.close()
  }
}, 60000)

it('does not turn an interrupted two-step recording into a passing one-step case', async () => {
  const { send, request, server } = await entry(workspace('status-market'))
  try {
    const { ref, scenario } = await example(send)
    scenario.budget.frames = 1
    scenario.steps = [
      { id: 'one', wait: true, expect: { evidence: [{ kind: 'frames', count: 1 }] } },
      { id: 'two', wait: true },
    ]
    const { base } = await send('case.put', { ref, base: null, scenario })
    const start = await send('create', { ref, base, route: 'main', policy: 'strict' })
    const first = await send('advance', { expected: start.handle, to: { unit: 'round' } })
    expect(first.status.state).toBe('settled')
    const failed = await send('advance', { expected: first.status.handle, to: { unit: 'round' } })
    expect(failed.status.state).toBe('failed')
    const { handle } = failed.status
    expect((await send('result', { handle })).report.routes[0]).toMatchObject({ executed: ['one'], notRun: ['two'] })
    expect(await request('record', { handle, route: 'main' })).toMatchObject({
      ok: false,
      error: { code: 'INCOMPLETE_RECORDING' },
    })
    expect(await send('case.get', { ref })).toMatchObject({ base, scenario })
  } finally {
    await server.close()
  }
}, 40000)

it('does not accept an unchanged status as success after a real settlement hook failed and player speech had already committed', async () => {
  const root = workspace('status-market')
  const script = join(root, 'scripts/status.js')
  const original = readFileSync(script, 'utf8')
  const changed = original.replace(
    /  onRoundEnd\(truth\) \{[\s\S]*?\r?\n  \},\r?\n/u,
    '  onRoundEnd() { throw new Error("钟楼坏了") },\n',
  )
  expect(changed).not.toBe(original)
  writeFileSync(script, changed)
  const { send, request, server } = await entry(root)
  try {
    const { ref, scenario } = await example(send)
    scenario.steps = [
      { id: 'clock', say: '钟声呢？', expect: { status: { time: 0 } } },
      { id: 'later', say: '不应执行的第二步' },
    ]
    const { base } = await send('case.put', { ref, base: null, scenario })
    const start = await send('create', { ref, base, route: 'main', policy: 'strict' })
    const { status } = await send('advance', { expected: start.handle, to: { unit: 'round' } })
    const { report, trace } = await send('result', { handle: status.handle, includeTrace: true })
    expect(JSON.stringify(trace?.frames)).toContain('钟声呢？')
    expect(JSON.stringify(report)).not.toContain('钟楼坏了')
    expect.soft(status.state).toBe('failed')
    expect.soft(report.status).toBe('failed')
    expect
      .soft(report.diagnostics)
      .toContainEqual(expect.objectContaining({ code: 'HOST_CYCLE_FAILED', pointer: '/steps/0' }))
    expect.soft(report.routes[0]?.notRun).toEqual(['later'])
    expect.soft(report.routes[0]?.executed).toEqual([scenario.steps[0]!.id])
    const hint = report.diagnostics.find(d => d.code === 'HOST_CYCLE_FAILED')?.hint
    expect(hint).toContain('onCycleEnd')
    expect(hint).toMatch(/^作者诊断/u)
    // endRound has a player context. The separate cycle hook does not.
    expect(hint).toContain('关联角色 character:player › official-status › endRound')
    expect(hint?.split('、')).toContain('official-status › onCycleEnd')
    expect
      .soft(await request('record', { handle: status.handle, route: 'main' }))
      .toMatchObject({ ok: false, error: { code: 'INCOMPLETE_RECORDING' } })
  } finally {
    await server.close()
  }
}, 50000)

it('reports a failing NPC operation at its real step without leaking the script exception or a false settlement', async () => {
  const root = workspace()
  const script = join(root, 'scripts/gameplay.cjs')
  const source = readFileSync(script, 'utf8')
  const signature = 'resolve: ({ actorId, state }) => {'
  expect(source).toContain(signature)
  const privateText = '未公开的背面号码'
  writeFileSync(script, source.replace(signature, signature + 'throw new Error("' + privateText + '");'))
  const { send, request, server, share } = await entry(root)
  try {
    await share()
    const { ref, scenario } = await example(send)
    const actorId = 'character:cheng',
      operation = 'investigation:search'
    const at = { actorId, activation: 1, window: 1, attempt: 1 }
    scenario.steps = [
      {
        id: 'ask',
        say: '请检查抽屉。',
        decisions: [
          {
            at,
            reply: {
              protocol: 'native_multi',
              calls: [{ kind: 'operation', interact: operation, select: { version: 1 } }],
            },
          },
        ],
      },
    ]
    const { base } = await send('case.put', { ref, base: null, scenario })
    const { handle } = await send('create', { ref, base, route: 'main', policy: 'strict' })
    const advanced = await send('advance', { expected: handle, to: { unit: 'round' } }, 'agent')
    const { report, trace } = await send('result', { handle, includeTrace: true })
    expect(advanced.status.state).toBe('failed')
    expect.soft(report.spent.traceBytes).toBeGreaterThan(0)
    expect.soft(report.routes[0]).toMatchObject({ executed: ['ask'], notRun: [] })
    expect.soft(trace?.complete).toBe(false)
    expect(trace?.frames).toHaveLength(1)
    expect(trace?.resolutions.some(row => row.actorId === actorId && row.status === 'accepted')).toBe(false)
    expect(JSON.stringify([advanced, trace, report])).not.toContain(privateText)
    const owner = await send('observe', { handle, perspective: actorId, after: 0, limit: 300 })
    expect(owner.diagnostics).toEqual([])
    expect(JSON.stringify(owner)).not.toContain('resolve:' + operation)
    expect(await request('record', { handle, route: 'main' })).toMatchObject({
      ok: false,
      error: { code: 'INCOMPLETE_RECORDING' },
    })
    const failure = report.diagnostics.find(d => d.code === 'HOST_CYCLE_FAILED')
    expect(failure).toMatchObject({
      pointer: '/steps/0',
      step: { stepId: 'ask' },
      committedThroughSeq: trace!.frames[0]!.headSeq,
    })
    expect(advanced.diagnostics).toContainEqual(failure)
    expect(failure?.hint).toContain('example-investigation')
    expect(failure?.hint).toContain('resolve:' + operation)
    expect(failure?.hint).toContain('角色 ' + actorId)
    expect(failure?.hint).toMatch(/^作者诊断/u)
  } finally {
    await server.close()
  }
}, 50000)

it('pins unexpected player plugin faults to the failed step and preserves explicit expected faults', async () => {
  const root = workspace()
  const script = join(root, 'scripts/gameplay.cjs')
  const source = readFileSync(script, 'utf8')
  const signature = 'resolve: ({ actorId, state }) => {'
  const privateText = '测试专用的封存号码'
  expect(source).toContain(signature)
  writeFileSync(script, source.replace(signature, signature + 'throw new Error("' + privateText + '");'))
  const { send, request, server, share } = await entry(root)
  try {
    await share()
    const { ref, scenario } = await example(send)
    const operation = 'investigation:search'
    const fault = { pluginId: 'example-investigation', operation: 'resolve:' + operation, invalidResult: false }
    let base: string | null = null
    for (const expected of [false, true]) {
      scenario.steps = [
        {
          id: 'check',
          interact: operation,
          select: { version: 1 },
          expect: expected ? { fault } : { evidence: [{ kind: 'frames', count: 0 }] },
        },
      ]
      const saved: { base: string } = await send('case.put', { ref, base, scenario })
      base = saved.base
      const opened = await send('create', { ref, base, route: 'main', policy: 'strict' })
      const args = { expected: opened.handle, to: { unit: 'round' } as const }
      const requestId = expected ? 'known-fault' : 'unexpected-fault'
      const advanced = await send('advance', args, 'agent', requestId)
      expect(await send('advance', args, 'agent', requestId)).toEqual(advanced)
      expect(await request('advance', args, 'web', requestId)).toMatchObject({
        ok: false,
        error: { code: 'STALE_SESSION' },
      })
      const { handle } = advanced.status
      const { report, trace } = await send('result', { handle, includeTrace: true })
      expect(JSON.stringify({ advanced, report, trace })).not.toContain(privateText)
      expect(trace?.frames).toHaveLength(0)
      expect(report.spent.traceBytes).toBeGreaterThan(0)
      expect(report.status, JSON.stringify(report.routes).slice(0, 850)).toBe(expected ? 'passed' : 'failed')
      expect(
        (await send('observe', { handle, perspective: 'character:cheng', after: 0, limit: 100 })).diagnostics,
      ).toEqual([])
      if (expected) {
        expect(advanced.diagnostics).toEqual([])
        expect(report.routes[0]?.checks).toContainEqual(expect.objectContaining({ kind: 'fault', status: 'passed' }))
      } else {
        const issue = advanced.diagnostics.find(d => d.layer === 'plugin')
        expect.soft(issue, JSON.stringify(report.routes).slice(0, 680)).toMatchObject({
          step: { stepId: 'check' },
          pointer: '/steps/0',
          committedThroughSeq: opened.handle.headSeq,
          code: 'HOST_PLUGIN_FAULT',
        })
        expect.soft(issue?.hint).toContain('example-investigation')
        expect.soft(issue?.hint).toContain('resolve:' + operation)
        expect.soft(report.diagnostics).toContainEqual(issue)
        const link = report.routes[0]?.checks.find(row => row.kind === 'execution')
        const first = trace?.entries.find(e => e.kind === 'diagnostic')
        expect(first).toBeDefined()
        expect(link?.evidenceEntries).toEqual([first!.index])
      }
    }
  } finally {
    await server.close()
  }
}, 60000)
