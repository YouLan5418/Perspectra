import { configObject } from '../../packages/world-pack/src/editor-config.ts'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanEffectivePackFlow } from '../../apps/host/src/editor/pack-flow.ts'
import { saveRecord, worldRecords } from '../../apps/host/src/editor/world-records.ts'
import { saveKnowledgeRequest } from '../../apps/host/src/editor/knowledge-fields.ts'
import { expect, it, onTestFinished } from 'vitest'
import type { CaseV1 } from '@perspectra/sdk/debug'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { interactionsDraft } from '../../apps/host/src/editor/interaction-script.ts'
import {
  interactionSource,
  parseInteractionsDraft,
  gameplayFile,
} from '../../apps/host/src/editor/interaction-compiler.ts'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { stateReferences } from '../../apps/host/src/editor/state-references.ts'
import { knowledgeFields } from '../../apps/host/src/editor/knowledge-fields.ts'
import { saveGraph } from '../../apps/host/src/editor/project.ts'
import { statusData } from '../../apps/host/src/gameplay/status-state.ts'
import { op, assertStep, playerControls } from '../../apps/host/src/editor/trial-controls.ts'
import { LensSimulation, matchAction } from '../../apps/host/src/simulation/simulation.ts'
import { testsBook } from '../../apps/host/src/editor/tests.ts'
import { saveAutonomy } from '../../apps/host/src/editor/autonomy.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { openRpgWorld } from '../support/rpg-fixture.ts'
import { entry, example, workspace } from '../support/debug-entry.ts'
const player = 'character:player',
  npc = 'character:companion'
const id = 'pass:redeem',
  key = 'pass'
const variable = { key, label: '剩余通行证', type: 'number', owner: 'character', initial: 1 } as const
const when = { kind: 'character', ref: key, value: 1 } as const
const use = { kind: 'set-character-var', ref: key, value: 0 } as const
const action = { id, label: '核销通行证', targetKind: 'self', allowNpc: true, responders: 'none', when, effects: [use] }
const draft = {
  version: 1,
  variables: [variable],
  interactions: [action],
  travelLocks: [
    {
      id: 'need-pass',
      toLocationId: 'location:library',
      rejectMessage: '请先领取通行证',
      condition: { ...when, value: 0 },
    },
  ],
}
function temp() {
  const out = mkdtempSync(join(tmpdir(), 'personal-state-'))
  onTestFinished(() => rmSync(out, { force: true, recursive: true }))
  return out
}
async function install() {
  const root = workspace('porch-note')
  const dir = temp()
  const path = join(dir, 'request.json')
  writeFileSync(path, JSON.stringify({ base: interactionsDraft(root).base, draft }))
  await runEditorCli(['interactions-draft-save', root, path])
  return { root, dir }
}
it('CLI、工程目录、条件知识、引用报告、生成玩法和再次导出只有一份角色状态定义', async () => {
  const { root, dir } = await install()
  const out = (await exportProject(root, join(dir, 'out'))).directory
  const again = (await exportProject(out, join(dir, 'again'))).directory
  expect(readFileSync(join(out, gameplayFile))).toEqual(readFileSync(join(again, gameplayFile)))
  for (const pack of [root, out, again]) {
    expect(interactionsDraft(pack)).toMatchObject({ mode: 'managed', draft })
    const states = (await projectCapabilities(pack)).entries.filter(e => e.id === 'state/' + key)
    expect(states).toHaveLength(1)
    expect(states[0]).toMatchObject({
      owner: 'character',
      route: 'interactions',
      stateDefinition: {
        id: 'character.' + key,
        owner: 'pack-interactions',
        ref: { scope: 'character', key },
        initial: { kind: 'literal', value: 1 },
        read: { initialHolder: true, audience: 'revealed' },
      },
    })
    const q = await stateReferences(pack, { kind: 'character', id: key, action: 'delete' })
    expect(q.defined).toBe(true)
    expect(q.references.map(r => [r.path, r.access])).toEqual([
      ['interactions/0/when/ref', 'read'],
      ['interactions/0/effects/0/ref', 'propose'],
      ['travelLocks/0/condition/ref', 'read'],
    ])
    expect(q.impact?.blocked).toBe(true)
    const missing = await stateReferences(pack, { kind: 'world', id: key })
    expect(missing.defined).toBe(false)
    expect(missing.references).toEqual([])
    const fields = (await knowledgeFields(pack)).fields.map(f => f.path.join('/'))
    expect(fields).toContain('self/pass')
    expect(fields).not.toContain('public/pass')
  }
  expect(interactionSource(out).generated?.stateReferences).toBeUndefined()
})
it('拒绝持有人注入、作用域错配、公开给同地角色、错误值和失效引用，不改变已保存原稿', async () => {
  const { root } = await install()
  const read = () => readFileSync(join(root, 'creator-interactions.json'))
  const original = read(),
    { base } = interactionsDraft(root)
  const bad = (change: object) =>
    editorCommand(root, { operation: 'interactions-draft-save', base, draft: { ...draft, ...change } })
  for (const change of [
    { variables: [] },
    { variables: [{ ...variable, owner: undefined }] },
    { variables: [{ ...variable, alwaysKnown: true }] },
    { variables: [{ ...variable, playerTruth: true }] },
    { variables: [{ ...variable, owner: 'npc' }] },
    { interactions: [{ ...action, when: { ...when, holderId: npc } }] },
    { interactions: [{ ...action, when: { ...when, kind: 'world' } }] },
    ...[{ holderId: npc }, { kind: 'set-world-var' }, { value: false }, { ref: 'other' }].map(patch => ({
      interactions: [{ ...action, effects: [{ ...use, ...patch }] }],
    })),
  ]) {
    await expect(bad(change)).rejects.toThrow()
    expect(read()).toEqual(original)
  }
  expect(() => parseInteractionsDraft({ ...draft, variables: [] })).toThrow(
    /interactions\/0\/when\/ref.*character\.pass/,
  )
})

