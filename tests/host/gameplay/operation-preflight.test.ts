import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { MESSAGE_DEFINITION_ID, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { projectPlayerView } from '../../../apps/host/src/runtime/frontend-adapter.ts'
import { openRpgWorld } from '../../support/rpg-fixture.ts'

const player = 'character:player'
const companion = 'character:companion'
const delegates = ['status:take', MESSAGE_DEFINITION_ID, 'activity:read-note:ask-alin']

function fixture(
  restriction?: string,
  {
    attachment,
    blocked,
    quick,
    study,
    passive,
  }: {
    attachment?: boolean
    blocked?: 'hide' | 'show'
    quick?: boolean
    study?: string
    passive?: boolean
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'operation-preflight-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const pack = join(root, 'pack')
  cpSync(resolve('examples/public-world'), pack, { recursive: true })
  const file = join(pack, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.plugins['official-communication'] = {}
  manifest.assetFiles.push('communication.json')
  writeFileSync(
    join(pack, 'communication.json'),
    JSON.stringify({
      medium: '短信',
      contacts: { [player]: [companion], [companion]: [player] },
    }),
  )
  if (study) {
    const activity = join(pack, 'scripts/activities/read-note.js')
    writeFileSync(
      activity,
      readFileSync(activity, 'utf8')
        .replace(
          'title: graph.title,',
          `title: graph.title,bindings:[{id:'collect',operation:{id:${JSON.stringify(study)},version:1},mode:'${passive ? 'allow' : 'bind'}',requiresTurn:true}],`,
        )
        .replace(
          'operations:graph.choices.filter(choice => available(choice, view.scene)).map(choice => choice.id)',
          "operations:['collect','leave']",
        )
        .replace(
          'policy(view) {',
          "settle({state}) {return {status:'accepted',game:{...state.game,round:state.game.round+1},description:'登记物品。'}} , policy(view) {",
        ),
    )
  }
  if (quick) {
    const activity = join(pack, 'scripts/activities/read-note.js')
    writeFileSync(
      activity,
      readFileSync(activity, 'utf8').replace(
        'requiresTurn: true',
        "requiresTurn: true, quick: choice.id === 'ask-alin'",
      ),
    )
  }
  if (restriction) {
    const entry = 'scripts/gameplay.cjs'
    manifest.assetFiles.push(entry)
    manifest.scripts = { gameplay: { entry } }
    writeFileSync(
      join(pack, entry),
      `module.exports = {
      id: 'fixture-delegates', version: '1', dataVersion: 1, requiredServices: [],
      configSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      operations: ${
        attachment
          ? `[{id: 'fixture:postcard', messageOutcomeField: 'text',
        argumentSchema: {type:'object', properties:{}, required:[], additionalProperties:false},
        resultSchema: {type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false},
        offer: ({actorId}) => [{id: 'postcard', label:'寄明信片', targetId: actorId === '${player}' ? '${companion}' : '${player}', parameters: {}}],
        resolve: () => ({status: 'accepted', outcome:{text:'祝好'}, effects:[]})
      }]`
          : '[]'
      },
      restrictions: [{ id: 'fixture:check', operations: [${JSON.stringify(restriction)}], showBlocked: ${blocked === 'show'},
        check: ({actorId}) => ${blocked ? `actorId === '${player}' ? {code:'TEST_BUSY',message:'请稍后再试。'} : undefined` : 'undefined'} }]
    }`,
    )
  }
  if (!restriction || attachment) {
    manifest.operationGrants = { characters: { [player]: { deny: delegates } } }
  }
  writeFileSync(file, JSON.stringify(manifest))
  return () => openRpgWorld(pack, join(root, 'data'))
}

it('allows the communication channel but never registers local activity settlement for message delivery', async () => {
  await expect(fixture('move', { study: MESSAGE_DEFINITION_ID })()).rejects.toThrow(
    'GAMEPLAY_BINDING_EXTERNAL_SETTLEMENT',
  )
})

it('keeps an unlabelled allow alias on the current page without wrapping the delegated status control', async () => {
  const world = await fixture('move', { study: 'status:take', passive: true })()
  try {
    const started = await world.runtime.activityAction({
      activityKey: 'read-note',
      activityId: null,
      revision: 0,
      operation: 'start',
      parameters: {},
      requestId: 'start',
    })
    const option = projectPlayerView(started).actions.find(
      o => (o.action.parameters.definitionRef as WorldJsonObject | undefined)?.id === 'status:take',
    )!
    expect(option.activityBinding).toEqual({ key: 'read-note', id: 'collect' })
    expect(option.action.parameters.bindingId).toBe('status')
    expect(option).toMatchObject({ statusOperation: true, target: { kind: 'item', id: 'entity:opener' } })
    const before = world.events().length
    await world.runtime.perform(option.action, undefined, 'allow-take')
    const delta = world.events().slice(before)
    expect(delta.filter(e => e.eventType === 'status.updated')).toHaveLength(1)
    expect(delta.filter(e => e.eventType === 'activity.updated')).toHaveLength(0)
  } finally {
    await world.close()
  }
})
it.each(['stage', 'text'])('settles the delegated item operation once and preserves %s retries', async source => {
  const open = fixture('move', { study: 'status:take' })
  const world = await open()
  try {
    const { runtime } = world
    const started = await runtime.activityAction({
      activityKey: 'read-note',
      activityId: null,
      revision: 0,
      operation: 'start',
      parameters: {},
      requestId: 'start',
    })
    const option = projectPlayerView(started).actions.find(
      o => (o.action.parameters.definitionRef as WorldJsonObject | undefined)?.id === 'status:take',
    )!
    expect(option.action.parameters.bindingId).toMatch(/^activity-operation:.+:status$/u)
    expect(option).toMatchObject({ statusOperation: true, target: { kind: 'item', id: 'entity:opener' } })
    const before = world.events().length
    const perform = () =>
      source === 'text'
        ? runtime.submit('/status take@entity:opener {}', 'take-bound')
        : runtime.perform(option.action, undefined, 'take-bound')
    await perform()
    const events = world.events()
    const delta = events.slice(before)
    const updates = delta.filter(e => e.eventType === 'activity.updated')
    expect(updates).toHaveLength(1)
    expect(updates[0]!.data).toMatchObject({ operation: 'collect', state: { revision: 2, game: { round: 2 } } })
    const take = delta.filter(e => e.eventType === 'status.updated')
    expect(take).toHaveLength(1)
    expect(take[0]!.transactionId).toBe(updates[0]!.transactionId)
    await perform()
    expect(world.events()).toEqual(events)
    if (source === 'text')
      await expect(runtime.submit('/status take@entity:other {}', 'take-bound')).rejects.toThrow('同一请求不能改变内容')
    expect(world.events()).toEqual(events)
  } finally {
    await world.close()
  }
})

it.each([...delegates, 'move'])(
  'reopens a world whose gameplay restriction names the installed %s delegate',
  async id => {
    const open = fixture(id)
    const first = await open()
    const before = first.events()
    try {
      expect(first.runtime.creatorInspection().runtimeCapabilities!.map(entry => entry.id)).toContain(
        'restriction/fixture-delegates%2Ffixture:check',
      )
      expect(first.inputs).toEqual([])
    } finally {
      await first.close()
    }
    const restored = await open()
    try {
      expect(restored.events()).toEqual(before)
      expect(restored.inputs).toEqual([])
    } finally {
      await restored.close()
    }
  },
)

it('does not install a restriction on an absent delegated operation', async () => {
  const open = fixture('status:unregistered')
  await expect(open()).rejects.toThrow(/GAMEPLAY_RESTRICTION_TARGET_MISSING/)
})

it('omits a message attachment when its sender may not use the underlying channel', async () => {
  const open = fixture('move', { attachment: true })
  const world = await open()
  try {
    const offers = (actor: string) =>
      world.runtime
        .characterAffordances(actor)
        .flatMap(option => option.interactions ?? [])
        .map(item => (item.definitionRef as WorldJsonObject).id)
    expect(offers(companion)).toContain('fixture:postcard')
    expect(offers(player)).not.toContain('fixture:postcard')
  } finally {
    await world.close()
  }
})

it('filters player grants for legacy status, messaging and activity offers without a native module', async () => {
  const open = fixture()
  const world = await open()
  try {
    const { runtime } = world
    const offers = (id: string) =>
      runtime
        .characterAffordances(id)
        .flatMap(action => action.interactions ?? [])
        .map(option => (option.definitionRef as WorldJsonObject).id)
    for (const id of ['status:take', MESSAGE_DEFINITION_ID]) {
      expect(offers(companion)).toContain(id)
      expect(offers(player)).not.toContain(id)
    }
    await runtime.activityAction({
      activityKey: 'read-note',
      activityId: null,
      revision: 0,
      operation: 'start',
      parameters: {},
      requestId: 'start',
    })
    const active = runtime.creatorInspection().runtimeCapabilities!
    const offered = (id: string) =>
      active.find(entry => entry.id === 'operation/read-note/activity:' + id)?.offeredToPlayer
    expect(offered('ask-alin')).toBe(false)
    expect(offered('leave')).toBe(true)
    expect(world.inputs).toEqual([])
  } finally {
    await world.close()
  }
})

it.each(['hide', 'show'] as const)(
  'applies delegated status restrictions to the player menu and /status (%s)',
  async mode => {
    const world = await fixture('status:take', { blocked: mode })()
    try {
      const { runtime } = world
      const id = 'status:take'
      const has = (actor: string) =>
        runtime
          .characterAffordances(actor)
          .flatMap(a => a.interactions ?? [])
          .some(option => (option.definitionRef as WorldJsonObject).id === id)
      expect(has(companion)).toBe(true)
      expect(has(player)).toBe(mode === 'show')
      const view = projectPlayerView(await runtime.state())
      expect
        .soft(view.actions.some(a => (a.action.parameters.definitionRef as WorldJsonObject | undefined)?.id === id))
        .toBe(mode === 'show')
      const before = world.events()
      await expect(runtime.submit('/status take@entity:opener {}')).rejects.toThrow('请稍后再试。')
      expect(world.events()).toEqual(before)
    } finally {
      await world.close()
    }
  },
)

it.each(['hide', 'show'] as const)(
  'applies communication restrictions to the player menu without delivering a refused message (%s)',
  async mode => {
    const world = await fixture(MESSAGE_DEFINITION_ID, { blocked: mode })()
    try {
      const { runtime } = world
      const view = projectPlayerView(await runtime.state())
      expect.soft(view.actions.some(a => a.action.parameters.bindingId === MESSAGE_DEFINITION_ID)).toBe(mode === 'show')
      const before = world.events().length
      await runtime.submit('/message ' + JSON.stringify({ recipientId: companion, text: '一起看看便笺吗？' }))
      const added = world.events().slice(before)
      expect(
        added.filter(e => e.eventType === 'action.resolved').map(e => (e.data as WorldJsonObject).accepted),
      ).toEqual([false])
      expect(added.some(e => e.eventType === 'character.speak')).toBe(false)
    } finally {
      await world.close()
    }
  },
)

it.each(['hide', 'show'] as const)(
  'uses the full delegated activity key in the stage, actor menu and commit (%s)',
  async mode => {
    const world = await fixture('activity:read-note:ask-alin', { blocked: mode })()
    try {
      const { runtime } = world
      const started = await runtime.activityAction({
        activityKey: 'read-note',
        activityId: null,
        revision: 0,
        operation: 'start',
        parameters: {},
        requestId: 'start',
      })
      const id = 'activity:ask-alin'
      const stage = projectPlayerView(started).actions
      const has = (ref: unknown) => (ref as WorldJsonObject | undefined)?.id === id
      expect.soft(stage.some(a => has(a.action.parameters.definitionRef))).toBe(mode === 'show')
      expect
        .soft(
          runtime
            .characterAffordances(player)
            .flatMap(a => a.interactions ?? [])
            .some(o => has(o.definitionRef)),
        )
        .toBe(mode === 'show')
      const before = world.events()
      await expect(
        runtime.activityAction({
          activityKey: 'read-note',
          activityId: String(started.activity!.id),
          revision: Number(started.activity!.revision),
          operation: 'ask-alin',
          parameters: {},
          requestId: 'ask',
        }),
      ).rejects.toThrow('请稍后再试。')
      expect(world.events()).toEqual(before)
    } finally {
      await world.close()
    }
  },
)

it.each([
  ['start', 'hide', false],
  ['start', 'hide', true],
  ['start', 'show', false],
  ['suspend', 'hide', false],
  ['suspend', 'show', false],
  ['resume', 'hide', false],
  ['abandon', 'hide', false],
] as const)(
  'projects and rechecks activity:%s (%s, quick=%s) without coupling paused controls',
  async (operation, mode, quick) => {
    const world = await fixture('activity:' + operation, { blocked: mode, quick })()
    try {
      const { runtime } = world
      let view = await runtime.state()
      const control = (name: string) =>
        runtime.activityAction({
          activityKey: 'read-note',
          activityId: name === 'start' || quick ? null : String(view.activity!.id),
          revision: name === 'start' || quick ? 0 : Number(view.activity!.revision),
          operation: name,
          parameters: {},
          requestId: 'check-' + name,
        })
      if (operation !== 'start') view = await control('start')
      if (operation === 'resume' || operation === 'abandon') view = await control('suspend')
      const actions = projectPlayerView(view).actions
      const has = (name: string) =>
        actions.some(
          a =>
            (a.action.parameters.definitionRef as WorldJsonObject | undefined)?.id === 'host:activity-' + name &&
            a.action.parameters.activityKey === 'read-note',
        )
      expect.soft(has(quick ? 'quick' : operation)).toBe(mode === 'show')
      if (quick) {
        const alias = runtime
          .creatorInspection()
          .runtimeCapabilities?.find(e => e.id === 'operation/read-note/activity:ask-alin')
        expect(alias?.offeredToPlayer).toBe(has('quick'))
      }
      if (operation === 'resume') expect(has('abandon')).toBe(true)
      if (operation === 'abandon') expect(has('resume')).toBe(true)
      const before = world.events()
      await expect(control(quick ? 'ask-alin' : operation)).rejects.toThrow('请稍后再试。')
      expect(world.events()).toEqual(before)
      if (operation === 'suspend')
        expect((await runtime.escape()).activity).toMatchObject({ game: { active: false, phase: 'host-aborted' } })
    } finally {
      await world.close()
    }
  },
)

it('rejects a restricted quick operation before starting its activity', async () => {
  const world = await fixture('activity:read-note:ask-alin', { blocked: 'hide', quick: true })()
  try {
    const { runtime } = world
    const before = world.events()
    const stage = projectPlayerView(await runtime.state()).actions
    expect.soft(stage.some(a => a.action.parameters.operation === 'ask-alin')).toBe(false)
    await expect(
      runtime.activityAction({
        activityKey: 'read-note',
        activityId: null,
        revision: 0,
        operation: 'ask-alin',
        parameters: {},
        requestId: 'quick',
      }),
    ).rejects.toThrow('请稍后再试。')
    expect(world.events()).toEqual(before)
  } finally {
    await world.close()
  }
})
