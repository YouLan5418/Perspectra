/**
 * Run from the repository root: node --import tsx tests/experiments/operation-bench.ts [--smoke|--phase3]
 * The default uses phase0's 60 cold-start turns with a single native express call per activation.
 * Measure wall time on each side of fetch separately. The stub ends its whole SSE response at once.
 * Only fetch through response headers is subtracted, so parsing and streaming stay in the engine time.
 * Projection and commit timings are nested observations, never additional subtractions.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { availableParallelism, cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { CharacterViewBuilder, WorldStore } from '@perspectra/core/store'
import { WorldHostCore, WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'

function distribution(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  assert(sorted.length)
  const p = (q: number) => Number(sorted[Math.ceil(sorted.length * q) - 1]!.toFixed(3))
  return { n: sorted.length, p50: p(0.5), p95: p(0.95) }
}

async function conversation(root: string, packPath: string, turns: number) {
  let index = 0
  const reply = () => '收到第' + index + '次问候。'
  const provider = await startFakeProvider('openai', () => ({
    calls: [{ name: 'express', args: { segments: [{ type: 'speech', text: reply() }], endTurn: true } }],
  }))
  const base = fakeModels(provider.endpoint).default
  const fetch = globalThis.fetch
  const coreSubmit = WorldHostCore.prototype.submit
  const snapshot = WorldHostCore.prototype.snapshotRound
  const commit = WorldStore.prototype.commitRound
  const project = CharacterViewBuilder.prototype.readFieldsFromEvents
  const beforeHttp: number[] = []
  const http: number[] = []
  const afterHttp: number[] = []
  const visible: number[] = []
  const submit: number[] = []
  const engine: number[] = []
  const coreEngine: number[] = []
  const tail: number[] = []
  const snapshots: number[] = []
  const commits: number[] = []
  const projections: number[] = []
  const schemas = new Set<string>()
  const requests: number[] = []
  let host: WorldHostRuntime | undefined
  let start = 0
  let responded = 0
  try {
    host = await WorldHostRuntime.create({
      dataDirectory: join(root, 'world'),
      packPath,
      models: {
        default: { ...base, decision: { ...base.decision, toolProtocolMode: 'native_multi' } },
        characters: {},
      },
      serialScheduling: true,
      executionBudget: { maxActivations: 1 },
      playerFeed: {
        publish(lines) {
          if (visible.length < index && lines.some(line => line.text.includes(reply())))
            visible.push(performance.now() - start)
        },
      },
    })
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      assert.equal(url, provider.endpoint)
      const sent = performance.now()
      beforeHttp.push(sent - start)
      const response = await fetch(input, init)
      responded = performance.now()
      http.push(responded - sent)
      return response
    }
    WorldHostCore.prototype.submit = async function (...args) {
      const before = performance.now()
      const result = await coreSubmit.apply(this, args)
      coreEngine.push(performance.now() - before - http[index - 1]!)
      return result
    }
    WorldHostCore.prototype.snapshotRound = async function (target) {
      const before = performance.now()
      const result = await snapshot.call(this, target)
      snapshots.push(performance.now() - before)
      return result
    }
    WorldStore.prototype.commitRound = async function (...args) {
      const before = performance.now()
      const result = await commit.apply(this, args)
      commits.push(performance.now() - before)
      assert.equal(result.status, 'committed')
      return result
    }
    CharacterViewBuilder.prototype.readFieldsFromEvents = function (...args) {
      const before = performance.now()
      const result = project.apply(this, args)
      projections.push(performance.now() - before)
      return result
    }

    for (index = 1; index <= turns; index++) {
      start = performance.now()
      const state = await host.submit('今天第' + index + '次见面，最近怎么样？')
      const end = performance.now()
      assert(!state.error, 'submit failed at turn ' + index)
      assert.equal(visible.length, index)
      assert.equal(http.length, index)
      assert.equal(coreEngine.length, index)
      assert.equal(provider.calls.length, 1)
      const { body } = provider.calls.pop()!
      const tools = body.tools as { function: { name: string } }[]
      assert(tools.some(tool => tool.function.name === 'express'))
      assert(tools.some(tool => tool.function.name === 'move'))
      schemas.add(JSON.stringify(tools))
      requests.push(Buffer.byteLength(JSON.stringify(body)))
      afterHttp.push(end - responded)
      submit.push(end - start)
      engine.push(end - start - http[index - 1]!)
      tail.push(engine[index - 1]! - coreEngine[index - 1]!)
    }
    assert(commits.length >= turns)
    console.log(
      JSON.stringify({
        workload: 'prototype-g1/native_multi/express',
        node: process.version,
        sqlite: process.versions.sqlite,
        cpu: cpus()[0]?.model,
        parallelism: availableParallelism(),
        submitMs: distribution(submit),
        engineMs: distribution(engine),
        hostCoreExcludingHttpMs: distribution(coreEngine),
        tailOverheadMs: distribution(tail),
        snapshotRoundMs: distribution(snapshots),
        preFetchMs: distribution(beforeHttp),
        fetchToHeadersMs: distribution(http),
        postHeadersMs: distribution(afterHttp),
        visibleMs: distribution(visible),
        commitRoundMs: distribution(commits),
        syncProjectionMs: distribution(projections),
        schemaVariants: schemas.size,
        requestBytes: distribution(requests),
        windows: Array.from({ length: Math.ceil(turns / 10) }, (_, i) => ({
          firstTurn: i * 10 + 1,
          engineMs: distribution(engine.slice(i * 10, i * 10 + 10)),
        })),
      }),
    )
  } catch (error) {
    console.error(
      JSON.stringify({ turn: index, completed: engine.length, requests: http.length, commits: commits.length }),
    )
    throw error
  } finally {
    globalThis.fetch = fetch
    WorldHostCore.prototype.submit = coreSubmit
    WorldHostCore.prototype.snapshotRound = snapshot
    WorldStore.prototype.commitRound = commit
    CharacterViewBuilder.prototype.readFieldsFromEvents = project
    try {
      await host?.close()
    } finally {
      await provider.close()
    }
  }
}

const mode = process.argv[2]
assert(process.argv.length <= 3 && (!mode || mode === '--smoke' || mode === '--phase3'))
const root = mkdtempSync(join(tmpdir(), 'perspectra-operations-'))
const cwd = process.cwd()
try {
  // The original phase3 driver copies this relative path, which is no longer shipped in examples.
  const packPath = join(root, 'examples/world-packs/prototype-g1')
  writeFixture(packPath, 'prototype-g1')
  if (mode === '--phase3') {
    process.chdir(root)
    await import('./phase3-100actor-bench.ts')
  } else await conversation(root, packPath, mode === '--smoke' ? 3 : 60)
} finally {
  process.chdir(cwd)
  rmSync(root, { recursive: true, force: true })
}
