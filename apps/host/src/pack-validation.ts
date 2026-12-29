import { linkActorTrees } from './actor-trees.ts'
import { parseReflectionConfig } from '@perspectra/providers/mind'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ContentGameplay, ContentGenerator, PluginManifest } from '@perspectra/sdk'
import { StateReferenceError, validateStateReferences } from './gameplay/state-bindings.ts'
import { referenceIssues } from './editor/plugin-fields.ts'
import { stateId, type StatusDefinition, type StateReference, type WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  compileWorldPackSource,
  generatePackContent,
  PackCompositionError,
  selectedPluginConfig,
  validatePackAuthoring,
  parseWorldPackSourceManifestV5,
  type CompiledWorldPackV5,
  type WorldPackComposition,
  type PackPluginDescriptor,
} from '@perspectra/world-pack'
import {
  hostPluginSettings,
  hostPluginNativeAllowed,
  pluginSelectedForPack,
  shouldLoadHostPlugin,
  type HostPluginSettings,
} from './host-plugin-settings.ts'
import { satisfiesVersion } from './plugin-requirements.ts'
import { readPluginManifest } from './plugin-manifest-file.ts'
import {
  assertScriptIdentity,
  officialPackPlugins,
  openPackScript,
  remainingOfficialContent,
  validatePackScript,
  validateStatusSource,
} from './official-pack-metadata.ts'
import { installPluginResolver } from './plugin-resolve.ts'

import { PackModules } from './runtime/pack-modules.ts'
import { loadStatusSource } from './runtime/status-source.ts'
import { loadTables } from './runtime/table-source.ts'
import { loadReflectionConfig } from './runtime/reflection-source.ts'

type Selection = Awaited<ReturnType<typeof resolvePackPlugins>>

function isGenerator(descriptor: PackPluginDescriptor): descriptor is ContentGenerator {
  return (
    typeof descriptor.configFile === 'string' && 'generate' in descriptor && typeof descriptor.generate === 'function'
  )
}

/** Use the approved content service only. A similarly named method on a rules plugin is never invoked. */
export function approvedGenerators(approved: Selection['approved'], requireSavedData: boolean) {
  return approved.flatMap(({ manifest, descriptor }) => {
    if (!manifest.services.includes('content')) return []
    if (isGenerator(descriptor)) return [descriptor]
    if (requireSavedData)
      throw new TypeError(descriptor.id + ' 需在 packPlugin 导出纯内容生成器，才能离线核验存档数据兼容性')
    return []
  })
}

/** Request-local only. Keep descriptors and generated callbacks off the wire. */
export interface AuthoringSnapshot {
  readonly pack: CompiledWorldPackV5
  readonly selection: Selection
  readonly products: ReturnType<typeof generatePackContent<ContentGenerator>>
}
export function authoringValidators(
  packPath: string,
  selection?: Selection,
  capture?: (result: AuthoringSnapshot) => void,
) {
  const approved = selection ? approvedGenerators(selection.approved, false) : []
  const generators = [...approved, ...remainingOfficialContent(approved)]
  const notices = selection?.notices ?? []
  const runtimeOnly = selection?.approved.some(
    ({ manifest, descriptor }) => manifest.services.includes('content') && !isGenerator(descriptor),
  )
  const pending = (id: string, ref: StateReference) => {
    notices.push('待 Host 核验 ' + id + ' › ' + stateId(ref) + '，当前有仅在运行时提供状态的服务。')
  }
  // One verified asset snapshot per pack. Bind both directions only after the optional
  // script is known. No installer, mutable state, gameplay initializer or turn is run.
  const link = new WeakMap<CompiledWorldPackV5, (script?: ContentGameplay) => void>()
  return {
    notices,
    validateScript(source: string, config: WorldJsonObject, pack: CompiledWorldPackV5) {
      const check = link.get(pack)
      if (!check) return validatePackScript(source, config, pack)
      const script = openPackScript(source, config, pack)
      try {
        check(script.definition)
      } finally {
        script.close()
      }
    },
    validateStatus(pack: CompiledWorldPackV5, read: (file: string) => string) {
      loadTables(pack, read)
      loadReflectionConfig(packPath, pack, parseReflectionConfig)
      const products = generatePackContent(pack, generators, read)
      if (selection) capture?.({ pack, selection, products })
      const custom = pack.services?.status && pack.services.status !== 'official-status'
      let states: readonly StatusDefinition[] = []
      if (!custom) {
        const generated = products.flatMap(({ generator, generated }) =>
          (generated.statusModules ?? []).map(module => ({ ...module, generator: generator.id })),
        )
        const modules = PackModules.authoringSources(packPath, pack, generated)
        states = validateStatusSource(loadStatusSource(packPath, pack, modules), pack) ?? []
      }
      const modules = products.flatMap(row => row.generated.gameplay ?? [])
      const check = (script?: ContentGameplay) => {
        if (script) assertScriptIdentity(script.id, products)
        linkActorTrees(pack, read, script ? [...modules, script] : modules)
        try {
          validateStateReferences(script ? [...modules, script] : modules, states, {
            deferMissing: custom || runtimeOnly ? pending : false,
            scriptDefinitions: script ? new Set([script]) : undefined,
            scriptEntry: pack.scripts?.gameplay.entry,
          })
        } catch (error) {
          if (!(error instanceof StateReferenceError)) throw error
          const product = products.find(p => p.generated.gameplay?.some(g => g.id === error.moduleId))
          if (!product) throw error
          const { generator, config } = product
          const file = selectedPluginConfig(pack, generator) ?? generator.configFile
          throw new PackCompositionError('PACK_COMPOSITION_INVALID', error.message, {
            pluginId: generator.id,
            file,
            issues: referenceIssues(generator, config, error.reference.key, error.message),
          })
        }
      }
      if (pack.scripts?.gameplay) link.set(pack, check)
      else check()
    },
  }
}

