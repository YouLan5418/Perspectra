import { Context } from '@deepseek-ai/cordis'
import { nativeGameplay, type ActivityHooks, type ContentGenerator } from '@perspectra/sdk'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { OperationRegistry } from '../../../apps/host/src/gameplay/operation-registry.ts'
import { HostCapabilities } from '../../../apps/host/src/host-capabilities.ts'
import { assembleRoleplay } from '../../../apps/host/src/official-bundle.ts'
import { PLUGIN_SET_FILE, readPluginSet } from '../../../apps/host/src/runtime/plugin-set.ts'
import { WorldHostRuntime } from '../../../apps/host/src/runtime/world-runtime.ts'
import { exportStoryNode, importStoryNode } from '../../../apps/host/src/story-share.ts'
import { frozenInteractionWorld } from '../../fixtures/frozen-interaction-world.ts'
import { writeFixture } from '../../fixtures/world-source.ts'
import { fakeModels, startFakeProvider } from '../../support/fake-provider.ts'
import { fieldStudyFixture } from '../../support/field-study.ts'
import { investigationFixture } from '../../support/investigation-fixture.ts'

const reference = {
  activityKey: 'field-study',
  id: 'record',
  operation: { id: 'investigation:search', version: 1 },
  mode: 'bind',
  requiresTurn: true,
  phases: ['searching'],
}
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const write = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value))

async function fixture({ root, pack, data }: ReturnType<typeof fieldStudyFixture>) {
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const provider = await startFakeProvider('openai', () => ({ tool: { decision: 'abstain' } }))
  onTestFinished(provider.close)
  const open = (options: Partial<Parameters<typeof WorldHostRuntime.create>[0]> = {}) =>
    WorldHostRuntime.create({
      dataDirectory: data,
      packPath: pack,
      models: fakeModels(provider.endpoint),
      timeoutMs: 5000,
      ...options,
    })
  return { open, record: join(data, PLUGIN_SET_FILE), root, data, pack }
}

it('leaves the old plugin record shape untouched in a world without operation bindings', async () => {
  const { open, record } = await fixture(investigationFixture())
  await (await open()).close()
  expect(json(record)).not.toHaveProperty('operationBindings')
  await (await open()).close()
  expect(json(record)).not.toHaveProperty('operationBindings')
})

it('opens a pre-registry script save without rewriting its event prefix', async () => {
  const { open, record } = await fixture(fieldStudyFixture())
  const world = await open()
  const head = await world
    .state()
    .then(state => state.debug.headSeq)
    .finally(() => world.close())
  const saved = json(record)
  delete saved.operationBindings
  write(record, saved)
  const reopened = await open()
  try {
    expect((await reopened.state()).debug.headSeq).toBe(head)
  } finally {
    await reopened.close()
  }
})

it('saves script bindings even when the activity does not belong to a content generator', async () => {
  const { open, record } = await fixture(fieldStudyFixture())
  await (await open()).close()
  expect(json(record).operationBindings).toEqual([reference])
})

