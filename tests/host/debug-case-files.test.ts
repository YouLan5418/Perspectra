import { inspectRequest, parseDebugFragment, parseVersioned } from '../../apps/host/src/simulation/debug/validate.ts'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, statSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { saveTest } from '../../apps/host/src/editor/tests.ts'
import { digest } from '../../apps/host/src/simulation/acceptance-identity.ts'
import { EditConflict } from '../../apps/host/src/editor/project.ts'

it('解析编辑框原文与标准文件采用相同词法及公开断言结构，非法提议的参数仍交给实际规则', () => {
  const parse = (source: string) => parseDebugFragment('arguments', source)
  expect(parse('{"a":-4,"b":null}')).toEqual({ a: -4, b: null })
  expect(() => parse('{"a":2,"\\u0061":1}')).toThrow('/a')
  expect(() => parse('{"b":9007199254740993}')).toThrow('/b')
  expect(() => parse('[]')).toThrow()
  expect(() => parseDebugFragment('evidence', '{"kind":"frames","count":"2"}')).toThrow()
  expect(parseDebugFragment('evidence', '{"kind":"frames","count":2}')).toEqual({ kind: 'frames', count: 2 })
})

let root: string, path: string
const old = { title: '旧版', steps: [{ wait: true, expect: { status: { light: 0 } } }] }
const d = 'sha256:' + '1'.repeat(64)
const scenario = {
  schemaVersion: 'perspectra/scenario/v1',
  title: '新版',
  pack: {
    id: 'pack:harbor',
    version: '1.0.0',
    sourceSchemaVersion: 'worldpack-source/v5',
    packHash: d,
    exportDigest: d,
    plugins: [],
  },
  determinism: {
    clock: { mode: 'virtual', epochUtc: '2030-01-01T00:00:00Z', tickMs: 1 },
    seed: '0000000000002026',
    generator: 'splitmix64/v1',
    profile: 'recorded',
  },
  budget: { rounds: 12, decisions: 12, frames: 120, toolCalls: 22, branches: 2, virtualMs: 6000, traceBytes: 1000000 },
  start: {},
  unmatched: 'fail',
  steps: [{ id: 'begin', say: '开门', expect: { evidence: [{ kind: 'frames', count: 1 }] } }],
  branches: [{ id: 'no', after: 'begin', steps: [{ id: 'x', say: '暂停' }] }],
  extensions: { 'studio.notes': { disabled: false, place: null, lines: 'text\nend', number: 0 } },
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'case-files-'))
  mkdirSync(join(root, 'creator-tests'))
  path = join(root, 'creator-tests', 'sample.json')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
it.each([old, scenario])('preserves original bytes and changes a single token on an editor save ($title)', input => {
  const raw = ' ' + JSON.stringify(input, null, 1).replaceAll('\n', '\r\n').replace('text', '\\u0074ext') + '\r\n'
  writeFileSync(path, raw)
  const base = digest(Buffer.from(raw))
  const time = statSync(path, { bigint: true }).mtimeNs
  const saved = saveTest(root, { id: 'sample', base, scenario: input })
  expect(readFileSync(path, 'utf8')).toBe(raw)
  expect(statSync(path, { bigint: true }).mtimeNs).toBe(time)
  expect(saved.base).toBe(base)
  const next = { ...input, title: '改过' }
  saveTest(root, { id: 'sample', base, scenario: next })
  const edited = raw.replace(input.title, '改过')
  expect(readFileSync(path, 'utf8')).toBe(edited)
  expect(() => saveTest(root, { id: 'sample', base, scenario: input })).toThrow(EditConflict)
  expect(readFileSync(path, 'utf8')).toBe(edited)
})
it('keeps unknown versions, duplicate fields, invalid unicode and lossy numbers intact on disk', () => {
  for (const bytes of [
    Buffer.from(JSON.stringify({ ...scenario, schemaVersion: 'v99' })),
    Buffer.from([0xff]),
    Buffer.from('{"title":"0","title":"x","steps":[{"wait":true}]}'),
    Buffer.from(JSON.stringify(scenario).replace('"number":0', '"number":9007199254740993')),
    Buffer.from(JSON.stringify({ ...scenario, unmatched: 'acquiesce' })),
  ]) {
    writeFileSync(path, bytes)
    expect(() => saveTest(root, { id: 'sample', base: digest(bytes), scenario: old })).toThrow()
    expect(readFileSync(path)).toEqual(bytes)
  }
})

it('points to the missing property of the chosen proposal rather than blaming another variant', () => {
  const proposal = { kind: 'player', input: { say: '早上好。' } }
  expect(() =>
    inspectRequest({
      apiVersion: 'perspectra/debug/v1',
      method: 'submit',
      requestId: 'broken',
      params: {
        expected: { instance: 'session', branch: 'main', generation: 1, revision: 0, headSeq: 0, headHash: d },
        proposal,
      },
    }),
  ).toThrow('/params/proposal/id')
})
it('locates malformed behavior-tree expectations in the fragment, public scenario and CLI command', () => {
  const entry = { kind: 'tree', actorId: 'character:friend', branch: 0, outcome: 'skip', count: 1 }
  for (const [key, bad] of [
    ['count', { ...entry, count: undefined }],
    ['branch', { ...entry, branch: undefined }],
    ['reason', { ...entry, reason: 'debug text' }],
    ['branch', { ...entry, outcome: 'model' }],
    ['branch', { ...entry, outcome: 'abstain' }],
    ['outcome', { ...entry, outcome: 'unfinished' }],
    ['count', { kind: 'frames' }],
  ] as const) {
    const value = JSON.parse(JSON.stringify(bad))
    const test = { ...scenario, steps: [{ ...scenario.steps[0], expect: { evidence: [value] } }] }
    const suffix = '/steps/0/expect/evidence/0/' + key
    expect.soft(() => parseDebugFragment('evidence', JSON.stringify(value))).toThrow('/' + key + ' · ')
    expect.soft(() => parseVersioned(test)).toThrow(suffix + ' · ')
    expect
      .soft(() =>
        inspectRequest({
          apiVersion: 'perspectra/debug/v1',
          requestId: 'verify',
          method: 'case.put',
          params: { ref: { projectId: 'sample', caseId: 'evening' }, base: null, scenario: test },
        }),
      )
      .toThrow('/params/scenario' + suffix + ' · ')
  }
  for (const outcome of ['model', 'abstain', 'accepted', 'rejected', 'skip']) {
    const value = { ...entry, branch: 1, outcome }
    expect(parseDebugFragment('evidence', JSON.stringify(value))).toEqual(value)
  }
})
