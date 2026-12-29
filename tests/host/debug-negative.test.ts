import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { debugSchemas } from '@perspectra/sdk/debug'
import type { CaseExpectedFailure, CaseV1 } from '@perspectra/sdk/debug'
import { entry, example, workspace } from '../support/debug-entry.ts'

it('refuses unsupported negative promises in files and live proposals with the same field diagnostics, preserving both originals', async () => {
  const pack = workspace()
  const { send, request, share, server } = await entry(pack)
  try {
    await share()
    expect((await send('describe', {}, 'agent')).failureEffects).toEqual(
      debugSchemas.scenario.$defs.expectedFailure['x-runnerEffects'],
    )
    const { scenario, ref } = await example(send)
    const valid = await send('case.put', { ref, base: null, scenario })
    const path = join(pack, 'creator-tests', ref.caseId + '.json')
    const original = readFileSync(path)
    const status = await send('create', {
      projectId: ref.projectId,
      title: '错误分层',
      pack: scenario.pack,
      determinism: scenario.determinism,
      start: {},
      budget: scenario.budget,
      policy: 'interactive',
    })
    const layers: CaseExpectedFailure['layer'][] = ['plugin', 'budget', 'checkpoint', 'selection', 'settlement']
    for (const layer of layers) {
      const decision: CaseExpectedFailure = {
        kind: 'failure',
        layer,
        code: 'X',
        effect: layer === 'selection' ? 'prefix-only' : layer === 'settlement' ? 'recorded-rejection' : 'no-frame',
      }
      const field = ['selection', 'settlement'].includes(layer) ? 'effect' : 'layer'
      const doc: CaseV1 = {
        ...scenario,
        steps: [{ id: 'fork', say: '我们在这儿。', intent: 'negative', expect: { evidence: [decision] } }],
      }
      const feedback = await send('case.validate', { ref, scenario: doc, mode: 'syntax' }, 'agent')
      expect(feedback).toMatchObject({
        valid: false,
        diagnostics: [{ code: 'UNSUPPORTED_FAILURE', pointer: '/steps/0/expect/evidence/0/' + field }],
      })
      expect(await request('case.put', { ref, base: valid.base, scenario: doc })).toMatchObject({
        ok: false,
        error: { code: 'UNSUPPORTED_FAILURE' },
      })
      for (const client of ['agent', 'web'] as const)
        expect(
          await request(
            'submit',
            {
              expected: status.handle,
              proposal: {
                kind: 'player',
                intent: 'negative',
                expectedFailure: decision,
                id: 'try',
                input: { say: '我们在这儿。' },
              },
            },
            client,
          ),
        ).toMatchObject({
          ok: false,
          error: { code: 'UNSUPPORTED_FAILURE', pointer: '/params/proposal/expectedFailure/' + field },
        })
      expect((await send('read', { handle: status.handle })).handle).toEqual(status.handle)
      expect(readFileSync(path)).toEqual(original)
    }
  } finally {
    await server.close()
  }
}, 40000)

