import { digest } from '../../apps/host/src/simulation/acceptance-identity.ts'
import { expect, it } from 'vitest'
import { existsSync, mkdirSync, statSync, realpathSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { debugSchemas, type CaseV1 } from '@perspectra/sdk/debug'
import { answerPending, entry, example, work, workspace } from '../support/debug-entry.ts'
it('keeps fractional legacy arguments lossless across the CLI and workbench without weakening the v1 numeric policy', async () => {
  const root = workspace()
  const { server, share, send, request } = await entry(root)
  try {
    await share()
    const { scenario, ref } = await example(send)
    const source =
      '{ "title" : "原稿",\r\n"steps":[{"interact":"investigation:search", "arguments":{"amount":0.50,"label":"0.5"}}]}\r\n'
    const doc = JSON.parse(source)
    mkdirSync(join(root, 'creator-tests'), { recursive: true })
    const file = join(root, 'creator-tests', 'letter.json')
    writeFileSync(file, source)
    const before = statSync(file).mtimeMs
    expect(await send('case.validate', { ref, scenario: doc, mode: 'syntax' }, 'agent')).toMatchObject({ valid: true })
    const original = await send('case.get', { ref }, 'agent')
    expect(original).toMatchObject({ scenario: doc })
    const same = { ref, base: original.base, scenario: doc }
    expect(await send('case.put', same, 'web')).toMatchObject({ base: original.base })
    expect(readFileSync(file, 'utf8')).toBe(source)
    expect(statSync(file).mtimeMs).toBe(before)
    const id = 'old-decimal'
    const updated = { ...same, scenario: { ...doc, title: '改标题' } }
    const result = await send('case.put', updated, 'agent', id)
    expect(readFileSync(file, 'utf8')).toBe(source.replace('原稿', '改标题'))
    const reorder = { ...same, scenario: { steps: doc.steps, title: '改标题' } }
    expect(await send('case.put', reorder, 'agent', id)).toEqual(result)
    for (const amount of ['0.5', 0.25, [0.5]]) {
      const altered = structuredClone(updated)
      altered.scenario.steps[0].arguments.amount = amount
      expect(await request('case.put', altered, 'agent', id)).toMatchObject({
        ok: false,
        error: { code: 'REQUEST_ID_CONFLICT' },
      })
    }
    expect(await send('case.get', { ref })).toMatchObject({ base: result.base, scenario: updated.scenario })
    const bad = { ...scenario, extensions: { 'studio.rate': 0.5 } }
    expect(await request('case.put', { ref, base: result.base, scenario: bad }, 'web')).toMatchObject({
      ok: false,
      error: { code: 'INVALID_JSON', pointer: '/params/scenario/extensions/studio.rate' },
    })
    expect(readFileSync(file, 'utf8')).toBe(source.replace('原稿', '改标题'))
  } finally {
    await server.close()
  }
}, 45000)

it('opens external cases in place and checks the same version, references and file lock in both clients', async () => {
  const root = workspace()
  const { server, share, send, request, editor } = await entry(root)
  try {
    await share()
    const { scenario, ref } = await example(send)
    const source = JSON.stringify(scenario)
    const validate = (text: string) => send('case.validate', { ref, scenario: text, mode: 'syntax' })
    expect((await validate(source)).valid).toBe(true)
    expect(await validate(source.replace('"title":', '"title":"重复","title":'))).toMatchObject({
      valid: false,
      diagnostics: [{ code: 'INVALID_JSON', pointer: '/title' }],
    })
    expect(await validate(source.replace('"tickMs":1', '"tickMs":1.00000000000000001'))).toMatchObject({
      valid: false,
      diagnostics: [{ code: 'INVALID_JSON', pointer: '/determinism/clock/tickMs' }],
    })
    const schema = await send('schema', { reference: debugSchemas.scenario.$id }, 'agent')
    expect(schema.schema).toEqual(debugSchemas.scenario)
    const bad = { ...scenario, steps: [{ id: 'a', move: 'location:invisible' }] }
    expect((await send('case.validate', { ref, scenario: bad, mode: 'syntax' })).valid).toBe(true)
    const tested = await send('case.validate', { ref, scenario: bad, mode: 'resolve' }, 'agent')
    expect(tested).toMatchObject({ valid: false, diagnostics: [{ pointer: '/steps/0/move' }] })
    const file = await send('case.put', { ref, scenario, base: null }, 'agent')
    expect(await send('case.get', { ref })).toMatchObject(file)
    const path = join(root, 'creator-tests', 'letter.json')
    const ext = JSON.stringify({ ...scenario, title: '外部修改' })
    writeFileSync(path, ext)
    expect(await request('case.put', { ref, scenario, base: file.base })).toMatchObject({
      ok: false,
      error: { code: 'FILE_CONFLICT' },
    })
    expect(readFileSync(path, 'utf8')).toBe(ext)
    writeFileSync(join(root, 'creator-tests', 'future.json'), '{"schemaVersion":"unknown"}')
    const book = await editor({ operation: 'tests-book' })
    expect(book.versioned).toMatchObject([{ id: 'letter', scenario: { title: '外部修改' } }])
    expect(book.incompatible).toMatchObject([{ id: 'future' }])
  } finally {
    await server.close()
  }
}, 60000)
it('web and external clients use one real isolated world, one commitment and one authorized trace', async () => {
  const root = workspace()
  const { server, share, send, request } = await entry(root)
  try {
    await share()
    const { scenario, ref } = await example(send)
    const { base } = await send('case.put', { ref, scenario, base: null }, 'agent')
    const start = await send('create', { ref, base, route: 'main', policy: 'strict' })
    const { handle } = start
    const seen = await send('describe', {}, 'agent')
    expect(seen.instances?.[0]?.status.handle).toEqual(handle)
    const options = await send('options', { handle, actorId: 'character:player' })
    expect(
      options.candidates.some(c => 'interact' in c.selector && c.selector.interact === 'investigation:search'),
    ).toBe(true)
    const args = { expected: handle, to: { unit: 'round' as const } }
    const end = await send('advance', args, 'agent', 'once')
    expect(end).toEqual(await send('advance', args, 'agent', 'once'))
    expect(end.committed.length).toBeGreaterThan(0)
    expect(await request('advance', args)).toMatchObject({
      ok: false,
      error: { code: 'STALE_SESSION' },
      current: end.status.handle,
    })
    const after = await send('read', { handle })
    expect(after.handle).toEqual(end.status.handle)
    const events = await send('observe', { handle, after: 0, limit: 500, perspective: 'test-author' })
    expect(events.resolutions.filter(e => e.operation === 'investigation:search')).toHaveLength(1)
    expect(events.frames.some(f => f.events.length > 1)).toBe(true)
    const witness = await send('observe', { handle, after: 0, limit: 500, perspective: 'character:cheng' })
    expect(witness.frames).toEqual([])
    expect(witness.deliveries.every(d => d.actorId === 'character:cheng' && d.source !== 'player-ui')).toBe(true)
    const player = await send('observe', { handle, after: 0, limit: 500, perspective: 'character:player' })
    expect(player.deliveries.some(row => row.source === 'player-ui' && row.asOfWorldSeq === after.handle.headSeq)).toBe(
      true,
    )
    const firstFrame = events.frames[0]!
    const toFirst = await send('observe', {
      handle,
      after: 0,
      limit: events.entries.find(e => e.kind === 'commit')!.index,
      perspective: 'test-author',
    })
    expect(toFirst.deliveries.some(row => row.source === 'authorized' && row.asOfWorldSeq === firstFrame.headSeq)).toBe(
      true,
    )
    expect(toFirst.deliveries.some(row => row.source === 'player-ui')).toBe(false)
    expect(JSON.stringify(witness)).not.toContain('clue:letter')
    expect(JSON.stringify(witness)).toContain('翻找')
    const { report } = await send('result', { handle }, 'agent')
    expect(report.status, JSON.stringify(report.routes[0])).toBe('passed')
    expect(report.routes[0]!.checks.length).toBeGreaterThanOrEqual(7)
    const { draft } = await send('record', { handle, route: 'main' })
    expect(draft.steps[0]?.expect).toEqual(scenario.steps[0]?.expect)
    expect(JSON.stringify(draft)).not.toContain('bindingId')
    await send('stop', { expected: after.handle })
  } finally {
    await server.close()
  }
}, 60000)

it('executes every branch in tests-run and exported acceptance against the same public bytes and the filtered pack', async () => {
  const root = workspace()
  const { server, send } = await entry(root)
  try {
    const { scenario, ref } = await example(send)
    const doc: CaseV1 = {
      ...scenario,
      branches: [
        {
          id: 'fallback',
          after: 'search',
          steps: [
            {
              id: 'say',
              say: '信上写了什么？',
              expect: {
                evidence: [
                  {
                    kind: 'state',
                    at: 'after',
                    as: 'truth',
                    ref: { scope: 'character', holderId: 'character:player', key: 'energy' },
                    equals: 1,
                  },
                ],
              },
            },
          ],
        },
      ],
    }
    const file = await send('case.put', { ref, base: null, scenario: doc })
    const { runTests, exportTests } = await import('../../apps/host/src/editor/tests.ts')
    const { runAcceptance } = await import('../../apps/host/src/simulation/acceptance.ts')
    const { exportProject } = await import('../../apps/host/src/editor/export.ts')
    const home = mkdtempSync(join(tmpdir(), 'debug-delivery-'))
    work.push(home)
    const selected = await runTests(root, ['letter'])
    expect(selected.cases[0], JSON.stringify(selected.cases[0]).slice(0, 360)).toMatchObject({
      status: 'passed',
      executedSteps: 3,
    })
    const suite = exportTests(root, join(home, 'suite'))
    const exported = await exportProject(root, join(home, 'game'))
    expect(suite.count).toBe(1)
    const fileName = join(suite.directory!, 'cases', 'letter.json')
    expect(readFileSync(fileName)).toEqual(readFileSync(join(root, 'creator-tests', 'letter.json')))
    const manifest = join(suite.directory!, 'manifest.json')
    const delivered = await runAcceptance(exported.directory, manifest, [])
    expect(delivered.report, JSON.stringify(delivered.report).slice(0, 760)).toMatchObject({
      deliveryPassed: true,
      cases: [{ id: 'letter', scenarioDigest: file.base, checks: [{ status: 'passed' }, { status: 'passed' }] }],
    })
    doc.branches![0]!.steps[0]!.expect = { evidence: [{ kind: 'frames', count: 500 }] }
    writeFileSync(fileName, JSON.stringify(doc))
    const invalid = await runAcceptance(exported.directory, manifest, [])
    expect(invalid.report.deliveryPassed).toBe(false)
    expect(invalid.report.cases[0]?.checks[1]?.status).toBe('failed')
    expect(JSON.stringify(invalid.report)).not.toContain('信上写了什么')
  } finally {
    await server.close()
  }
}, 60000)

it('captures actual dual query receipts and the authorized follow-up window, not an assumed actor reply', async () => {
  const root = workspace()
  const { server, send } = await entry(root)
  try {
    const { ref, scenario } = await example(send)
    const first = { actorId: 'character:cheng', activation: 1, window: 1, attempt: 1 }
    const after = { ...first, window: 2 }
    scenario.steps = [
      {
        id: 'ask',
        say: '你还记得这间屋子吗？',
        decisions: [
          {
            at: first,
            reply: {
              protocol: 'native_multi',
              calls: [
                { kind: 'query', name: 'recall_observations', arguments: { limit: 2 } },
                { kind: 'query', name: 'recall_messages', arguments: { limit: 1 } },
              ],
            },
          },
          { at: after, reply: { protocol: 'native_multi', abstain: true } },
        ],
        stops: [
          { unit: 'decision', at: first, edge: 'before' },
          { unit: 'decision', at: first, edge: 'after' },
          { unit: 'round' },
        ],
        expect: {
          evidence: [
            { kind: 'call', subject: { at: first, call: 1 }, status: 'accepted' },
            { kind: 'call', subject: { at: first, call: 2 }, status: 'accepted' },
            { kind: 'request', at: after, text: 'recall_messages', present: true },
            { kind: 'request', at: first, text: 'endTurn', present: true },
            { kind: 'request', at: first, text: 'proposal', present: false },
          ],
        },
      },
    ]
    const { base } = await send('case.put', { ref, scenario, base: null })
    const { handle } = await send('create', { ref, base, policy: 'strict', route: 'main' })
    const end = await send('advance', { expected: handle, to: { unit: 'round' } })
    const trace = await send('observe', { handle, perspective: 'test-author', after: 0, limit: 500 })
    const prepared = trace.entries.find(e => e.kind === 'decision' && e.edge === 'before')!
    const page = await send('observe', { handle, perspective: 'test-author', after: 0, limit: prepared.index })
    expect(page.deliveries.some(row => row.source === 'query')).toBe(false)
    expect(trace.deliveries.filter(row => row.source === 'query')).toHaveLength(2)
    const windows = trace.decisions.filter(d => d.prepared.at.actorId === first.actorId)
    expect(
      windows.map(w => w.prepared.at),
      JSON.stringify(end.diagnostics),
    ).toEqual([first, after])
    expect(windows[0]!.prepared.tools.map(t => t.parameters.properties)).toContainEqual(
      expect.objectContaining({ endTurn: expect.objectContaining({ type: 'boolean' }) }),
    )
    expect(windows[0]?.calls.map(c => [c.name, c.status, c.result.availability, c.returnedOrder])).toEqual([
      ['recall_observations', 'accepted', 'captured', 1],
      ['recall_messages', 'accepted', 'captured', 2],
    ])
    expect((await send('result', { handle })).report.status).toBe('passed')
    const recorded = await send('record', { handle, route: 'main' })
    expect(JSON.stringify(recorded.draft)).not.toMatch(/callId|bindingId|pointRef/)
    expect(recorded.draft.steps[0]?.decisions?.filter(d => d.at.actorId === first.actorId)).toEqual(
      scenario.steps[0]?.decisions,
    )
  } finally {
    await server.close()
  }
}, 60000)

it('points a failed expectation in a recorded fork at the actual step after the checkpoint prefix', async () => {
  const { server, send } = await entry(workspace())
  try {
    const { scenario, ref } = await example(send)
    const first = await send('create', {
      projectId: ref.projectId,
      pack: scenario.pack,
      start: {},
      policy: 'interactive',
      budget: scenario.budget,
      title: '分岔之后',
      determinism: scenario.determinism,
    })
    const submit = await send('submit', {
      expected: first.handle,
      proposal: { kind: 'player', id: 'search', input: { interact: 'investigation:search', select: { version: 1 } } },
    })
    const run = await send('advance', { expected: submit.status.handle, to: { unit: 'round' } })
    const drained = await answerPending(send, run.status)
    const saved = await send('snapshot.save', { expected: drained.handle, id: 'after-letter' })
    const restored = await send('snapshot.load', { expected: saved.status.handle, snapshot: saved.snapshot })
    const fork = await send('fork', { expected: restored.handle, route: 'alternate' })
    const refusal = { kind: 'failure', layer: 'selection', code: 'NO_CANDIDATE', effect: 'no-frame' } as const
    const proposed = await send('submit', {
      expected: fork.handle,
      proposal: {
        kind: 'player',
        id: 'explain',
        intent: 'negative',
        expectedFailure: refusal,
        input: { say: '我找到线索了。' },
      },
    })
    const called = await send('advance', { expected: proposed.status.handle, to: { unit: 'round' } })
    await answerPending(send, called.status)
    const { draft } = await send('record', { handle: fork.handle, route: 'alternate' })
    expect(draft.steps.map(s => s.id)).toEqual(['search', 'explain'])
    expect(draft.steps[1]?.expect?.evidence?.[0]).toEqual(refusal)
    const { report } = await send('result', { handle: fork.handle })
    expect(report.status).toBe('failed')
    expect(report.diagnostics.find(i => i.code === 'ASSERTION_FAILED')).toMatchObject({
      pointer: '/steps/1/expect/evidence/0',
      step: { branch: 'alternate', stepId: 'explain' },
    })
    expect(report.routes[0]?.checks[0]?.pointer).toBe('/steps/1/expect/evidence/0')
  } finally {
    await server.close()
  }
}, 60000)

it('resumes verified host snapshots into independent histories without replaying a committed operation', async () => {
  const root = workspace()
  const { server, send, request, share } = await entry(root)
  try {
    await share()
    const { scenario, ref } = await example(send)
    const init = {
      projectId: ref.projectId,
      pack: scenario.pack,
      start: {},
      policy: 'interactive' as const,
      budget: scenario.budget,
      title: '两封信',
      determinism: scenario.determinism,
    }
    const first = await send('create', init)
    const isolated = await send('create', init, 'agent')
    expect(isolated.handle.instance).not.toBe(first.handle.instance)
    // Same project, title, seed, step and checkpoint names. Each client initializes its own save.
    const marker = '浮桥下的蓝色发夹'
    const other = await send(
      'submit',
      {
        expected: isolated.handle,
        proposal: { kind: 'player', id: 'search', input: { say: marker } },
      },
      'agent',
    )
    const submit = await send('submit', {
      expected: first.handle,
      proposal: { kind: 'player', id: 'search', input: { interact: 'investigation:search', select: { version: 1 } } },
    })
    const run = await send('advance', { expected: submit.status.handle, to: { unit: 'round' } })
    const drained = await answerPending(send, run.status)
    const saved = await send('snapshot.save', { expected: drained.handle, id: 'after-letter' })
    const otherRun = await send('advance', { expected: other.status.handle, to: { unit: 'round' } }, 'agent')
    const otherReady = await answerPending(send, otherRun.status)
    const parallel = await send('snapshot.save', { expected: otherReady.handle, id: saved.snapshot.id }, 'agent')
    expect(parallel.snapshot.id).toBe(saved.snapshot.id)
    expect(parallel.snapshot.digest).not.toBe(saved.snapshot.digest)
    expect(parallel.status.handle.headHash).not.toBe(saved.status.handle.headHash)
    expect((await send('record', { handle: isolated.handle, route: 'main' })).draft.steps).toMatchObject([
      { id: 'search', say: marker },
    ])
    expect(saved.status.drained).toBe(true)
    expect(saved.status.handle.headSeq).toEqual(run.status.handle.headSeq)
    const bad = await request('snapshot.load', {
      expected: saved.status.handle,
      snapshot: { ...saved.snapshot, digest: 'sha256:' + '0'.repeat(64) },
    })
    expect(bad).toMatchObject({ ok: false, error: { layer: 'checkpoint' } })
    const parent = await send('read', { handle: first.handle })
    const restored = await send('snapshot.load', { expected: parent.handle, snapshot: saved.snapshot }, 'agent')
    expect(restored.handle.instance).not.toEqual(parent.handle.instance)
    expect(restored.handle.headHash).toBe(parent.handle.headHash)
    const fork = await send('fork', { expected: restored.handle, route: 'alternate' })
    expect(fork.handle.branch).toBe('alternate')
    expect(fork.recordedIds).toEqual(['search'])
    expect(fork.handle.headHash).toBe(restored.handle.headHash)
    const next = await send('submit', {
      expected: fork.handle,
      proposal: { kind: 'player', id: 'explain', input: { say: '我找到线索了。' } },
    })
    const alternative = await send('advance', { expected: next.status.handle, to: { unit: 'round' } })
    expect(alternative.status.handle.headSeq).toBeGreaterThan(parent.handle.headSeq)
    await answerPending(send, alternative.status)
    const draft = await send('record', { handle: fork.handle, route: 'alternate' })
    expect(draft.draft.steps.map(step => step.id)).toEqual(['search', 'explain'])
    const suffix = await send('result', { handle: fork.handle, includeTrace: true })
    expect(suffix.trace?.normalizedDigest).toBeTruthy()
    const derived = { ...ref, caseId: 'recorded-fork' }
    const recorded = await send('case.put', { ref: derived, base: null, scenario: draft.draft })
    const state = await send('read', { handle: fork.handle })
    expect(
      await request('replay', {
        expected: state.handle,
        route: 'main',
        ref: derived,
        base: recorded.base,
        compareTrace: suffix.trace!.normalizedDigest!,
      }),
    ).toMatchObject({ ok: false, error: { code: 'TRACE_SCOPE_MISMATCH' } })
    const now = await send('read', { handle: first.handle })
    expect(now.handle.headHash).toBe(parent.handle.headHash)
    expect((await send('read', { handle: isolated.handle })).handle).toEqual(parallel.status.handle)
    expect(JSON.stringify(draft.draft)).not.toContain(marker)
    expect(
      (
        await send('observe', { handle: fork.handle, perspective: 'test-author', after: 0, limit: 300 })
      ).resolutions.some(row => row.operation === 'investigation:search'),
    ).toBe(false)
    const fromSaved: CaseV1 = {
      ...scenario,
      start: { snapshot: saved.snapshot },
      steps: [
        {
          id: 'remember',
          say: '信呢？',
          expect: {
            status: { 'character:player.energy': 1 },
            knows: { 'character:cheng': '翻找' },
            doesNotKnow: { 'character:cheng': marker },
          },
        },
      ],
    }
    const { base } = await send('case.put', { ref, base: null, scenario: fromSaved })
    const opened = await send('create', { ref, base, route: 'main', policy: 'strict' })
    expect(opened.handle.headHash).toEqual(parent.handle.headHash)
    await send('advance', { expected: opened.handle, to: { unit: 'round' } })
    expect((await send('result', { handle: opened.handle })).report.status).toBe('passed')
    const alternateRef = { ...ref, caseId: 'other-save' }
    const { base: parallelBase } = await send(
      'case.put',
      {
        ref: alternateRef,
        base: null,
        scenario: {
          ...fromSaved,
          start: { snapshot: parallel.snapshot },
          steps: [
            {
              id: 'remember',
              say: '信呢？',
              expect: {
                status: { 'character:player.energy': 2 },
                knows: { 'character:cheng': marker },
                doesNotKnow: { 'character:cheng': '翻找' },
              },
            },
          ],
        },
      },
      'agent',
    )
    // Damage a real artifact under a test-owned directory, then reopen through a fresh service.
    const vault = join(
      homedir(),
      '.perspectra-debug',
      'snapshots',
      digest(Buffer.from(realpathSync(root))).slice(7),
      saved.snapshot.digest.slice(7),
    )
    const manifest = join(vault, 'tail', 'snapshot.json')
    expect(JSON.parse(readFileSync(manifest, 'utf8')).files.length).toBeGreaterThan(0)
    const second = await entry(root)
    try {
      const reopened = await second.send('case.get', {
        ref: { ...ref, projectId: (await second.send('describe', {})).project!.projectId },
      })
      const next = await second.send('create', {
        ref: reopened.ref,
        base: reopened.base,
        route: 'main',
        policy: 'strict',
      })
      expect(next.handle.headHash).toEqual(parent.handle.headHash)
      const otherReopened = await second.send('create', {
        ref: { ...alternateRef, projectId: reopened.ref.projectId },
        base: parallelBase,
        route: 'main',
        policy: 'strict',
      })
      expect(otherReopened.handle.headHash).toBe(parallel.status.handle.headHash)
      const file = join(vault, 'tail', JSON.parse(readFileSync(manifest, 'utf8')).files[0].name)
      const target = existsSync(file) ? file : file + '.zst'
      const badFile = readFileSync(target)
      badFile[badFile.length - 1] = badFile.at(-1)! ^ 1
      writeFileSync(target, badFile)
      expect(
        await second.request('create', { ref: reopened.ref, base: reopened.base, route: 'main', policy: 'strict' }),
      ).toMatchObject({ ok: false, error: { layer: 'checkpoint', code: 'SNAPSHOT_CORRUPT' } })
      expect((await second.send('read', { handle: next.handle })).handle).toEqual(next.handle)
      expect((await second.send('read', { handle: otherReopened.handle })).handle).toEqual(otherReopened.handle)
      for (const { handle } of [otherReopened, next]) {
        await second.send('advance', { expected: handle, to: { unit: 'round' } })
        const { report } = await second.send('result', { handle })
        expect(report.status, JSON.stringify(report.routes)).toBe('passed')
      }
    } finally {
      await second.server.close()
    }
  } finally {
    await server.close()
  }
}, 90000)

it('exports an auditable run trace, compares two executions and locates the first real difference', async () => {
  const root = workspace()
  const { server, send, request, share } = await entry(root)
  try {
    await share()
    const { scenario, ref } = await example(send)
    const { base } = await send('case.put', { ref, base: null, scenario })
    const first = await send('create', { ref, base, route: 'main', policy: 'strict' })
    const a = await send('advance', { expected: first.handle, to: { unit: 'round' } })
    const left = await send('result', { handle: a.status.handle, includeTrace: true })
    expect(left.trace?.complete).toBe(true)
    expect(left.trace?.normalizedDigest).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(left.trace?.normalizedDigest).toBe(left.report.routes[0]?.traceDigest)
    expect(left.trace?.frames[0]?.previousHash).toBe(first.handle.headHash)
    const compareTrace = left.trace!.normalizedDigest!
    expect(
      await request('replay', {
        expected: a.status.handle,
        ref,
        base,
        route: 'main',
        compareTrace: 'sha256:' + '0'.repeat(64),
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNKNOWN_TRACE' } })
    const b = await send('replay', { expected: a.status.handle, ref, base, route: 'main', compareTrace }, 'agent')
    expect(b.handle.instance).not.toBe(first.handle.instance)
    const r = await send('advance', { expected: b.handle, to: { unit: 'round' } }, 'agent')
    const right = await send('result', { handle: r.status.handle, includeTrace: true }, 'agent')
    expect(right.report.status, JSON.stringify(right.report.diagnostics)).toBe('passed')
    expect(right.trace?.normalizedDigest).toBe(compareTrace)
    expect(right.trace?.frames[0]?.transactionId).not.toBe(left.trace?.frames[0]?.transactionId)
    scenario.steps = [{ id: 'search', say: '别去搜查。', expect: { status: { 'character:player.energy': 2 } } }]
    const changed = await send('case.put', { ref, base, scenario })
    const now = await send('read', { handle: first.handle })
    const c = await send('replay', { expected: now.handle, ref, base: changed.base, route: 'main', compareTrace })
    await send('advance', { expected: c.handle, to: { unit: 'round' } })
    const diff = await send('result', { handle: c.handle, includeTrace: true })
    expect(diff.trace!.normalizedDigest).not.toBe(compareTrace)
    expect(diff.report.status).toBe('failed')
    expect(diff.report.diagnostics).toContainEqual(
      expect.objectContaining({
        layer: 'replay',
        code: 'TRACE_DIVERGED',
        pointer: expect.stringMatching(/^\/(identity|entries|frames)\//),
      }),
    )
  } finally {
    await server.close()
  }
}, 90000)

it('passes a single batch through the same real proposal decoder and pairs embedded queries', async () => {
  const root = workspace()
  const { server, send } = await entry(root)
  try {
    const { ref, scenario } = await example(send)
    const first = { actorId: 'character:cheng', activation: 1, window: 1, attempt: 1 }
    const after = { ...first, window: 2 }
    scenario.steps = [
      {
        id: 'ask',
        say: '你还记得这间屋子吗？',
        decisions: [
          {
            at: first,
            reply: {
              protocol: 'batch_single',
              calls: [
                { kind: 'query', name: 'recall_observations', arguments: { limit: 2 } },
                { kind: 'query', name: 'recall_messages', arguments: { limit: 1 } },
              ],
            },
          },
          { at: after, reply: { protocol: 'batch_single', abstain: true } },
        ],
        stops: [
          { unit: 'decision', at: first, edge: 'before' },
          { unit: 'decision', at: first, edge: 'after' },
          { unit: 'round' },
        ],
        expect: {
          evidence: [
            { kind: 'call', subject: { at: first, call: 1 }, status: 'accepted' },
            { kind: 'call', subject: { at: first, call: 2 }, status: 'accepted' },
            { kind: 'request', at: after, text: 'recall_messages', present: true },
          ],
        },
      },
    ]
    const { base } = await send('case.put', { ref, scenario, base: null })
    const { handle } = await send('create', { ref, base, policy: 'strict', route: 'main' })
    const end = await send('advance', { expected: handle, to: { unit: 'round' } })
    const trace = await send('observe', { handle, perspective: 'test-author', after: 0, limit: 500 })
    const prepared = trace.entries.find(e => e.kind === 'decision' && e.edge === 'before')!
    const page = await send('observe', { handle, perspective: 'test-author', after: 0, limit: prepared.index })
    expect(page.deliveries.some(row => row.source === 'query')).toBe(false)
    expect(trace.deliveries.filter(row => row.source === 'query')).toHaveLength(2)
    const windows = trace.decisions.filter(d => d.prepared.at.actorId === first.actorId)
    expect(
      windows.map(w => w.prepared.at),
      JSON.stringify(end.diagnostics),
    ).toEqual([first, after])
    expect(windows[0]?.calls.map(c => [c.name, c.status, c.result.availability, c.returnedOrder])).toEqual([
      ['recall_observations', 'accepted', 'captured', 1],
      ['recall_messages', 'accepted', 'captured', 2],
    ])
    expect((await send('result', { handle })).report.status).toBe('passed')
    const recorded = await send('record', { handle, route: 'main' })
    expect(JSON.stringify(recorded.draft)).not.toMatch(/callId|bindingId|pointRef/)
    expect(recorded.draft.steps[0]?.decisions?.filter(d => d.at.actorId === first.actorId)).toEqual(
      scenario.steps[0]?.decisions,
    )
  } finally {
    await server.close()
  }
}, 60000)

it('plays legacy single decisions with the provider and rejects an unavailable profile before inference', async () => {
  const root = workspace()
  const { server, send, request } = await entry(root)
  try {
    const { scenario, ref } = await example(send)
    const at = { actorId: 'character:cheng', activation: 1, window: 1, attempt: 1 }
    scenario.steps = [
      {
        id: 'single',
        say: '夜色如何？',
        decisions: [{ at, reply: { protocol: 'legacy_single', abstain: true } }],
        expect: { evidence: [{ kind: 'request', at, text: '夜色如何', present: true }] },
      },
    ]
    const { base } = await send('case.put', { ref, scenario, base: null })
    const { handle } = await send('create', { ref, base, route: 'main', policy: 'strict' })
    await send('advance', { expected: handle, to: { unit: 'round' } })
    const { report, trace } = await send('result', { handle, includeTrace: true })
    expect(report.status, JSON.stringify(report.diagnostics)).toBe('passed')
    expect(trace?.decisions[0]).toMatchObject({
      status: 'abstained',
      prepared: { at, protocol: 'legacy_single', singleDecision: true },
    })
    scenario.steps.push({
      id: 'swap',
      say: '第二句',
      decisions: [{ at, reply: { protocol: 'native_multi', abstain: true } }],
    })
    const changed = await send('case.put', { ref, scenario, base })
    expect(await request('create', { ref, base: changed.base, route: 'main', policy: 'strict' })).toMatchObject({
      ok: false,
      error: { code: 'INCOMPATIBLE_PROFILE' },
    })
  } finally {
    await server.close()
  }
}, 45000)
it('validates and charges branch counts for interactive and strict sessions and preserves real work after a budget stop', async () => {
  const root = workspace('status-market')
  const { server, send, request } = await entry(root)
  try {
    const { scenario, ref } = await example(send)
    const doc: CaseV1 = {
      ...scenario,
      steps: [{ id: 'start', wait: true }],
      branches: [{ id: 'left', after: 'start', steps: [{ id: 'again', wait: true }] }],
    }
    const zero = { ...doc.budget, branches: 0 }
    const { base } = await send('case.put', { ref, base: null, scenario: doc })
    const route = { ref, base, route: 'left', policy: 'strict' as const }
    const bad = await send('case.validate', { ref, scenario: { ...doc, budget: zero }, mode: 'syntax' })
    expect.soft(bad).toMatchObject({ valid: false, diagnostics: [{ layer: 'budget', pointer: '/budget/branches' }] })
    expect
      .soft(await request('create', { ...route, budget: zero }))
      .toMatchObject({ ok: false, error: { layer: 'budget', pointer: '/budget/branches' } })
    const opened = await send('create', route)
    expect.soft((await send('result', { handle: opened.handle })).report.spent.branches).toBe(1)
    await send('stop', { expected: opened.handle })
    const tiny = { ...doc, budget: { ...doc.budget, traceBytes: 1 } }
    const entryFile = await send('case.put', { ref, base, scenario: tiny })
    const { simulateVersioned } = await import('../../apps/host/src/simulation/debug/batch.ts')
    const report = await simulateVersioned(root, tiny, entryFile.base)
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({ layer: 'budget', pointer: '/budget/traceBytes' }),
    )
    expect(report.spent.traceBytes).toBeGreaterThan(1)
    expect(report.routes).toMatchObject([
      { route: 'main', executed: ['start'] },
      { route: 'left', executed: [], notRun: ['start', 'again'], status: 'not-run' },
    ])
  } finally {
    await server.close()
  }
}, 60000)
