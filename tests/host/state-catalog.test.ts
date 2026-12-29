import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { describeState } from '@perspectra/sdk/contracts'
import { autonomyBook, saveAutonomy } from '../../apps/host/src/editor/autonomy.ts'
import { interactionsDraft, saveInteractionsDraft } from '../../apps/host/src/editor/interaction-script.ts'
import { knowledgeFields } from '../../apps/host/src/editor/knowledge-fields.ts'
import { capabilityContent } from '../../apps/host/src/editor/capability-content.ts'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { gameplayFile, interactionsFile } from '../../apps/host/src/editor/interaction-compiler.ts'
import { draftFolder, manifestFile } from '../../apps/host/src/editor/project.ts'
import { rulesFile } from '../../apps/host/src/editor/rule-source.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { packFixture } from '../support/pack-fixture.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'state-catalog-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const pack = join(root, 'pack')
  writeFixture(pack, 'porch-note')
  return { root, pack }
}
const phase = { key: 'phase', type: 'string', label: '时段', initial: '准备', options: ['准备', '结束'] }
function rule(pack: string, variable: typeof phase) {
  writeFileSync(join(pack, rulesFile), JSON.stringify({ variables: [variable], pacing: [], events: [] }))
}

it('lets an autonomous role consume a valid saved draft operation and trigger before first export', async () => {
  const { root, pack } = fixture()
  rule(pack, phase)
  const value = {
    version: 1,
    travelLocks: [],
    variables: [{ key: 'signed', label: '签名', type: 'boolean', initial: false }],
    interactions: [
      {
        id: 'fair:sign',
        label: '签名',
        targetKind: 'self',
        allowNpc: false,
        responders: 'none',
        when: { kind: 'always' },
        effects: [{ kind: 'set-world-var', ref: 'signed', value: true }],
      },
      {
        id: 'fair:visit',
        label: '探访',
        targetKind: 'self',
        allowNpc: true,
        responders: 'none',
        when: { kind: 'world', ref: 'phase', value: '准备' },
        effects: [],
      },
    ],
  }
  await saveInteractionsDraft(pack, { base: interactionsDraft(pack).base, draft: value })
  const book = await saveAutonomy(pack, { operation: 'autonomy-enable' })
  expect(book.operations.filter(row => row.id === 'fair:visit')).toHaveLength(1)
  expect(book.operations.map(row => row.id)).not.toContain('fair:sign')
  expect(book.statusKeys.map(row => row.id)).not.toContain('signed')
  expect((await projectCapabilities(pack)).entries.map(row => row.id)).toContain('state/signed')
  const config = {
    characters: [
      {
        characterId: 'character:companion',
        opportunities: 1,
        triggers: [{ statusKey: 'phase', from: '准备', to: '结束' }],
        locationIds: ['location:start'],
        interactions: ['fair:visit'],
      },
    ],
  }
  await saveAutonomy(pack, { file: book.file, base: book.config, config })
  const out = (await exportProject(pack, join(root, 'play'))).directory
  expect((await autonomyBook(out)).config).toEqual(config)
  const sim = await LensSimulation.open(out)
  await sim.close()
  writeFileSync(join(out, interactionsFile), '{broken')
  const repair = await autonomyBook(out)
  expect(repair.operations.filter(row => row.id === 'fair:visit')).toHaveLength(1)
  expect(repair.statusKeys.filter(row => row.id === 'phase')).toHaveLength(1)
  expect(repair.warning).toContain('沿用已发布的声明')
  expect(repair).not.toHaveProperty('allowUnknownStatus')
  const invalid = structuredClone(config)
  invalid.characters[0]!.triggers[0]!.statusKey = 'not-declared'
  await expect(saveAutonomy(out, { file: repair.file, base: repair.config, config: invalid })).rejects.toThrow(
    /未声明的状态/,
  )
}, 60000)

