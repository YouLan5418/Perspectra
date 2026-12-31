import { expect, it, vi } from 'vitest'
import type { HostState } from '../../apps/host/src/runtime/http-server.ts'
import { LiveStep, type StepMeter } from '../../apps/host/src/simulation/debug/live-step.ts'
import { environmentOptions, resolveEnvironmentInput } from '../../apps/host/src/simulation/debug/player-menu.ts'

const opened = () => undefined
const idle: HostState = {
  busy: false,
  paused: false,
  error: false,
  phaseLabel: '',
  notice: '',
  world: { title: '测试', playerName: '玩家', npcNames: [] },
  transcript: [],
  debug: {},
}
const activity = {
  id: 'instance-1',
  activityKey: 'cook',
  revision: 3,
  title: '做饭',
  participants: ['character:player', 'character:friend'],
  game: { active: true, turn: 'character:player', public: {} },
}
const unavailable = (suffix: string) =>
  expect.objectContaining({
    diagnostic: expect.objectContaining({
      layer: 'selection',
      code: 'NO_CANDIDATE',
      pointer: '/params/proposal/input' + suffix,
    }),
  })

it('separates free expression from supported environment inputs and keeps command-like speech literal', () => {
  const state = { ...idle, canWait: true }
  expect(environmentOptions(state, opened)).toEqual({
    candidates: [],
    canWait: true,
    expression: { speech: 'free', speechChoices: [], narration: true },
    supportedInputs: {
      say: true,
      wait: true,
      move: false,
      interact: false,
      activity: false,
      board: false,
      narration: false,
      directedSpeech: false,
      composite: false,
    },
  })
  expect(resolveEnvironmentInput({ wait: true }, state, opened)).toEqual({ kind: 'wait' })
  expect(resolveEnvironmentInput({ say: '你好' }, state, opened)).toEqual({ kind: 'say', text: '你好' })
  const composite = { say: '你好', move: 'location:back-room' }
  expect(() => resolveEnvironmentInput(composite, state, opened)).toThrow(unavailable(''))
  expect(() => resolveEnvironmentInput({ say: '  ' }, state, opened)).toThrow(unavailable('/say'))
  const text = '/act move {"locationId":"location:back-room"}'
  expect(resolveEnvironmentInput({ say: text }, state, opened)).toEqual({
    kind: 'say',
    text: '/act speak ' + JSON.stringify({ text }),
  })
})

it('accepts only exact speech choices and does not substitute a wait during an activity', () => {
  const policy = { speech: 'choices', speechChoices: ['接受', '拒绝'], narration: false }
  const state = { ...idle, canWait: false, activity: { ...activity, policy } }
  expect(environmentOptions(state, opened)).toMatchObject({
    expression: policy,
    canWait: false,
    supportedInputs: { say: true, wait: false },
  })
  expect(resolveEnvironmentInput({ say: '接受' }, state, opened)).toEqual({ kind: 'say', text: '接受' })
  expect(() => resolveEnvironmentInput({ say: '接受！' }, state, opened)).toThrow(unavailable('/say'))
  expect(() => resolveEnvironmentInput({ wait: true }, state, opened)).toThrow(unavailable('/wait'))
})

it.each(['none', 'choices'])('refuses speech with policy %s and no choices', speech => {
  const state = { ...idle, activity: { ...activity, policy: { speech, speechChoices: [] } } }
  expect(environmentOptions(state, opened).supportedInputs.say).toBe(false)
  expect(() => resolveEnvironmentInput({ say: '接受' }, state, opened)).toThrow(unavailable('/say'))
})

it.each([
  ['继续日程', 'retry'],
  ['再次请求角色处理', 'retry'],
  ['继续 做饭', 'resume'],
] as const)('resolves %s against the current activity instance and revision', (label, operation) => {
  const state: HostState = {
    ...idle,
    ...(label === '继续日程' && { activityStepLimit: true }),
    activity: {
      ...activity,
      suspended: operation === 'resume',
      game: {
        ...activity.game,
        active: operation !== 'resume',
        turn: label === '再次请求角色处理' ? 'character:friend' : 'character:player',
      },
    },
  }
  const menu = environmentOptions(state, opened)
  expect(menu.supportedInputs.activity).toBe(true)
  const candidate = menu.candidates.find(item => item.label === label)!
  expect(candidate.selector).toEqual({ activity: 'cook', operation })
  expect(resolveEnvironmentInput(candidate.selector, state, opened)).toMatchObject({
    kind: 'action',
    action: {
      actionType: 'interact',
      parameters: {
        definitionRef: { id: 'host:activity-' + operation, version: 1 },
        previousId: activity.id,
        previousRevision: activity.revision,
      },
    },
  })
  expect(() => resolveEnvironmentInput(candidate.selector, { ...idle, activity }, opened)).toThrow(unavailable(''))
})

it('requires one offered board operation with no extra arguments', () => {
  const choice = { operation: 'read', occurrenceId: 'post-1', label: '查看告示' } as const
  const state = { ...idle, boardChoices: [choice] }
  const read = { board: 'post-1', operation: 'read' } as const
  const extra = { ...read, actorId: 'character:friend' }
  expect(() => resolveEnvironmentInput(extra, state, opened)).toThrow(unavailable(''))
  expect(() => resolveEnvironmentInput({ ...read, operation: 'enroll' }, state, opened)).toThrow(unavailable(''))
  expect(() => resolveEnvironmentInput({ ...read, board: 'post-2' }, state, opened)).toThrow(unavailable(''))
  expect(() => resolveEnvironmentInput(read, { ...idle, boardChoices: [choice, choice] }, opened)).toThrow(
    unavailable(''),
  )
})

