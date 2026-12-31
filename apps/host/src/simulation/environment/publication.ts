import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { isPromise } from 'node:util/types'
import type { RunEngine } from '@perspectra/sdk/debug'
import { authoringPlugins, withAuthoringPlugins } from '../../authoring-installation.ts'
import { capabilityContent } from '../../editor/capability-content.ts'
import { buildPublication } from '../../editor/export.ts'
import { parsePluginManifest, pluginManifestPath, resolvePluginConfig } from '../../host-plugin-manifest.ts'
import { hostPluginSettings, shouldLoadHostPlugin, type HostPluginSettings } from '../../host-plugin-settings.ts'
import { officialPackPlugins } from '../../official-pack-metadata.ts'
import { manifest } from '../../pack-source.ts'
import { readPluginManifest } from '../../plugin-manifest-file.ts'
import { digest, engineIdentity, exportDigest } from '../acceptance-identity.ts'
import type { EnvironmentPack } from './protocol.ts'
import { EnvironmentFault } from './validate.ts'

type Catalog = Awaited<ReturnType<typeof capabilityContent>>
type Approved = Catalog['selection']['approved'][number]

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
  return new EnvironmentFault('identity', 'PLUGINS_CHANGED', '/pack/plugins', '获准插件或配置已改变，请重启环境服务。')
}

function invalidConfig() {
  return new EnvironmentFault(
    'identity',
    'INVALID_PLUGIN_CONFIG',
    '/pack/plugins',
    '插件配置无效，凭据不能写入普通设置。',
  )
}

const credentialKey =
  /^(?:(?:access|api|auth|bearer|id|refresh|session)?token|(?:api|access|private|secret)key|(?:api|app|client)?secret|credentials?|password|passphrase|authorization)$/iu
const credentialValue = /^(?:sk-\S+|(?:Bearer|Basic)\s+\S+|AIza[\w-]{20,}|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----)/iu

// resolvePluginConfig already rejects saved values for every declared secret.
// Check even the ordinary defaults for mislabeled credentials before hashing.
function configDigest(manifest: Approved['manifest'], setting: HostPluginSettings) {
  try {
    const config = resolvePluginConfig(manifest, setting.config)
    const names = Object.keys(config).sort()
    for (const name of names) {
      const value = config[name]
      if (
        credentialKey.test(name.replaceAll('_', '')) ||
        (typeof value === 'string' && credentialValue.test(value.trim()))
      )
        throw invalidConfig()
    }
    return digest(Buffer.from(JSON.stringify(names.map(name => [name, config[name]]))))
  } catch {
    throw invalidConfig()
  }
}

// Follow literal relative imports, re-exports and requires only. A plugin can share
// its directory with unrelated installations, launcher settings and credentials.
const localModule = /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)(['"`])(\.\.?\/[^'"`\r\n]+)\1/gu

function pluginDigest(entry: string, pending?: Map<string, string>) {
  const root = dirname(entry)
  const files = new Set([entry])
  const parts: [string, string][] = []
  for (const path of files) {
    const bytes = readFileSync(path)
    const hash = digest(bytes)
    pending?.set(path, hash)
    parts.push([relative(root, path).replaceAll('\\', '/'), hash])
    if (/\.json$/iu.test(path)) continue
    const resolver = createRequire(path)
    for (const match of bytes.toString('utf8').matchAll(localModule)) {
      let dependency: string
      try {
        dependency = resolver.resolve(match[2]!)
      } catch (error) {
        // Absent optional imports and examples in comments belong to the native loader.
        if ((error as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND') continue
        throw error
      }
      if (/\.(?:[cm]?js|json)$/iu.test(dependency)) files.add(dependency)
    }
  }
  return parts.length === 1 ? parts[0]![1] : digest(Buffer.from(JSON.stringify(parts)))
}

// Node retains modules even after failed publication. Pin each resolved file (two
// entries can share one cached dependency) as well as each entry's complete graph.
const imported = new Map<string, string>()

export async function openFrozenPublication(projectRoot: string, options: Options = {}): Promise<FrozenPublication> {
  try {
    return await freeze(projectRoot, options)
  } catch (cause) {
    if (cause instanceof EnvironmentFault) throw cause
    // File and validator messages can contain local paths or settings.
    throw new EnvironmentFault('identity', 'PUBLICATION_FAILED', '/pack', '无法读取或冻结世界包发布内容。')
  }
}

async function freeze(projectRoot: string, options: Options): Promise<FrozenPublication> {
  const root = realpathSync(projectRoot)
  const identity = engineIdentity()
  if ((identity.kind !== 'source-and-lockfile' && identity.kind !== 'cli-bundle') || !identity.digest)
    throw new EnvironmentFault('identity', 'UNKNOWN_ENGINE', '/pack/engineDigest', '无法核实环境服务的引擎身份。')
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
  // Pin local modules before buildPublication can import a validator. Never open
  // unapproved modules or include unrelated launcher settings in the public identity.
  const initial = new Map<
    string,
    { path: string; artifactDigest: string; configDigest: string; manifest: Approved['manifest'] }
  >()
  if (settings.length) {
    const pending = new Map<string, string>()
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
        const artifactDigest = pluginDigest(path, pending)
        pending.set('graph:' + path, artifactDigest)
        initial.set(setting.id, { path, artifactDigest, configDigest: config, manifest: sidecar })
      } catch {
        throw changed()
      }
    }
    for (const [key, hash] of pending) {
      const previous = imported.get(key)
      if (previous && previous !== hash) throw changed()
    }
    for (const [key, hash] of pending) imported.set(key, hash)
  }
  const path = mkdtempSync(join(tmpdir(), 'perspectra-env-publication-'))
  let closed = false
  function close() {
    if (closed) return
    try {
      rmSync(path, { recursive: true, force: true, maxRetries: 5 })
      closed = true
    } catch {
      throw new EnvironmentFault('identity', 'PUBLICATION_CLEANUP_FAILED', '/pack', '清理环境冻结发布目录失败。')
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
      if (closed) throw new EnvironmentFault('identity', 'PUBLICATION_CLOSED', '/pack', '冻结发布已关闭。')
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
            pluginDigest(pinned.path) !== pinned.artifactDigest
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
        const result = withAuthoringPlugins(installed, run)
        function checked<V>(value: V): V {
          verifyLivePlugins()
          return value
        }
        return isPromise(result) ? (result.then(checked) as T) : checked(result)
      },
      close,
    })
  } catch (error) {
    close()
    throw error
  }
}