it('derives shared grants and import dependencies from the same plan before and after publication', async () => {
  const { root, pack } = fixture()
  rule(pack, phase)
  const consumer = {
    id: 'fair:open',
    label: '开幕',
    targetKind: 'self',
    allowNpc: false,
    responders: 'none',
    when: { kind: 'world', ref: 'phase', value: '准备' },
    effects: [{ kind: 'set-world-var', ref: 'phase', value: '结束' }],
  }
  const save = (directory: string, action: unknown) =>
    writeFileSync(
      join(directory, interactionsFile),
      JSON.stringify({ version: 1, interactions: [action], travelLocks: [] }),
    )
  save(pack, consumer)
  const published = (await exportProject(pack, join(root, 'published'))).directory
  for (const source of [pack, published]) {
    const { entries } = await projectCapabilities(source)
    const row = entries.filter(r => r.id === 'state/phase')
    expect(row).toHaveLength(1)
    expect(row[0]).toMatchObject({
      stateDefinition: { id: 'world.phase', owner: 'status', write: { proposers: ['pack-interactions'] } },
      stateReferences: [
        {
          moduleId: 'pack-interactions',
          version: 1,
          scope: 'world',
          key: 'phase',
          access: 'read-write',
          type: 'string',
        },
      ],
    })
  }
  save(published, { ...consumer, effects: [] })
  const changed = (await projectCapabilities(published)).entries.find(r => r.id === 'state/phase')
  expect(changed?.stateDefinition?.write).toMatchObject({ proposers: [] })
  expect(changed?.stateReferences).toMatchObject([{ key: 'phase', access: 'read' }])
})

it('overrides an exported managed declaration once in both the catalog and autonomy repair', async () => {
  const { root, pack } = fixture()
  rule(pack, phase)
  const { directory } = await exportProject(pack, join(root, 'published'))
  const changed = { ...phase, label: '校庆时段', initial: '开幕', options: ['开幕', '结束'] }
  rule(directory, changed)
  const book = await projectCapabilities(directory)
  expect(book.entries.filter(row => row.id === 'state/phase')).toMatchObject([
    {
      title: changed.label,
      source: { kind: 'draft' },
      stateDefinition: { id: 'world.phase', initial: { kind: 'literal', value: '开幕' }, read: { audience: 'known' } },
    },
  ])
  writeFileSync(join(directory, interactionsFile), '{broken')
  const { registry, status } = await capabilityContent(directory, { repairAutonomy: true })
  expect(registry.get('state', 'phase')?.title).toBe(changed.label)
  const { fields } = await knowledgeFields(directory)
  const phaseFields = fields.filter(field => field.path.join('/') === 'public/phase')
  expect(phaseFields).toMatchObject([{ type: 'string', choices: changed.options.map(value => ({ value })) }])
  expect(status.statuses.filter(row => row.key === 'phase')).toMatchObject([
    { label: changed.label, schema: { enum: changed.options } },
  ])
})

it('keeps the same managed interaction state through draft, export, CLI, and mounted runtime', async () => {
  const { root, pack } = fixture()
  const variable = { key: 'open', type: 'boolean', label: '开幕', initial: false }
  writeFileSync(
    join(pack, interactionsFile),
    JSON.stringify({
      version: 1,
      variables: [variable],
      travelLocks: [],
      interactions: [
        {
          id: 'fair:open',
          label: '开幕',
          targetKind: 'self',
          allowNpc: false,
          responders: 'none',
          when: { kind: 'world', ref: 'open', value: false },
          effects: [{ kind: 'set-world-var', ref: 'open', value: true }],
        },
      ],
    }),
  )
  const { directory } = await exportProject(pack, join(root, 'published'))
  const stateRef = { id: 'world.open', version: 1 }
  for (const source of [pack, directory]) {
    const book = await projectCapabilities(source)
    const entries = book.entries.filter(row => row.id === 'state/open')
    expect(entries).toMatchObject([
      { stateDefinition: { ...stateRef, owner: 'pack-interactions', initial: { kind: 'literal', value: false } } },
    ])
    expect(await runEditorCli(['capabilities', source, 'state/open'])).toMatchObject({ entries })
  }
  const sim = await LensSimulation.open(directory)
  try {
    const mounted = sim.previewRuntime.creatorInspection().runtimeCapabilities!.filter(row => row.id === 'state/open')
    expect(mounted).toMatchObject([{ stateRef }])
    expect(JSON.stringify(mounted)).not.toMatch(/schema|initial|stateDefinition/)
    expect(await sim.state()).not.toHaveProperty('runtimeCapabilities')
  } finally {
    await sim.close()
  }
})