const ref = { branch: 'main', stepId: 's1' }
const at = { actorId: 'character:friend', activation: 1, window: 1, attempt: 1 }
function live(options?: { strictSingleFrame: boolean }) {
  const journal = { frames: { length: 0 } }
  const charge = vi.fn<StepMeter['charge']>()
  const gate = new LiveStep(
    { journal, sync() {} },
    { require() {}, charge },
    { ref, step: { id: ref.stepId, wait: true }, pointer: '' },
    true,
    () => {},
    options,
  )
  function commit(...writes: number[]) {
    // Already admitted writers may release separately before the pause is observable.
    for (let i = 0; i < writes.length; i++) expect(gate.beforeLease()).toBeUndefined()
    return Promise.all(
      writes.map(count => {
        gate.beforeCommit()
        journal.frames.length += count
        return gate.released()
      }),
    )
  }
  return { gate, charge, commit }
}

it('reports a reached decision separately from the next required input at the same pause', async () => {
  const { gate } = live({ strictSingleFrame: false })
  const result = gate.advance({ unit: 'decision', edge: 'after', actorId: at.actorId })
  gate.answered(at)
  const next = { step: ref, at: { ...at, window: 2 }, schemaDigest: 'schema-2' }
  const pending = { ...next, pointRef: 'p2' }
  const prepared = gate.prepared({
    pending,
    request: {
      ...next,
      protocol: 'native_multi',
      asOfWorldSeq: 1,
      singleDecision: false,
      tools: [],
      candidates: [],
      context: { availability: 'captured', value: {} },
    },
    signal: new AbortController().signal,
    check() {},
  })
  await expect(result).resolves.toEqual({ stopped: 'needs-input', goalReached: true, exact: true, diagnostics: [] })
  expect(gate.pending).toEqual([pending])
  await expect(gate.advance({ unit: 'decision', edge: 'before', actorId: at.actorId })).resolves.toMatchObject({
    stopped: 'needs-input',
    goalReached: true,
  })
  await expect(gate.advance({ unit: 'round' })).resolves.toMatchObject({ stopped: 'needs-input', goalReached: false })
  const reply = { protocol: 'native_multi', abstain: true } as const
  gate.submit({ kind: 'stub', pending, reply })
  const done = gate.advance({ unit: 'round' })
  await expect(prepared).resolves.toEqual({ reply, negative: false })
  gate.finish('drained')
  await expect(done).resolves.toMatchObject({ stopped: 'drained', goalReached: true })
})

it.each([{ writes: [2] }, { writes: [1, 1] }])(
  'accounts for frames across $writes and resumes exact stepping',
  async ({ writes }) => {
    const { gate, commit, charge } = live({ strictSingleFrame: false })
    const first = gate.advance({ unit: 'frame' })
    const paused = commit(...writes)
    await expect(first).resolves.toMatchObject({
      stopped: 'boundary',
      goalReached: true,
      exact: false,
      diagnostics: [{ layer: 'scheduler', code: 'NON_STEPPABLE', pointer: '/params/to' }],
    })
    expect(gate.error).toBeUndefined()
    const second = gate.advance({ unit: 'frame' })
    await paused
    const again = commit(1)
    await expect(second).resolves.toEqual({ stopped: 'boundary', goalReached: true, exact: true, diagnostics: [] })
    expect(charge.mock.calls).toEqual([...writes, 1].map(count => ['frames', count]))
    const done = gate.advance({ unit: 'round' })
    await again
    gate.finish('drained')
    await expect(done).resolves.toMatchObject({ stopped: 'drained', goalReached: true })
  },
)

it.each(['round', 'decision'] as const)('continues past multiple frames to a %s goal', async unit => {
  const { gate, commit, charge } = live({ strictSingleFrame: false })
  const result = gate.advance(unit === 'round' ? { unit } : { unit, edge: 'after' })
  await commit(2)
  expect(charge.mock.calls).toEqual([['frames', 2]])
  expect(gate.error).toBeUndefined()
  if (unit === 'decision') gate.answered(at)
  else gate.finish('drained')
  await expect(result).resolves.toEqual({
    stopped: unit === 'round' ? 'drained' : 'boundary',
    goalReached: true,
    exact: true,
    diagnostics: [],
  })
  if (unit === 'decision') gate.finish('drained')
})

it('does not claim a decision for a different actor when the round drains', async () => {
  const { gate } = live({ strictSingleFrame: false })
  const result = gate.advance({ unit: 'decision', edge: 'after', actorId: 'character:companion' })
  gate.answered(at)
  gate.finish('drained')
  await expect(result).resolves.toMatchObject({
    stopped: 'drained',
    goalReached: false,
    exact: true,
    diagnostics: [{ code: 'DECISION_NOT_REACHED', step: ref }],
  })
})

it('keeps the default Debug gate strict even when advancing a whole round', async () => {
  const { gate, commit } = live()
  const result = gate.advance({ unit: 'round' })
  await commit(2)
  expect(gate.error?.diagnostic).toMatchObject({ layer: 'scheduler', code: 'NON_STEPPABLE' })
  gate.finish('failed')
  await expect(result).resolves.toMatchObject({ stopped: 'failed', goalReached: false })
})
