import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { CharacterViewBuilder, WorldStore } from '@perspectra/core/store'
import { brandId } from '@perspectra/sdk/contracts'
import { activityScript, generatedActivity } from '../../apps/host/src/editor/activity-graph.ts'
import { operationBindings } from '../../apps/host/src/gameplay/activity-bindings.ts'
import { statusData } from '../../apps/host/src/gameplay/status-state.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { op } from '../../apps/host/src/editor/trial-controls.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { openRpgWorld } from '../support/rpg-fixture.ts'

const player = 'character:player'
const companion = 'character:companion'
const pay = 'status:pay'
const receipt = '只记在本人名下'
const status = `globalThis.statusScript = {
  definition:{
    statuses:[{key:'credit',label:'余票',type:'number',owner:'character'}],
    operations:[{id:'pay',label:'用一张票',actors:'player',schema:{type:'object',additionalProperties:false,properties:{}}}]
  },
  initialize(ids){return {public:{},characters:Object.fromEntries(ids.map(id=>[id,{credit:3}]))}},
  resolve(truth,actor){
    const left=truth.characters[actor].credit
    if(!left) return {rejectReason:'票已用完'}
    return {changes:[{holderId:actor,key:'credit',value:left-1}],reveals:[{observerId:actor,holderId:actor,key:'credit'}],description:'用掉一张票',audience:'self'}
  }
}`

