import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { interactionsDraft } from '../../apps/host/src/editor/interaction-script.ts'
import { op, playerControls } from '../../apps/host/src/editor/trial-controls.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { fieldStudyFixture } from '../support/field-study.ts'
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, it, expect, onTestFinished } from 'vitest'
import { autonomyBook, autonomyCandidates, saveAutonomy } from '../../apps/host/src/editor/autonomy.ts'
import { saveGraph, EditConflict } from '../../apps/host/src/editor/project.ts'
import { saveRecord, worldRecords } from '../../apps/host/src/editor/world-records.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
let temp: string, root: string
const npc = 'character:companion'
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'creator-autonomy-'))
  root = join(temp, 'pack')
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))
it('offers the scoped RPG operation and its legacy short name once each', async () => {
  const book = await autonomyBook(packFixture('hill-ruins'))
  const ids = book.operations.map(op => op.id)
  expect(ids.filter(id => id === 'activity:guard')).toHaveLength(1)
  expect(ids.filter(id => id === 'activity:rpg-map-ruin-1:guard')).toHaveLength(1)
})
it.each(['bind', 'grant', 'allow'] as const)(
  'saves scoped autonomy and separates %s aliases from executable identities',
  async mode => {
    const fixture = fieldStudyFixture()
    onTestFinished(() => rmSync(fixture.root, { recursive: true, force: true }))
    const activity = join(fixture.pack, 'scripts/activities/field-study.js')
    writeFileSync(activity, readFileSync(activity, 'utf8').replace("mode: 'bind'", "mode: '" + mode + "'"))
    if (mode === 'grant') {
      const gameplay = join(fixture.pack, 'scripts/gameplay.cjs')
      writeFileSync(
        gameplay,
        readFileSync(gameplay, 'utf8').replace(
          "id: 'investigation:search',",
          "id: 'investigation:search', availability: {scope: 'activity', access: 'participant'},",
        ),
      )
    }
    const book = await saveAutonomy(fixture.pack, { operation: 'autonomy-enable' })
    const scoped = 'activity:field-study:leave'
    const actor = {
      characterId: 'character:cheng',
      locationIds: [book.locations[0]!.id],
      everyPlayerTurns: 1,
      opportunities: 1,
      interactions: [scoped, 'activity:pass-book', 'investigation:search'],
      triggers: [{ actionType: 'interact', definitionId: scoped }],
    }
    const trigger = { activityKey: 'field-study', operation: 'record' }
    const options = await autonomyCandidates(fixture.pack, {
      config: { characters: [{ ...actor, triggers: [trigger] }] },
      path: ['characters', '0', 'triggers', '0', 'operation'],
    })
    expect.soft(options.options?.map(o => o.id).includes('record')).toBe(mode !== 'allow')
    const ids = book.operations.map(op => op.id)
    expect.soft(ids).toContain(scoped)
    expect(ids).toContain('activity:leave')
    expect(ids).not.toContain('activity:record')
    expect(ids).not.toContain('activity:field-study:record')
    const config = { characters: [actor] }
    const saved = await saveAutonomy(fixture.pack, { file: book.file, base: book.config, config })
    expect(saved.config).toEqual(config)
    const submit = (role: unknown) =>
      saveAutonomy(fixture.pack, { file: book.file, base: saved.config, config: { characters: [role] } })
    await expect(submit({ ...actor, interactions: ['activity:field-study:record'] })).rejects.toThrow(
      '自主交互或地点未声明',
    )
    const change = submit({ ...actor, everyPlayerTurns: 2, triggers: [...actor.triggers, trigger] })
    if (mode === 'allow') await expect(change).rejects.toThrow('活动中找不到操作')
    else
      await expect(change).resolves.toMatchObject({
        config: { characters: [{ everyPlayerTurns: 2, triggers: [...actor.triggers, trigger] }] },
      })
  },
)
it('offers authored status keys and saves and exports a status-only role', async () => {
  cpSync(packFixture('character-autonomy'), root, { recursive: true })
  const script = join(root, 'scripts/status.js')
  writeFileSync(
    script,
    readFileSync(script, 'utf8') +
      `
    statusScript.definition.statuses.push({key:'slot',label:'时段',type:'string',owner:'public',alwaysKnown:true})
    const initializeStatus=statusScript.initialize
    statusScript.initialize=ids=>{const state=initializeStatus(ids);state.public.slot='白天';return state}
  `,
  )
  const book = await autonomyBook(root)
  expect(
    (await autonomyCandidates(root, { path: ['characters', '0', 'triggers', '0', 'statusKey'] })).options,
  ).toContainEqual({ id: 'slot', name: '时段' })
  const role = book.config!.characters as Record<string, unknown>[]
  const config = {
    characters: role.map(({ everyPlayerTurns: _interval, ...row }) => ({
      ...row,
      triggers: [{ statusKey: 'slot', from: '白天', to: '傍晚' }],
    })),
  }
  expect((await saveAutonomy(root, { file: book.file, base: book.config, config })).config).toEqual(config)
  await expect(exportProject(root, join(temp, 'status-out'))).resolves.toHaveProperty('directory')
})
it('exports and schedules a twelve-NPC autonomy list across bounded turns', async () => {
  await createWorld(root, { title: '值班', player: '访客', companion: '阿林', location: '门廊' })
  saveRecord(root, { kind: 'location', id: 'location:other', base: null, values: { name: '茶水间' } })
  const records = worldRecords(root).records
  const actor = records.find(record => record.id === npc)!
  const scene = records.find(record => record.kind === 'scene')!
  const ids = Array.from({ length: 12 }, (_, index) => `character:worker-${index}`)
  saveRecord(root, {
    kind: 'scene',
    id: scene.id,
    base: scene.values,
    values: { participantIds: ['character:player'] },
  })
  const path = join(root, actor.file)
  const cast = JSON.parse(readFileSync(path, 'utf8'))
  const template = cast.characters.find((row: { characterId: string }) => row.characterId === npc)
  for (const id of ids) cast.characters.push({ ...template, characterId: id, initialLocationId: 'location:other' })
  writeFileSync(path, JSON.stringify(cast))
  saveRecord(root, {
    kind: 'scene',
    id: 'scene:workers',
    base: null,
    values: { lifecycle: 'active', locationId: 'location:other', participantIds: ids },
  })
  const book = await saveAutonomy(root, { operation: 'autonomy-enable' })
  const config = {
    characters: ids.map(characterId => ({
      characterId,
      triggers: [{ actionType: 'speak' }],
      everyPlayerTurns: 1,
      opportunities: 1,
      locationIds: ['location:other'],
      interactions: [],
    })),
  }
  expect((await saveAutonomy(root, { file: book.file, base: book.config, config })).config).toEqual(config)
  const out = await exportProject(root, join(temp, 'out'))
  const sim = await LensSimulation.open(out.directory)
  try {
    const activated = new Set<string>()
    for (let turn = 0; turn < ids.length; turn++) {
      const step = await sim.step({ kind: 'say', text: '继续值班。' })
      expect(step.error).toBeUndefined()
      for (const input of step.modelInputs ?? []) activated.add(input.characterId)
      if (ids.every(id => activated.has(id))) break
    }
    expect([...activated]).toEqual(expect.arrayContaining(ids))
  } finally {
    await sim.close()
  }
})
it('prevents assigning an autonomous role to the player and can repair an imported conflict', async () => {
  await createWorld(root, { title: '值班', player: '访客', companion: '阿林', location: '门廊' })
  const enabled = await saveAutonomy(root, { operation: 'autonomy-enable' })
  await saveAutonomy(root, {
    file: enabled.file,
    base: enabled.config,
    config: {
      characters: [
        {
          characterId: npc,
          triggers: [{ actionType: 'speak' }],
          everyPlayerTurns: 1,
          opportunities: 1,
          interactions: [],
          locationIds: ['location:start'],
        },
      ],
    },
  })
  const rows = worldRecords(root).records,
    actor = rows.find(r => r.id === npc)!,
    slot = rows.find(r => r.kind === 'slot')!
  expect(() =>
    saveRecord(root, { kind: 'slot', id: slot.id, base: slot.values, values: { characterId: npc } }),
  ).toThrow('自主机会')
  const actorsFile = join(root, actor.file),
    actors = JSON.parse(readFileSync(actorsFile, 'utf8'))
  for (const role of actors.characters) role.controllerClass = role.characterId === npc ? 'manual' : 'scripted'
  writeFileSync(actorsFile, JSON.stringify(actors))
  const path = join(root, slot.file),
    slots = JSON.parse(readFileSync(path, 'utf8'))
  slots.playerSlots[0].characterId = npc
  writeFileSync(path, JSON.stringify(slots))
  await expect(exportProject(root, join(temp, 'out'))).rejects.toThrow(/NPC/)
  const book = await autonomyBook(root)
  await saveAutonomy(root, { file: book.file, base: book.config, config: { characters: [] } })
  await expect(exportProject(root, join(temp, 'out'))).resolves.toHaveProperty('directory')
})
it('authors an opportunity on a fresh pack using draft activity operations, then exercises the Host scheduler', async () => {
  await createWorld(root, { title: '晨班', player: '访客', companion: '阿林', location: '门廊' })
  const { records } = worldRecords(root),
    scene = records.find(r => r.kind === 'scene')!,
    actor = records.find(r => r.id === npc)!
  saveRecord(root, { kind: 'location', id: 'location:other', base: null, values: { name: '茶水间' } })
  saveRecord(root, {
    kind: 'scene',
    id: scene.id,
    base: scene.values,
    values: { participantIds: ['character:player'] },
  })
  saveRecord(root, { kind: 'character', id: npc, base: actor.values, values: { initialLocationId: 'location:other' } })
  saveRecord(root, {
    kind: 'scene',
    id: 'scene:other',
    base: null,
    values: { lifecycle: 'active', locationId: 'location:other', participantIds: [npc] },
  })
  saveGraph(root, null, {
    key: 'tea',
    title: '泡茶',
    opening: '水开了',
    choices: [
      { id: 'pour', label: '倒茶', condition: { kind: 'always' }, result: '茶已经倒好。', speech: '', next: 'end' },
    ],
  })
  const b = await saveAutonomy(root, { operation: 'autonomy-enable' })
  expect(b.config).toEqual({ characters: [] })
  const role = {
      characterId: npc,
      triggers: [{ activityKey: 'tea', operation: 'pour' }, { actionType: 'speak' }],
      everyPlayerTurns: 1,
      opportunities: 1,
      locationIds: ['location:other'],
      interactions: [],
    },
    config = { characters: [role] }
  const options = async (path: string[]) => (await autonomyCandidates(root, { path, config })).options?.map(v => v.id)
  expect(await options(['characters', '0', 'characterId'])).toEqual([npc])
  expect(await options(['characters', '0', 'triggers', '0', 'operation'])).toEqual(['pour'])
  expect(await options(['characters', '0', 'locationIds', '0'])).toContain('location:start')
  const req = { file: b.file, base: b.config }
  for (const patch of [
    { characterId: 'character:player' },
    { opportunities: 101 },
    { locationIds: ['missing'] },
    { triggers: [{ activityKey: 'tea', operation: 'missing' }] },
  ])
    await expect(saveAutonomy(root, { ...req, config: { characters: [{ ...role, ...patch }] } })).rejects.toThrow()
  expect((await saveAutonomy(root, { ...req, config })).config).toEqual(config)
  await expect(saveAutonomy(root, { ...req, config: b.config })).rejects.toBeInstanceOf(EditConflict)
  const out = await exportProject(root, join(temp, 'out')),
    sim = await LensSimulation.open(out.directory)
  try {
    const step = await sim.step({ kind: 'say', text: '茶要凉了。' })
    expect(step.error).toBeUndefined()
    expect(step.modelInputs?.some(r => r.characterId === npc)).toBe(true)
    expect(JSON.stringify(step.modelInputs?.filter(r => r.characterId === npc))).not.toContain('茶要凉了。')
    expect((await sim.state()).debug).toMatchObject({ autonomy: { autonomousCalls: 1 } })
  } finally {
    await sim.close()
  }
})
it('reads an existing custom file and offers actual status interactions, places and item targets', async () => {
  cpSync(packFixture('autonomy-scheduling'), root, { recursive: true })
  const mf = join(root, 'worldpack.source.json'),
    m = JSON.parse(readFileSync(mf, 'utf8'))
  renameSync(join(root, 'autonomy.json'), join(root, 'roles.json'))
  m.plugins['official-autonomy'].config = 'roles.json'
  m.assetFiles = m.assetFiles.map((f: string) => (f === 'autonomy.json' ? 'roles.json' : f))
  writeFileSync(mf, JSON.stringify(m))
  const book = await autonomyBook(root)
  expect(book.file).toBe('roles.json')
  expect(book.operations.map(v => v.id)).toEqual(expect.arrayContaining(['status:take', 'status:drop']))
  const options = await autonomyCandidates(root, { path: ['characters', '0', 'targetIds', '0'] })
  expect(options.options?.map(v => v.id)).toContain('entity:brass-key')
  const config = JSON.parse(JSON.stringify(book.config))
  config.characters[0].opportunities = 2
  expect((await saveAutonomy(root, { file: book.file, base: book.config, config })).config).toEqual(config)
})
it('identifies the exact autonomy field, missing value or duplicate without writing an invalid row', async () => {
  await createWorld(root, { title: '值班', player: '访客', companion: '阿林', location: '门廊' })
  const book = await saveAutonomy(root, { operation: 'autonomy-enable' })
  const site = book.locations[0]!.id
  const role = {
    characterId: npc,
    locationIds: [site],
    interactions: [],
    triggers: [{ actionType: 'speak' }],
    everyPlayerTurns: 1,
    opportunities: 1,
  }
  const submit = (change: Record<string, unknown>) =>
    saveAutonomy(root, { file: book.file, base: book.config, config: { characters: [{ ...role, ...change }] } })
  for (const [change, problem] of [
    [{ interactions: [''] }, /允许的交互.*第 1 项.*未选择.*\/characters\/0\/interactions\/0/u],
    [{ locationIds: [] }, /可活动地点.*至少.*\/characters\/0\/locationIds/u],
    [{ locationIds: [site, site] }, /可活动地点.*第 2 项.*第 1 项重复.*\/characters\/0\/locationIds\/1/u],
    [{ targetIds: [npc, ' '] }, /允许交互的对象.*第 2 项.*未选择.*\/characters\/0\/targetIds\/1/u],
    [{ targetIds: ['character:unknown'] }, /允许交互的对象.*character:unknown.*\/characters\/0\/targetIds\/0/u],
    [{ locationIds: ['location:missing'] }, /可活动地点.*location:missing.*\/characters\/0\/locationIds\/0/u],
  ] as const)
    await expect.soft(submit(change)).rejects.toThrow(problem)
  expect((await autonomyBook(root)).config).toEqual(book.config)
  expect((await submit({})).config).toEqual({ characters: [role] })
  const fields = book.schema.properties!.characters!.items!.properties!
  expect(fields.interactions).toMatchObject({ uniqueItems: true })
  expect(fields.locationIds).toMatchObject({ minItems: 1, uniqueItems: true })
})