it('已发布的原生精力在真实事件前缀中可由知情者读取，逐帧求值不借用执行后的真值', async () => {
  const root = workspace('investigation')
  const { server, send } = await entry(root)
  try {
    const { scenario, ref } = await example(send)
    const state = {
      kind: 'state',
      as: 'character:player',
      ref: { scope: 'character', key: 'energy', holderId: 'character:player' },
    } as const
    scenario.steps[0]!.expect = {
      evidence: [
        { ...state, at: 'before', equals: 2 },
        { ...state, at: 'after', equals: 1 },
      ],
    }
    const { base } = await send('case.put', { ref, base: null, scenario })
    const current = await send('create', { ref, base, route: 'main', policy: 'strict' })
    const first = await send('advance', { expected: current.handle, to: { unit: 'frame' } })
    expect(first.committed).toHaveLength(1)
    const last = await send('advance', { expected: first.status.handle, to: { unit: 'round' } })
    const { report } = await send('result', { handle: last.status.handle })
    expect(report.routes[0]?.checks.slice(0, 2).map(c => c.actual)).toEqual([
      { availability: 'captured', value: 2 },
      { availability: 'captured', value: 1 },
    ])
    expect(report.status).toBe('passed')
  } finally {
    await server.close()
  }
})

function state(holderId: string, equals: number, as = 'truth', at: 'before' | 'after' = 'after') {
  return { kind: 'state' as const, ref: { scope: 'character' as const, holderId, key }, equals, as, at }
}
it('同地两人的值各自保留，只让持有人读到自己的值，按帧和整回合重放一致，草稿引用含标准分支断言', async () => {
  const { root } = await install()
  const { server, send } = await entry(root)
  try {
    const { scenario, ref } = await example(send)
    const steps: CaseV1['steps'] = [
      {
        id: 'check-in',
        interact: id,
        select: { version: 1 },
        expect: {
          evidence: [
            state(player, 1, player, 'before'),
            state(npc, 1, npc, 'before'),
            state(player, 0),
            state(player, 0, player),
            state(npc, 1),
            state(npc, 1, npc),
          ],
        },
      },
      { id: 'rest', wait: true, expect: { evidence: [state(player, 0, player), state(npc, 1, npc)] } },
    ]
    const branches: CaseV1['branches'] = [
      {
        id: 'again',
        after: 'check-in',
        steps: [{ id: 'later', say: '明早再来吧。', expect: { evidence: [state(npc, 1, npc)] } }],
      },
    ]
    const { base } = await send('case.put', { ref, base: null, scenario: { ...scenario, steps, branches } })
    const run = async (unit: 'frame' | 'round') => {
      let cur = await send('create', { ref, base, route: 'main', policy: 'strict' })
      for (let n = 0; n < 24 && (!cur.drained || cur.nextStepId); n++)
        cur = (await send('advance', { expected: cur.handle, to: { unit } })).status
      const { report, trace } = await send('result', { handle: cur.handle, includeTrace: true })
      expect(report.routes[0]?.checks.map(c => c.status)).toEqual(Array(8).fill('passed'))
      expect(report.status).toBe('passed')
      return trace!.normalizedDigest
    }
    const digest = await run('frame')
    expect(digest).toMatch(/^sha256:/)
    expect(await run('round')).toEqual(digest)
    const refs = (await stateReferences(root, { kind: 'character', id: key })).references
    expect(refs.filter(r => r.section === 'test').map(r => r.path)).toEqual(
      expect.arrayContaining(['steps/0/expect/evidence/3/ref/key', 'branches/0/steps/0/expect/evidence/0/ref/key']),
    )
    // No inference from absent evidence. A deliberate attempt to read another person's value cannot pass.
    const bad = { ...ref, caseId: 'unseen' }
    const created = await send('case.put', {
      ref: bad,
      base: null,
      scenario: {
        ...scenario,
        steps: [
          {
            id: 'read',
            interact: id,
            select: { version: 1 },
            expect: { evidence: [state(player, 0, npc), state(npc, 1, player)] },
          },
        ],
      },
    })
    const current = await send('create', { ref: bad, base: created.base, route: 'main', policy: 'strict' })
    const done = await send('advance', { expected: current.handle, to: { unit: 'round' } })
    const { report } = await send('result', { handle: done.status.handle })
    expect(report.routes[0]?.checks.map(c => c.actual.availability)).toEqual(['missing', 'missing'])
    expect(report.status).toBe('insufficient')
  } finally {
    await server.close()
  }
})