function graph(id = pay, mode = 'bind') {
  const operation = { id, version: 1, mode }
  const stage = (id: string, alias: string) => ({
    kind: 'stage',
    id,
    title: id,
    description: '',
    ports: [{ id: alias, label: alias, condition: { kind: 'always' }, operation }],
  })
  const effect = (id: string, value: number) => ({
    kind: 'effect',
    id,
    title: id,
    description: receipt + value,
    ...(value === 1 ? { audience: 'self' } : {}),
    effects: [{ kind: 'local', ref: 'visits', value }],
  })
  const edge = (fromNode: string, fromPort: string, toNode: string) => ({
    id: fromNode + '-edge',
    fromNode,
    fromPort,
    toNode,
  })
  return {
    key: 'pass',
    title: '两道闸门',
    graphVersion: 2,
    entryStageId: 'outer',
    variables: [{ key: 'visits', label: '本次核验次数', type: 'number', initial: 0, scope: 'private' }],
    nodes: [
      stage('outer', 'enter'),
      effect('one', 1),
      stage('inner', 'exit'),
      effect('two', 2),
      { kind: 'end', id: 'done', title: '离场' },
    ],
    edges: [
      edge('outer', 'enter', 'one'),
      edge('one', 'next', 'inner'),
      edge('inner', 'exit', 'two'),
      edge('two', 'next', 'done'),
    ],
  }
}
function project() {
  const root = mkdtempSync(join(tmpdir(), 'phase-tickets-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  cpSync(resolve('examples/public-world'), source, { recursive: true })
  return { root, source, data: join(root, 'data') }
}
const request = {
  activityKey: 'pass',
  activityId: null,
  revision: 0,
  parameters: {},
  operation: 'start',
  requestId: 'open-pass',
}
it('admits disjoint aliases only for the same business version and keeps rejecting ambiguous declarations', () => {
  const first = { id: 'outside', operation: { id: pay, version: 1 }, mode: 'allow', phases: ['a', 'b'] }
  const second = { ...first, id: 'inside', mode: 'bind', phases: ['c'] }
  expect(operationBindings([first, second], [])).toEqual([first, second])
  for (const patch of [
    { phases: ['b', 'c'] },
    { phases: undefined },
    { operation: { id: pay, version: 2 } },
    { id: first.id },
  ]) {
    expect(() => operationBindings([first, { ...second, ...patch }], [])).toThrow('BINDING_AMBIGUOUS')
  }
  expect(() => operationBindings([{ ...first, phases: undefined }, second], [])).toThrow('BINDING_AMBIGUOUS')
})

it('charges the ordinary ticket once per accepted choice, atomically appends exactly one local result per phase and rejects stale offers', async () => {
  const { root, source, data } = project()
  writeFileSync(join(source, 'scripts/status.js'), status)
  const saved = saveGraph(source, null, { ...graph(), npcIds: [companion] })
  const { directory } = await exportProject(source, join(root, 'first'))
  expect(readProject(directory).graphs).toContainEqual(saved)
  const out = await exportProject(directory, join(root, 'reopened'))
  expect(readFileSync(join(out.directory, 'scripts/activities/pass.js'))).toEqual(
    readFileSync(join(directory, 'scripts/activities/pass.js')),
  )
  let world = await openRpgWorld(out.directory, data)
  const menu = async () => projectPlayerView(await world.runtime.state()).actions.filter(a => op(a) === pay)
  const receipts = () =>
    world.events().filter(e => e.eventType === 'observation.upsert' && JSON.stringify(e.data).includes(receipt))
  const commits = () =>
    world.events().filter(e => e.eventType === 'status.updated' || e.eventType === 'activity.updated')
  try {
    const spend = async (alias: string | undefined, left: number, phase?: string) => {
      const options = await menu()
      expect(options).toHaveLength(1)
      const option = options[0]!
      if (alias) expect(option.activityBinding).toEqual({ key: 'pass', id: alias })
      else expect(option.activityBinding).toBeUndefined()
      const before = commits().length
      const perform = () => world.runtime.perform(option.action, undefined, 'pay-' + left)
      await perform()
      const events = commits()
      const observed = receipts()
      expect(observed).toHaveLength(2 - left)
      await perform()
      expect(commits()).toEqual(events)
      expect(receipts()).toEqual(observed)
      const delta = events.slice(before)
      const charges = delta.filter(e => e.eventType === 'status.updated')
      const updates = delta.filter(e => e.eventType === 'activity.updated')
      expect(charges).toHaveLength(1)
      expect(statusData(charges[0]!).changes).toEqual([{ holderId: player, key: 'credit', value: left }])
      expect(updates).toHaveLength(alias ? 1 : 0)
      if (alias) {
        expect(updates[0]!.transactionId).toBe(charges[0]!.transactionId)
        const description = receipt + (2 - left)
        expect(observed.at(-1)).toMatchObject({
          transactionId: updates[0]!.transactionId,
          data: {
            value: {
              observerId: player,
              content: { actorId: player, status: 'accepted', resultDescription: description },
            },
          },
        })
        expect(updates[0]!.data).toMatchObject({
          operation: alias,
          actorId: player,
          description,
          operationRef: { id: pay, version: 1 },
          state: {
            participants: expect.arrayContaining([player, companion]),
            revision: 3 - left,
            game: { phase, round: 3 - left, private: { [player]: { variables: { visits: 2 - left } } } },
          },
        })
      }
      return option
    }
    await spend(undefined, 2)
    await world.runtime.activityAction(request)
    const first = await spend('enter', 1, 'inner')
    const before = commits()
    await expect(world.runtime.perform(first.action, undefined, 'reused-old-offer')).rejects.toThrow(/绑定无效或已过期/)
    expect(commits()).toEqual(before)
    await world.close()
    world = await openRpgWorld(out.directory, data)
    expect(commits()).toEqual(before)
    await spend('exit', 0, 'ended')
    await world.runtime.activityAction({ ...request, requestId: 'second-visit' })
    const after = commits()
    await expect(world.runtime.perform((await menu())[0]!.action, undefined, 'empty-wallet')).rejects.toThrow(
      '票已用完',
    )
    expect(commits()).toEqual(after)
    expect(receipts()).toHaveLength(2)
    // A duplicate observation ID can overwrite the original action in a character's actual view.
    const store = new WorldStore(join(data, 'world.sqlite'))
    try {
      const { address } = world.runtime
      const observations = (id: string) =>
        new CharacterViewBuilder(store).rebuildAt(address, brandId(id, 'CharacterId'), store.head(address).headSeq)
          .observations
      const own = observations(player)
      expect(own.filter(o => JSON.stringify(o.value).includes(receipt))).toHaveLength(2)
      expect(own.filter(o => JSON.stringify(o.value).includes('用掉一张票'))).toHaveLength(3)
      expect(JSON.stringify(observations(companion))).not.toContain(receipt)
    } finally {
      store.close()
    }
  } finally {
    await world.close()
  }
}, 60000)

it.each([undefined, 'participants'])(
  'keeps unlabelled handwritten results on record only and rejects broadcasts atomically (audience=%s)',
  async audience => {
    const { root, source, data } = project()
    writeFileSync(join(source, 'scripts/status.js'), status)
    saveGraph(source, null, { ...graph(), npcIds: [companion] })
    const { directory } = await exportProject(source, join(root, 'handwritten'))
    const file = join(directory, 'scripts/activities/pass.js')
    const description = '仅供对账的旧验票记录'
    const proposal = JSON.stringify({ status: 'accepted', description, audience })
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        `globalThis.activityScript.settle=({state})=>({
        ...${proposal},game:{...state.game,round:state.game.round+1}
      })\n`,
    )
    const world = await openRpgWorld(directory, data)
    try {
      const started = await world.runtime.activityAction(request)
      const option = projectPlayerView(started).actions.find(a => op(a) === pay)!
      expect(option.activityBinding).toEqual({ key: 'pass', id: 'enter' })
      const start = world.events().length
      const perform = () => world.runtime.perform(option.action, undefined, 'handwritten')
      if (audience) {
        await expect(perform()).rejects.toThrow('GAMEPLAY_SETTLEMENT_RESULT_INVALID')
        const rejected = world.events().slice(start)
        expect(
          rejected.filter(e => e.eventType === 'activity.updated' || e.eventType === 'status.updated'),
        ).toHaveLength(0)
        expect(JSON.stringify(rejected)).not.toContain(description)
        expect(JSON.stringify(rejected)).not.toContain('用掉一张票')
        return
      }
      await perform()
      const delta = world.events().slice(start)
      const updates = delta.filter(e => e.eventType === 'activity.updated')
      expect(updates).toHaveLength(1)
      expect(updates[0]!.data).toMatchObject({ operation: 'enter', actorId: player, description })
      const observations = delta.filter(e => e.eventType === 'observation.upsert')
      expect(JSON.stringify(observations)).toContain('用掉一张票')
      expect(JSON.stringify(observations)).not.toContain(description)
    } finally {
      await world.close()
    }
  },
  60000,
)

it('preserves intact V1 and V2 bound scripts byte for byte until their graphs change', async () => {
  const { root, source } = project()
  writeFileSync(join(source, 'scripts/status.js'), status)
  const simple = saveGraph(source, null, {
    key: 'ticket',
    title: '验票',
    opening: '',
    choices: [
      {
        id: 'enter',
        label: '入场',
        operation: { id: pay, version: 1, mode: 'bind' },
        condition: { kind: 'always' },
        speech: '',
        result: '验票完成',
        next: 'end',
      },
    ],
  })
  const flow = saveGraph(source, null, graph())
  const { directory } = await exportProject(source, join(root, 'published'))
  const file = (dir: string, key: string) => join(dir, 'scripts/activities', key + '.js')
  for (const saved of [simple, flow]) {
    const path = file(directory, saved.key)
    // Reconstruct the previous generator's exact settlement return. Only V2 signs its body.
    const script = readFileSync(path, 'utf8').replace(/(,description(?::choice\.result)?),audience:'self'\}/u, '$1}')
    const body = script.split('// sha256 ')[0]!
    const old =
      saved.graphVersion === 2 ? body + '// sha256 ' + createHash('sha256').update(body).digest('hex') + '\n' : body
    expect(generatedActivity(old)).toEqual(saved)
    expect(generatedActivity(old.replace("status:'accepted'", "status:'rejected'"))).toBeUndefined()
    writeFileSync(path, old.replaceAll('\n', '\r\n'))
  }
  const copy = await exportProject(directory, join(root, 'unchanged'))
  for (const saved of [simple, flow]) {
    expect(readFileSync(file(copy.directory, saved.key))).toEqual(readFileSync(file(directory, saved.key)))
    saveGraph(copy.directory, saved, { ...saved, title: saved.title + '（修订）' })
  }
  const edited = await exportProject(copy.directory, join(root, 'edited'))
  for (const saved of [simple, flow]) {
    const script = readFileSync(file(edited.directory, saved.key), 'utf8')
    expect(script).toMatch(/,description(?::choice\.result)?,audience:'self'\}/u)
    expect(script).toBe(activityScript({ ...saved, title: saved.title + '（修订）' }))
  }
}, 60000)