it('retains a script’s declaration and import metadata without publishing schemas or evaluating initializers', async () => {
  const { pack } = fixture()
  const path = join(pack, manifestFile)
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  manifest.assetFiles.push(gameplayFile)
  manifest.scripts = { gameplay: { entry: gameplayFile } }
  writeFileSync(path, JSON.stringify(manifest))
  const imported = { scope: 'world', key: 'reward', type: 'string', version: 1, access: 'read-write' }
  writeFileSync(
    join(pack, gameplayFile),
    `module.exports={id:'fair:stall',version:'3',dataVersion:1,requiredServices:[],operations:[],configSchema:{type:'object',properties:{},additionalProperties:false},stateReferences:[${JSON.stringify(imported)}]}`,
  )
  writeFileSync(
    join(pack, 'scripts/status.js'),
    `globalThis.statusScript={
 definition:{statuses:[{key:'reward',label:'奖品',owner:'public',type:'string',schema:{type:'string',const:'hidden-constant'},activities:['read-note'],bar:true,proposers:['fair:stall']}],operations:[]},
 initialize(){throw new Error('hidden-initializer')}}`,
  )
  const { entries } = await projectCapabilities(pack)
  const row = entries.find(row => row.id === 'state/reward')
  expect(row).toMatchObject({
    signature: expect.any(String),
    stateDefinition: {
      id: 'world.reward',
      read: { audience: 'revealed', bar: true },
      write: { via: 'status', proposers: ['fair:stall'], activities: ['read-note'] },
      initial: { kind: 'initializer' },
    },
  })
  const script = entries.find(row => row.key === 'scripts/gameplay' && row.kind === 'plugin')
  expect(script).toMatchObject({ version: '3', stateReferences: [{ ...imported, moduleId: 'fair:stall' }] })
  expect(Object.isFrozen(script?.stateReferences?.[0])).toBe(true)
  expect(Object.isFrozen(row?.stateDefinition?.write)).toBe(true)
  expect(JSON.stringify(entries)).not.toMatch(/hidden-constant|hidden-initializer/)
})

it('attaches local and cognition metadata to their own capabilities, outside public status candidates', async () => {
  const { pack } = fixture()
  mkdirSync(join(pack, draftFolder), { recursive: true })
  const variable = { scope: 'private', key: 'ticket', label: '入场券', type: 'boolean', initial: false } as const
  writeFileSync(
    join(pack, draftFolder, 'fair.json'),
    JSON.stringify({
      key: 'fair',
      title: '校庆',
      opening: '',
      variables: [variable],
      choices: [{ id: 'admit', label: '验票', condition: { kind: 'always' }, speech: '', result: '完成', next: 'end' }],
    }),
  )
  const { registry, status } = await capabilityContent(pack)
  expect(registry.get('activity', 'fair')?.stateDefinitions).toEqual([
    describeState({ kind: 'local', activity: 'fair', variable }),
  ])
  expect(registry.get('setup', 'cognition')?.stateDefinitions).toEqual([describeState({ kind: 'relationship' })])
  expect(status.statuses.map(s => s.key)).not.toContain('ticket')
  expect(registry.get('state', 'ticket')).toBeUndefined()
  expect(registry.get('state', 'attitude')).toBeUndefined()
})
it('derives a single character definition from the mirrored native status provider', async () => {
  const { registry, status } = await capabilityContent(packFixture('hill-ruins'))
  expect(registry.list('state')).toHaveLength(status.statuses.length)
  for (const declaration of status.statuses) {
    const state = registry.get('state', declaration.key)?.stateDefinition
    expect(state?.ref).toEqual({ scope: declaration.owner === 'public' ? 'world' : 'character', key: declaration.key })
    expect(state?.type).toEqual(declaration.type)
  }
  expect(registry.list('state').filter(row => row.key === 'rpg-hp')).toMatchObject([
    {
      source: { id: 'official-rpg' },
      stateDefinition: { id: 'character.rpg-hp', read: { initialHolder: true }, initial: { kind: 'initializer' } },
    },
  ])
})