it.each([
  ['duplicate alias', [reference, { ...reference, operation: { id: 'other:search', version: 1 } }]],
  ['duplicate target', [reference, { ...reference, id: 'other' }]],
  ['invalid version', [{ ...reference, operation: { id: reference.operation.id, version: 0 } }]],
] as const)('rejects a damaged binding record with %s', (_, operationBindings) => {
  const root = mkdtempSync(join(tmpdir(), 'binding-record-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  write(join(root, PLUGIN_SET_FILE), { seams: {}, operationBindings })
  expect(() => readPluginSet(root)).toThrow('插件数据兼容记录损坏')
})

it.each([
  ['operation version', { operation: { ...reference.operation, version: 2 } }],
  ['phase', { phases: ['other'] }],
  ['turn', { requiresTurn: false }],
  ['settlement', { mode: 'allow' }],
] as const)('refuses changed %s on reopen without replacing the saved reference', async (_, patch) => {
  const { open, record } = await fixture(fieldStudyFixture())
  await (await open()).close()
  const saved = { ...json(record), operationBindings: [{ ...reference, ...patch }] }
  write(record, saved)
  await expect(open().then(world => world.close())).rejects.toThrow(/field-study.*record/u)
  expect(json(record)).toEqual(saved)
})

// Keep the compiled pack identical while the installed generator changes.
function journal(version: number, action?: string, extra = false) {
  const generator: ContentGenerator = {
    id: 'journal',
    version: String(version),
    dataVersion: version,
    supportedDataVersions: version === 1 ? [1] : [1, 2],
    configFile: 'journal.json',
    generate() {
      const activity: ActivityHooks = {
        definition: {
          title: '记录',
          npcIds: [],
          operations: [],
          bindings: action
            ? [
                {
                  id: 'record',
                  operation: { id: action, version: 1 },
                  label: version === 1 ? '查找' : '搜查',
                  mode: 'allow',
                  phases: version === 1 ? ['waiting', 'searching'] : ['searching', 'waiting'],
                },
                ...(extra
                  ? [{ id: 'configure', operation: { id: 'investigation:set-enabled', version: 1 }, mode: 'allow' }]
                  : []),
              ]
            : [],
        },
        phases: ['waiting', 'searching'],
        initialize: ({ playerId }) => ({
          active: true,
          turn: String(playerId),
          round: 1,
          phase: 'searching',
          public: {},
          private: { [String(playerId)]: {} },
          internal: {},
        }),
        policy: () => ({
          speech: 'free',
          speechChoices: [],
          narration: false,
          move: false,
          interactions: [],
          operations: [],
        }),
        resolve: () => ({}),
        schedule: () => ({ kind: 'wait' }),
        onOutcome: () => ({ kind: 'wait' }),
      }
      const activities = [{ key: 'journal', activity }]
      return {
        activities,
        gameplay: [nativeGameplay({ id: 'journal', version: String(version), dataVersion: 1, activities })],
      }
    },
  }
  return { composition: assembleRoleplay({ content: [generator] }) }
}

async function journalFixture() {
  const f = await fixture(investigationFixture())
  const source = join(f.pack, 'worldpack.source.json')
  const manifest = json(source)
  manifest.assetFiles.push('journal.json')
  manifest.plugins.journal = {}
  write(source, manifest)
  write(join(f.pack, 'journal.json'), {})
  await (await f.open(journal(1, reference.operation.id))).close()
  return f
}

it('coalesces native mirrors and tolerates reordered phases, relabeling and compatible plugin upgrades', async () => {
  const { open, record } = await journalFixture()
  await (await open(journal(2, reference.operation.id))).close()
  const saved = json(record)
  expect(saved.gameplayData.journal.dataVersion).toBe(1)
  expect(saved.operationBindings).toEqual([
    {
      activityKey: 'journal',
      id: 'record',
      operation: reference.operation,
      mode: 'allow',
      phases: ['searching', 'waiting'],
    },
  ])
})

it('retains previous references and records compatible additions in stable alias order', async () => {
  const { open, record } = await journalFixture()
  await (await open(journal(2, reference.operation.id, true))).close()
  expect(json(record).operationBindings).toMatchObject([
    { activityKey: 'journal', id: 'configure', operation: { id: 'investigation:set-enabled', version: 1 } },
    { activityKey: 'journal', id: 'record', operation: reference.operation },
  ])
  await expect(open(journal(2, reference.operation.id)).then(world => world.close())).rejects.toThrow(
    /journal.*configure/u,
  )
})

it.each([
  ['missing operation', 'investigation:search', 'investigation:missing', 'GAMEPLAY_BINDING_OPERATION_MISSING'],
  ['missing version', 'version: 1', 'version: 2', 'GAMEPLAY_BINDING_OPERATION_MISSING'],
  ['incompatible scope', "mode: 'bind'", "mode: 'grant'", 'GAMEPLAY_BINDING_SCOPE'],
] as const)('fails before Genesis on %s', async (_, before, after, code) => {
  const { open, data, pack, record } = await fixture(fieldStudyFixture())
  const path = join(pack, 'scripts/activities/field-study.js')
  const source = readFileSync(path, 'utf8')
  writeFileSync(path, source.replace(before, after))
  await expect(open().then(world => world.close())).rejects.toThrow(code)
  expect(existsSync(record)).toBe(false)
  expect(existsSync(join(data, 'world.sqlite'))).toBe(false)
})

it.each([undefined, 'investigation:set-enabled'])(
  'refuses a removed or redirected native binding (%s)',
  async action => {
    const { open, record } = await journalFixture()
    const before = json(record)
    await expect(open(journal(2, action)).then(world => world.close())).rejects.toThrow(/journal.*record/u)
    expect(json(record)).toEqual(before)
  },
)

it('checks script bindings before publishing an imported story and accepts an unchanged snapshot', async () => {
  const { root, data, pack, open } = await fixture(fieldStudyFixture())
  const world = await open({ storyNodes: true })
  const node = await world.saveNode('勘查').finally(() => world.close())
  const archive = join(root, 'study.perspectra-story')
  await exportStoryNode(data, node.id, archive, pack)
  const receiver = join(root, 'receiver')
  await importStoryNode(archive, receiver, pack, node.packHash)
  const before = readdirSync(receiver)
  const shared = json(archive)
  const saved = JSON.parse(Buffer.from(shared.files[PLUGIN_SET_FILE], 'base64').toString('utf8'))
  saved.operationBindings = [{ ...reference, operation: { id: 'investigation:set-enabled', version: 1 } }]
  shared.files[PLUGIN_SET_FILE] = Buffer.from(JSON.stringify(saved)).toString('base64')
  write(archive, shared)
  await expect(importStoryNode(archive, receiver, pack, node.packHash)).rejects.toThrow(/field-study.*record/u)
  expect(readdirSync(receiver)).toEqual(before)
})

it('rejects a binding to a queued external capability before attaching devices or committing Genesis', async () => {
  const root = mkdtempSync(join(tmpdir(), 'binding-external-'))
  const { open, pack, data, record } = await fixture({ root, pack: join(root, 'pack'), data: join(root, 'save') })
  writeFixture(pack, 'plugin-capabilities-demo')
  const source = join(pack, 'worldpack.source.json')
  const manifest = json(source)
  manifest.assetFiles.push('scripts/activity.js')
  manifest.plugins['pack-scripts'] = {}
  write(source, manifest)
  mkdirSync(join(pack, 'scripts'), { recursive: true })
  writeFileSync(
    join(pack, 'scripts/activity.js'),
    readFileSync('examples/gameplay/field-study.js', 'utf8')
      .replaceAll('character:cheng', 'character:companion')
      .replaceAll(reference.operation.id, 'status:greetings-queue'),
  )
  const path = join(pack, 'plugins.json')
  const declaration = json(path)
  declaration.modules[0].capabilities[0].asyncReceipts = [{ method: 'queue', wakeCharacter: true }]
  write(path, declaration)
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
  })
  const capabilities = new HostCapabilities(ctx)
  const attach = vi.spyOn(capabilities, 'attach')
  const method = { arguments: { type: 'object' }, result: { type: 'object' }, effect: 'external' } as const
  capabilities.register({
    id: 'demo-device',
    version: '0.1.0',
    methods: { confirm: method, queue: method },
    open: async () => ({ invoke: async () => ({ completion: 'queued', data: {} }), close: async () => {} }),
  })
  await expect(open({ capabilities }).then(world => world.close())).rejects.toThrow(
    'GAMEPLAY_BINDING_EXTERNAL_SETTLEMENT',
  )
  expect(attach).not.toHaveBeenCalled()
  expect(existsSync(record)).toBe(false)
  expect(existsSync(join(data, 'world.sqlite'))).toBe(false)
})

