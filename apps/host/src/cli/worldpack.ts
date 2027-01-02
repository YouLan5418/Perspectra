import { inspectPackWeb } from '../runtime/pack-frontend.ts'
import { authoringValidators, packPluginRequirementNotices, resolvePackPlugins } from '../pack-validation.ts'
import { hostPluginSettings, type HostPluginSettings } from '../host-plugin-settings.ts'
import { parseWorldPackSourceManifestV5 } from '@perspectra/world-pack'
import { join } from 'node:path'
import { canonicalizeWorldJson, interactionPackageDescription, type WorldJsonValue } from '@perspectra/sdk/contracts'
import { officialPackPlugins } from '../official-pack-metadata.ts'
import {
  executeWorldPackCli,
  worldPackCliErrorEnvelope,
  WORLD_PACK_SOURCE_SCHEMA_VERSION_V5,
  WORLD_PACK_COMPILED_SCHEMA_VERSION_V5,
  WORLD_PACK_COMPILER_VERSION_V5,
  WORLD_PACK_LIMITS_PROFILE_V2,
} from '@perspectra/world-pack'
import packageJson from '../../../../package.json' with { type: 'json' }
import { readFile } from 'node:fs/promises'
import { rolePreset } from '@perspectra/providers/chat/preset'
import { importPresets, PRESET_FORMAT, PRESET_SCHEMA_VERSION } from '@perspectra/providers/chat/preset-library'

// The trusted packages this Host installs, which a `worldpack-source/v5` Pack selects from. The library
// stays content-agnostic; the process entry is what knows the install.
const interactionImplementations: import('@perspectra/sdk/contracts').InteractionPackageImplementation[] = []
const interactionPackages = interactionImplementations.map(interactionPackageDescription)

