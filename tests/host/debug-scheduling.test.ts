import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { playSettings } from '../../apps/host/src/play-settings.ts'
import { answerPending, entry, example, workspace } from '../support/debug-entry.ts'
import type { CaseV1 } from '@perspectra/sdk/debug'

function place() {
  const root = workspace('character-autonomy')
  const read = (name: string) => JSON.parse(readFileSync(join(root, name), 'utf8'))
  const config = read('autonomy.json')
  const scene = read(read('worldpack.source.json').sceneFiles[0]).scenes.find(
    (s: { locationId: string }) => s.locationId === 'location:back-room',
  )
  const start = { scenes: { 'character:companion': scene.sceneId } }
  const f = config.characters[0]
  config.characters.push({ ...f, characterId: 'character:companion' })
  return {
    root,
    start,
    roles: config.characters,
    save: () => writeFileSync(join(root, 'autonomy.json'), JSON.stringify(config)),
  }
}

function settings(calls: number) {
  const open = WorldHostRuntime.create.bind(WorldHostRuntime)
  return vi.spyOn(WorldHostRuntime, 'create').mockImplementation(options =>
    open({
      ...options,
      playSettings: playSettings({
        autonomyNpcCalls: calls,
        autonomyOpportunities: 2,
        autonomyReactionWaves: 0,
        autonomyDeadlineSeconds: 5,
      }),
    }),
  )
}

it('restores the next due role after a real turn, preserving fairness in independently stepped snapshots', async () => {
  const { root, start, save } = place()
  save()
  using config = settings(2)
  const { send, server, share } = await entry(root)
  try {
    await share()
    const { scenario, ref } = await example(send)
    const ready = await send('create', {
      projectId: ref.projectId,
      pack: scenario.pack,
      start,
      policy: 'interactive',
      title: '轮流',
      determinism: scenario.determinism,
      budget: scenario.budget,
    })
    async function speak(expected: typeof ready.handle, id: string) {
      const { status } = await send('submit', {
        expected,
        proposal: { kind: 'player', id, input: { say: '晚饭要准备了。' } },
      })
      const first = await send('advance', { expected: status.handle, to: { unit: 'round' } })
      expect(first.status.pending, JSON.stringify(first.diagnostics)).toHaveLength(1)
      const actor = first.status.pending[0]!.at.actorId
      return { actor, status: await answerPending(send, first.status) }
    }
    const first = await speak(ready.handle, 'first')
    const saved = await send('snapshot.save', { expected: first.status.handle, id: 'turn-one' })
    const fork = await send('snapshot.load', { expected: saved.status.handle, snapshot: saved.snapshot }, 'agent')
    const current = await send('read', { handle: saved.status.handle })
    const second = await speak(current.handle, 'second')
    const resumed = await speak(fork.handle, 'second')
    expect(second.actor).not.toBe(first.actor)
    expect(resumed.actor).toBe(second.actor)
    expect(config).toHaveBeenCalled()
  } finally {
    await server.close()
  }
}, 45000)

