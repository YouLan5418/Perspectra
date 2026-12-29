import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  brandId,
  canonicalizeWorldJson,
  createErrorEnvelope,
  deterministicId,
  type InteractionPackageDescription,
  type InteractionPackageImplementation,
  WorldError,
  type ErrorEnvelope,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import {
  adaptCompiledWorldPack,
  canonicalCompiledWorldPackBytes,
  compileWorldPackSource,
  WorldPackInspector,
  compiledTestReport,
  readCompiledPack,
} from './tooling.ts'
import type { CompiledWorldPackV5 } from './contracts.ts'
import { WorldPackContractError } from './diagnostics.ts'
import { PackCompositionError, validatePackComposition, type PackPluginDescriptor } from './composition.ts'
import { worldPackErrorCode } from './schema.ts'
import { rawHash } from './asset-hash.ts'

export type WorldPackCliInvocation =
  | { readonly command: 'help' }
  | { readonly command: 'validate'; readonly sourceDirectory: string }
  | { readonly command: 'compile'; readonly sourceDirectory: string; readonly outputPath: string }
  | { readonly command: 'inspect'; readonly compiledPackPath: string }
  | { readonly command: 'test'; readonly sourceDirectory: string }
  | { readonly command: 'activate'; readonly compiledPackPath: string; readonly dataDirectory: string }

const USAGE =
  'usage: worldpack --help | --version | validate <dir> | compile <dir> --out <worldpack.json> | inspect <worldpack.json> | test <dir> | activate <worldpack.json> --data-dir <dir> | preset validate <file> [--pack] | editor <command> | simulate <dir> <scenario.json> | debug <command> | accept <export-dir> <manifest.json> [--only <case-id> ...] | catalog | excerpt'

function value(value: string | undefined, name: string): string {
  if (value === undefined || value.length === 0) throw new TypeError(`${name} is required; ${USAGE}`)
  return value
}

export function parseWorldPackCliInvocation(args: readonly string[]): WorldPackCliInvocation {
  const command = args[0]
  if ((command === 'help' || command === '--help' || command === '-h') && args.length === 1) {
    return { command: 'help' }
  }
  if ((command === 'validate' || command === 'test') && args.length === 2) {
    return { command, sourceDirectory: value(args[1], 'source directory') }
  }
  if (command === 'compile' && args.length === 4 && args[2] === '--out') {
    return { command, sourceDirectory: value(args[1], 'source directory'), outputPath: value(args[3], 'output path') }
  }
  if (command === 'inspect' && args.length === 2) {
    return { command, compiledPackPath: value(args[1], 'compiled Pack path') }
  }
  if (command === 'activate' && args.length === 4 && args[2] === '--data-dir') {
    return {
      command,
      compiledPackPath: value(args[1], 'compiled Pack path'),
      dataDirectory: value(args[3], 'data directory'),
    }
  }
  throw new TypeError(USAGE)
}

function output(value: WorldJsonObject): string {
  return `${new TextDecoder().decode(canonicalizeWorldJson(value))}\n`
}

function localAddress(packId: string, packVersion: string) {
  return {
    tenantId: brandId('tenant:local-world-pack', 'TenantId'),
    worldId: brandId(`world:${deterministicId('local-world-pack', { packId, packVersion })}`, 'WorldId'),
    branchId: brandId('branch:main', 'BranchId'),
  }
}

