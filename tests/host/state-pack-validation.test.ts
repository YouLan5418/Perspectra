import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import { knowledgeSchema } from '../../packages/world-pack/src/editor-knowledge.ts'
import { saveKnowledge } from '../../apps/host/src/editor/knowledge.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { validateInstalledPack } from '../../apps/host/src/pack-validation.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'

const flag = { scope: 'world', key: 'open', type: 'boolean', access: 'read', version: 1 }
function pack(ref: object, proposers: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'campus-script-links-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  writeFixture(root, 'porch-note')
  const path = join(root, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  const entry = 'scripts/gameplay.cjs'
  manifest.assetFiles.push(entry)
  manifest.scripts = { gameplay: { entry } }
  writeFileSync(path, JSON.stringify(manifest))
  writeFileSync(
    join(root, 'scripts/status.js'),
    `globalThis.statusScript={
 definition:{statuses:[{key:'open',label:'校庆',owner:'public',type:'boolean',alwaysKnown:true,proposers:${JSON.stringify(proposers)}}],operations:[]},
 initialize(ids){return {public:{open:false},characters:Object.fromEntries(ids.map(id=>[id,{}]))}}}`,
  )
  writeFileSync(
    join(root, entry),
    `module.exports={id:'campus:stall',version:'1',dataVersion:1,requiredServices:[],operations:[],
 configSchema:{type:'object',properties:{},additionalProperties:false},stateReferences:[${JSON.stringify(ref)}]}`,
  )
  return root
}
it.each([
  { ...flag, key: 'lost' },
  { ...flag, type: 'string' },
  { ...flag, scope: 'character' },
  { ...flag, access: 'propose' },
  { ...flag, version: 2 },
])('rejects managed-script reference %# in both authoring validation and Host startup', async ref => {
  const root = pack(ref)
  await expect(validateInstalledPack(root, [])).rejects.toThrow(/GAMEPLAY_STATE_REFERENCE.*campus:stall/)
  await expect(LensSimulation.open(root)).rejects.toThrow(/GAMEPLAY_STATE_REFERENCE.*campus:stall/)
})
it('accepts an owner-approved write without running its initializer during authoring', async () => {
  const root = pack({ ...flag, access: 'propose' }, ['campus:stall'])
  const file = join(root, 'scripts/status.js')
  const source = readFileSync(file, 'utf8')
  writeFileSync(file, source.replace('initialize(ids){', 'initialize(ids){throw new Error("Do not evaluate");'))
  await validateInstalledPack(root, [])
  writeFileSync(file, source)
  const sim = await LensSimulation.open(root)
  try {
    expect(await sim.statusTruth()).toMatchObject({ public: { open: false } })
  } finally {
    await sim.close()
  }
})

it('reports declared gameplay imports even when the rest of a handwritten script is opaque', async () => {
  const root = pack({ ...flag, access: 'read-write' }, ['campus:stall'])
  const report = await editorCommand(root, {
    operation: 'state-references',
    kind: 'world',
    id: 'open',
    action: 'delete',
  })
  expect(report).toMatchObject({
    stateId: 'world.open',
    defined: true,
    references: expect.arrayContaining(
      ['read', 'propose'].map(access =>
        expect.objectContaining({
          section: 'module',
          id: 'campus:stall',
          source: 'scripts/gameplay.cjs',
          access,
        }),
      ),
    ),
    unresolved: expect.arrayContaining([expect.objectContaining({ source: 'scripts/gameplay.cjs' })]),
    impact: { blocked: true, requiresReview: true },
  })
})

it('distinguishes character declarations and owner-specific assertions from identically named world lookups', async () => {
  const root = pack({ ...flag, scope: 'character' })
  writeFileSync(
    join(root, 'scripts/status.js'),
    `globalThis.statusScript={
    definition:{statuses:[{key:'open',label:'已领票',owner:'character',type:'boolean',alwaysKnown:false}],operations:[]},
    initialize(){throw new Error('must not run initializer for references')}}`,
  )
  const file = join(root, 'worldpack.source.json')
  const source = JSON.parse(readFileSync(file, 'utf8'))
  source.plugins['official-autonomy'] = { config: 'booth-roles.json' }
  source.assetFiles.push('booth-roles.json')
  writeFileSync(file, JSON.stringify(source))
  const actor = 'character:companion'
  writeFileSync(
    join(root, 'booth-roles.json'),
    JSON.stringify({
      characters: [
        {
          characterId: actor,
          locationIds: ['location:start'],
          opportunities: 1,
          interactions: [],
          triggers: [{ statusKey: 'open', to: true }],
        },
      ],
    }),
  )
  mkdirSync(join(root, 'creator-tests'))
  writeFileSync(
    join(root, 'creator-tests', 'gate.json'),
    JSON.stringify({
      title: '验票',
      start: { status: { characters: { [actor]: { open: false } } } },
      steps: [{ expect: { status: { [actor + '.open']: true } } }],
    }),
  )
  for (const [name, path] of [
    ['own', ['self', 'open']],
    ['other', ['characters', actor, 'open']],
    ['known', ['knownStatus', null, 'key']],
  ] as const) {
    saveKnowledge(root, {
      base: null,
      row: {
        documentId: 'document:' + name,
        text: '票根',
        usage: 'world_context',
        audience: 'public',
        characterIds: [],
        delivery: {
          constant: false,
          priority: 1,
          keywords: ['票'],
          when: knowledgeSchema({
            match: 'one',
            terms: [{ comparison: 'eq', path: [...path], value: name === 'known' ? 'open' : true }],
          }),
        },
      },
    })
  }
  const request = { kind: 'character', id: 'open', action: 'rename', newId: 'ticket' }
  const report = await editorCommand(root, { operation: 'state-references', ...request })
  const requestPath = join(root, 'refs.json')
  writeFileSync(requestPath, JSON.stringify(request))
  expect(await runEditorCli(['state-references', root, requestPath])).toEqual(report)
  expect(report).toMatchObject({
    stateId: 'character.open',
    defined: true,
    references: expect.arrayContaining([
      expect.objectContaining({ section: 'module', id: 'campus:stall', access: 'read' }),
      expect.objectContaining({ section: 'autonomy', id: actor, access: 'trigger' }),
      expect.objectContaining({ section: 'knowledge', id: 'document:own', access: 'read' }),
      expect.objectContaining({ section: 'knowledge', id: 'document:other', access: 'read' }),
      expect.objectContaining({ section: 'knowledge', id: 'document:known', access: 'read' }),
      expect.objectContaining({ section: 'test', path: 'start/status/characters/' + actor + '/open' }),
      expect.objectContaining({ section: 'test', path: 'steps/0/expect/status/' + actor + '.open' }),
    ]),
    impact: { blocked: true, requiresReview: true },
  })
  expect(await editorCommand(root, { operation: 'state-references', kind: 'world', id: 'open' })).toMatchObject({
    stateId: 'world.open',
    defined: false,
    references: [],
  })
  expect(JSON.stringify(report)).not.toMatch(/must not run initializer|\btrueValue\b/)
})