type PackSelection = WorldPackComposition & Pick<CompiledWorldPackV5, 'requiresPlugins'>

interface InstalledPackPlugin {
  readonly setting: HostPluginSettings
  readonly manifest: PluginManifest | undefined
}

/** Authoring can verify an enabled installation's manifest. Other environments are checked at launch. */
export function packPluginRequirementNotices(pack: PackSelection, discovered: readonly InstalledPackPlugin[]) {
  const gameplayIds = Object.keys(pack.plugins ?? {})
  const notices: string[] = []
  for (const requirement of pack.requiresPlugins ?? []) {
    const matching = discovered.filter(({ manifest }) => manifest?.id === requirement.id)
    const enabled = matching.filter(({ setting }) => shouldLoadHostPlugin(setting))
    if (!enabled.length) {
      const kind = requirement.optional ? '可选依赖' : '必需依赖'
      const reason = !matching.length
        ? '当前安装设置中缺少匹配的插件清单'
        : matching.some(({ setting }) => hostPluginNativeAllowed(setting))
          ? '插件没有启用'
          : '插件尚未允许在本机执行'
      notices.push(`尚待宿主核对 requiresPlugins ${kind} ${requirement.id}（需要 ${requirement.version}）：${reason}`)
      continue
    }
    const selected = enabled.filter(({ manifest }) => pluginSelectedForPack(manifest!, gameplayIds))
    if (selected.some(({ manifest }) => satisfiesVersion(manifest!.version, requirement.version))) continue
    const detail = !selected.length
      ? requirement.id + ' 未在游戏包 plugins 中选用，requiresPlugins 仅声明依赖'
      : requirement.id + ' 的版本是 ' + selected[0]!.manifest!.version + '，需要 ' + requirement.version
    if (!requirement.optional) throw new TypeError(detail)
    notices.push('可选依赖 ' + detail)
  }
  return notices
}

/** Resolve selection before executing any author validator. Requirements never grant gameplay consent. */
export async function resolvePackPlugins(pack: PackSelection, settingsInput: readonly HostPluginSettings[]) {
  const settings = hostPluginSettings([...settingsInput])
  const catalog = new Map<string, PackPluginDescriptor>(officialPackPlugins.map(plugin => [plugin.id, plugin]))
  const discovered = await Promise.all(
    settings.map(async setting => ({
      setting,
      manifest: await readPluginManifest(setting.path).catch(() => undefined),
    })),
  )
  const gameplayIds = Object.keys(pack.plugins ?? {})
  const notices = packPluginRequirementNotices(pack, discovered)
  const selected = new Set<(typeof discovered)[number]>()
  for (const [id, wanted] of Object.entries(pack.plugins ?? {})) {
    if (catalog.has(id)) continue
    const entries = discovered.filter(entry => entry.manifest?.id === id)
    if (entries.length !== 1) throw new TypeError(id + ': missing or duplicate installed native plugin')
    const entry = entries[0]!
    if (!entry.setting.enabled || !hostPluginNativeAllowed(entry.setting))
      throw new TypeError(id + ': native execution is not allowed or enabled')
    if (wanted.version !== undefined && wanted.version !== entry.manifest!.version)
      throw new TypeError(id + ': native version does not match pack selection')
    selected.add(entry)
  }
  // All selections passed the permission check before any executable validator is imported.
  installPluginResolver()
  // Cordis applies the selected entries in installation order. Pack key order must not
  // change the order of rule middleware in an authoring simulation.
  const approved = []
  for (const entry of discovered) {
    if (!selected.has(entry) || !entry.manifest) continue
    const { setting, manifest } = entry
    let imported: { packPlugin?: PackPluginDescriptor }
    try {
      imported = await import(pathToFileURL(setting.path).href)
    } catch {
      throw new TypeError(manifest.id + ': native validator module import failed')
    }
    const descriptor = imported.packPlugin
    if (!descriptor || descriptor.id !== manifest.id || descriptor.version !== manifest.version)
      throw new TypeError(manifest.id + ': export packPlugin with matching manifest identity for author validation')
    catalog.set(descriptor.id, descriptor)
    approved.push({ setting, manifest, descriptor })
  }
  return { content: [...catalog.values()], gameplayIds, notices, approved }
}

export async function packValidationCatalog(
  pack: PackSelection,
  settingsInput: readonly HostPluginSettings[],
): Promise<readonly PackPluginDescriptor[]> {
  return (await resolvePackPlugins(pack, settingsInput)).content
}

export async function validateInstalledPack(
  packPath: string,
  settings: readonly HostPluginSettings[],
): Promise<string> {
  const source = parseWorldPackSourceManifestV5(
    JSON.parse(readFileSync(join(packPath, 'worldpack.source.json'), 'utf8')),
  )
  const selection = await resolvePackPlugins(source, settings)
  const { content, notices } = selection
  const pack = await compileWorldPackSource(packPath, [])
  validatePackAuthoring(pack, file => readFileSync(join(packPath, file), 'utf8'), {
    content,
    ...authoringValidators(packPath, selection),
  })
  if (Object.keys(pack.services ?? {}).length)
    notices.push(
      '尚待宿主核对 services：' +
        Object.entries(pack.services ?? {})
          .map(([key, id]) => key + '=' + id)
          .join('、'),
    )
  return notices.join('；')
}