async function activate(
  compiledPackPath: string,
  dataDirectoryInput: string,
  interactionPackages: readonly InteractionPackageImplementation[] = [],
): Promise<WorldJsonObject> {
  const pack = await readCompiledPack(compiledPackPath)
  const dataDirectory = resolve(dataDirectoryInput)
  const databaseDirectory = join(dataDirectory, 'data')
  await mkdir(databaseDirectory, { recursive: true })
  const paths = {
    worldPath: join(databaseDirectory, 'world.sqlite'),
    sessionPath: join(databaseDirectory, 'session.sqlite'),
    memoryPath: join(databaseDirectory, 'memory.sqlite'),
  }
  const address = localAddress(pack.packId, pack.packVersion)
  const compiled = adaptCompiledWorldPack(pack, {
    address,
    principalId: 'principal:local-player',
    sessionId: brandId('session:local-player', 'SessionId'),
  })
  const { WorldApplication } = await import('@perspectra/core')
  const application = new WorldApplication({ ...paths, interactionPackages })
  try {
    const result = application.activate(compiled)
    return {
      command: 'activate',
      status: result.status,
      address,
      manifestHash: compiled.manifestHash,
      dataDirectory,
      ...paths,
    }
  } finally {
    await application.close()
  }
}

/**
 * The Host's installed interaction packages, which a `worldpack-source/v5` Pack selects from. They are a
 * parameter rather than a constant because only the Host knows what it installs: this library compiles a
 * selection against whatever it is handed, and the process entry hands it the default install.
 */
export interface WorldPackCliOptions {
  readonly interactionPackages?: readonly InteractionPackageDescription[]
  /** Executable install for activate; compile and validate need only the descriptions above. */
  readonly interactionImplementations?: readonly InteractionPackageImplementation[]
  /** Installed plugin metadata and pure validators. Missing selected plugins fail closed.
   * The library validates configuration only. The Host may project authorized pure
   * declarations in callbacks before writing output. No runtime provider is opened. */
  readonly content?: readonly PackPluginDescriptor[]
  readonly validateStatus?: (pack: CompiledWorldPackV5, read: (file: string) => string) => void
  readonly validateScript?: (source: string, config: WorldJsonObject, pack: CompiledWorldPackV5) => void
}

export function validatePackAuthoring(
  pack: CompiledWorldPackV5,
  read: (file: string) => string,
  options: WorldPackCliOptions,
): void {
  const assets = new Map(pack.assets.map(asset => [asset.path, asset]))
  const readCompiledAsset = (file: string) => {
    const lock = assets.get(file)
    if (!lock) throw new TypeError('Undeclared authoring asset: ' + file)
    const text = read(file)
    if (Buffer.byteLength(text) !== lock.size || rawHash(text) !== lock.contentHash)
      throw new TypeError('Authoring asset changed during validation: ' + file)
    return text
  }
  validatePackComposition(pack, options.content ?? [], readCompiledAsset)
  options.validateStatus?.(pack, readCompiledAsset)
  if (pack.scripts?.gameplay) {
    if (!options.validateScript) throw new TypeError('This entry has no common gameplay script validator')
    options.validateScript(readCompiledAsset(pack.scripts.gameplay.entry), pack.scripts.gameplay.config ?? {}, pack)
  }
}

function pendingHostRequirements(pack: CompiledWorldPackV5): WorldJsonObject {
  return Object.keys(pack.services ?? {}).length
    ? { runtimeValidation: 'pending-host-selection', requiredServices: { ...pack.services } }
    : {}
}