it('活动绑定和普通角色执行同一操作，只结算行动者。状态与本次活动局部结果同事务，重放不会扣第二次', async () => {
  const { root, dir } = await install()
  const graph = {
    graphVersion: 2,
    key: 'desk',
    title: '柜台',
    entryStageId: 'gate',
    variables: [{ key: 'checked', type: 'boolean', label: '本次通过', scope: 'private', initial: false }],
    nodes: [
      {
        kind: 'stage',
        id: 'gate',
        title: '验票',
        description: '取出凭证',
        ports: [
          { id: 'show', label: '交票', condition: { kind: 'always' }, operation: { id, version: 1, mode: 'bind' } },
        ],
      },
      {
        kind: 'effect',
        id: 'verify',
        title: '盖章',
        description: '验票通过',
        audience: 'self',
        effects: [{ kind: 'local', ref: 'checked', value: true }],
      },
      { kind: 'end', id: 'done', title: '离开' },
    ],
    edges: [
      { id: 'pay', fromNode: 'gate', fromPort: 'show', toNode: 'verify' },
      { id: 'exit', fromNode: 'verify', fromPort: 'next', toNode: 'done' },
    ],
  }
  saveGraph(root, null, graph)
  await editorCommand(root, { operation: 'actor-tree-enable' })
  const book = (await editorCommand(root, { operation: 'actor-tree' })) as { file: string; config: unknown }
  await editorCommand(root, {
    operation: 'actor-tree-save',
    file: book.file,
    base: book.config,
    config: {
      characters: [
        {
          characterId: npc,
          branches: [{ context: 'ordinary', action: { kind: 'operation', definitionId: id, version: 1 } }],
          fallback: 'abstain',
        },
      ],
    },
  })
  const { directory } = await exportProject(root, join(dir, 'play'))
  const data = join(dir, 'data')
  let world = await openRpgWorld(directory, data)
  const find = async () => projectPlayerView(await world.runtime.state()).actions.find(a => op(a) === id)
  const personal = (observerId: string) =>
    world.runtime
      .knownStatusAt(world.events(), observerId)
      .filter(s => s.key === key)
      .map(({ holderId, value }) => [holderId, value])
  const charges = () =>
    world
      .events()
      .filter(e => e.eventType === 'status.updated' && statusData(e).changes.some(c => c.key === key && c.value === 0))
  try {
    expect(await find()).toBeDefined()
    expect(personal(npc)).toEqual([[npc, 1]])
    expect(personal(player)).toEqual([[player, 1]])
    await world.runtime.activityAction({
      activityKey: 'desk',
      activityId: null,
      revision: 0,
      operation: 'start',
      parameters: {},
      requestId: 'start',
    })
    const bound = await find()
    expect(bound?.activityBinding).toMatchObject({ key: 'desk', id: 'show' })
    await world.runtime.perform(bound!.action, undefined, 'show-once')
    await world.runtime.perform(bound!.action, undefined, 'show-once')
    expect(charges()).toHaveLength(1)
    expect(
      world.events().find(e => e.transactionId === charges()[0]!.transactionId && e.eventType === 'activity.updated')
        ?.data,
    ).toMatchObject({ operation: 'show', state: { game: { private: { [player]: { variables: { checked: true } } } } } })
    expect(personal(npc)).toEqual([[npc, 1]])
    expect(personal(player)).toEqual([[player, 0]])
    await world.close()
    world = await openRpgWorld(directory, data)
    expect(await find()).toBeUndefined()
    expect(personal(player)).toEqual([[player, 0]])
    await world.runtime.submit('你也有自己的票。')
    expect(
      charges().map(e =>
        statusData(e)
          .changes.filter(c => c.key === key)
          .map(c => c.holderId),
      ),
    ).toEqual([[player], [npc]])
    expect(personal(player)).toEqual([[player, 0]])
    expect(personal(npc)).toEqual([[npc, 0]])
  } finally {
    await world.close()
  }
})

