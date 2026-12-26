import { packFixture } from '../../../tests/support/pack-fixture.ts'
import { officialPackPlugins, validatePackScript } from '../../../apps/host/src/official-pack-metadata.ts'
import { authoringValidators } from '../../../apps/host/src/pack-validation.ts'
import { writeFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createErrorEnvelope, interactionPackageDescription, WorldError } from '@perspectra/sdk/contracts'
import { executeWorldPackCli, parseWorldPackCliInvocation, worldPackCliErrorEnvelope } from './creator-cli.ts'
import { failWorldPackContract } from './diagnostics.ts'

const roots: string[] = []

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'world-pack-cli-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

function parsed(line: string): Record<string, unknown> {
  return JSON.parse(line) as Record<string, unknown>
}

const source = packFixture('hand-in-hand')
const installed: ReturnType<typeof interactionPackageDescription>[] = []

describe('World Pack creator CLI', () => {
  it.each([
    [['--help'], { command: 'help' }],
    [['help'], { command: 'help' }],
    [['validate', 'pack'], { command: 'validate', sourceDirectory: 'pack' }],
    [
      ['compile', 'pack', '--out', 'pack.json'],
      { command: 'compile', sourceDirectory: 'pack', outputPath: 'pack.json' },
    ],
    [['inspect', 'pack.json'], { command: 'inspect', compiledPackPath: 'pack.json' }],
    [['test', 'pack'], { command: 'test', sourceDirectory: 'pack' }],
    [
      ['activate', 'pack.json', '--data-dir', 'runtime'],
      { command: 'activate', compiledPackPath: 'pack.json', dataDirectory: 'runtime' },
    ],
  ] as const)('parses a supported command %#', (args, expected) => {
    expect(parseWorldPackCliInvocation(args)).toEqual(expected)
  })

  it.each(
    (
      [
        [],
        ['unknown'],
        ['init', '--profile', 'minimal', 'pack'],
        ['validate'],
        ['validate', 'pack', 'extra'],
        ['validate', ''],
        ['test'],
        ['test', ''],
        ['compile', 'pack', '--wrong', 'pack.json'],
        ['compile', '', '--out', 'pack.json'],
        ['inspect'],
        ['inspect', ''],
        ['activate', 'pack.json', '--wrong', 'runtime'],
        ['activate', '', '--data-dir', 'runtime'],
        ['activate', 'pack.json', '--data-dir', 'runtime', '--action-groups'],
        ['activate', 'pack.json', '--data-dir', 'runtime', '--interactions', 'catalog.json'],
      ] as readonly (readonly string[])[]
    ).map(args => [args] as const),
  )('rejects an unsupported command %#', args => {
    expect(() => parseWorldPackCliInvocation(args)).toThrow(TypeError)
  })

  it('explains the automated validation boundary in machine-readable help', async () => {
    expect(parsed(await executeWorldPackCli(['--help']))).toMatchObject({
      command: 'help',
      test: expect.stringContaining('assertionsExecuted is 0'),
      validation: expect.stringContaining('no full Host startup'),
      simulate: expect.stringContaining('worldpack simulate'),
    })
  })

  it('counts author, RPG and pack module status operations before opening a world', async () => {
    const root = await temporaryRoot()
    await cp(packFixture('rpg-pack'), root, { recursive: true })
    const script = join(root, 'scripts/status.js')
    const manifestPath = join(root, 'worldpack.source.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    const writeOperations = (count: number) =>
      writeFile(
        script,
        `globalThis.statusScript = { definition: { statuses: [], operations:
      Array.from({ length: ${count} }, (_, i) => ({ id: 'chapter-' + i, label: '章节 ' + i, schema: {type:'object', properties:{}, additionalProperties:false} }))
    }, initialize() { throw new Error('validation must not start the world') } }`,
      )
    const validate = () =>
      executeWorldPackCli(['validate', root], { ...authoringValidators(root), content: officialPackPlugins })

    // This RPG fixture generates seven operations, including unlock, join and leave.
    await writeOperations(121)
    await expect(validate()).resolves.toContain('"status":"valid"')
    await writeOperations(122)
    await expect(validate()).rejects.toThrow(
      /129 项，上限为 128 项.*scripts\/status\.js（122 个操作）.*rpg（7 个操作）/u,
    )

    // Removing RPG leaves all 128 slots to the authored script.
    delete manifest.plugins['official-rpg']
    await writeFile(manifestPath, JSON.stringify(manifest))
    await writeOperations(128)
    await expect(validate()).resolves.toContain('"status":"valid"')

    // The capability itself need not be installed to count the module's declared action.
    manifest.assetFiles.push('plugins.json', 'plugins/chapter.js')
    await writeFile(manifestPath, JSON.stringify(manifest))
    await mkdir(join(root, 'plugins'))
    await writeFile(
      join(root, 'plugins.json'),
      JSON.stringify({
        modules: [
          {
            id: 'chapter',
            entry: 'plugins/chapter.js',
            characters: ['character:player'],
            capabilities: [{ id: 'device', version: '1', config: {}, required: true }],
          },
        ],
      }),
    )
    await writeFile(
      join(root, 'plugins/chapter.js'),
      `globalThis.packPlugin = {definition: {statuses: [], actions: [
      {id: 'ring', label: '铃响', schema: {type:'object', properties:{}, additionalProperties:false}, capability:'device', method:'ring'}
    ]}}`,
    )
    await expect(validate()).rejects.toThrow(/129 项，上限为 128 项.*chapter（1 个操作）/u)
    await writeOperations(127)
    await expect(validate()).resolves.toContain('"status":"valid"')
    await writeFile(
      script,
      `globalThis.statusScript = { definition: { operations: [], statuses: Array.from({ length: 65 }, (_, i) => ({key: 's-' + i})) } }`,
    )
    await expect(validate()).rejects.toThrow('状态字段共 65 项，上限为 64 项')
    delete manifest.plugins['pack-scripts']
    await writeFile(manifestPath, JSON.stringify(manifest))
    await expect(validate()).resolves.toContain('"status":"valid"')
  })

  it('validates, compiles, inspects, and tests the current v5 Pack', async () => {
    const root = await temporaryRoot()
    const artifact = join(root, 'hand-in-hand.worldpack.json')
    expect(
      parsed(
        await executeWorldPackCli(['validate', source], {
          interactionPackages: installed,
          validateScript: validatePackScript,
          content: officialPackPlugins,
        }),
      ),
    ).toMatchObject({
      command: 'validate',
      status: 'valid',
      packId: 'pack:hand-in-hand',
    })
    expect(
      parsed(
        await executeWorldPackCli(['test', source], {
          interactionPackages: installed,
          validateScript: validatePackScript,
          content: officialPackPlugins,
        }),
      ),
    ).toMatchObject({
      command: 'test',
      report: { assertionIds: ['assertion:companion-knows-the-umbrella'] },
    })
    expect(
      parsed(
        await executeWorldPackCli(['compile', source, '--out', artifact], {
          interactionPackages: installed,
          validateScript: validatePackScript,
          content: officialPackPlugins,
        }),
      ),
    ).toMatchObject({ command: 'compile', status: 'compiled', outputPath: artifact })
    expect(parsed(await executeWorldPackCli(['inspect', artifact]))).toMatchObject({
      command: 'inspect',
      status: 'inspected',
      inspection: { packId: 'pack:hand-in-hand' },
    })
    expect(
      parsed(
        await executeWorldPackCli(['activate', artifact, '--data-dir', join(root, 'runtime')], {
          interactionImplementations: [],
        }),
      ),
    ).toMatchObject({ command: 'activate', status: 'activated' })
    await expect(executeWorldPackCli(['validate', source])).rejects.toThrow(
      /not installed|no common gameplay script validator/u,
    )

    const document = JSON.parse(await readFile(artifact, 'utf8')) as {
      compiledSchemaVersion: string
      content: { world: { title: string } }
    }
    document.compiledSchemaVersion = 'worldpack/v4'
    await writeFile(artifact, JSON.stringify(document))
    await expect(executeWorldPackCli(['inspect', artifact])).rejects.toThrow(/must be worldpack\/v5/u)
    document.compiledSchemaVersion = 'worldpack/v5'
    document.content.world.title = 'Tampered'
    await writeFile(artifact, JSON.stringify(document))
    await expect(executeWorldPackCli(['inspect', artifact])).rejects.toThrow(
      /does not match the compiled v5 envelope content/u,
    )
  })

  it('rejects an unknown source version and invalid UTF-8', async () => {
    const root = await temporaryRoot()
    const unknown = join(root, 'unknown')
    await cp(source, unknown, { recursive: true })
    const path = join(unknown, 'worldpack.source.json')
    const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    await writeFile(path, JSON.stringify({ ...manifest, sourceSchemaVersion: 'worldpack-source/v99' }))
    await expect(
      executeWorldPackCli(['validate', unknown], {
        interactionPackages: installed,
        validateScript: validatePackScript,
        content: officialPackPlugins,
      }),
    ).rejects.toThrow(/must be worldpack-source\/v5/u)

    const invalid = join(root, 'invalid.worldpack.json')
    await writeFile(invalid, new Uint8Array([0xc3, 0x28]))
    await expect(executeWorldPackCli(['inspect', invalid])).rejects.toThrow('valid UTF-8')
  })

  it('normalizes contract, world, usage and unexpected errors without leaking internals', () => {
    let contract: unknown
    try {
      failWorldPackContract(
        'PACK_REFERENCE_INVALID',
        'characters.json',
        '/0',
        'missing location',
        'declare the location first',
      )
    } catch (error: unknown) {
      contract = error
    }
    expect(worldPackCliErrorEnvelope(contract, ['validate'])).toMatchObject({
      schemaVersion: 1,
      errorCode: 'PACK_REFERENCE_INVALID',
      category: 'admission',
      message: 'missing location',
      correlationId: 'worldpack:validate',
      details: {
        diagnostics: [{ file: 'characters.json', jsonPointer: '/0', suggestion: 'declare the location first' }],
      },
    })
    const envelope = createErrorEnvelope({
      errorCode: 'PACK_VERSION_DIVERGED',
      category: 'admission',
      message: 'version conflict',
      retryable: false,
      correlationId: 'worldpack:activate',
    })
    expect(worldPackCliErrorEnvelope(new WorldError(envelope), ['activate'])).toBe(envelope)
    expect(worldPackCliErrorEnvelope(new TypeError('usage detail'), [])).toMatchObject({
      errorCode: 'INVALID_REQUEST',
      message: 'usage detail',
      correlationId: 'worldpack:unknown',
    })
    expect(worldPackCliErrorEnvelope(new Error('D:\\private\\internal.sqlite'), ['activate'])).toMatchObject({
      errorCode: 'INVALID_REQUEST',
      message: 'worldpack command failed',
    })
  })
})

describe('worldpack validate and rpg.json', () => {
  const rpgSource = packFixture('rpg-pack')
  const content = officialPackPlugins

  it('validate reports an rpg.json error with its JSON path', async () => {
    const root = await temporaryRoot()
    await cp(rpgSource, root, { recursive: true })
    const config = JSON.parse(await readFile(join(root, 'rpg.json'), 'utf8'))
    config.maps[0].exits[0].to = 'location:nowhere'
    await writeFile(join(root, 'rpg.json'), JSON.stringify(config))
    const failure = await executeWorldPackCli(['validate', root], { interactionPackages: installed, content }).then(
      () => undefined,
      (error: unknown) => error as Error,
    )
    expect(failure).toMatchObject({ code: 'PACK_COMPOSITION_INVALID' })
    expect(failure!.message).toMatch(/rpg\.json.*maps\[0\]\.exits\[0\]\.to/u)
    expect(worldPackCliErrorEnvelope(failure, ['validate', root]).message).toBe(failure!.message)
  })

  it('validates explicit selections and never silently ignores missing gameplay', async () => {
    const root = await temporaryRoot()
    await cp(rpgSource, root, { recursive: true })
    expect(
      parsed(await executeWorldPackCli(['validate', root], { interactionPackages: installed, content })),
    ).toMatchObject({ status: 'valid' })
    await expect(
      executeWorldPackCli(['validate', root], { interactionPackages: installed, content: [] }),
    ).rejects.toThrow('official-rpg')
    await writeFile(join(root, 'rpg.json'), '{')
    await expect(executeWorldPackCli(['validate', root], { interactionPackages: installed, content })).rejects.toThrow(
      'invalid JSON',
    )
    const manifest = JSON.parse(await readFile(join(root, 'worldpack.source.json'), 'utf8'))
    manifest.plugins = {}
    await writeFile(join(root, 'worldpack.source.json'), JSON.stringify(manifest))
    expect(
      parsed(await executeWorldPackCli(['validate', root], { interactionPackages: installed, content: [] })),
    ).toMatchObject({ status: 'valid' })
  })
})

describe('compiled v5 authoring snapshot', () => {
  it.each([512, 513])('uses the same merged location limit for every source command (%i)', async count => {
    const root = await temporaryRoot()
    await cp(source, root, { recursive: true })
    const manifestFile = join(root, 'worldpack.source.json')
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
    const { locations } = JSON.parse(await readFile(join(root, 'locations.json'), 'utf8'))
    manifest.locationFiles.push('second.json')
    await writeFile(manifestFile, JSON.stringify(manifest))
    await writeFile(
      join(root, 'second.json'),
      JSON.stringify({
        schemaVersion: 'worldpack-locations/v1',
        locations: Array.from({ length: count - locations.length }, (_, index) => ({
          locationId: 'location:extra-' + index,
          name: '房间' + index,
        })),
      }),
    )
    const artifact = join(root, 'worldpack.json')
    const results = await Promise.allSettled(
      [
        ['validate', root],
        ['compile', root, '--out', artifact],
        ['test', root],
      ].map(args => executeWorldPackCli(args, { content: officialPackPlugins, ...authoringValidators(root) })),
    )
    if (count === 512) {
      for (const result of results) expect(result).toMatchObject({ status: 'fulfilled' })
      await expect(executeWorldPackCli(['inspect', artifact])).resolves.toContain('"locationCount":512')
    } else {
      for (const result of results)
        expect(result).toMatchObject({
          status: 'rejected',
          reason: { message: expect.stringContaining('512 locations') },
        })
    }
  })

  it('reports the exact pack it validated when the author saves again during test', async () => {
    const root = await temporaryRoot()
    await cp(source, root, { recursive: true })
    const file = join(root, 'worldpack.source.json')
    const manifest = JSON.parse(await readFile(file, 'utf8'))
    let checkedHash: string | undefined
    const result = JSON.parse(
      await executeWorldPackCli(['test', root], {
        content: officialPackPlugins,
        validateScript: validatePackScript,
        validateStatus(pack) {
          checkedHash = pack.packHash
          manifest.plugins = { 'missing-plugin': {} }
          writeFileSync(file, JSON.stringify(manifest))
        },
      }),
    )
    expect(checkedHash).toBeDefined()
    await expect(executeWorldPackCli(['validate', root], { content: officialPackPlugins })).rejects.toThrow(
      'missing-plugin',
    )
    expect(result.report.packHash).toBe(checkedHash)
  })
})

it.each(['validate', 'compile', 'test'])(
  'rejects a later asset substituted while %s is checking the compiled snapshot',
  async command => {
    const root = await temporaryRoot()
    await cp(source, root, { recursive: true })
    const manifestFile = join(root, 'worldpack.source.json')
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
    const config = 'chapter.json',
      changed = join(root, config)
    manifest.plugins = { 'author-hook': {}, chapter: { config } }
    delete manifest.scripts
    manifest.assetFiles.push(config)
    await writeFile(manifestFile, JSON.stringify(manifest))
    await writeFile(changed, JSON.stringify({ chapter: 0 }))
    const artifact = join(root, 'compiled.json')
    const content = [
      {
        id: 'author-hook',
        version: '1',
        validateConfig: () => {
          // Simulate the editor publishing the next revision during an earlier validation.
          writeFileSync(changed, JSON.stringify({ chapter: 1 }))
          return []
        },
      },
      {
        id: 'chapter',
        version: '1',
        configSchema: { type: 'object', required: ['chapter'], properties: { chapter: { const: 1 } } },
      },
    ]
    const args = command === 'compile' ? [command, root, '--out', artifact] : [command, root]
    await expect(executeWorldPackCli(args, { content })).rejects.toThrow(/chapter/u)
    expect(JSON.parse(await readFile(changed, 'utf8'))).toEqual({ chapter: 1 })
    await expect(readFile(artifact)).rejects.toMatchObject({ code: 'ENOENT' })
    // A fresh compilation sees the edited asset and accepts it normally.
    await expect(executeWorldPackCli(args, { content })).resolves.toContain('"command":"' + command + '"')
  },
)