it('runs a negative through the actual player menu, proves zero commits and fails when a different code is requested', async () => {
  const { server, send } = await entry(workspace('prototype-g1'))
  try {
    const { ref, scenario } = await example(send)
    for (const code of ['NO_CANDIDATE', 'WRONG_CODE']) {
      const failure: CaseExpectedFailure = { kind: 'failure', code, layer: 'selection', effect: 'no-frame' }
      const doc: CaseV1 = {
        ...scenario,
        steps: [
          {
            id: 'stay',
            move: 'location:front-room',
            intent: 'negative',
            expect: { evidence: [failure, { kind: 'frames', count: 0 }] },
          },
        ],
      }
      const id = { ...ref, caseId: code.toLowerCase().replaceAll('_', '-') }
      const { base } = await send('case.put', { ref: id, base: null, scenario: doc })
      const initial = await send('create', { ref: id, base, route: 'main', policy: 'strict' })
      const { status } = await send('advance', { expected: initial.handle, to: { unit: 'round' } })
      const { trace, report } = await send('result', { handle: status.handle, includeTrace: true })
      expect(report.status, JSON.stringify(report)).toBe(code === 'NO_CANDIDATE' ? 'passed' : 'failed')
      const mismatches = report.diagnostics.filter(d => d.code === 'ASSERTION_FAILED')
      if (code === 'NO_CANDIDATE') expect(mismatches).toHaveLength(0)
      else {
        expect(report.routes[0]!.checks[0]!.actual).toMatchObject({
          availability: 'captured',
          value: {
            matches: 0,
            codes: ['NO_CANDIDATE'],
            observed: [
              {
                source: 'player',
                layer: 'selection',
                code: 'NO_CANDIDATE',
                effects: ['no-frame', 'no-business-change'],
              },
            ],
          },
        })
        expect(mismatches).toMatchObject([
          {
            step: { branch: 'main', stepId: 'stay' },
            pointer: '/steps/0/expect/evidence/0',
            layer: 'assertion',
            expected: report.routes[0]!.checks[0]!.expected,
            actual: report.routes[0]!.checks[0]!.actual,
          },
        ])
      }
      // A wrong expectation belongs to the report, never the authoritative execution trace.
      expect(trace!.diagnostics.some(d => d.code === 'ASSERTION_FAILED')).toBe(false)
      expect(status.handle.headHash).toBe(initial.handle.headHash)
      expect(trace!.frames).toHaveLength(0)
      const failureCheck = report.routes[0]?.checks.find(c => c.kind === 'failure')
      expect(failureCheck?.evidenceEntries.map(index => trace!.entries[index - 1])).toEqual([
        expect.objectContaining({
          kind: 'diagnostic',
          diagnosticIndex: trace!.diagnostics.findIndex(d => d.code === 'NO_CANDIDATE') + 1,
        }),
      ])
      await send('stop', { expected: status.handle })
    }
  } finally {
    await server.close()
  }
}, 40000)

it('ties invalid native output to the real decision and call, without letting another subject claim that failure', async () => {
  const { server, send } = await entry(workspace())
  try {
    const { ref, scenario } = await example(send)
    const at = { actorId: 'character:cheng', activation: 1, window: 1, attempt: 1 }
    for (const call of [1, 2]) {
      const failure: CaseExpectedFailure = {
        kind: 'failure',
        code: 'INVALID_OUTPUT',
        subject: { at, call },
        layer: 'tool-protocol',
        effect: 'no-business-change',
      }
      const doc: CaseV1 = {
        ...scenario,
        steps: [
          {
            id: 'say',
            say: '雾散了吗？',
            intent: 'negative',
            decisions: [
              {
                at,
                reply: {
                  protocol: 'native_multi',
                  calls: [{ kind: 'tool', name: 'express', arguments: { segments: [], endTurn: true } }],
                },
              },
            ],
            expect: { evidence: [failure] },
          },
        ],
      }
      const id = { ...ref, caseId: 'refusal-' + call }
      const { base } = await send('case.put', { ref: id, base: null, scenario: doc })
      const initial = await send('create', { ref: id, base, route: 'main', policy: 'strict' })
      const { status } = await send('advance', { expected: initial.handle, to: { unit: 'round' } })
      const { trace, report } = await send('result', { handle: status.handle, includeTrace: true })
      expect(
        report.status,
        JSON.stringify({ report, decisions: trace?.decisions.map(d => [d.prepared.at, d.calls]) }),
      ).toBe(call === 1 ? 'passed' : 'failed')
      expect(trace!.decisions[0]?.calls[0]?.status).toBe('invalid')
      const failureCheck = report.routes[0]?.checks.find(c => c.kind === 'failure')
      expect(failureCheck?.evidenceEntries.map(index => trace!.entries[index - 1])).toEqual([
        expect.objectContaining({ kind: 'decision', edge: 'after', at }),
      ])
      await send('stop', { expected: status.handle })
    }
  } finally {
    await server.close()
  }
}, 40000)

it('chooses the reply shape declared by the author when reporting invalid legacy and native call counts', async () => {
  const { send, server } = await entry(workspace())
  try {
    const { scenario, ref } = await example(send)
    const at = { actorId: 'character:cheng', activation: 1, window: 1, attempt: 1 }
    const op = { kind: 'query' as const, name: 'recall_observations', arguments: {} }
    for (const [protocol, count] of [
      ['legacy_single', 2],
      ['native_multi', 17],
    ] as const) {
      const reply = { protocol, calls: Array.from({ length: count }, () => op) }
      const file = { ...scenario, steps: [{ id: 'query', say: '在吗？', decisions: [{ at, reply }] }] }
      expect(await send('case.validate', { ref, scenario: file, mode: 'syntax' })).toMatchObject({
        valid: false,
        diagnostics: [
          {
            code: 'INVALID_FIELD',
            pointer: '/steps/0/decisions/0/reply/calls',
            message: expect.stringContaining(String(count - 1)),
          },
        ],
      })
    }
  } finally {
    await server.close()
  }
}, 30000)