it('用真实候选让同地一人核票，阶段知识仅进入本人下一次实际请求，另一人从头到尾无此文', async () => {
  const root = workspace('porch-note')
  const peer = saveRecord(root, {
    kind: 'character',
    base: null,
    values: { displayName: '同站旅人', controllerClass: 'scripted', initialLocationId: 'location:start' },
  }).saved.id
  const scene = worldRecords(root).records.find(
    r => r.kind === 'scene' && r.values.lifecycle === 'active' && r.values.locationId === 'location:start',
  )!
  saveRecord(root, { kind: 'scene', base: scene.values, id: scene.id, values: { participantIds: [player, npc, peer] } })
  const base = interactionsDraft(root).base
  const announcement = '雨棚下的验票铃响了一次。'
  const broadcast = { kind: 'emit-observation', audience: 'scene', text: announcement }
  await editorCommand(root, {
    operation: 'interactions-draft-save',
    base,
    draft: { ...draft, interactions: [{ ...action, effects: [broadcast, use] }], travelLocks: [] },
  })
  const item = {
    documentId: 'document:receipt',
    usage: 'world_context',
    delivery: { constant: true, priority: 20, keywords: [] },
  }
  const clue = '检票后的凭条背面印着白杜鹃。'
  await saveKnowledgeRequest(root, {
    base: null,
    row: { ...item, audience: 'character_private', characterIds: [npc, peer], text: clue },
    condition: { match: 'one', terms: [{ path: ['self', key], comparison: 'eq', value: 0 }] },
  })
  const { server, send } = await entry(root)
  try {
    const { scenario, ref } = await example(send)
    const point = (actorId: string) => ({ actorId, activation: 1, window: 1, attempt: 1 })
    const steps: CaseV1['steps'] = ['pay', 'receipt'].map((step, index) => ({
      id: step,
      say: index ? '看看纸上写了什么。' : '过闸吗？',
      ...(index === 0
        ? {
            decisions: [
              {
                at: point(npc),
                reply: {
                  protocol: 'native_multi' as const,
                  calls: [{ kind: 'operation' as const, interact: id, select: { version: 1 } }],
                },
              },
            ],
          }
        : {}),
      expect: {
        evidence: [
          state(npc, 0, npc),
          state(peer, 1, peer),
          ...[npc, peer].flatMap(a => [
            {
              kind: 'knowledge' as const,
              at: point(a),
              documentId: item.documentId,
              present: a === npc && index === 1,
            },
            { kind: 'request' as const, at: point(a), text: clue, present: a === npc && index === 1 },
          ]),
          ...(!index
            ? [
                {
                  kind: 'rule' as const,
                  actorId: npc,
                  operation: id,
                  version: 1,
                  status: 'accepted' as const,
                  count: 1,
                },
              ]
            : []),
        ],
      },
    }))
    const doc = await send('case.put', { ref, base: null, scenario: { ...scenario, steps } })
    let s = await send('create', { ref, base: doc.base, policy: 'strict', route: 'main' })
    for (let i = 0; i < 16 && (!s.drained || s.nextStepId); i++) {
      s = (await send('advance', { expected: s.handle, to: { unit: 'frame' } })).status
      if (s.state === 'failed') break
    }
    const { trace, report } = await send('result', { handle: s.handle, includeTrace: true })
    expect(
      report.status,
      JSON.stringify([report.diagnostics, report.routes[0]?.checks.filter(c => c.status !== 'passed')]).slice(0, 1300),
    ).toBe('passed')
    expect(report.routes[0]?.checks).toHaveLength(13)
    const accepted = trace!.resolutions.filter(r => r.operation === id && r.actorId === npc)
    expect(accepted).toHaveLength(1)
    const settled = trace!.frames.filter(f => f.frame === accepted[0]!.frame)
    expect(settled).toHaveLength(1)
    const frame = settled[0]!
    const personal = trace!.frames.flatMap(f =>
      f.changes
        .filter(c => c.ref.scope === 'character' && c.ref.key === key && c.perspective === 'test-author')
        .map(c => ({ frame: f.frame, ...c })),
    )
    expect(personal).toMatchObject([
      { frame: frame.frame, ref: { holderId: npc }, before: { value: 1 }, after: { value: 0 } },
    ])
    const announcements = trace!.frames.flatMap(f =>
      f.events.flatMap(e => {
        if (e.eventType !== 'observation.upsert' || e.detail.availability !== 'captured') return []
        const observed = configObject(configObject(e.detail.value).value)
        if (configObject(observed.content).resultDescription !== announcement) return []
        return [{ frame: f.frame, observerId: observed.observerId }]
      }),
    )
    expect(announcements).toHaveLength(3)
    for (const observerId of [player, npc, peer])
      expect(announcements).toContainEqual({ frame: frame.frame, observerId })
    for (const actorId of [npc, peer]) {
      // An operation may wake a second observer again within the same turn. Check
      // every delivered request as well as requiring both sides of the transition.
      const requests = trace!.decisions.map(d => d.prepared).filter(d => d.at.actorId === actorId)
      expect([...new Set(requests.map(d => d.step.stepId))]).toEqual(['pay', 'receipt'])
      for (const d of requests) {
        const delivered = actorId === npc && (d.step.stepId === 'receipt' || d.at.window > 1 || d.at.activation > 1)
        expect(d.knowledgeDocumentIds?.includes(item.documentId)).toBe(delivered)
        expect(JSON.stringify(d.context).includes(clue)).toBe(delivered)
      }
    }
  } finally {
    await server.close()
  }
})
it('个人状态的读写和通行锁沿用实际草稿，导出前后的因果边一致', async () => {
  const { root, dir } = await install()
  const out = (await exportProject(root, join(dir, 'out'))).directory
  for (const pack of [root, out]) {
    const flow = await scanEffectivePackFlow(pack)
    const rows = flow.graph.filter(r => r.key === key)
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row.owner).toBe('character')
    expect(row.readers.map(i => flow.nodes[i]?.id)).toEqual([id, 'need-pass'])
    expect(row.writers.map(i => flow.nodes[i]?.id)).toEqual([id])
  }
})
it('仅用例引用的个人状态不能静默删除或改变类型，指出标准用例的准确位置', async () => {
  const { root } = await install()
  const { server, send } = await entry(root)
  try {
    const { scenario, ref } = await example(send)
    const steps: CaseV1['steps'] = [{ id: 'check', wait: true, expect: { evidence: [state(npc, 1, npc)] } }]
    await send('case.put', { ref, base: null, scenario: { ...scenario, steps } })
  } finally {
    await server.close()
  }
  const saved = interactionsDraft(root)
  for (const variables of [
    [],
    [{ ...variable, type: 'boolean', initial: true }],
    [{ ...variable, owner: undefined }],
  ]) {
    await expect(
      editorCommand(root, {
        operation: 'interactions-draft-save',
        base: saved.base,
        draft: { version: 1, variables, interactions: [], travelLocks: [] },
      }),
    ).rejects.toThrow(/creator-tests.*steps.0.expect.evidence.0.ref.key/)
    expect(interactionsDraft(root)).toEqual(saved)
  }
})