it('keeps a late autonomous opportunity after the human pauses an earlier real role request past the autonomous deadline', async () => {
  const { root, start, roles, save } = place()
  roles[0].triggers = [{ actionType: 'speak' }]
  roles[1].triggers = [{ statusKey: 'alarm', from: false, to: true }]
  save()
  changeDuringSettlement(root)
  using config = settings(4)
  const { send, server, share } = await entry(root)
  try {
    await share()
    const { scenario, ref } = await example(send)
    const doc: CaseV1 = {
      ...scenario,
      start,
      steps: [{ id: 'sunset', say: '刚才有什么声音？', expect: { status: { alarm: true } } }],
    }
    const { base } = await send('case.put', { ref, base: null, scenario: doc })
    const run = async (wait: number) => {
      const opened = await send('create', { ref, base, route: 'main', policy: 'strict' })
      const before = await send('advance', { expected: opened.handle, to: { unit: 'decision', edge: 'before' } })
      expect(before.status.pending.length || before.stopped === 'boundary', JSON.stringify(before)).toBeTruthy()
      if (wait) await delay(wait)
      let current = before.status
      for (let i = 0; i < 10 && !current.drained; i++)
        current = (await send('advance', { expected: current.handle, to: { unit: 'round' } })).status
      const { trace, report } = await send('result', { handle: current.handle, includeTrace: true })
      expect(report.status, JSON.stringify(report)).toBe('passed')
      const actors = trace!.decisions.map(d => d.prepared.at.actorId)
      await send('stop', { expected: current.handle })
      expect(actors).toEqual(['character:friend', 'character:companion'])
      return trace!.normalizedDigest
    }
    const straight = await run(0)
    expect(straight).toBeTruthy()
    expect(await run(5600)).toBe(straight)
    expect(config).toHaveBeenCalled()
  } finally {
    await server.close()
  }
}, 55000)
function changeDuringSettlement(pack: string) {
  writeFileSync(
    join(pack, 'scripts/status.js'),
    `
    globalThis.statusScript = {
      definition: { statuses:[{ key:'alarm', label:'警报', owner:'public', type:'boolean', alwaysKnown:true }], operations:[] },
      initialize: ids => ({public:{alarm:false}, characters:Object.fromEntries(ids.map(id=>[id,{}]))}),
      onRoundEnd() { return { changes:[{holderId:null,key:'alarm',value:true}], reveals:[] } }
    }
  `,
  )
}