it.each([false, true])(
  'honors role denials through repeated phase-specific grants (denied=%s)',
  async denied => {
    const { root, source, data } = project()
    const id = 'counter:mark'
    const { base } = (await editorCommand(source, { operation: 'interactions-draft' })) as { base: string }
    await editorCommand(source, {
      operation: 'interactions-draft-save',
      base,
      draft: {
        version: 1,
        travelLocks: [],
        interactions: [
          {
            id,
            label: '登记',
            targetKind: 'self',
            allowNpc: false,
            responders: 'none',
            when: { kind: 'always' },
            availability: { scope: 'activity', access: 'participant' },
            effects: [{ kind: 'emit-observation', audience: 'self', text: '本次验票成功' }],
          },
        ],
      },
    })
    if (denied) {
      const book = (await editorCommand(source, { operation: 'operation-grants' })) as { base: string }
      await editorCommand(source, {
        operation: 'operation-grants-save',
        base: book.base,
        operationGrants: { characters: { [player]: { deny: [id] } } },
      })
    }
    saveGraph(source, null, graph(id, 'grant'))
    const { directory } = await exportProject(source, join(root, 'out'))
    const world = await openRpgWorld(directory, data)
    const menu = async () => projectPlayerView(await world.runtime.state()).actions.filter(a => op(a) === id)
    try {
      expect(await menu()).toHaveLength(0)
      await world.runtime.activityAction(request)
      if (denied) {
        expect(await menu()).toHaveLength(0)
        return
      }
      for (const alias of ['enter', 'exit']) {
        const choices = await menu()
        expect(choices).toHaveLength(1)
        expect(choices[0]!.activityBinding).toEqual({ key: 'pass', id: alias })
        const start = world.events().length
        await world.runtime.perform(choices[0]!.action, undefined, alias)
        const delta = world.events().slice(start)
        const updates = delta.filter(e => e.eventType === 'activity.updated')
        const observations = delta.filter(
          e => e.eventType === 'observation.upsert' && JSON.stringify(e.data).includes('本次验票成功'),
        )
        expect(updates).toHaveLength(1)
        expect(observations).toHaveLength(1)
        expect(updates[0]!.transactionId).toBe(observations[0]!.transactionId)
      }
      expect(await menu()).toHaveLength(0)
    } finally {
      await world.close()
    }
  },
  60000,
)