it.each(['self', 'characters'])('仅知识条件引用个人状态时，保存保护和因果图覆盖 %s 及导出副本', async source => {
  const root = workspace('porch-note')
  const save = (pack: string, variables: unknown[]) =>
    editorCommand(pack, {
      operation: 'interactions-draft-save',
      base: interactionsDraft(pack).base,
      draft: { version: 1, variables, interactions: [], travelLocks: [] },
    })
  const opt = { ...variable, type: 'string', options: ['未验', '已验'], initial: '未验' }
  await save(root, [opt])
  const path = source === 'self' ? ['self', key] : ['characters', npc, key]
  const documentId = 'document:stamp'
  await saveKnowledgeRequest(root, {
    base: null,
    row: {
      documentId,
      usage: 'world_context',
      delivery: { constant: true, priority: 20, keywords: [] },
      audience: 'character_private',
      characterIds: [npc],
      text: '持有已检票印方可进入月台。',
    },
    condition: { match: 'one', terms: [{ path, comparison: 'eq', value: '已验' }] },
  })
  const out = (await exportProject(root, join(temp(), 'out'))).directory
  for (const pack of [root, out]) {
    const original = interactionsDraft(pack)
    const refs = await stateReferences(pack, { kind: 'character', id: key, action: 'delete' })
    expect(refs.references.some(r => r.section === 'knowledge' && r.id === documentId)).toBe(true)
    expect(refs.impact?.blocked).toBe(true)
    for (const vars of [
      [],
      [{ ...opt, key: 'gone' }],
      [{ ...opt, options: ['未验', '过期'] }],
      [{ ...opt, owner: undefined }],
      [variable],
    ]) {
      await expect(save(pack, vars)).rejects.toThrow(/document:stamp.*character\.pass/)
      expect(interactionsDraft(pack)).toEqual(original)
    }
    const flow = await scanEffectivePackFlow(pack)
    const state = flow.graph.find(s => s.key === key)!
    expect(state.readers.map(i => flow.nodes[i]?.id)).toEqual([documentId])
    expect((await stateReferences(pack, { kind: 'world', id: key })).references).toEqual([])
    await save(pack, [{ ...opt, label: '新票种', options: [...opt.options, '遗失'] }])
  }
})