it.each(['early', 'late', 'both', 'model'] as const)(
  'respects one opportunity for an authorized controller across early and settlement triggers (%s)',
  async mode => {
    const friend = 'character:friend'
    const back = 'location:back-room',
      front = 'location:front-room'
    const { root, start, roles, save } = place()
    roles.splice(1)
    Object.assign(roles[0], {
      opportunities: 1,
      everyPlayerTurns: 1,
      locationIds: [back, front],
      triggers: [
        ...(mode !== 'late' ? [{ actionType: 'speak' }] : []),
        ...(mode !== 'early' ? [{ statusKey: 'alarm', from: false, to: true }] : []),
      ],
    })
    save()
    changeDuringSettlement(root)
    if (mode !== 'model') {
      await editorCommand(root, { operation: 'actor-tree-enable' })
      const { file, config: base } = (await editorCommand(root, { operation: 'actor-tree' })) as {
        file: string
        config: unknown
      }
      const branches = [
        [back, front],
        [front, back],
      ].map(([atLocation, locationId]) => ({ atLocation, action: { kind: 'move', locationId } }))
      await editorCommand(root, {
        operation: 'actor-tree-save',
        file,
        base,
        config: { characters: [{ characterId: friend, branches, fallback: 'abstain' }] },
      })
    }
    using config = settings(4)
    const { server, send } = await entry(root)
    try {
      const { scenario, ref } = await example(send)
      const doc: CaseV1 = {
        ...scenario,
        start,
        steps: [{ id: 'evening', say: '灯亮了吗？', expect: { status: { alarm: true } } }],
      }
      const { base } = await send('case.put', { ref, base: null, scenario: doc })
      const opened = await send('create', { ref, base, route: 'main', policy: 'strict' })
      const { status } = await send('advance', { expected: opened.handle, to: { unit: 'round' } })
      const { trace, report } = await send('result', { handle: status.handle, includeTrace: true })
      expect(report.status, JSON.stringify(report.diagnostics)).toBe('passed')
      const visits = trace!.entries.flatMap(row =>
        row.kind === 'tree' && row.outcome === 'accepted' ? [row.reason] : [],
      )
      const events = trace!.frames.flatMap(frame => frame.events)
      expect.soft(visits).toEqual(mode === 'model' ? [] : [front])
      expect.soft(events.filter(e => e.eventType === 'character.moved')).toHaveLength(mode === 'model' ? 0 : 1)
      expect.soft(trace!.decisions.map(d => d.prepared.at.actorId)).toEqual(mode === 'model' ? [friend] : [])
      expect(config).toHaveBeenCalled()
    } finally {
      await server.close()
    }
  },
  45000,
)
it('checks the exact tree visit across clients when two branches would produce the same move', async () => {
  const { root, start, roles, save } = place()
  const actorId = 'character:friend'
  const back = 'location:back-room'
  const front = 'location:front-room'
  roles.splice(1)
  Object.assign(roles[0], {
    opportunities: 1,
    everyPlayerTurns: 1,
    locationIds: [back, front],
    triggers: [{ actionType: 'speak' }],
  })
  save()
  await editorCommand(root, { operation: 'actor-tree-enable' })
  const { file, config } = (await editorCommand(root, { operation: 'actor-tree' })) as { file: string; config: unknown }
  const branches = [front, back].map(atLocation => ({ atLocation, action: { kind: 'move', locationId: front } }))
  await editorCommand(root, {
    operation: 'actor-tree-save',
    file,
    base: config,
    config: { characters: [{ characterId: actorId, branches, fallback: 'abstain' }] },
  })
  using settingsSpy = settings(4)
  const { server, share, send } = await entry(root)
  try {
    await share()
    const { scenario, ref } = await example(send)
    const picked = { kind: 'tree', actorId, branch: 1, outcome: 'accepted', count: 1 } as const
    const skipped = { ...picked, branch: 0, outcome: 'skip' } as const
    const doc: CaseV1 = {
      ...scenario,
      start,
      steps: [
        {
          id: 'ask',
          say: '请到前屋。',
          expect: { evidence: [skipped, picked, { kind: 'event', type: 'character.moved', count: 1 }] },
        },
      ],
    }
    for (const delta of [{ count: 0 }, { branch: -1 }, { branch: 1.5 }, { outcome: 'maybe' }, { reason: front }]) {
      const test = JSON.stringify({
        ...doc,
        steps: [{ ...doc.steps[0], expect: { evidence: [{ ...picked, ...delta }] } }],
      })
      const result = await send('case.validate', { ref, scenario: test, mode: 'syntax' }, 'agent')
      expect.soft(result.valid).toBe(false)
    }
    const run = async (draft: CaseV1, previous: string | null) => {
      const { base } = await send('case.put', { ref, base: previous, scenario: draft }, 'agent')
      expect(await send('case.get', { ref })).toEqual({ ref, base, mode: 'versioned', scenario: draft })
      const opened = await send('create', { ref, base, policy: 'strict', route: 'main' })
      const { status } = await send('advance', { expected: opened.handle, to: { unit: 'round' } }, 'agent')
      const { trace, report } = await send('result', { handle: status.handle, includeTrace: true })
      await send('stop', { expected: status.handle })
      return { trace: trace!, report, base }
    }
    const good = await run(doc, null)
    expect(good.report.status, JSON.stringify(good.report.diagnostics)).toBe('passed')
    const visits = good.trace.entries.filter(e => e.kind === 'tree')
    expect(visits.map(e => [e.branch, e.outcome])).toEqual([
      [0, 'skip'],
      [1, 'accepted'],
    ])
    expect(good.report.routes[0]!.checks.filter(e => e.kind === 'tree').map(e => e.evidenceEntries)).toEqual(
      visits.map(e => [e.index]),
    )
    expect(good.trace.decisions).toHaveLength(0)
    doc.steps[0]!.expect!.evidence!.push(
      { ...picked, branch: 0 },
      { ...picked, actorId: 'character:companion' },
      { ...picked, count: 2 },
    )
    const wrong = await run(doc, good.base)
    expect(wrong.report.status).toBe('failed')
    expect(wrong.report.routes[0]!.checks.filter(e => e.status === 'failed').map(e => e.pointer)).toEqual(
      [3, 4, 5].map(i => '/steps/0/expect/evidence/' + i),
    )
    expect(wrong.report.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'ASSERTION_FAILED', pointer: '/steps/0/expect/evidence/3' }),
    )
    expect(settingsSpy).toHaveBeenCalled()
  } finally {
    await server.close()
  }
}, 45000)