it.each([
  ['investigation', false],
  ['status-market', true],
] as const)(
  'exposes the ordinary Host wait option to both clients in %s and records the real selection boundary',
  async (fixture, granted) => {
    const { server, send, share } = await entry(workspace(fixture))
    try {
      await share()
      const { scenario, ref } = await example(send)
      const trial: CaseV1 = {
        ...scenario,
        steps: [
          {
            id: 'listen',
            wait: true,
            ...(granted
              ? { expect: { evidence: [{ kind: 'frames' as const, count: 1 }] } }
              : {
                  intent: 'negative' as const,
                  expect: {
                    evidence: [
                      {
                        kind: 'failure' as const,
                        layer: 'selection' as const,
                        code: 'NO_CANDIDATE',
                        effect: 'no-frame' as const,
                      },
                    ],
                  },
                }),
          },
        ],
      }
      const { base } = await send('case.put', { ref, base: null, scenario: trial })
      const current = await send('create', { ref, base, route: 'main', policy: 'strict' })
      for (const client of ['agent', 'web'] as const) {
        expect(await send('options', { handle: current.handle, actorId: current.playerId! }, client)).toMatchObject({
          canWait: granted,
        })
      }
      const { status } = await send('advance', { expected: current.handle, to: { unit: 'round' } })
      const { trace, report } = await send('result', { handle: status.handle, includeTrace: true })
      if (!granted)
        expect(report.diagnostics).toContainEqual(
          expect.objectContaining({ code: 'NO_CANDIDATE', pointer: '/steps/0/wait' }),
        )
      expect(trace?.frames).toHaveLength(granted ? 1 : 0)
      expect(report.status).toBe('passed')
      await send('stop', { expected: status.handle })
    } finally {
      await server.close()
    }
  },
  60000,
)

it('attributes a format failure to the whole response when the provider did not identify a particular invalid call', async () => {
  const { server, send } = await entry(workspace())
  try {
    const { ref, scenario } = await example(send)
    const at = { actorId: 'character:cheng', activation: 1, window: 1, attempt: 1 }
    const rejection = (call?: number): CaseExpectedFailure => ({
      kind: 'failure',
      layer: 'tool-protocol',
      code: 'INVALID_OUTPUT',
      effect: 'no-business-change',
      subject: call ? { at, call } : { at },
    })
    const doc: CaseV1 = {
      ...scenario,
      steps: [
        {
          id: 'say',
          say: '你听说过盐仓的事吗？',
          intent: 'negative',
          decisions: [
            {
              at,
              reply: {
                protocol: 'native_multi',
                calls: [
                  { kind: 'query', name: 'recall_messages', arguments: { limit: 2 } },
                  { kind: 'query', name: 'recall_observations', arguments: { limit: -1 } },
                ],
              },
            },
          ],
          expect: { evidence: [rejection(1), rejection(2), rejection()] },
        },
      ],
    }
    const { base } = await send('case.put', { ref, base: null, scenario: doc })
    const start = await send('create', { ref, base, route: 'main', policy: 'strict' })
    const { status } = await send('advance', { expected: start.handle, to: { unit: 'round' } })
    const { trace, report } = await send('result', { handle: status.handle, includeTrace: true })
    const first = trace!.decisions[0]!
    expect(first.status, JSON.stringify(report.diagnostics)).toBe('invalid')
    expect(first.calls.map(c => c.name)).toEqual(['recall_messages', 'recall_observations'])
    expect(first.calls.every(c => !c.frames.length)).toBe(true)
    // Even the deliberately malformed second call has no individual receipt.
    expect(report.routes[0]!.checks.map(c => c.status)).toEqual(['insufficient', 'insufficient', 'passed'])
    expect(report.routes[0]!.checks[0]!.reason).toContain('整次回复')
    const closed = trace!.entries.find(item => item.kind === 'decision' && item.edge === 'after')!
    expect(closed).toBeDefined()
    expect(report.routes[0]!.checks.map(check => check.evidenceEntries)).toEqual([
      [closed.index],
      [closed.index],
      [closed.index],
    ])
    expect(first.calls.map(c => c.status)).toEqual(['cancelled', 'cancelled'])
  } finally {
    await server.close()
  }
}, 45000)