it('区分玩家专属交互触发与 NPC 执行权限，草稿和发布后都允许远处角色响应玩家认领', async () => {
  await createWorld(root, { title: '晨班', player: '访客', companion: '阿林', location: '门廊' })
  const { records } = worldRecords(root),
    scene = records.find(r => r.kind === 'scene')!,
    actor = records.find(r => r.id === npc)!
  saveRecord(root, { kind: 'location', id: 'location:other', base: null, values: { name: '茶水间' } })
  saveRecord(root, {
    kind: 'scene',
    id: scene.id,
    base: scene.values,
    values: { participantIds: ['character:player'] },
  })
  saveRecord(root, { kind: 'character', id: npc, base: actor.values, values: { initialLocationId: 'location:other' } })
  saveRecord(root, {
    kind: 'scene',
    id: 'scene:other',
    base: null,
    values: { lifecycle: 'active', locationId: 'location:other', participantIds: [npc] },
  })

  const row = {
    id: 'daily:verify',
    label: '核对登记',
    targetKind: 'self',
    allowNpc: true,
    when: { kind: 'always' },
    responders: 'none',
    effects: [{ kind: 'emit-observation', audience: 'self', text: '核对完毕' }],
  }
  const claim = {
    ...row,
    id: 'daily:claim',
    label: '认领证件',
    allowNpc: false,
    effects: [{ kind: 'emit-observation', audience: 'self', text: '证件在夹层里' }],
  }
  await editorCommand(root, {
    operation: 'interactions-draft-save',
    base: interactionsDraft(root).base,
    draft: { version: 1, interactions: [row, claim], travelLocks: [] },
  })
  const book = await saveAutonomy(root, { operation: 'autonomy-enable' })
  const role = {
    characterId: npc,
    triggers: [{ actionType: 'interact', definitionId: claim.id }],
    everyPlayerTurns: 1,
    opportunities: 1,
    locationIds: ['location:other'],
    interactions: [row.id],
  }
  const config = { characters: [role] }
  const choices = async (where: string) => {
    const ids = async (...rest: string[]) =>
      (await autonomyCandidates(where, { config, path: ['characters', '0', ...rest] })).options?.map(v => v.id)
    expect.soft(await ids('triggers', '0', 'definitionId')).toEqual(expect.arrayContaining([row.id, claim.id]))
    expect.soft(await ids('interactions', '0')).toContain(row.id)
    expect.soft(await ids('interactions', '0')).not.toContain(claim.id)
    expect.soft((await autonomyBook(where)).operations.map(v => v.id)).not.toContain(claim.id)
  }
  await choices(root)
  const request = { file: book.file, base: book.config }
  await expect(
    saveAutonomy(root, { ...request, config: { characters: [{ ...role, interactions: [claim.id] }] } }),
  ).rejects.toThrow(/daily:claim.+仅限玩家.+\/characters\/0\/interactions\/0/u)
  await expect(
    saveAutonomy(root, {
      ...request,
      config: { characters: [{ ...role, triggers: [{ actionType: 'interact', definitionId: 'daily:missing' }] }] },
    }),
  ).rejects.toThrow('自主触发交互无效')
  expect((await saveAutonomy(root, { ...request, config })).config).toEqual(config)
  const out = await exportProject(root, join(temp, 'out'))
  await choices(out.directory)
  const sim = await LensSimulation.open(out.directory)
  const controls = playerControls(sim, sim.playerId)
  try {
    const act = async (id: string) => {
      const offer = (await controls.view()).actions.find(a => op(a) === id)
      expect(offer).toBeDefined()
      return controls.step({ kind: 'action', action: offer!.action })
    }
    const unrelated = await act(row.id)
    expect(unrelated.error).toBeUndefined()
    expect(unrelated.modelInputs?.some(r => r.characterId === npc) ?? false).toBe(false)
    const step = await act(claim.id)
    expect(step.error).toBeUndefined()
    expect(step.modelInputs?.some(r => r.characterId === npc)).toBe(true)
    expect(JSON.stringify(step.modelInputs?.filter(r => r.characterId === npc))).not.toContain('证件在夹层里')
    expect((await sim.state()).debug).toMatchObject({ autonomy: { autonomousCalls: 1 } })
  } finally {
    await sim.close()
  }
  // A damaged working copy must never give an NPC a player-only permission
  // that is absent from the signed, published operation.
  const broken = join(out.directory, 'creator-interactions.json')
  writeFileSync(broken, '{')
  await choices(out.directory)
  expect((await autonomyBook(out.directory)).warning).toContain('草稿')
  expect(readFileSync(broken, 'utf8')).toBe('{')
})
