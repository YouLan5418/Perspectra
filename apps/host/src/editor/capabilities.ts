import { selectedPluginConfig } from '@perspectra/world-pack'
import { MESSAGE_DEFINITION_ID } from '@perspectra/sdk/contracts'
import { pluginViews } from '../plugin-views.ts'
import { officialPackPlugins } from '../official-pack-metadata.ts'
import { capabilityId } from '../capability-id.ts'
import { coverage, expectedCapabilities, type CapabilityCoverage } from '../authoring-report.ts'
import { frontendTitles } from '../authoring-builtins.ts'
import { inspectPackWeb, FRONTEND_CAPABILITIES } from '../runtime/pack-frontend.ts'
import { packPath } from '../pack-source.ts'
import { pageBindings } from './activity-pages.ts'
import { existsSync, realpathSync } from 'node:fs'
import type { AuthoringCapability } from '../authoring-registry.ts'
import { capabilityContent } from './capability-content.ts'
import type { GameplayModuleDeclarationSummary } from './capability-content.ts'
import { pluginEditor } from './plugin-config.ts'

export interface ProjectCapabilities {
  packId: string
  packHash: string
  entries: AuthoringCapability[]
  warnings: string[]
  coverage: CapabilityCoverage
  dataVersions: { id: string; version: number; supported: number[] }[]
  /** Optional workbench or explicit CLI detail; omitted from the stable catalog by default. */
  gameplayModules?: GameplayModuleDeclarationSummary[]
}

/** Only authoring declarations leave the host. No config values, callbacks or installed host settings. */
export async function projectCapabilities(
  sourcePath: string,
  options: { includeGameplayDeclarations?: boolean } = {},
): Promise<ProjectCapabilities> {
  const root = realpathSync(sourcePath)
  const {
    pack,
    selection,
    registry,
    warnings,
    menus,
    status,
    interactionParameters,
    products,
    declarations,
    gameplayModules,
  } = await capabilityContent(root)
  const expected = expectedCapabilities(pack)
  for (const id of Object.keys(pack.plugins ?? {})) {
    const plugin = selection.content.find(row => row.id === id)!
    if (pluginViews(plugin).editor) expected.add(capabilityId('editor', id))
    if (!selectedPluginConfig(pack, plugin)) continue
    for (const feature of officialPackPlugins.find(row => row.id === id)?.authoring ?? []) {
      const requirements = feature.requirements.filter(row => row.when === 'always')
      if (
        requirements.every(
          row =>
            (!row.plugin || Object.hasOwn(pack.plugins ?? {}, row.plugin)) &&
            (!row.asset || pack.assets.some(a => a.path === row.asset)),
        )
      )
        expected.add(capabilityId('feature', id + '/' + feature.key))
    }
  }
  for (const id of status.modules) expected.add(capabilityId('module', id))
  for (const { id } of status.requirements) expected.add(capabilityId('external', id))
  if (pack.plugins?.['official-communication']) expected.add(capabilityId('operation', MESSAGE_DEFINITION_ID))
  if (declarations) {
    for (const { kind, key } of declarations.gameplay) expected.add(capabilityId(kind, key))
    for (const id of declarations.services) expected.add(capabilityId('service', id))
    for (const id of declarations.debug) expected.add(capabilityId('debug', id))
    for (const id of declarations.event) expected.add(capabilityId('event', id))
    for (const id of declarations.pacing) expected.add(capabilityId('pacing', id))
    for (const id of declarations.scripts) expected.add(capabilityId('script', id))
    for (const id of declarations.variables) expected.add(capabilityId('state', id))
  }
  const source = { kind: 'pack' as const, id: pack.packId, version: pack.packVersion }
  // Only scan frontend assets for custom pages that explicitly request browser APIs.
  if (existsSync(packPath(root, 'frontend/manifest.json'))) {
    const web = await inspectPackWeb(root)
    for (const key of FRONTEND_CAPABILITIES)
      if (web?.manifest.capabilities.includes(key)) {
        expected.add(capabilityId('frontend', key))
        registry.add({
          kind: 'frontend',
          key,
          title: frontendTitles[key],
          route: 'stage',
          source,
          version: '1',
          description: '自定义前端请求的接口，使用时仍需本机授权。',
        })
      }
  }
  for (const key of Object.keys(pageBindings(root) ?? {})) {
    expected.add(capabilityId('page', key))
    registry.add({ kind: 'page', key, title: menus.get(key)?.title ?? key, route: 'pages', source })
    if (!menus.has(key)) warnings.push('专属页面找不到对应活动：' + key)
  }
  for (const id of Object.keys(pack.plugins ?? {})) expected.add(capabilityId('plugin', id))
  if (pack.scripts?.gameplay) expected.add(capabilityId('plugin', 'scripts/gameplay'))
  for (const id of Object.keys(pack.services ?? {})) expected.add(capabilityId('service', id))
  for (const dep of pack.requiresPlugins ?? []) expected.add(capabilityId('requirement', dep.id))
  for (const { ref } of pack.interactions.definitions) expected.add(capabilityId('operation', ref.id))
  for (const state of status.statuses) expected.add(capabilityId('state', state.key))
  for (const op of status.operations) expected.add(capabilityId('operation', 'status:' + op.id))
  for (const op of interactionParameters) expected.add(capabilityId('operation', op.id))
  for (const [key, menu] of menus) {
    expected.add(capabilityId('activity', key))
    for (const op of menu.operations) expected.add(capabilityId('operation', op.id, key))
  }
  for (const product of products) {
    for (const key of product.states) expected.add(capabilityId('state', key))
    for (const key of product.activities) expected.add(capabilityId('activity', key))
  }
  const context = { pack, catalog: selection.content }
  const entries = registry
    .list()
    .map(entry => (entry.kind === 'plugin' ? { ...entry, ...pluginEditor(root, context, entry.key) } : entry))
  return {
    packId: pack.packId,
    packHash: pack.packHash,
    entries,
    warnings,
    coverage: coverage(entries, expected),
    dataVersions: products.map(({ id, version, supported }) => ({ id, version, supported })),
    ...(options.includeGameplayDeclarations ? { gameplayModules } : {}),
  }
}

export async function queryCapabilities(
  root: string,
  id: unknown,
  options: { includeGameplayDeclarations?: boolean } = {},
) {
  if (id !== undefined && (typeof id !== 'string' || !id)) throw new TypeError('需要完整的工程能力标识。')
  const catalog = await projectCapabilities(root, options)
  if (id === undefined) return catalog
  const entry = catalog.entries.find(e => e.id === id)
  if (!entry) throw new TypeError('当前工程没有这项能力：' + id)
  return { ...catalog, entries: [entry] }
}