it('解析标准用例按状态的真实作用域拒绝同键错配，并指出错误路径', async () => {
  const { root } = await install()
  const { server, send } = await entry(root)
  try {
    const { scenario, ref } = await example(send)
    const inspect = (check: unknown) =>
      send('case.validate', {
        ref,
        mode: 'resolve',
        scenario: { ...scenario, steps: [{ id: 'x', wait: true, expect: { evidence: [check] } }] } as never,
      })
    expect((await inspect(state(npc, 1))).valid).toBe(true)
    const mismatch = await inspect({ ...state(npc, 1), ref: { scope: 'world', key } })
    expect(mismatch.valid).toBe(false)
    expect(mismatch.diagnostics.some(d => d.pointer === '/steps/0/expect/evidence/0/ref/scope')).toBe(true)
  } finally {
    await server.close()
  }
})

it('个人状态可读断言但不属于起点改写机制，标准协议按选定定义拒绝伪造开局', async () => {
  const { root, dir } = await install()
  const out = (await exportProject(root, join(dir, 'out'))).directory
  for (const pack of [root, out]) {
    const book = await testsBook(pack)
    expect(book.candidates.statuses.find(s => s.key === key)).toMatchObject({ owner: 'character', opening: false })
  }
  const start = { status: { characters: { [npc]: { [key]: 0 } } } }
  // Core masks the provider's message at the plugin boundary. The public
  // validation request below supplies the precise field to the author.
  await expect(LensSimulation.open(out, start)).rejects.toMatchObject({
    pluginId: 'official-status',
    operation: 'open',
    invalidResult: false,
  })
  const { server, send } = await entry(root)
  try {
    const { scenario, ref } = await example(send)
    const result = await send('case.validate', {
      ref,
      mode: 'resolve',
      scenario: { ...scenario, start, steps: [{ id: 'look', wait: true }] },
    })
    expect(result.valid).toBe(false)
    expect(result.diagnostics[0]?.pointer).toBe('/start/status/characters/' + npc + '/' + key)
  } finally {
    await server.close()
  }
})
it('只有自主机会仍在使用时，不能把个人触发改成同名公共触发', async () => {
  const { root } = await install()
  const book = await saveAutonomy(root, { operation: 'autonomy-enable' })
  const config = {
    characters: [
      {
        characterId: npc,
        locationIds: ['location:start'],
        everyPlayerTurns: 1,
        opportunities: 1,
        interactions: [],
        triggers: [{ statusKey: key, from: 1, to: 0 }],
      },
    ],
  }
  await saveAutonomy(root, { file: book.file, base: book.config, config })
  const original = interactionsDraft(root)
  await expect(
    editorCommand(root, {
      operation: 'interactions-draft-save',
      base: original.base,
      draft: { version: 1, variables: [{ ...variable, owner: undefined }], interactions: [], travelLocks: [] },
    }),
  ).rejects.toThrow(/自主触发.*pass/)
  expect(interactionsDraft(root)).toEqual(original)
})
it('通行锁只认移动者自己的票，未核销被拒，核销后放行', async () => {
  const { root, dir } = await install()
  const out = (await exportProject(root, join(dir, 'out'))).directory
  const sim = await LensSimulation.open(out)
  try {
    const dest = 'location:library'
    const travel = async () =>
      sim.step({ kind: 'action', action: matchAction({ move: dest }, (await sim.state()).availableActions ?? []) })
    const blocked = await travel()
    expect(() => assertStep(blocked)).toThrow('请先领取通行证')
    const actor = playerControls(sim, sim.playerId)
    const offer = (await actor.view()).actions.find(a => op(a) === id)
    assertStep(await actor.step({ kind: 'action', action: offer!.action }))
    expect((await sim.statusTruth()).characters).toMatchObject({ [player]: { [key]: 0 }, [npc]: { [key]: 1 } })
    assertStep(await travel())
    expect(
      sim.events().filter(e => e.eventType === 'character.moved' && JSON.stringify(e.data).includes(dest)),
    ).toHaveLength(1)
  } finally {
    await sim.close()
  }
})