it('checks a script against generated targets on import while allowing tool-only presentation updates', async () => {
  const { root, data, pack, open } = await fixture(fieldStudyFixture())
  const path = join(pack, 'scripts/activities/field-study.js')
  writeFileSync(path, readFileSync(path, 'utf8').replaceAll(reference.operation.id, 'study:search'))
  const source = join(pack, 'worldpack.source.json')
  const manifest = json(source)
  manifest.assetFiles.push('study.json')
  manifest.plugins.study = {}
  write(source, manifest)
  write(join(pack, 'study.json'), {})
  const installed = (variant: 'original' | 'renamed' | 'missing' | 'scoped') =>
    assembleRoleplay({
      content: [
        {
          id: 'study',
          version: '1',
          dataVersion: 1,
          configFile: 'study.json',
          generate: () => ({
            gameplay: [
              {
                ...nativeGameplay({ id: 'study', version: '1', dataVersion: 1, activities: [] }),
                operations:
                  variant === 'missing'
                    ? []
                    : [
                        {
                          id: 'study:search',
                          ...(variant === 'scoped'
                            ? { availability: { scope: 'activity', access: 'participant' } as const }
                            : {}),
                          tool: { presentation: 'native', name: variant === 'renamed' ? 'study_search' : 'search' },
                          argumentSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
                          resultSchema: { type: 'string' },
                          resolve: () => ({ status: 'accepted', outcome: 'found', effects: [] }),
                        },
                      ],
              },
            ],
          }),
        },
      ],
    })
  const composition = installed('original')
  const world = await open({ storyNodes: true, composition })
  const node = await world.saveNode('勘查').finally(() => world.close())
  const archive = join(root, 'study.perspectra-story')
  await exportStoryNode(data, node.id, archive, pack, composition)
  const receiver = join(root, 'receiver')
  const receive = (variant: Parameters<typeof installed>[0]) =>
    importStoryNode(archive, receiver, pack, node.packHash, installed(variant))
  await receive('renamed')
  const before = readdirSync(receiver)
  await expect(receive('missing')).rejects.toThrow('GAMEPLAY_BINDING_OPERATION_MISSING')
  await expect(receive('scoped')).rejects.toThrow('GAMEPLAY_BINDING_SCOPE')
  expect(readdirSync(receiver)).toEqual(before)
})

it('defers historical status and communication delegates only in a read-only story snapshot', () => {
  const registry = new OperationRegistry(frozenInteractionWorld().manifest)
  try {
    for (const id of ['status:legacy', 'experiment:message']) {
      const row = { id: 'record', mode: 'allow', operation: { id, version: 1 } } as const
      expect(() => registry.preflightBindings([row], [], 'snapshot')).not.toThrow()
      if (!registry.known(id))
        expect(() => registry.preflightBindings([row], [])).toThrow('GAMEPLAY_BINDING_OPERATION_MISSING')
    }
  } finally {
    registry.dispose()
  }
})
