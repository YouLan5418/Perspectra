import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import type { CasePack, RunEngine } from '@perspectra/sdk/debug'
import { authoringPlugins, withAuthoringPlugins } from '../../authoring-installation.ts'
import { capabilityContent } from '../../editor/capability-content.ts'
import { buildPublication } from '../../editor/export.ts'
import { parsePluginManifest, pluginManifestPath, resolvePluginConfig } from '../../host-plugin-manifest.ts'
import { hostPluginSettings, shouldLoadHostPlugin, type HostPluginSettings } from '../../host-plugin-settings.ts'
import { officialPackPlugins } from '../../official-pack-metadata.ts'
import { manifest } from '../../pack-source.ts'
import { readPluginManifest } from '../../plugin-manifest-file.ts'
import { digest, engineIdentity, exportDigest } from '../acceptance-identity.ts'
import { DebugFault } from '../debug/validate.ts'

type Catalog = Awaited<ReturnType<typeof capabilityContent>>
type Approved = Catalog['selection']['approved'][number]
export interface EnvironmentPack extends CasePack {
  engineDigest: string
  plugins: (CasePack['plugins'][number] & { configDigest: string })[]
}

export interface FrozenPublication {
  readonly root: string
  /** Only copy from this tree. Opening overrides belong to the instance's copy. */
  readonly path: string
  readonly engine: RunEngine
  readonly pack: EnvironmentPack
  readonly hasActivities: boolean
  readonly catalog: Omit<Catalog, 'selection'>
  verifyLivePlugins(): void
  /** Use the same approval and installation order in asynchronous create/fork handlers. */
  withPlugins<T>(run: () => T): T
  close(): void
}

type Options =
  | { settingsFile: string; plugins?: never }
  | { plugins?: readonly HostPluginSettings[] | (() => readonly HostPluginSettings[]); settingsFile?: never }

function changed() {
  return new DebugFault('identity', 'PLUGINS_CHANGED', '/pack/plugins', '获准插件或配置已改变，请重启环境服务。')
}

function invalidConfig() {
  return new DebugFault('identity', 'INVALID_PLUGIN_CONFIG', '/pack/plugins', '插件配置无效，凭据不能写入普通设置。')
}

// Host config is flat and can contain fractional numbers. Resolve the actual defaults
// without a credential store, then sort keys before hashing. Reject mislabeled keys
// rather than allowing a behavior-affecting value to fall outside the identity.
function configDigest(manifest: Approved['manifest'], setting: HostPluginSettings) {
  try {
    const config = resolvePluginConfig(manifest, setting.config)
    const names = Object.keys(config).sort()
    for (const name of names) {
      const value = config[name]
      if (
        /token|secret|credential|password|passphrase|apikey|privatekey|authorization/iu.test(
          name.replaceAll('_', ''),
        ) ||
        (typeof value === 'string' && /^(?:sk-[\w-]+|Bearer\s+\S+|AIza[\w-]{20,})$/iu.test(value.trim()))
      )
        throw invalidConfig()
    }
    return digest(Buffer.from(JSON.stringify(names.map(name => [name, config[name]]))))
  } catch {
    throw invalidConfig()
  }
}

// Node retains file: modules even when publication fails after importing a validator.
const imported = new Map<string, string>()

