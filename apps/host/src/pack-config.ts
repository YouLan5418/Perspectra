import { readFileSync, realpathSync } from 'node:fs'
import { type WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  compileWorldPackSource,
  selectedPluginConfig,
  validatePackAuthoring,
  PACK_CONFIG_BYTE_LIMIT,
  PackCompositionError,
} from '@perspectra/world-pack'
import type { HostPluginSettings } from './host-plugin-settings.ts'
import { authoringValidators, resolvePackPlugins, type AuthoringSnapshot } from './pack-validation.ts'
import { GameplayScript } from './official-bundle.ts'
import { validatePackCandidate } from './pack-candidate.ts'
import { EditConflict } from './editor/edit-conflict.ts'
import { acquireSourceLock, writeAtomic } from './editor/source-files.ts'
import { manifestFile, packPath as sourceFile } from './pack-source.ts'
import { lockedPackAsset } from './runtime/pack-modules.ts'

export interface PackConfigEntry {
  readonly id: string
  readonly title: string
  readonly path: string
  readonly schema: WorldJsonObject
  readonly text: string
}
export interface PackConfigDocument {
  readonly packId: string
  readonly packHash: string
  readonly entries: readonly PackConfigEntry[]
  readonly validation: string
}
async function inspect(packPath: string, settings: readonly HostPluginSettings[], expectedPackId?: string) {
  const pack = await compileWorldPackSource(packPath, [])
  if (expectedPackId !== undefined && pack.packId !== expectedPackId)
    throw new TypeError('目录中的世界包 ID 已改变，请重新载入对应的世界包。')
  const selection = await resolvePackPlugins(pack, settings)
  return { pack, catalog: selection.content, selection }
}
function readAsset(packPath: string, file: string) {
  const text = readFileSync(sourceFile(packPath, file), 'utf8')
  if (Buffer.byteLength(text) > PACK_CONFIG_BYTE_LIMIT) throw new TypeError(file + ': config exceeds 1 MiB')
  return text
}
export async function readPackConfiguration(
  packPath: string,
  settings: readonly HostPluginSettings[],
  expectedPackId?: string,
): Promise<PackConfigDocument> {
  return (await inspectPackConfiguration(packPath, settings, expectedPackId)).document
}

export type PackConfigSelection = Pick<Awaited<ReturnType<typeof inspect>>, 'pack' | 'catalog'>

/** Host-only context for editor projections. Only the document is returned to the Launcher. */
export async function inspectPackConfiguration(
  packPath: string,
  settings: readonly HostPluginSettings[],
  expectedPackId?: string,
) {
  const { pack, catalog, selection } = await inspect(packPath, settings, expectedPackId)
  const entries: PackConfigEntry[] = []
  for (const id of Object.keys(pack.plugins ?? {})) {
    const descriptor = catalog.find(plugin => plugin.id === id)
    if (!descriptor) throw new TypeError(id + ': selected plugin is missing')
    const file = selectedPluginConfig(pack, descriptor)
    if (!file || !descriptor.configSchema) continue
    entries.push({
      id,
      title: id,
      path: file,
      schema: structuredClone(descriptor.configSchema) as WorldJsonObject,
      text: lockedPackAsset(packPath, pack, file),
    })
  }
  let scriptInfo: { id: string; version: string } | undefined
  if (pack.scripts?.gameplay) {
    const script = new GameplayScript(lockedPackAsset(packPath, pack, pack.scripts.gameplay.entry))
    try {
      scriptInfo = { id: script.definition.id, version: script.definition.version }
      entries.push({
        id: 'scripts/gameplay',
        title: script.definition.id,
        path: 'worldpack.source.json#/scripts/gameplay/config',
        schema: structuredClone(script.definition.configSchema) as WorldJsonObject,
        text: JSON.stringify(pack.scripts.gameplay.config ?? {}, null, 2),
      })
    } finally {
      script.close()
    }
  }
  let snapshot: AuthoringSnapshot | undefined
  let validation = ''
  let issue: PackCompositionError['config']
  try {
    validatePackAuthoring(pack, file => lockedPackAsset(packPath, pack, file), {
      content: catalog,
      ...authoringValidators(packPath, selection, result => {
        snapshot = result
      }),
    })
  } catch (error) {
    validation = error instanceof Error ? error.message : 'Pack validation failed'
    if (error instanceof PackCompositionError) issue = error.config
  }
  return {
    pack,
    catalog,
    scriptInfo,
    snapshot,
    notices: selection.notices,
    issue,
    document: { packId: pack.packId, packHash: pack.packHash, entries, validation },
  }
}

/** Save exactly one declared config, after full pure validation; never alter a running world or its save. */
export async function savePackConfiguration(
  packPath: string,
  settings: readonly HostPluginSettings[],
  input: { id: string; packHash: string; value: unknown; packId?: string },
  assertWritable: () => void,
  assertTarget?: (selection: PackConfigSelection, file: string) => void,
  materialize?: (stage: string) => () => void,
): Promise<void> {
  assertWritable()
  const root = realpathSync(packPath)
  const release = acquireSourceLock(root)
  try {
    let verifyDraft: (() => void) | undefined
    const {
      edits: [{ file, text: serialized }],
      verifySource,
    } = await validatePackCandidate(root, settings, async snapshot => {
      verifyDraft = materialize?.(snapshot)
      const { pack, catalog } = await inspect(snapshot, settings, input.packId)
      if (pack.packHash !== input.packHash)
        throw new EditConflict('源包已被其他编辑修改，请重新载入配置。', input.packHash, pack.packHash, input.value)
      if (!input.value || typeof input.value !== 'object' || Array.isArray(input.value))
        throw new TypeError('配置须为 JSON 对象。')
      const content = JSON.stringify(input.value, null, 2) + '\n'
      if (Buffer.byteLength(content) > PACK_CONFIG_BYTE_LIMIT) throw new TypeError('配置超过 1 MiB。')
      let file: string, serialized: string
      if (input.id === 'scripts/gameplay') {
        if (!pack.scripts?.gameplay) throw new TypeError('包内玩法脚本未启用。')
        file = manifestFile
        const source = JSON.parse(readAsset(snapshot, file))
        source.scripts.gameplay.config = input.value
        serialized = JSON.stringify(source, null, 2) + '\n'
      } else {
        const descriptor = catalog.find(plugin => plugin.id === input.id)
        if (!descriptor || !Object.hasOwn(pack.plugins ?? {}, input.id) || !descriptor.configSchema)
          throw new TypeError('该配置不属于当前启用的玩法。')
        const selected = selectedPluginConfig(pack, descriptor)
        if (!selected || !pack.assets.some(asset => asset.path === selected))
          throw new TypeError('配置文件未登记在包内资产中。')
        file = selected
        serialized = content
      }
      assertTarget?.({ pack, catalog }, file)
      // A generated draft can neither authorize an undeclared target nor overwrite another editor’s asset.
      if (materialize && !readFileSync(sourceFile(root, file)).equals(readFileSync(sourceFile(snapshot, file))))
        throw new TypeError('配置由其他草稿生成，请在对应专页修改。')
      return [{ file, text: serialized }] as const
    })
    assertWritable()
    verifySource()
    verifyDraft?.()
    writeAtomic(root, file, serialized)
  } finally {
    release()
  }
}
