// Reconstruct an exported run in a disposable world. No model, prompts or player saves.
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { WalkWorld, compileWalk } from './world.mjs'
import { GoalWake } from './goal-wake.mjs'
import { replayDecision, runMonth } from './week.mjs'

const [mode, path, ...paths] = process.argv.slice(2)
if (!['month', 'month-watch', 'month-conditions', 'month-pressure'].includes(mode))
  throw Error('需要实验模式、30 天记录和前四周记录')
if (paths.length !== 4) throw Error('需要四个有序的周记录')
const [{ days }, first, second, third, fourth] = await Promise.all(
  [path, ...paths].map(async file => JSON.parse(await readFile(file, 'utf8'))),
)
const prior = [first, second.arms.editable.days, third.arms.auto.days, fourth.arms.living.days]
if (days.length !== 30 || days.some((day, index) => day.day !== index + 29)) throw Error('月份不完整')
const pressure = mode === 'month-pressure'
const conditional = mode === 'month-conditions' || pressure
const world = await WalkWorld.open(await compileWalk())
const rows = []
const start = performance.now()
let last = start
let calls = 0
let probes = 0
try {
  const actual = await runMonth(
    world,
    prior,
    view => {
      calls++
      return replayDecision(days, view)
    },
    result => {
      if (!isDeepStrictEqual(result, days[result.day - 29])) throw Error('第 ' + result.day + ' 天回放不一致')
      const now = performance.now()
      rows.push(now - last)
      last = now
      if (rows.length % 10 === 0) console.error(mode, result.day, 'days verified')
    },
    () => probes++,
    mode === 'month' ? undefined : new GoalWake(conditional, pressure),
  )
  const counts = Object.create(null)
  for (const { actions } of actual) for (const { source } of actions) counts[source] = (counts[source] ?? 0) + 1
  if (calls !== counts.model || probes !== counts.learned) throw Error('调用或复用计数不一致')
  const sorted = rows.slice(1).toSorted((a, b) => a - b)
  const percentile = p => Math.round(sorted[Math.ceil(sorted.length * p) - 1])
  console.log(
    JSON.stringify({
      mode,
      days: actual.length + 28,
      counts,
      calls,
      probes,
      digest: createHash('sha256').update(JSON.stringify(actual)).digest('hex'),
      ms: Math.round(performance.now() - start),
      dayMsAfterWarmup: { p50: percentile(0.5), p95: percentile(0.95) },
    }),
  )
} finally {
  await world.close()
}