try {
  const args = process.argv.slice(2)
  let selection: Awaited<ReturnType<typeof resolvePackPlugins>> | undefined
  // Environment startup owns the settings file so it can recheck the live approval on create and fork.
  const settingsIndex = args[0] === 'env' ? -1 : args.indexOf('--plugins')
  let settings: readonly HostPluginSettings[] = []
  if (settingsIndex !== -1) {
    const editor =
      (args[0] === 'editor' && !!args[1]) ||
      (args[0] === 'debug' && args[1] === 'serve') ||
      args[0] === 'simulate' ||
      args[0] === 'accept'
    if (
      (!editor && !['validate', 'compile', 'test'].includes(args[0] ?? '')) ||
      settingsIndex !== args.length - 2 ||
      !args[1]
    )
      throw new TypeError(
        '--plugins <settings.json> is a final option for validate, compile, test, simulate, accept, debug serve or editor',
      )
    const settingsFile = args[settingsIndex + 1]!
    args.splice(settingsIndex)
    settings = hostPluginSettings(JSON.parse(await readFile(settingsFile, 'utf8')))
    if (!editor) {
      const source = parseWorldPackSourceManifestV5(
        JSON.parse(await readFile(join(args[1]!, 'worldpack.source.json'), 'utf8')),
      )
      selection = await resolvePackPlugins(source, settings)
    }
  }
  if (args[1] && ['validate', 'compile', 'test'].includes(args[0] ?? '')) {
    const frontend = await inspectPackWeb(args[1])
    if (frontend) {
      const { validatePageBindings } = await import('../runtime/activity-page-catalog.ts')
      await validatePageBindings(args[1], frontend, selection)
    }
  }
  if (args.length === 1 && (args[0] === '--version' || args[0] === 'version')) {
    process.stdout.write(
      `${Buffer.from(
        canonicalizeWorldJson({
          command: 'version',
          product: 'Perspectra',
          version: packageJson.version,
          sourceSchemaVersion: WORLD_PACK_SOURCE_SCHEMA_VERSION_V5,
          compiledSchemaVersion: WORLD_PACK_COMPILED_SCHEMA_VERSION_V5,
          compilerVersion: WORLD_PACK_COMPILER_VERSION_V5,
          limitsProfile: WORLD_PACK_LIMITS_PROFILE_V2,
          presetFormat: PRESET_FORMAT,
          presetSchemaVersion: PRESET_SCHEMA_VERSION,
        }),
      ).toString('utf8')}\n`,
    )
  } else if (args[0] === 'excerpt') {
    const usage =
      'worldpack excerpt <launcher-data> <instance-id> --out <new.md|new.json> [--rounds N | --from-node ID] [--perspective player|world]'
    if (args.length === 2 && args[1] === '--help') process.stdout.write(JSON.stringify({ usage }) + '\n')
    else {
      const values = new Map<string, string>()
      for (let i = 3; i < args.length; i += 2) {
        const key = args[i]!,
          v = args[i + 1]
        if (!['--out', '--rounds', '--from-node', '--perspective'].includes(key) || !v || values.has(key))
          throw new TypeError(usage)
        values.set(key, v)
      }
      const out = values.get('--out'),
        rounds = values.get('--rounds'),
        nodeId = values.get('--from-node'),
        perspective = values.get('--perspective') ?? 'player'
      if (
        !args[1] ||
        !args[2] ||
        !out ||
        (rounds !== undefined && !/^[1-9]\d*$/.test(rounds)) ||
        (perspective !== 'world' && perspective !== 'player')
      )
        throw new TypeError(usage)
      const { exportStoryExcerpt } = await import('../story-excerpt-export.ts')
      process.stdout.write(
        JSON.stringify(
          exportStoryExcerpt(args[1], args[2], out, {
            perspective,
            ...(rounds === undefined ? {} : { rounds: Number(rounds) }),
            ...(nodeId === undefined ? {} : { nodeId }),
          }),
        ) + '\n',
      )
    }
  } else if (args[0] === 'catalog') {
    const { listAuthoringCapabilities, describeAuthoringCapability, listAuthoringDefinitions } = await import(
      '../authoring-catalog.ts'
    )
    const { capabilityManual, compareCapabilities } = await import('../authoring-report.ts')
    const usage =
      'worldpack catalog list | worldpack catalog detail <id> | worldpack catalog definitions | worldpack catalog docs | worldpack catalog coverage | worldpack catalog check <previous.json>'
    let result
    if (args.length === 2 && args[1] === '--help') result = { command: 'catalog.help', usage }
    else if (args.length === 2 && args[1] === 'definitions')
      result = { command: 'catalog.definitions', ...listAuthoringDefinitions() }
    else if (args.length === 2 && args[1] === 'docs')
      result = { command: 'catalog.docs', markdown: capabilityManual(listAuthoringDefinitions()) }
    else if (args.length === 2 && args[1] === 'coverage') {
      result = { command: 'catalog.coverage', ...listAuthoringDefinitions().coverage }
      if (result.missing.length || result.issues.length) process.exitCode = 2
    } else if (args.length === 3 && args[1] === 'check') {
      const before = JSON.parse((await readFile(args[2]!, 'utf8')).replace(/^\uFEFF/, ''))
      result = { command: 'catalog.check', ...compareCapabilities(listAuthoringDefinitions(), before) }
      if (result.status === 'incompatible') process.exitCode = 2
    } else if (args.length === 2 && args[1] === 'list')
      result = { command: 'catalog.list', ...listAuthoringCapabilities() }
    else if (args.length === 3 && args[1] === 'detail')
      result = { command: 'catalog.detail', ...describeAuthoringCapability(args[2]!) }
    else throw new TypeError(usage)
    process.stdout.write(JSON.stringify(result) + '\n')
  } else if (args[0] === 'env') {
    const { runEnvironmentCli } = await import('./environment.ts')
    await runEnvironmentCli(args.slice(1))
  } else if (args[0] === 'debug') {
    const { runDebugCli } = await import('./debug.ts')
    await runDebugCli(args.slice(1), settings)
  } else if (args[0] === 'editor') {
    const { runEditorCli } = await import('../editor/cli.ts')
    const result = await runEditorCli(args.slice(1), settings)
    if (args[1] === 'upgrade-check' && (result as { compatible?: boolean }).compatible === false) process.exitCode = 2
    if (args[1] === 'capability-report' || args[1] === 'capability-check') {
      const report = result as { status?: string; missing?: string[]; issues?: string[] }
      if (report.status === 'incompatible' || report.missing?.length || report.issues?.length) process.exitCode = 2
    }
    process.stdout.write(JSON.stringify(result) + '\n')
  } else if (args[0] === 'accept') {
    if (!args[1] || !args[2] || (args.length > 3 && (args[3] !== '--only' || args.length === 4)))
      throw new TypeError('usage: worldpack accept <export-dir> <manifest.json> [--only <case-id> ...]')
    const { withAuthoringPlugins } = await import('../authoring-installation.ts')
    const { runAcceptance, acceptanceDetail } = await import('../simulation/acceptance.ts')
    try {
      const { report, exitCode } = await withAuthoringPlugins(settings, () =>
        runAcceptance(args[1]!, args[2]!, args.slice(4)),
      )
      process.stdout.write(JSON.stringify(report) + '\n')
      process.exitCode = exitCode
    } catch (error) {
      // Filesystem and parser errors may contain local paths or the contents of author inputs.
      throw new TypeError('验收清单、筛选或临时目录无效。请在本机核对输入。' + acceptanceDetail(error, 'manifest'))
    }
  } else if (args[0] === 'simulate') {
    if (args.length !== 3) throw new TypeError('usage: worldpack simulate <source> <scenario.json>')
    const { withAuthoringPlugins } = await import('../authoring-installation.ts')
    const { runScenario } = await import('../simulation/scenario.ts')
    const { decodeCase } = await import('../simulation/debug/case-file.ts')
    const { simulateVersioned } = await import('../simulation/debug/batch.ts')
    const { digest } = await import('../simulation/acceptance-identity.ts')
    const { acceptanceDetail } = await import('../simulation/acceptance.ts')
    let stage = 'invalid-scenario'
    try {
      const bytes = await readFile(args[2]!)
      const parsed = decodeCase(bytes)
      stage = 'host-start-failed'
      const startupMs = process.uptime() * 1000
      if (parsed.mode === 'versioned') {
        const report = await withAuthoringPlugins(settings, () =>
          simulateVersioned(args[1]!, parsed.scenario, digest(bytes)),
        )
        process.stdout.write(JSON.stringify(report) + '\n')
        if (report.status !== 'passed') process.exitCode = 2
      } else {
        const result = await withAuthoringPlugins(settings, () =>
          runScenario(args[1]!, parsed.scenario as import('../simulation/scenario.ts').LensScenario),
        )
        process.stdout.write(JSON.stringify({ ...result, timings: { startupMs, ...result.timings } }) + '\n')
        if (!result.passed) process.exitCode = 2
      }
    } catch (error) {
      throw new TypeError(stage + ' ' + acceptanceDetail(error, stage))
    }
  } else if (args[0] === 'preset') {
    if (args[1] !== 'validate' || !args[2] || (args.length !== 3 && !(args.length === 4 && args[3] === '--pack'))) {
      throw new TypeError('usage: worldpack preset validate <file> [--pack]')
    }
    const text = await readFile(args[2], 'utf8')
    if (text.length > 1_000_000) throw new TypeError('预设文件超过 100 万字符。')
    const entries =
      args[3] === '--pack' ? [{ name: '包推荐', preset: rolePreset(JSON.parse(text)) }] : importPresets(text)
    process.stdout.write(
      `${Buffer.from(
        canonicalizeWorldJson({
          command: 'preset.validate',
          status: 'valid',
          mode: args[3] === '--pack' ? 'pack' : 'library',
          entries: entries.map(entry => ({
            name: entry.name,
            nodes: entry.preset.nodes?.length ?? 0,
            textRules: entry.preset.textRules?.length ?? 0,
          })),
        }),
      ).toString('utf8')}\n`,
    )
  } else {
    const validators = authoringValidators(args[1]!, selection)
    const { notices } = validators
    const result = await executeWorldPackCli(args, {
      interactionPackages,
      interactionImplementations,
      content: selection?.content ?? officialPackPlugins,
      ...validators,
      validateStatus(pack, read) {
        validators.validateStatus(pack, read)
        if (args[0] === 'validate' && !selection) notices.push(...packPluginRequirementNotices(pack, []))
      },
    })
    process.stdout.write(result)
    if (notices.length) process.stderr.write(notices.join('\n') + '\n')
  }
} catch (error: unknown) {
  const envelope = worldPackCliErrorEnvelope(error, process.argv.slice(2))
  process.stderr.write(
    `${Buffer.from(canonicalizeWorldJson(envelope as unknown as WorldJsonValue)).toString('utf8')}\n`,
  )
  process.exitCode = 1
}
