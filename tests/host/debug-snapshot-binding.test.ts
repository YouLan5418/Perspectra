import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { CaseV1, CaseStep } from '@perspectra/sdk/debug'
import { entry, example, workspace } from '../support/debug-entry.ts'

it('can omit the optional engine pin but still verifies the actual running engine for a fork and a snapshot', async () => {
  const { send, request, server, share } = await entry(workspace())
  try {
    await share()
    const { scenario, ref } = await example(send)
    const expected = scenario.pack.engineDigest
    delete scenario.pack.engineDigest
    expect((await send('case.validate', { ref, scenario, mode: 'resolve' })).valid).toBe(true)
    const { base } = await send('case.put', { ref, scenario, base: null })
    const parent = await send('create', { ref, base, policy: 'strict', route: 'main' })
    const first = await send('advance', { expected: parent.handle, to: { unit: 'round' } })
    const { snapshot, status } = await send('snapshot.save', { expected: first.status.handle, id: 'no-pin' })
    expect(snapshot.producerEngineDigest).toBe(expected)
    const derived = await request('fork', { expected: status.handle, route: 'other', snapshot }, 'agent')
    expect.soft(derived).toMatchObject({ ok: true, result: { handle: { headHash: status.handle.headHash } } })
    const updated = await send('read', { handle: status.handle })
    const next = await request('snapshot.load', { expected: updated.handle, snapshot })
    expect.soft(next).toMatchObject({ ok: true, result: { handle: { headHash: status.handle.headHash } } })
    const invalid = { ...scenario, pack: { ...scenario.pack, engineDigest: 'sha256:' + 'f'.repeat(64) } }
    const bound = await send('case.validate', { ref, scenario: invalid, mode: 'resolve' })
    expect(bound).toMatchObject({
      valid: false,
      diagnostics: [{ code: 'IDENTITY_MISMATCH', pointer: '/pack/engineDigest' }],
    })
    const saved = await send('case.get', { ref })
    expect(saved).toMatchObject({ base, scenario })
    expect('scenario' in saved && saved.scenario).toEqual(scenario)
  } finally {
    await server.close()
  }
}, 60000)