it('玩家已核销仍不能替同行者过闸，同行者亲自核销后能走同一地点', async () => {
  const { root, dir } = await install()
  const out = (await exportProject(root, join(dir, 'other'))).directory
  const sim = await LensSimulation.open(out)
  try {
    const dest = 'location:library'
    const actor = playerControls(sim, sim.playerId)
    const offer = (await actor.view()).actions.find(a => op(a) === id)
    assertStep(await actor.step({ kind: 'action', action: offer!.action }))
    const movements = () =>
      sim.events().filter(e => e.eventType === 'character.moved' && JSON.stringify(e.data).includes(npc))
    const move = { kind: 'perform' as const, move: dest }
    sim.setNpcPlans({ [npc]: [move] })
    const blocked = await sim.step({ kind: 'say', text: '你能进阅览室吗？' })
    expect(blocked.activated).toContain(npc)
    expect(movements()).toHaveLength(0)
    const refused = sim
      .events()
      .filter(e => e.eventType === 'action.rejected' || e.eventType === 'action.resolved')
      .map(e => e.data)
    expect(refused).toContainEqual(
      expect.objectContaining({
        actorId: npc,
        actionType: 'move',
        accepted: false,
        sourceRole: 'agent',
        rejection: { code: 'TRAVEL_LOCKED', message: '请先领取通行证' },
      }),
    )
    expect((await sim.statusTruth()).characters).toMatchObject({ [player]: { [key]: 0 }, [npc]: { [key]: 1 } })
    sim.setNpcPlans({ [npc]: [{ kind: 'perform', interact: id }] })
    assertStep(await sim.step({ kind: 'say', text: '请核销你自己的票。' }))
    expect((await sim.statusTruth()).characters).toMatchObject({ [player]: { [key]: 0 }, [npc]: { [key]: 0 } })
    sim.setNpcPlans({ [npc]: [move] })
    assertStep(await sim.step({ kind: 'say', text: '现在再试一次。' }))
    expect(movements().map(e => e.data)).toEqual([expect.objectContaining({ characterId: npc, toLocationId: dest })])
  } finally {
    await sim.close()
  }
})

