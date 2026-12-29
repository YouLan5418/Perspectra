import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import type { CaseV1, RunCandidate } from '@perspectra/sdk/debug'
import { entry, example } from '../support/debug-entry.ts'

const actorId = 'character:cheng'
const at = { actorId, activation: 1, window: 1, attempt: 1 }
const interact = 'investigation:search'
const selected = { interact, select: { version: 1, fixed: { choice: 'B' } } }
function study() {
  const root = mkdtempSync(join(tmpdir(), 'fixed-choices-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const pack = join(root, 'study')
  execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', pack])
  appendFileSync(
    join(pack, 'scripts/gameplay.cjs'),
    `
const originalResolve=search.resolve
search.argumentSchema={type:'object',properties:{choice:{type:'string',enum:['A','B']}},required:['choice'],additionalProperties:false}
search.offer=({locationId})=>['A','B'].map(choice=>({id:'search-'+choice,label:'搜查'+choice,targetId:locationId,parameters:{choice}}))
search.resolve=input=>input.parameters.choice==='B'?originalResolve(input):{status:'rejected',rejection:{code:'WRONG_ROOM',message:'选错房间'}}
`,
  )
  return pack
}
function projection(rows: RunCandidate[]) {
  return rows.flatMap(c =>
    'interact' in c.selector && c.selector.interact === interact ? [[c.label, c.selector.select.fixed]] : [],
  )
}
const expected = [
  ['搜查A', { choice: 'A' }],
  ['搜查B', { choice: 'B' }],
]
it('does not confuse the fixed business argument choice with an ephemeral tool number in either menu or on replay', async () => {
  const { server, share, send } = await entry(study())
  try {
    await share()
    const { ref, scenario } = await example(send)
    const preview = await send('create', {
      projectId: ref.projectId,
      pack: scenario.pack,
      policy: 'interactive',
      title: '两种搜查',
      start: {},
      budget: scenario.budget,
      determinism: scenario.determinism,
    })
    const menu = await send('options', { handle: preview.handle, actorId: 'character:player' })
    expect.soft(projection(menu.candidates)).toEqual(expected)
    const doc: CaseV1 = {
      ...scenario,
      steps: [
        {
          id: 'search-b',
          ...selected,
          decisions: [
            { at, reply: { protocol: 'native_multi', calls: [{ kind: 'operation', ...selected }] } },
            { at: { ...at, window: 2 }, reply: { protocol: 'native_multi', abstain: true } },
          ],
          expect: { status: { 'character:player.energy': 2, 'character:cheng.energy': 2 } },
        },
      ],
    }
    const { base } = await send('case.put', { ref, scenario: doc, base: null }, 'agent')
    const state = await send('create', { ref, base, route: 'main', policy: 'strict' })
    const { status } = await send('advance', { expected: state.handle, to: { unit: 'round' } })
    const { trace, report } = await send('result', { handle: status.handle, includeTrace: true }, 'agent')
    expect(trace!.resolutions, JSON.stringify(report.diagnostics)).toMatchObject([
      { actorId: 'character:player', operation: interact, status: 'accepted' },
      { actorId, operation: interact, status: 'accepted' },
    ])
    expect(projection(trace!.decisions[0]!.prepared.candidates)).toEqual(expected)
    expect(report.status, JSON.stringify(report.routes[0]!.checks)).toBe('passed')
    const { draft } = await send('record', { handle: status.handle, route: 'main' })
    expect(draft).toEqual(doc)
    expect(JSON.stringify(draft)).not.toMatch(/"choice":\d|pointRef|offerId|bindingId|callId/)
    const compareTrace = trace!.normalizedDigest!
    const saved = await send('case.put', { ref, base, scenario: draft })
    const fork = await send(
      'replay',
      { expected: status.handle, ref, base: saved.base, route: 'main', compareTrace },
      'agent',
    )
    const end = await send('advance', { expected: fork.handle, to: { unit: 'round' } })
    const result = await send('result', { handle: end.status.handle, includeTrace: true })
    expect(result.report.status, JSON.stringify(result.report.diagnostics)).toBe('passed')
    expect(result.trace?.normalizedDigest).toBe(compareTrace)
  } finally {
    await server.close()
  }
}, 60000)

it('never substitutes the first fixed choice for an absent or ambiguous business selector', async () => {
  const { server, send } = await entry(study())
  try {
    const { ref, scenario } = await example(send)
    for (const [code, fixed] of [
      ['NO_CANDIDATE', { choice: 'C' }],
      ['AMBIGUOUS_CANDIDATE', undefined],
    ] as const) {
      const id = { ...ref, caseId: code.toLowerCase().replaceAll('_', '-') }
      const doc: CaseV1 = {
        ...scenario,
        steps: [
          {
            id: 'miss',
            interact,
            select: { version: 1, ...(fixed ? { fixed } : {}) },
            intent: 'negative',
            expect: {
              evidence: [
                { kind: 'failure', layer: 'selection', code, effect: 'no-frame' },
                { kind: 'frames', count: 0 },
              ],
            },
          },
        ],
      }
      const { base } = await send('case.put', { ref: id, scenario: doc, base: null })
      const state = await send('create', { ref: id, base, route: 'main', policy: 'strict' })
      const { status, committed } = await send('advance', { expected: state.handle, to: { unit: 'round' } })
      expect(committed).toEqual([])
      const { report } = await send('result', { handle: status.handle })
      expect(report.status, JSON.stringify(report.diagnostics)).toBe('passed')
    }
  } finally {
    await server.close()
  }
}, 60000)
