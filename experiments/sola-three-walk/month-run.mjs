import { existsSync } from 'node:fs'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { WalkWorld, compileWalk } from './world.mjs'
import { replayDecision, runMonth } from './week.mjs'
import { GoalWake } from './goal-wake.mjs'

// Reconstruct only the four requested branches. No model call for historical days.
export async function readMonthStart(paths) {
  if (paths.length !== 4) throw Error('需要四个有序的周记录')
  const [a, b, c, d] = await Promise.all(paths.map(async path => JSON.parse(await readFile(path, 'utf8'))))
  return [a, b.arms.editable.days, c.arms.auto.days, d.arms.living.days]
}

export async function runMonthExperiment(folder, paths, decide, model, mode = 'month') {
  const pressure = mode === 'month-pressure'
  const conditional = mode === 'month-conditions' || pressure
  const watchGoals = mode !== 'month'
  const prior = await readMonthStart(paths)
  const progress = join(folder, 'completed-days.jsonl')
  const saved = existsSync(progress)
    ? (await readFile(progress, 'utf8'))
        .trim()
        .split('\n')
        .map(s => JSON.parse(s))
    : []
  if (
    saved.some(
      (s, i) =>
        s.result.day !== 29 + i ||
        s.model !== model ||
        (s.mode === 'month-pressure') !== pressure ||
        Array.isArray(s.result.goalEnds) !== watchGoals ||
        s.result.actions.some(r => r.slot === 'counter' && 'sale' in r !== conditional),
    )
  )
    throw Error('检查点日期、模型或唤醒模式不符')
  const restored = saved.map(s => s.result)
  const calls = saved.flatMap(s => s.calls)
  const probes = []
  const world = await WalkWorld.open(await compileWalk())
  try {
    const days = await runMonth(
      world,
      prior,
      view => (view.day < 29 + restored.length ? replayDecision(restored, view) : decide(view, calls)),
      async result => {
        const { day, actions, bags } = result
        if (day < 29 + restored.length) {
          if (!isDeepStrictEqual(result, restored[day - 29])) throw Error('恢复结果不一致')
          return
        }
        const meters = calls.filter(c => c.day === day)
        if (meters.filter(c => c.ok).length !== actions.filter(a => a.source === 'model').length)
          throw Error('请求与行动数不符')
        await appendFile(progress, JSON.stringify({ model, ...(pressure && { mode }), calls: meters, result }) + '\n')
        console.log(
          day,
          '请求',
          meters.length,
          '自动养成',
          actions.filter(a => a.source === 'learned').length,
          '目标复核',
          actions
            .filter(a => a.wake === 'goalEnd')
            .map(a => a.actor + ' ' + a.learned.action + '→' + a.action)
            .join('/'),
          '现金减欠款',
          Object.values(bags)
            .map(b => b.money - b.due)
            .join('/'),
          '夏空',
          actions.find(a => a.actor === 'summer' && a.slot === 'work').action,
          '调整',
          actions.filter(a => a.change || a.plan?.op === 'revise' || a.plan?.op === 'cancel').length,
        )
      },
      (view, action) => probes.push({ view, action }),
      watchGoals ? new GoalWake(conditional, pressure) : undefined,
    )
    await writeFile(join(folder, 'month.json'), JSON.stringify({ model, calls, days }, null, 2), { flag: 'wx' })
  } finally {
    await world.close()
  }
  // These independent samples can never affect the completed world. Keep the
  // snapshots private and ephemeral. Export only typed decisions and usage.
  const results = []
  for (let i = 0; i < probes.length; i += 2) {
    const batch = await Promise.all(
      probes.slice(i, i + 2).map(async ({ view, action }) => {
        const meters = []
        const proposal = await decide(view, meters)
        return {
          day: view.day,
          actor: view.actor,
          slot: view.slot,
          action,
          alternative: proposal.action,
          edits: proposal.edits?.length ?? 0,
          plans: proposal.plans?.length ?? 0,
          focus: proposal.focus,
          previousFocus: view.month.当前侧重,
          calls: meters,
        }
      }),
    )
    results.push(...batch)
    console.log('独立核对', results.length, '/', probes.length)
  }
  await writeFile(join(folder, 'shadow.json'), JSON.stringify({ model, results }, null, 2), { flag: 'wx' })
}