/** Execute one local creator command and return one canonical JSON line. */
export async function executeWorldPackCli(args: readonly string[], options: WorldPackCliOptions = {}): Promise<string> {
  const invocation = parseWorldPackCliInvocation(args)
  if (invocation.command === 'help') {
    return output({
      command: 'help',
      excerpt: 'worldpack excerpt --help: export a committed story excerpt to a new local Markdown or JSON file.',
      catalog:
        'worldpack catalog list | worldpack catalog detail <id> | worldpack catalog definitions | worldpack catalog docs | worldpack catalog coverage | worldpack catalog check <previous.json> for bundled declarations. Use editor capabilities for a project.',
      editor:
        'worldpack editor --help covers authoring and playtests. Use editor capabilities, capability-docs, capability-report and capability-check for project declarations. Use editor assistant-capabilities <pack> for a compact read-only query.',
      usage: USAGE,
      output: 'One JSON line on stdout on success; ErrorEnvelope JSON on stderr and exit code 1 on failure.',
      validation:
        'Source schema, references, assets, installed selection and composed status limits; no full Host startup.',
      test: 'Compile and adapt only; assertionsExecuted is 0. No model calls or gameplay acceptance.',
      activate: 'Initialize local databases only; does not start the game Host or load Host-side extensions.',
      presets:
        'preset validate <file> accepts native library exchanges; --pack requires a bare RolePreset. Checks fields, macros and regex syntax, not style quality.',
      accept:
        'worldpack accept <export-dir> <manifest.json> [--only <case-id> ...]: 0 selected checks passed, 1 input/Host error, 2 acceptance failed. Only a full run can pass delivery.',
      debug:
        'worldpack debug --help lists the public JSON Schemas and commands for stepping, recording and replaying isolated Host tests. Use debug serve --editor to share a session with the workbench.',
      simulate:
        'worldpack simulate <dir> <scenario.json>: run gameplay assertions in the Host using a scripted model. A failed scenario exits with code 2.',
    })
  }
  if (invocation.command === 'validate' || invocation.command === 'compile' || invocation.command === 'test') {
    const pack = await compileWorldPackSource(invocation.sourceDirectory, options.interactionPackages)
    validatePackAuthoring(pack, file => readFileSync(join(invocation.sourceDirectory, file), 'utf8'), options)
    const requirements = pendingHostRequirements(pack)
    if (invocation.command === 'test')
      return output({ command: 'test', ...requirements, report: compiledTestReport(pack) })
    const identity = { packId: pack.packId, packVersion: pack.packVersion, packHash: pack.packHash }
    if (invocation.command === 'validate')
      return output({ command: 'validate', status: 'valid', ...requirements, ...identity })
    const outputPath = resolve(invocation.outputPath)
    await mkdir(dirname(outputPath), { recursive: true })
    await writeFile(outputPath, canonicalCompiledWorldPackBytes(pack))
    return output({
      command: 'compile',
      status: 'compiled',
      ...requirements,
      outputPath,
      ...identity,
    })
  }
  if (invocation.command === 'inspect') {
    return output({
      command: 'inspect',
      status: 'inspected',
      inspection: await new WorldPackInspector().inspect(invocation.compiledPackPath),
    })
  }
  return output(
    await activate(invocation.compiledPackPath, invocation.dataDirectory, options.interactionImplementations),
  )
}

/** Normalize creator-facing failures to the same canonical ErrorEnvelope used by other local entrypoints. */
export function worldPackCliErrorEnvelope(error: unknown, args: readonly string[]): ErrorEnvelope {
  if (error instanceof WorldError) return error.envelope
  const correlationId = `worldpack:${args[0] ?? 'unknown'}`
  if (error instanceof WorldPackContractError) {
    const diagnostic = error.diagnostics[0]
    const diagnostics: readonly WorldJsonObject[] = error.diagnostics.map(item => ({
      severity: item.severity,
      code: item.code,
      file: item.file,
      jsonPointer: item.jsonPointer,
      message: item.message,
      ...(item.suggestion === undefined ? {} : { suggestion: item.suggestion }),
    }))
    return createErrorEnvelope({
      errorCode: worldPackErrorCode(diagnostic.code),
      category: 'admission',
      message: diagnostic.message,
      retryable: false,
      correlationId,
      details: { diagnostics },
    })
  }
  return createErrorEnvelope({
    errorCode: 'INVALID_REQUEST',
    category: 'admission',
    message:
      error instanceof TypeError || error instanceof PackCompositionError ? error.message : 'worldpack command failed',
    ...(error instanceof PackCompositionError
      ? {
          details: {
            compositionCode: error.code,
            ...(error.config
              ? {
                  pluginId: error.config.pluginId,
                  ...(error.config.file ? { file: error.config.file } : {}),
                  issues: error.config.issues.map(({ path, message }) => ({ path, message })),
                }
              : {}),
          },
        }
      : {}),
    retryable: false,
    correlationId,
  })
}