it.each([true, false])(
  'resolves the original opening and distinguishes local state from display fields after restoring a bound activity (variables %s)',
  async local => {
    const root = mkdtempSync(join(tmpdir(), 'snapshot-study-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const pack = join(root, 'study')
    execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', pack])
    if (local) {
      // Place the same single counter in the engine's standard shared variable
      // scope in this temporary copy. The unmodified pack is the negative control.
      const file = join(pack, 'scripts/activities/field-study.js')
      const text = readFileSync(file, 'utf8')
      const fixture = text
        .replace('records: 0, statusText', 'variables: {records: 0}, statusText')
        .replace('game.public.records', 'game.public.variables.records')
        .replace('public: { records, statusText', 'public: { variables: {records}, statusText')
      expect(fixture.match(/variables/g)).toHaveLength(3)
      writeFileSync(file, fixture)
    }
    const { send, server, share, request } = await entry(pack)
    try {
      await share()
      const { scenario, ref } = await example(send)
      scenario.steps = [
        {
          id: 'opened',
          activity: 'field-study',
          operation: 'start',
          parameters: {},
          expect: { started: 'field-study' },
        },
      ]
      const { base } = await send('case.put', { ref, scenario, base: null })
      const start = await send('create', { ref, base, policy: 'strict', route: 'main' })
      const first = await send('advance', { expected: start.handle, to: { unit: 'round' } })
      expect((await send('result', { handle: first.status.handle })).report.status).toBe('passed')
      const { snapshot, status } = await send('snapshot.save', { expected: first.status.handle, id: 'open-study' })
      const suffix = { ...ref, caseId: 'resume' }
      const exampleStep = (openedAt: string, occurrence = 1): CaseStep => ({
        id: 'record',
        interact: 'investigation:search',
        select: {
          version: 1,
          activity: { key: 'field-study', port: 'record', phase: 'searching', openedAt, occurrence },
        },
        expect: {
          evidence: (['before', 'after'] as const).map((at, i) => ({
            kind: 'state',
            as: 'truth',
            ref: { scope: 'activity', activity: 'field-study', openedAt: 'opened', area: 'shared', key: 'records' },
            at,
            equals: i,
          })),
        },
      })
      const next: CaseV1 = { ...scenario, start: { snapshot }, steps: [exampleStep('opened')] }
      const validate = async (steps: CaseStep[]) =>
        send('case.validate', { ref: suffix, scenario: { ...next, steps }, mode: 'resolve' }, 'agent')
      const valid = await validate(next.steps)
      expect(valid, JSON.stringify(valid)).toMatchObject({ valid: true })
      for (const [step, pointer] of [
        [exampleStep('lost'), '/select/activity/openedAt'],
        [exampleStep('opened', 2), '/select/activity/occurrence'],
        // A selector referencing its own step is already invalid at syntax
        // check. An otherwise valid step with a reused ID fails on binding.
        [{ ...exampleStep('opened'), id: 'opened' }, '/select/activity/openedAt'],
        [{ id: 'opened', say: '另一条输入' }, '/id'],
      ] as const) {
        const bad = await validate([step])
        expect(bad).toMatchObject({
          valid: false,
          diagnostics: [{ code: 'INVALID_REFERENCE', pointer: '/steps/0' + pointer }],
        })
      }
      const step = exampleStep('opened')
      const e = step.expect!.evidence![0]!
      if (e.kind !== 'state' || e.ref.scope !== 'activity') throw Error()
      e.ref.openedAt = 'lost'
      expect(await validate([step])).toMatchObject({
        valid: false,
        diagnostics: [{ code: 'INVALID_REFERENCE', pointer: '/steps/0/expect/evidence/0/ref/openedAt' }],
      })
      const invalid = { ...ref, caseId: 'unresolved' }
      const bad = await send('case.put', { ref: invalid, scenario: { ...next, steps: [step] }, base: null })
      expect(await request('create', { ref: invalid, base: bad.base, policy: 'strict', route: 'main' })).toMatchObject({
        ok: false,
        error: { code: 'INVALID_REFERENCE', pointer: '/steps/0/expect/evidence/0/ref/openedAt' },
      })
      const stored = await send('case.put', { ref: suffix, scenario: next, base: null }, 'agent')
      const child = await send('create', { ref: suffix, base: stored.base, policy: 'strict', route: 'main' })
      expect(child.handle.headHash).toBe(status.handle.headHash)
      const last = await send('advance', { expected: child.handle, to: { unit: 'round' } })
      const { report, trace } = await send('result', { handle: last.status.handle, includeTrace: true })
      const verdict = local ? 'passed' : 'insufficient'
      expect(report.status, JSON.stringify(report)).toBe(verdict)
      expect(report.routes[0]!.checks.map(c => c.status)).toEqual([verdict, verdict])
      expect(trace?.resolutions.filter(r => r.operation === 'investigation:search')).toHaveLength(1)
      expect((await send('read', { handle: status.handle })).handle).toEqual(status.handle)
      const { draft } = await send('record', { handle: last.status.handle, route: 'main' })
      expect(draft.steps.map(s => s.id)).toEqual(['opened', 'record'])
      expect(draft.start).toEqual({})
      const full = { ...ref, caseId: 'full' }
      const saved = await send('case.put', { ref: full, base: null, scenario: draft })
      let again = await send('create', { ref: full, base: saved.base, policy: 'strict', route: 'main' })
      for (const item of draft.steps)
        again = (await send('advance', { expected: again.handle, to: { unit: 'round' }, stepId: item.id })).status
      expect((await send('result', { handle: again.handle })).report.status).toBe(verdict)
    } finally {
      await server.close()
    }
  },
  60000,
)