export async function openFrozenPublication(projectRoot: string, options: Options = {}): Promise<FrozenPublication> {
  const root = realpathSync(projectRoot)
  const identity = engineIdentity()
  if ((identity.kind !== 'source-and-lockfile' && identity.kind !== 'cli-bundle') || !identity.digest)
    throw new DebugFault('identity', 'UNKNOWN_ENGINE', '/pack/engineDigest', '无法核实环境服务的引擎身份。')
  const engine: RunEngine = Object.freeze({ ...identity, kind: identity.kind, digest: identity.digest })
  const source = options.plugins ?? authoringPlugins()
  const readSettings = () => {
    try {
      return hostPluginSettings(
        options.settingsFile !== undefined
          ? JSON.parse(readFileSync(options.settingsFile, 'utf8'))
          : typeof source === 'function'
            ? source()
            : source,
      )
    } catch {
      throw invalidConfig()
    }
  }
  const settings = readSettings()
  // Pin the entry bytes before buildPublication can import a validator. Never open
  // unapproved modules or include unrelated launcher settings in the public identity.
  const initial = new Map<
    string,
    { path: string; artifactDigest: string; configDigest: string; manifest: Approved['manifest'] }
  >()
  if (settings.length) {
    const selected = manifest(root).plugins
    const discovered = await Promise.all(
      settings.map(async setting => ({
        setting,
        sidecar: await readPluginManifest(setting.path).catch(() => undefined),
      })),
    )
    for (const [id, wanted] of Object.entries(selected ?? {})) {
      if (officialPackPlugins.some(plugin => plugin.id === id)) continue
      const matches = discovered.filter(entry => entry.sidecar?.id === id)
      const { setting, sidecar } = matches[0] ?? {}
      if (
        matches.length !== 1 ||
        !setting ||
        !sidecar ||
        !shouldLoadHostPlugin(setting) ||
        (wanted.version !== undefined && wanted.version !== sidecar.version)
      )
        throw invalidConfig()
      const config = configDigest(sidecar, setting)
      try {
        const path = realpathSync(setting.path)
        const artifactDigest = digest(readFileSync(path))
        const previous = imported.get(path)
        if (previous && previous !== artifactDigest) throw changed()
        initial.set(setting.id, { path, artifactDigest, configDigest: config, manifest: sidecar })
      } catch {
        throw changed()
      }
    }
    for (const entry of initial.values()) imported.set(entry.path, entry.artifactDigest)
  }
  const path = mkdtempSync(join(tmpdir(), 'perspectra-env-publication-'))
  let closed = false
  function close() {
    if (closed) return
    try {
      rmSync(path, { recursive: true, force: true, maxRetries: 5 })
      closed = true
    } catch (cause) {
      throw new Error('清理环境冻结发布目录失败。', { cause })
    }
  }
  try {
    const installed = Object.freeze(settings.filter(setting => initial.has(setting.id)))
    for (const setting of installed) {
      if (setting.config) Object.freeze(setting.config)
      Object.freeze(setting)
    }
    const { selection, ...catalog } = await withAuthoringPlugins(installed, async () => {
      await buildPublication(root, path)
      return capabilityContent(path)
    })
    const approved = selection.approved
    if (approved.length !== initial.size) throw changed()
    const plugins = approved.map(entry => {
      const { manifest, descriptor, setting } = entry
      const pinned = initial.get(setting.id)
      if (!pinned || !same(manifest, pinned.manifest)) throw changed()
      return Object.freeze({
        id: descriptor.id,
        version: manifest.version,
        artifactDigest: pinned.artifactDigest,
        configDigest: pinned.configDigest,
        ...('dataVersion' in descriptor && typeof descriptor.dataVersion === 'number'
          ? { dataVersion: descriptor.dataVersion }
          : {}),
      })
    })
    Object.freeze(plugins)
    const pack: EnvironmentPack = Object.freeze({
      id: catalog.pack.packId,
      version: catalog.pack.packVersion,
      sourceSchemaVersion: 'worldpack-source/v5',
      packHash: catalog.pack.packHash,
      exportDigest: await exportDigest(path),
      engineDigest: engine.digest,
      plugins,
    })
    function verifyLivePlugins() {
      if (closed) throw new DebugFault('identity', 'PUBLICATION_CLOSED', '/pack', '冻结发布已关闭。')
      if (!installed.length) return
      try {
        const live = readSettings().filter(setting => initial.has(setting.id))
        if (!same(live, installed)) throw changed()
        for (const { setting, manifest } of approved) {
          const current = parsePluginManifest(JSON.parse(readFileSync(pluginManifestPath(setting.path), 'utf8')))
          const pinned = initial.get(setting.id)!
          if (
            !same(manifest, current) ||
            realpathSync(setting.path) !== pinned.path ||
            digest(readFileSync(pinned.path)) !== pinned.artifactDigest
          )
            throw changed()
        }
      } catch {
        // Settings or parse errors may carry private values. Never forward them.
        throw changed()
      }
    }
    verifyLivePlugins()
    return Object.freeze({
      root,
      path,
      engine,
      pack,
      hasActivities: catalog.menus.size > 0,
      catalog,
      verifyLivePlugins,
      withPlugins<T>(run: () => T) {
        verifyLivePlugins()
        return withAuthoringPlugins(installed, run)
      },
      close,
    })
  } catch (error) {
    close()
    throw error
  }
}
