import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { writeFixture } from './world-source.ts'

export function acceptanceProject(name = 'field-study') {
  const home = mkdtempSync(join(tmpdir(), 'perspectra-acceptance-'))
  const projectDir = join(home, 'world')
  const close = () => rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  try {
    if (name === 'field-study') execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', projectDir])
    else writeFixture(projectDir, name)
    return { projectDir, close }
  } catch (error) {
    close()
    throw error
  }
}

export function restrictStudy(project: string) {
  // Reach the automatic step limit once. The first search then unlocks one allowed line.
  appendFileSync(
    join(project, 'scripts/activities/field-study.js'),
    `
    activityScript.definition.steps = ['page']
    activityScript.advance = state => state.game.round >= 19 ? null : ({
      step: 'page', result: { game: { ...state.game, round: state.game.round + 1 }, description: '', audience: 'self' }
    })
    const original = activityScript.policy
    activityScript.policy = (view, actorId) => ({
      ...original(view, actorId), narration: false,
      ...(view.game.public.records ? { speech: 'choices', speechChoices: ['请继续。'] } : { speech: 'none' })
    })
    `,
  )
}

export function boardProject(project: string) {
  const path = join(project, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  manifest.plugins['official-world-events'] = {}
  manifest.assetFiles.push('world-events.json')
  writeFileSync(path, JSON.stringify(manifest))
  const clock = { dayKey: 'day', slotKey: 'slot', slots: ['午后', '傍晚', '深夜'], at: { day: 8, slot: '傍晚' } }
  const rule = {
    id: 'blackout',
    type: 'power.outage@1',
    location: 'location:back-room',
    audience: 'scene',
    set: { key: 'power', value: false },
    observation: '灯熄灭了。',
    when: { crossesPackTime: clock },
  }
  writeFileSync(join(project, 'world-events.json'), JSON.stringify({ rules: [rule] }))
  appendFileSync(
    join(project, 'scripts/status.js'),
    `
    statusScript.definition.statuses.push(...[['day','number'],['slot','string'],['power','boolean']]
      .map(([key,type]) => ({key, label:key, type, owner:'public'})))
    const initial = statusScript.initialize
    statusScript.initialize = ids => ({ ...initial(ids), public:{day:2, slot:'午后', power:true} })
    const perform = statusScript.resolve
    statusScript.resolve = (truth, actor, op, ...rest) => {
      const result = perform(truth, actor, op, ...rest)
      if (op === 'take' && !result.rejectReason)
        result.changes.push({ holderId:null, key:'slot', value:'深夜' })
      return result
    }
    `,
  )
}

// Registration is a Host experiment, outside the environment player API. Only the
// disposable SQLite copy receives its schema. Posting still runs through the calendar.
export function registerBoard(host: WorldHostRuntime) {
  const db = new DatabaseSync(join(host.dataDirectory, 'world.sqlite'))
  try {
    db.exec(readFileSync('experiments/director-registration/schema.sql', 'utf8'))
  } finally {
    db.close()
  }
  host.registerPendingNotice({
    expected: host.pendingNoticeCatalog().target,
    requestId: 'one-sheet',
    proposal: { calendarRule: 'blackout', text: '请到后室集合。', day: 2, slot: '傍晚', commission: 'signup' },
  })
}
