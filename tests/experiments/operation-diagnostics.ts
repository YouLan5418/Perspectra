/**
 * node --import tsx tests/experiments/operation-diagnostics.ts [--smoke]
 * Run in a dedicated process. The original benchmark still owns the fixture, loopback model,
 * assertions and engine/HTTP split. These additional per-call timings include nested work (including
 * HTTP for character turns) and must not be summed or used as uninstrumented acceptance latencies.
 */
import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync } from 'node:fs'
import { Script } from 'node:vm'
import { CharacterTurn, SceneDecisionService, WorldApplication } from '@perspectra/core'
import { HostCallbackErrors, isPluginFault } from '@perspectra/core/runtime'
import { WorldStore } from '@perspectra/core/store'
import { GameplayRuntime } from '../../apps/host/src/gameplay/gameplay-runtime.ts'
import { TailRoundRuntime } from '../../apps/host/src/runtime/tail-runtime.ts'
import { WorldHostCore } from '../../apps/host/src/runtime/world-runtime.ts'

assert(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === '--smoke'))

const phase = new AsyncLocalStorage<string>()
const timings = new Map<string, number[]>()
const restore: (() => void)[] = []
const vmErrors = { ERR_SCRIPT_EXECUTION_TIMEOUT: 0, other: 0 }
let failure: 'plugin' | 'other' | null = null

function measure(key: string, ms: number) {
  const samples = timings.get(key)
  if (samples) samples.push(ms)
  else timings.set(key, [ms])
}

function summary(samples: number[]) {
  const sorted = samples.toSorted((a, b) => a - b)
  const rounded = (n: number) => Number(n.toFixed(3))
  const percentile = (p: number) => rounded(sorted[Math.ceil(p * sorted.length) - 1]!)
  return {
    n: samples.length,
    total: rounded(samples.reduce((a, b) => a + b, 0)),
    p50: percentile(0.5),
    p95: percentile(0.95),
    max: percentile(1),
  }
}

// Keep original promise identities and propagate synchronous failures unchanged. Plugin frames may
// also surround asynchronous providers, so report only the synchronous portion of frame entry.
function observe<T extends object>(prototype: T, key: keyof T, name: string, syncPrefixOnly = false) {
  const original = prototype[key]
  assert(typeof original === 'function')
  prototype[key] = new Proxy(original, {
    apply(target, self, args) {
      const invoke = () => Reflect.apply(target, self, args)
      if (name !== 'submit' && !phase.getStore()) return invoke()
      const start = performance.now()
      const finish = () => measure(name, performance.now() - start)
      try {
        const result = syncPrefixOnly ? invoke() : phase.run(name, invoke)
        if (!syncPrefixOnly && result instanceof Promise) void result.then(finish, finish)
        else finish()
        return result
      } catch (error) {
        finish()
        throw error
      }
    },
  })
  restore.push(() => {
    prototype[key] = original
  })
}

// Read only the Node error code, before plugin-call converts the exception to a plugin fault.
// Cross-realm errors need not pass instanceof Error. Do not inspect scripts, messages or arguments.
function isTimeout(error: unknown) {
  try {
    return (
      typeof error === 'object' &&
      error !== null &&
      Object.getOwnPropertyDescriptor(error, 'code')?.value === 'ERR_SCRIPT_EXECUTION_TIMEOUT'
    )
  } catch {
    return false
  }
}

const runInContext = Script.prototype.runInContext
try {
  observe(TailRoundRuntime.prototype, 'submit', 'submit')
  observe(WorldHostCore.prototype, 'state', 'hostState')
  observe(WorldApplication.prototype, 'submitText', 'playerInput')
  observe(WorldApplication.prototype, 'playerAffordancesForPrincipal', 'playerAffordances')
  observe(CharacterTurn.prototype, 'run', 'characterTurnIncludingHttp')
  observe(GameplayRuntime.prototype, 'playerView', 'playerView')
  observe(GameplayRuntime.prototype, 'projectContext', 'projectContext')
  observe(GameplayRuntime.prototype, 'validateCandidate', 'validateCandidate')
  observe(SceneDecisionService.prototype, 'decideFromEvents', 'sceneDecision')
  observe(WorldStore.prototype, 'readEventPrefix', 'readEventPrefix')
  observe(HostCallbackErrors.prototype, 'run', 'pluginFrameSyncPrefix', true)

  // The pre-registry baseline has no separate resolver. Its VM calls stay with the enclosing phase.
  const offers = new URL('../../apps/host/src/gameplay/operation-offers.ts', import.meta.url)
  if (existsSync(offers)) {
    const { OfferResolver } = await import(offers.href)
    observe(OfferResolver.prototype, 'resolve', 'offerResolver')
  }

  Script.prototype.runInContext = function (...args) {
    const owner = phase.getStore() ?? 'outsideSubmit'
    const cpu = process.threadCpuUsage?.()
    const start = performance.now()
    let timedOut = false
    try {
      return runInContext.apply(this, args)
    } catch (error) {
      timedOut = isTimeout(error)
      if (timedOut) vmErrors.ERR_SCRIPT_EXECUTION_TIMEOUT++
      else vmErrors.other++
      throw error
    } finally {
      const elapsed = performance.now() - start
      const used = cpu && process.threadCpuUsage(cpu)
      const threadMs = used && (used.user + used.system) / 1000
      measure('vm.' + owner, elapsed)
      if (owner !== 'outsideSubmit') {
        measure('vm.allInSubmit', elapsed)
        if (threadMs !== undefined) measure('vmThreadCpu.allInSubmit', threadMs)
      }
      if (timedOut) {
        measure('timeout.' + owner, elapsed)
        if (threadMs !== undefined) measure('timeoutThreadCpu.' + owner, threadMs)
      }
    }
  }
  await import('./operation-bench.ts')
} catch (error) {
  // The benchmark reports progress counts on failure. Keep the non-zero status without dumping
  // exception text, stacks or paths from the VM or the request.
  failure = isPluginFault(error) ? 'plugin' : 'other'
  process.exitCode = 1
} finally {
  Script.prototype.runInContext = runInContext
  for (const undo of restore.reverse()) undo()
  phase.disable()
  const inclusiveMs = Object.fromEntries([...timings].map(([key, values]) => [key, summary(values)]))
  console.log(JSON.stringify({ diagnostics: 'operation-bench', failure, vmErrors, inclusiveMs }))
}
