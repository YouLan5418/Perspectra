import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { materializeSource } from './export.ts'
import { officialPackPlugins } from '../official-pack-metadata.ts'
import { projectRegistry } from '../authoring-registry.ts'
import { existsSync, realpathSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { selectedPluginConfig } from '@perspectra/world-pack'
import { authoringPlugins } from '../authoring-installation.ts'
import { inspectPackConfiguration, savePackConfiguration, type PackConfigSelection } from '../pack-config.ts'
import { manifestFile, packPath } from '../pack-source.ts'
import { lockedPackAsset } from '../runtime/pack-modules.ts'
import { interactionsFile, isGeneratedGameplayScript, interactionSource } from './interaction-compiler.ts'
import { pluginViews } from '../plugin-views.ts'
import { pluginFieldHints, stateFieldPath, type PluginFieldHint } from './plugin-fields.ts'
import { capabilityContent, importProblem } from './capability-content.ts'
import { authorOperations } from './operation-catalog.ts'

/** Use the same authored identities as grants and the capability directory. A broken
 * configuration must remain repairable even if one generator cannot currently run. */
async function references(
  root: string,
  packHash: string,
  snapshot: Awaited<ReturnType<typeof inspectPackConfiguration>>['snapshot'],
) {
  try {
    const { registry, pack, warnings } = await capabilityContent(root, { snapshot })
    if (pack.packHash !== packHash) throw new TypeError('工程已更改，请重新读取配置。')
    const declarations = registry.list('state')
    const states = declarations.flatMap(({ stateDefinition: d }) => {
      if (!d || (d.ref.scope !== 'world' && d.ref.scope !== 'character')) return []
      return [{ id: d.ref.key, name: d.label, ref: d.ref, type: d.type, owner: d.owner }]
    })
    const operations = authorOperations(registry.list('operation')).map(
      ({ id, label, version, availability, modes }) => ({
        id,
        name: label + ' @' + version + ' · ' + availability.scope + ' · ' + availability.access,
        version,
        availability,
        modes,
      }),
    )
    function suggestions(entry: { id: string; text: string; hints: PluginFieldHint[] }) {
      const uses = registry.get('plugin', entry.id)?.stateReferences
      if (!uses?.length || !entry.hints.some(h => h.reference === 'state')) return []
      const config = JSON.parse(entry.text)
      return uses.flatMap(reference => {
        const path = stateFieldPath(entry.hints, config, reference.key)
        if (!path || uses.some(other => other !== reference && other.key === reference.key)) return []
        const candidates = declarations.filter(row => !importProblem(reference, row)).map(row => row.key)
        return [{ path, reference, candidates }]
      })
    }
    return {
      suggestions,
      data: { states, operations, ...(warnings.length ? { referenceWarning: warnings.join('。') } : {}) },
    }
  } catch (error) {
    return {
      suggestions: () => [],
      data: {
        referenceWarning:
          '无法读取引用候选，仍可按原稿修复。' + (error instanceof Error ? error.message : '请检查工程。'),
      },
    }
  }
}

// A dedicated editor owns both the plugin and its selected file, including aliases.
const pages = officialPackPlugins.flatMap(({ id, title, section }) => (section ? [{ id, title, section }] : []))

function unavailableReason(root: string, { pack, catalog }: PackConfigSelection, id: string, file: string) {
  if (id === 'scripts/gameplay') {
    const script = pack.scripts?.gameplay
    if (
      !script ||
      existsSync(packPath(root, interactionsFile)) ||
      isGeneratedGameplayScript(lockedPackAsset(root, pack, script.entry))
    )
      return '此脚本由互动专页管理。'
    return ''
  }
  if (file === manifestFile) return '不能将源包清单作为插件配置。'
  if (file === 'frontend/stage.json' || file === 'frontend/components.json') return '此文件由舞台专页管理。'
  const owner = pages.find(page => {
    if (id === page.id) return true
    if (!Object.hasOwn(pack.plugins ?? {}, page.id)) return false
    const descriptor = catalog.find(plugin => plugin.id === page.id)
    return descriptor && selectedPluginConfig(pack, descriptor) === file
  })
  return owner ? '此文件由「' + owner.title + '」专页管理。' : ''
}

// Saving rechecks ownership against the staged source. Listing never grants permission to write.
export function pluginEditor(root: string, selection: PackConfigSelection, id: string) {
  const page = pages.find(p => p.id === id)
  if (page) return { route: page.section }
  const descriptor = selection.catalog.find(p => p.id === id)
  const script = id === 'scripts/gameplay'
  if (!script && !descriptor?.configSchema) return { reason: '未声明配置结构。' }
  const file = script ? manifestFile : selectedPluginConfig(selection.pack, descriptor!)
  if (!file) return { reason: '未指定配置文件。' }
  const reason = unavailableReason(root, selection, id, file)
  return reason ? { reason } : { route: 'plugins' as const }
}

/** Project references can point at the next publication. The installed-pack
 * inspector intentionally has no access to unpublished editor declarations. */
function projectOverlay(root: string) {
  const file = packPath(root, interactionsFile)
  if (!existsSync(file)) return
  try {
    if (interactionSource(root).mode !== 'managed') return
  } catch {
    // Preserve the repair path for a malformed draft or handwritten configuration.
    return
  }
  return (stage: string) => {
    const draft = readFileSync(file)
    materializeSource(root, stage)
    return () => {
      if (!draft.equals(readFileSync(packPath(root, interactionsFile))))
        throw new TypeError('日常交互已被其他编辑修改，请重新载入配置。')
    }
  }
}

export async function pluginConfigBook(source: string) {
  const root = realpathSync(source)
  const materialize = projectOverlay(root)
  if (!materialize) return inspectPlugins(root)
  const stage = mkdtempSync(join(tmpdir(), 'perspectra-plugin-project-'))
  try {
    const verify = materialize(stage)
    const result = await inspectPlugins(stage)
    verify()
    return result
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
async function inspectPlugins(root: string) {
  const selection = await inspectPackConfiguration(root, authoringPlugins())
  const { pack, catalog, document, scriptInfo } = selection
  // Listing does not depend on generating playable content.
  const registry = projectRegistry(pack, { content: catalog }, scriptInfo)
  const plugins = registry.list('plugin')
  const selectedPlugins = plugins.filter(p => p.source.kind !== 'script').map(p => p.key)
  const dedicated = pages.filter(page => selectedPlugins.includes(page.id))
  const editors = new Map(plugins.map(p => [p.key, pluginEditor(root, selection, p.key)]))
  const unavailable: Record<string, string> = Object.fromEntries(
    [...editors].flatMap(([id, editor]) => (editor.reason ? [[id, editor.reason]] : [])),
  )
  const entries = document.entries
    .filter(entry => editors.get(entry.id)?.route === 'plugins')
    .map(entry => {
      const descriptor = catalog.find(plugin => plugin.id === entry.id)
      const fields = descriptor?.editorFields
      const views = descriptor ? pluginViews(descriptor) : undefined
      const declaration = registry.get('plugin', entry.id)!
      const issue = selection.issue
      const related =
        issue &&
        (issue.pluginId === entry.id ||
          (entry.id === 'scripts/gameplay' && issue.file === pack.scripts?.gameplay?.entry))
      return {
        ...entry,
        title: declaration.title,
        ...(entry.id === 'scripts/gameplay' && scriptInfo ? { validatorId: scriptInfo.id } : {}),
        ...(declaration.dependencies.length ? { dependencies: declaration.dependencies } : {}),
        ...(related ? { issues: issue.issues } : {}),
        hints: pluginFieldHints(entry.id, fields),
        ...(views?.editor ? { editorView: views.editor } : {}),
        ...(views?.warnings.length ? { viewWarnings: views.warnings } : {}),
      }
    })
  const requested = entries.some(entry => entry.hints.some(h => h.reference === 'state' || h.reference === 'operation'))
  // Failed composition/generation has no reusable snapshot. Do not invoke the failing plugin a second time.
  const blocked = requested && !selection.snapshot && !!document.validation
  const refs = requested && !blocked ? await references(root, pack.packHash, selection.snapshot) : undefined
  return {
    ...document,
    ...(selection.notices.length ? { notices: selection.notices } : {}),
    ...refs?.data,
    ...(blocked ? { referenceWarning: '配置核验未通过，候选暂不可用。请先修复上方错误。' } : {}),
    entries: entries.map(entry => {
      const stateInputs = refs?.suggestions(entry)
      return stateInputs?.length ? { ...entry, stateInputs } : entry
    }),
    selectedPlugins,
    dedicated,
    unavailable,
    player: pack.content.playerSlots[0]?.characterId ?? '',
    characters: pack.content.characters.map(c => ({ id: c.characterId, name: c.displayName })),
    locations: pack.content.locations.map(l => ({ id: l.locationId, name: l.name })),
    items: pack.content.entities.map(e => ({ id: e.entityId, name: e.name ?? e.entityId })),
  }
}

export type PluginConfigBook = Awaited<ReturnType<typeof pluginConfigBook>>

export async function savePluginConfig(source: string, body: Record<string, unknown>, assertWritable: () => void) {
  const root = realpathSync(source)
  const { id, packHash, value } = body
  if (typeof id !== 'string' || !id || typeof packHash !== 'string' || !packHash)
    throw new TypeError('需要插件标识和源包版本。')
  await savePackConfiguration(
    root,
    authoringPlugins(),
    { id, packHash, value },
    assertWritable,
    (selection, file) => {
      const reason = unavailableReason(root, selection, id, file)
      if (reason) throw new TypeError(reason)
    },
    projectOverlay(root),
  )
  return pluginConfigBook(root)
}