it('同场两个人各核票一次，后一笔操作抛错仍保留前一笔的单次提交和两份真实请求', async () => {
  const peer = 'character:qiu'
  const actors = [npc, peer]
  const announcement = '核验声只来自这一笔。'
  const privateText = '禁止向角色转发的报错测试'
  const root = workspace('porch-note')
  for (const file of ['characters', 'scenes']) {
    const path = join(root, file + '.json')
    const content = JSON.parse(readFileSync(path, 'utf8'))
    if (file === 'characters')
      content.characters.push({ ...content.characters[1], characterId: peer, displayName: '秋' })
    else content.scenes[0].participantIds.push(peer)
    writeFileSync(path, JSON.stringify(content))
  }
  await editorCommand(root, {
    operation: 'interactions-draft-save',
    base: interactionsDraft(root).base,
    draft: {
      ...draft,
      travelLocks: [],
      interactions: [
        { ...action, effects: [{ kind: 'emit-observation', audience: 'scene', text: announcement }, use] },
      ],
    },
  })
  async function run(fault?: string) {
    // Inject only in the disposable publication. Never modify the author's draft.
    const out = (await exportProject(root, join(temp(), 'play'))).directory
    if (fault) {
      const script = join(out, gameplayFile)
      const source = readFileSync(script, 'utf8')
      const sig = 'resolve(input){'
      expect(source).toContain(sig)
      writeFileSync(
        script,
        source.replace(
          sig,
          sig + 'if(input.actorId===' + JSON.stringify(fault) + ')throw new Error("' + privateText + '");',
        ),
      )
    }
    const { server, send, share } = await entry(out)
    try {
      await share()
      const { scenario, ref } = await example(send)
      scenario.steps = [
        {
          id: 'ticket',
          say: '请大家各自核验车票。',
          decisions: actors.map(actorId => ({
            at: { actorId, activation: 1, window: 1, attempt: 1 },
            reply: { protocol: 'native_multi', calls: [{ kind: 'operation', interact: id, select: { version: 1 } }] },
          })),
          expect: {
            evidence: actors.map(actorId => ({
              kind: 'rule',
              operation: id,
              version: 1,
              actorId,
              status: 'accepted',
              count: 1,
            })),
          },
        },
      ]
      const { base } = await send('case.put', { ref, base: null, scenario })
      const { handle } = await send('create', { ref, base, route: 'main', policy: 'strict' })
      const params = { expected: handle, to: { unit: 'round' } as const }
      const outcome = await send('advance', params, 'agent', 'gate-test')
      expect(await send('advance', params, 'agent', 'gate-test')).toEqual(outcome)
      const { report, trace } = await send('result', { handle: outcome.status.handle, includeTrace: true })
      expect(JSON.stringify([report, trace])).not.toContain(privateText)
      expect(report.status, JSON.stringify(report.diagnostics)).toBe(fault ? 'failed' : 'passed')
      const changes = trace!.frames.flatMap(f =>
        f.changes
          .filter(c => c.ref.scope === 'character' && c.ref.key === key && c.perspective === 'test-author')
          .map(c => [f.frame, c.ref]),
      )
      const approvals = trace!.resolutions.filter(r => r.operation === id && r.status === 'accepted')
      const people = approvals.map(r => r.actorId)
      expect(people.slice().sort()).toEqual(actors.filter(actor => actor !== fault).sort())
      expect(changes).toEqual(approvals.map(r => [r.frame, { scope: 'character', holderId: r.actorId, key }]))
      expect(new Set(trace!.decisions.map(d => d.prepared.at.actorId))).toEqual(new Set(actors))
      const broadcasts = trace!.frames.flatMap(f =>
        f.events.flatMap(e => {
          if (e.eventType !== 'observation.upsert' || e.detail.availability !== 'captured') return []
          const observed = configObject(configObject(e.detail.value).value)
          return configObject(observed.content).resultDescription === announcement
            ? [[f.frame, observed.observerId]]
            : []
        }),
      )
      expect(broadcasts).toHaveLength(approvals.length * 3)
      for (const a of approvals)
        for (const who of [player, ...actors]) expect(broadcasts).toContainEqual([a.frame, who])
      if (fault) {
        const issue = report.diagnostics.find(d => d.code === 'HOST_CYCLE_FAILED')
        expect(issue?.hint).toContain('关联角色 ' + fault + ' › pack-interactions › resolve:' + id)
        expect(issue?.committedThroughSeq).toBe(trace!.frames.at(-1)?.headSeq)
        expect(report.routes[0]).toMatchObject({ executed: ['ticket'], notRun: [], status: 'failed' })
        for (const perspective of actors) {
          const view = await send('observe', { handle: outcome.status.handle, perspective, after: 0, limit: 200 })
          expect(view.diagnostics).toHaveLength(0)
          expect(JSON.stringify(view)).not.toContain(privateText)
        }
      }
      return people
    } finally {
      await server.close()
    }
  }
  const [first, second] = await run()
  expect(await run(second!)).toEqual([first])
}, 75000)
