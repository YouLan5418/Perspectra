import { extractPack } from './zip-pack.ts'
import { importRevision, retireImport, storedImport, type ManagedImport } from './managed-import.ts'
import { validateInstalledPack } from '../../host/src/pack-validation.ts'
import { storyValidationComposition } from '../../host/src/authoring-installation.ts'
import {
  playSettings,
  embeddingParameters,
  readingPreferences,
  DEFAULT_READING,
  audioPreferences,
  DEFAULT_AUDIO,
  launcherPreferencesFromStage,
  type PlaySettings,
  type ReadingPreferences,
  type AudioPreferences,
} from '../../host/src/play-settings.ts'
import {
  hostPluginNativeAllowed,
  hostPluginLoadFailureMessage,
  isSafeHostPluginFailureMessage,
  hostPluginSettings,
  pluginSecretValues,
  shouldLoadHostPlugin,
  type HostPluginSettings,
} from '../../host/src/host-plugin-settings.ts'
import { savedPluginConfig } from '../../host/src/host-plugin-manifest.ts'
import { PACK_PLUGIN_MANIFEST_ID_REQUIRED, readPluginManifest } from '../../host/src/plugin-manifest-file.ts'
import type { PluginManifest } from '@perspectra/sdk'
import {
  ChatTransportError,
  supportedThinkingLevels,
  testTextCall,
  importPresets,
  exportPresets,
  namedPreset,
  rolePreset,
  assignPackRolePresets,
  type PackRolePresets,
  type RolePreset,
} from '@perspectra/providers/chat'
import { exportStoryTree, importStoryTree } from '../../host/src/story-backup.ts'
import { exportStoryExcerpt } from '../../host/src/story-excerpt-export.ts'
import { exportStoryNode, importStoryNode, readSnapshotRevision } from '../../host/src/story-share.ts'
import { assembleRoleplay } from '../../host/src/official-bundle.ts'
import { inspectPackUpgrade, upgradeWorldSave, type PackUpgradeOptions } from '../../host/src/runtime/pack-upgrade.ts'
import { RevisionStore } from '../../host/src/runtime/revision-store.ts'
import { currentWorldDirectory } from '../../host/src/tail-storage.ts'
import { reachableSaves } from '../src/domain.ts'
import { readStoryNodes, restoreStoryNode, storyId } from '../../host/src/story-nodes.ts'
import {
  ModelPresets,
  packPreset,
  packRolePresets,
  presetChoice,
  callablePresetCharacters,
  checkBundled,
} from '../../host/src/model-presets.ts'
import {
  brokenModels,
  embeddingEndpoint,
  embeddingPreferences,
  instanceModels,
  listModels,
  migrateModels,
  modelEndpoint,
  modelConnection,
  modelEnvironment,
  storedModels,
  type InstanceModels,
  type ModelConnection,
  type EmbeddingPreferences,
} from '../../host/src/model-connections.ts'
import { FrontendAuthorizations, type FrontendIdentity } from '../../host/src/frontend-authorization.ts'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile, copyFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { manifest as packManifest } from '../../host/src/pack-source.ts'
import { readPackConfiguration, savePackConfiguration } from '../../host/src/pack-config.ts'
import { pendingSaveInitialization, preflightSave } from '../../host/src/save-preflight.ts'
import { inspectPackWeb } from '../../host/src/runtime/pack-frontend.ts'
import {
  checkPluginRequirements,
  readPackRequirements,
  requirementMessage,
} from '../../host/src/plugin-requirements.ts'
import { startEditorServer, type EditorServer } from '../../host/src/editor/server.ts'

interface Pack {
  id: string
  version: string
  title: string
  path: string
  hash: string
  managedImport?: ManagedImport
}
interface IndexDirectoryOptions {
  previous?: Pack
  expectedId?: string
  expectedHash?: string
  managedImport?: ManagedImport
}
function checkEditorPack(pack: Pack) {
  let source: ReturnType<typeof packManifest>
  try {
    source = packManifest(pack.path)
  } catch {
    // Broken sources must still open for repair.
    return
  }
  if (source.packId !== pack.id) throw new PackIdentityError()
}
interface Storyline {
  id: string
  name: string
  packHash?: string
  parentStorylineId: string | null
  parentNodeId: string | null
}
interface Instance {
  currentStorylineId: string
  storylines: Storyline[]
  id: string
  packageId: string
  packageVersion: string
  packHash: string
  name: string
  lastPlayedAt: string | null
  models?: InstanceModels
}
interface Index {
  packs: Pack[]
  instances: Instance[]
  connections: ModelConnection[]
  lastModels?: InstanceModels
  preferences: {
    embeddings?: EmbeddingPreferences
    memoryNone?: boolean
    largeText: boolean
    theme?: 'system' | 'light' | 'dark'
    reading?: ReadingPreferences
    audio?: AudioPreferences
    hostPlugins?: HostPluginSettings[]
  }
  playSettings?: Record<string, PlaySettings>
}
function packCharacters(pack: CompiledWorldPackV5) {
  return callablePresetCharacters(pack.content.characters, pack.content.playerSlots[0]?.characterId)
}
/** 世界包根目录的约定封面；只供启动器展示，不进入编译产物与世界事实。 */
const COVER_FILES = [
  ['cover.webp', 'image/webp'],
  ['cover.png', 'image/png'],
  ['cover.jpg', 'image/jpeg'],
  ['cover.jpeg', 'image/jpeg'],
] as const
const COVER_LIMIT = 4 * 1024 * 1024
async function packCover(path: string): Promise<string | null> {
  for (const [name, type] of COVER_FILES) {
    try {
      const bytes = await readFile(join(path, name))
      return bytes.length > COVER_LIMIT ? null : 'data:' + type + ';base64,' + bytes.toString('base64')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
    }
  }
  return null
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请求无效。')
  return value as Record<string, unknown>
}
export interface SkippedPlugin {
  id: string
  reason: 'permission' | 'manifest' | 'config' | 'import' | 'version' | 'apply'
  /** Host-written text for manifest and config problems, e.g. which field to fill in. */
  detail?: string
}
const SKIP_REASONS = ['permission', 'manifest', 'config', 'import', 'version', 'apply']
/** What the settings page shows about a plugin file: its manifest, that it has none, or why it is unreadable. */
export type PluginManifestInfo = { manifest: PluginManifest } | { missing: true } | { error: string }
async function inspectPlugin(path: string): Promise<PluginManifestInfo> {
  try {
    const manifest = await readPluginManifest(path)
    return manifest ? { manifest } : { missing: true }
  } catch (error) {
    return { error: (error as Error).message }
  }
}
/** The game process reports skipped plugins by ID and reason only; anything malformed is dropped. */
function skippedPlugins(value: unknown): SkippedPlugin[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (item): item is SkippedPlugin =>
        !!item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        item.id.length > 0 &&
        item.id.length <= 64 &&
        SKIP_REASONS.includes(item.reason),
    )
    .slice(0, 16)
    .map(item => ({
      id: item.id,
      reason: item.reason,
      ...(typeof item.detail === 'string' && item.detail.length <= 300 ? { detail: item.detail } : {}),
    }))
}
class NewerConfigError extends Error {}
class PackIdentityError extends Error {
  constructor() {
    super('目录中的世界包 ID 已改变；请恢复原包或将新包单独重新载入。')
  }
}
export function launcherError(error: unknown): string {
  if (!(error instanceof Error)) return 'Launcher 本机操作失败。'
  if (!('code' in error)) return error instanceof SyntaxError ? '文件格式无效，请检查所选文件。' : error.message
  switch (error.code) {
    case 'ENOSPC':
      return '磁盘空间不足，请释放空间后重试。'
    case 'EBUSY':
    case 'EEXIST':
      return '文件被占用或已存在，请关闭占用程序或更换位置后重试。'
    case 'EPERM':
    case 'EACCES':
      return '没有文件访问权限，请检查目录权限或选择可写位置。'
    case 'ENOENT':
      return '文件或目录不存在，请检查位置，重新选择文件。'
    default:
      return 'Launcher 本机操作失败，请检查文件和目录后重试。'
  }
}
export function startupFailure(data: Record<string, unknown>, stderr = ''): string {
  const skipped = skippedPlugins(data.skippedPlugins).map(plugin => plugin.id)
  const pluginFailure = isSafeHostPluginFailureMessage(data.message) ? data.message : undefined
  const missing =
    typeof data.missingCapability === 'string' && /^[a-z][a-z0-9-]{0,40}@[^\s]{1,80}$/u.test(data.missingCapability)
      ? data.missingCapability
      : undefined
  const skippedNote = skipped.length ? `本次加载失败已跳过的插件：${skipped.join('、')}。` : ''
  if (typeof data.pluginRequirement === 'string' && data.pluginRequirement.length <= 2000)
    return `${data.pluginRequirement}。${skippedNote}`
  if (pluginFailure) return `${pluginFailure}${skippedNote}`
  if (missing)
    return `世界包需要宿主能力 ${missing}，但没有已启用的插件提供它。${skippedNote}请在设置中启用或修复对应插件后重试。`
  const details = [typeof data.message === 'string' ? data.message : '', stderr].join('\n')
  if (/\bE5\b|multilingual-e5|onnxruntime|记忆资产/i.test(details))
    return '本地 E5 记忆资源缺失或加载失败，请补齐资源，或在设置中开启轻量模式后重试。'
  if (/user_version|版本过高|更新版本|schema version/i.test(details))
    return '存档版本不兼容，请升级 Perspectra 后再打开。'
  if (/退役/.test(details)) return '存档包含已退役的数据，请使用原版本打开。'
  if (/packHash|pack hash|世界包.*(?:不匹配|不一致|改变)/i.test(details))
    return '世界包与存档不匹配，请重新载入原版本世界包。'
  if (/EADDRINUSE|EADDRNOTAVAIL|端口占用/i.test(details)) return '本地端口不可用，请关闭占用端口的程序后重试。'
  if (/SQLITE_BUSY|database is locked|已有可写运行实例/i.test(details)) return '存档正在使用，请先关闭其他游戏实例。'
  if (/SQLITE_CORRUPT|SQLITE_NOTADB|application_id|database disk image|not a database|数据库损坏/i.test(details))
    return '存档数据库损坏或格式不符，请核对存档或从备份恢复。'
  if (skipped.length) return `Core 初始化失败。${skippedNote}请检查包、存档、本机记忆依赖与这些插件文件。`
  return 'Core 初始化失败；请检查包、存档及本机记忆依赖。'
}
/** Saved values must fit the manifest beside each plugin file; secrets are refused here (credential store only). */
async function checkedPluginConfig(plugins: HostPluginSettings[]): Promise<HostPluginSettings[]> {
  for (const plugin of plugins) {
    if (plugin.config === undefined || !Object.keys(plugin.config).length) continue
    const info = await inspectPlugin(plugin.path)
    if ('error' in info) throw new TypeError(`插件 ${plugin.id}：${info.error}`)
    try {
      savedPluginConfig('manifest' in info ? info.manifest : undefined, plugin.config)
    } catch (error) {
      throw new TypeError(`插件 ${plugin.id}：${(error as Error).message}`)
    }
  }
  return plugins
}
/** Consent belongs to a file. Changing its path revokes execution and the selected launch together. */
function preserveHostPluginConsent(
  previous: readonly HostPluginSettings[],
  next: HostPluginSettings[],
): HostPluginSettings[] {
  const saved = new Map(previous.map(plugin => [plugin.id, plugin]))
  return next.map(plugin => {
    const old = saved.get(plugin.id)
    return old && old.path !== plugin.path ? { ...plugin, nativeAllowed: false, enabled: false } : plugin
  })
}
function text(value: unknown, label: string, max = 4096): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(label + '无效。')
  return value.trim()
}
/** Keys arrive per request from the Tauri credential store and are never kept here. */
function apiKeys(value: unknown): Record<string, string> {
  if (value === undefined) return {}
  const data = object(value)
  for (const key of Object.values(data))
    if (typeof key !== 'string' || key.length > 8192) throw new Error('API Key 无效。')
  return data as Record<string, string>
}
async function terminate(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>(done => {
    // Allow two sequential world provider deadlines (5 s each) and Host root cleanup (2 s),
    // with time left for the reply to Tauri's 15 s stop request.
    const timer = setTimeout(() => {
      if (process.platform === 'win32' && child.pid) {
        const kill = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        kill.once('close', () => done())
        kill.once('error', () => {
          child.kill()
          done()
        })
      } else {
        child.kill('SIGKILL')
        done()
      }
    }, 13_000)
    child.once('exit', () => {
      clearTimeout(timer)
      done()
    })
    if (child.connected) child.send({ type: 'shutdown' }, () => {})
    else child.kill()
  })
}

/** Local launcher metadata and child ownership only; world state stays in the existing runtime. */
export class LauncherCore {
  readonly #revisionStore: RevisionStore
  #index: Index = { packs: [], instances: [], connections: [], preferences: { largeText: false } }
  #child: ChildProcess | undefined
  #active: { instanceId: string; url: string; frontendMode: 'sandbox' | 'trusted' } | undefined
  #error = ''
  /** Source pack editors opened by the launcher. */
  #editorServers = new Map<string, EditorServer>()
  #editorLaunch: { packageId: string; path: string } | undefined
  #startingGame = false
  async #closeEditorServers(): Promise<void> {
    this.#editorLaunch = undefined
    const servers = [...this.#editorServers.values()]
    this.#editorServers.clear()
    await Promise.all(servers.map(server => server.close()))
  }
  /** From the most recent game launch, kept after it stops so settings can still point at the plugin. */
  #skippedPlugins: SkippedPlugin[] = []
  #optionalPluginNote = ''
  /** Per saved plugin ID, re-read when settings are saved or a game starts. */
  #pluginManifests: Record<string, PluginManifestInfo> = {}
  async #readPluginManifests(): Promise<void> {
    const plugins = (this.#index.preferences.hostPlugins ?? []).filter(plugin => plugin.path)
    this.#pluginManifests = Object.fromEntries(
      await Promise.all(plugins.map(async plugin => [plugin.id, await inspectPlugin(plugin.path)] as const)),
    )
  }
  /** Refuses when a required plugin is not in force, listing everything at once; returns what optional ones lack. */
  async checkPackPlugins(packPath: string, { startingGame = false } = {}): Promise<string> {
    await this.#readPluginManifests()
    const settings = this.#index.preferences.hostPlugins ?? []
    const installed = settings.map(plugin => {
      const info = this.#pluginManifests[plugin.id]
      const manifest = info && 'manifest' in info ? info.manifest : undefined
      if (startingGame && shouldLoadHostPlugin(plugin) && !manifest?.id) {
        const detail = info && 'error' in info ? info.error : PACK_PLUGIN_MANIFEST_ID_REQUIRED
        throw new Error(hostPluginLoadFailureMessage(plugin.id, 'manifest', detail))
      }
      return {
        id: manifest?.id,
        version: manifest?.version,
        nativeAllowed: hostPluginNativeAllowed(plugin),
        enabled: plugin.enabled,
      }
    })
    const problems = checkPluginRequirements(await readPackRequirements(packPath), installed)
    const required = problems.filter(problem => !problem.optional)
    if (required.length) {
      const details = required.map(problem => {
        if (problem.kind !== 'disabled') return requirementMessage([problem])
        const allowed = installed.some(plugin => plugin.id === problem.id && plugin.nativeAllowed)
        const reason = allowed ? '没有启用' : '尚未允许在本机执行'
        return `插件 ${problem.id} ${reason}（需要 ${problem.version}）`
      })
      throw new Error('这个世界包需要的插件有问题：' + details.join('；'))
    }
    if (startingGame) {
      const unallowedSelection = settings.find(plugin => plugin.enabled && !hostPluginNativeAllowed(plugin))
      if (unallowedSelection)
        throw new Error(
          hostPluginLoadFailureMessage(unallowedSelection.id, 'permission', '请先在插件设置中允许在本机执行'),
        )
    }
    return validateInstalledPack(packPath, settings)
  }
  #frontends: Record<
    string,
    { kind: 'default' | 'custom'; mode: 'sandbox' | 'trusted'; digest: string; capabilities: string[] }
  > = {}
  #authorizations(): FrontendAuthorizations {
    return new FrontendAuthorizations(this.root)
  }
  async #inspect(instance: Instance, launchPackPath?: string) {
    const pack = this.#index.packs.find(p => p.id === instance.packageId)!
    const path = launchPackPath ?? this.#launchPath(instance, pack)
    const source = packManifest(path)
    if (source.packId !== instance.packageId) throw new PackIdentityError()
    const web = await inspectPackWeb(path)
    const identity: FrontendIdentity = {
      instanceId: instance.id,
      packageId: pack.id,
      packageVersion: source.packVersion,
      digest: web?.digest ?? '',
    }
    const mode = web && (await this.#authorizations().valid(identity)) ? 'trusted' : 'sandbox'
    this.#frontends[instance.id] = {
      kind: web ? 'custom' : 'default',
      mode,
      digest: identity.digest,
      capabilities: web?.manifest.capabilities ?? [],
    }
    if (mode !== 'trusted' && this.#active?.instanceId === instance.id && this.#active.frontendMode === 'trusted')
      await this.#revokeRunning(instance.id)
    return { identity, web, mode }
  }
  async #revokeRunning(instanceId: string): Promise<void> {
    if (this.#active?.instanceId !== instanceId || !this.#child) return
    const child = this.#child
    try {
      await new Promise<void>((done, reject) => {
        const timer = setTimeout(() => finish(new Error('Core 未确认前端撤销。')), 5000)
        const finish = (error?: Error) => {
          clearTimeout(timer)
          child.off('message', message)
          child.off('exit', exited)
          if (error) reject(error)
          else done()
        }
        const message = (value: unknown) => {
          if (value && typeof value === 'object' && 'type' in value && value.type === 'frontend-revoked') finish()
        }
        const exited = () => finish()
        child.on('message', message)
        child.once('exit', exited)
        child.send({ type: 'frontend-revoke' }, error => {
          if (error) finish(new Error('撤销通知失败。'))
        })
      })
      if (this.#active) this.#active.frontendMode = 'sandbox'
    } catch {
      await this.stop()
      throw new Error('授权已撤销，但 Core 未确认切换；已结束游戏，已提交进度保留。')
    }
  }
  #characters: Record<string, { id: string; name: string }[]> = {}
  #presets: ModelPresets
  #recommended: Record<string, RolePreset> = {}
  #bundled: Record<string, PackRolePresets> = {}
  #setBundled(packId: string, bundled: PackRolePresets | undefined) {
    if (bundled) this.#bundled[packId] = checkBundled(this.#characters[packId] ?? [], bundled)
    else delete this.#bundled[packId]
  }
  #details: Record<string, { description: string; hasCover: boolean; error?: string }> = {}
  #covers: Record<string, string> = {}
  async #describe(pack: Pack, compiled: CompiledWorldPackV5) {
    const cover = await packCover(pack.path)
    if (cover) this.#covers[pack.id] = cover
    else delete this.#covers[pack.id]
    this.#details[pack.id] = { description: compiled.content.world.description ?? '', hasCover: cover !== null }
  }
  constructor(
    readonly repository: string,
    readonly root: string,
  ) {
    this.#presets = new ModelPresets(root)
    this.#revisionStore = new RevisionStore(join(root, 'revisions'))
  }
  // 只保留磁盘上的扩展字段，独立于运行数据，避免进入快照、插件参数或模型请求。
  #extensions = new Map<string, Record<string, unknown>>()
  #corrupt: string | undefined
  #configBlocked = false
  async initialize(): Promise<void> {
    this.#configBlocked = true
    this.#corrupt = undefined
    let original: string | undefined
    await mkdir(this.root, { recursive: true })
    let migrated = false
    try {
      original = await readFile(join(this.root, 'launcher.json'), 'utf8')
      const parsed = object(JSON.parse(original))
      if (typeof parsed.schemaVersion === 'number' && parsed.schemaVersion > 1)
        throw new NewerConfigError('该配置由更新版本的 Perspectra 生成，请升级后再试。')
      if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1) throw new Error('schemaVersion')
      if (!Array.isArray(parsed.packs) || !Array.isArray(parsed.instances)) throw new Error('index')
      this.#extensions.clear()
      const retain = (key: string, source: Record<string, unknown>, known: string[]) => {
        const extra = Object.entries(source).filter(
          ([field]) => !known.includes(field) && !/^(?:apiKeys?|token|password|secret|authorization)$/i.test(field),
        )
        if (extra.length) this.#extensions.set(key, Object.fromEntries(extra))
      }
      migrated = parsed.connections === undefined && parsed.defaults !== undefined
      const migration = migrated ? migrateModels(parsed) : undefined
      const connections = migration
        ? migration.connections
        : (Array.isArray(parsed.connections) ? parsed.connections : []).map(value => {
            const source = object(value)
            const { id, name, protocol, endpoint, cacheMode, toolProtocolMode } = source
            const connection = modelConnection({ id, name, protocol, endpoint, cacheMode, toolProtocolMode })
            retain('connection:' + connection.id, source, [
              'id',
              'name',
              'protocol',
              'endpoint',
              'cacheMode',
              'toolProtocolMode',
            ])
            return connection
          })
      if (new Set(connections.map(c => c.id)).size !== connections.length) throw new Error('connections')
      const packs = parsed.packs.map(value => {
        const p = object(value)
        const managedImport = storedImport(p.managedImport)
        const pack = {
          ...(managedImport ? { managedImport } : {}),
          id: text(p.id, '包 ID'),
          version: text(p.version, '包版本'),
          title: text(p.title, '包名称'),
          path: text(p.path, '包路径'),
          hash: text(p.hash, '包 Hash'),
        }
        retain('pack:' + pack.id, p, [...Object.keys(pack), 'managedImport'])
        return pack
      })
      const instances = parsed.instances.map(value => {
        const i = object(value)
        const id = text(i.id, '实例 ID', 40)
        if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('instance id')
        if (!(i.lastPlayedAt === null || typeof i.lastPlayedAt === 'string')) throw new Error('lastPlayedAt')
        const lines: Storyline[] =
          i.storylines === undefined
            ? [{ id: 'main', name: '主时间线', parentStorylineId: null, parentNodeId: null }]
            : (Array.isArray(i.storylines) ? i.storylines : []).map(value => {
                const line = object(value),
                  lineId = line.id === 'main' ? 'main' : storyId(line.id)
                retain('line:' + id + ':' + lineId, line, [
                  'id',
                  'name',
                  'packHash',
                  'parentStorylineId',
                  'parentNodeId',
                ])
                return {
                  id: lineId,
                  ...(line.packHash === undefined ? {} : { packHash: text(line.packHash, '故事线包 Hash') }),
                  name: text(line.name, '故事线名称', 80),
                  parentStorylineId:
                    line.parentStorylineId === null
                      ? null
                      : line.parentStorylineId === 'main'
                        ? 'main'
                        : storyId(line.parentStorylineId),
                  parentNodeId: line.parentNodeId === null ? null : storyId(line.parentNodeId),
                }
              })
        const currentStorylineId =
          i.currentStorylineId === undefined ? 'main' : text(i.currentStorylineId, '故事线 ID', 40)
        if (
          !lines.length ||
          new Set(lines.map(l => l.id)).size !== lines.length ||
          !lines.some(l => l.id === currentStorylineId) ||
          lines.some(l => l.parentStorylineId !== null && !lines.some(p => p.id === l.parentStorylineId))
        )
          throw new Error('storyline references')
        const instance: Instance = {
          currentStorylineId,
          storylines: lines,
          id,
          packageId: text(i.packageId, '包 ID'),
          packageVersion: text(i.packageVersion, '包版本'),
          packHash: text(i.packHash, '包 Hash'),
          name: text(i.name, '实例名称', 80),
          lastPlayedAt: i.lastPlayedAt as string | null,
        }
        retain('instance:' + id, i, [...Object.keys(instance), 'models', 'model'])
        const models = migration
          ? migration.instanceModels[id]
          : i.models === undefined
            ? undefined
            : storedModels(i.models)
        return models === undefined ? instance : { ...instance, models }
      })
      const lastModels = migration
        ? migration.lastModels
        : parsed.lastModels === undefined
          ? undefined
          : storedModels(parsed.lastModels)
      if (
        new Set(packs.map(p => p.id)).size !== packs.length ||
        new Set(instances.map(i => i.id)).size !== instances.length ||
        instances.some(i => !packs.some(p => p.id === i.packageId))
      )
        throw new Error('index references')
      const preferences = parsed.preferences === undefined ? { largeText: false } : object(parsed.preferences)
      if (
        preferences.theme !== undefined &&
        (typeof preferences.theme !== 'string' || !['system', 'light', 'dark'].includes(preferences.theme))
      )
        throw new Error('theme')
      if (typeof preferences.largeText !== 'boolean') throw new Error('largeText')
      const settings =
        parsed.playSettings === undefined
          ? {}
          : Object.fromEntries(
              Object.entries(object(parsed.playSettings)).map(([id, value]) => {
                if (!packs.some(pack => pack.id === id)) throw new Error('unknown package settings')
                return [id, playSettings(value)]
              }),
            )
      if (preferences.memoryNone !== undefined && typeof preferences.memoryNone !== 'boolean')
        throw new Error('memoryNone')
      retain('root', parsed, [
        'schemaVersion',
        'defaults',
        'packs',
        'instances',
        'connections',
        'lastModels',
        'playSettings',
        'preferences',
      ])
      retain('preferences', preferences, [
        'embeddings',
        'theme',
        'largeText',
        'reading',
        'audio',
        'hostPlugins',
        'memoryNone',
        'palette',
      ])
      this.#index = {
        playSettings: settings,
        packs,
        instances,
        connections,
        ...(lastModels === undefined ? {} : { lastModels }),
        preferences: {
          ...(preferences.embeddings === undefined ? {} : { embeddings: embeddingPreferences(preferences.embeddings) }),
          ...(preferences.memoryNone === undefined ? {} : { memoryNone: preferences.memoryNone }),
          largeText: preferences.largeText,
          ...(preferences.theme === undefined ? {} : { theme: preferences.theme as 'system' | 'light' | 'dark' }),
          ...(preferences.reading === undefined ? {} : { reading: readingPreferences(preferences.reading) }),
          ...(preferences.audio === undefined ? {} : { audio: audioPreferences(preferences.audio) }),
          ...(preferences.hostPlugins === undefined
            ? {}
            : { hostPlugins: hostPluginSettings(preferences.hostPlugins) }),
        },
      }
    } catch (error: unknown) {
      if (error instanceof NewerConfigError) throw error
      if (original !== undefined) {
        this.#corrupt = original
        throw new Error('Launcher 配置损坏；可备份并重置配置，存档文件保留，需重新载入世界包并配置连接。')
      }
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
      migrated = false
    }
    this.#configBlocked = false
    if (migrated) {
      // One-time move to model connections; the untouched original stays beside the new index.
      await copyFile(
        join(this.root, 'launcher.json'),
        join(this.root, 'launcher.backup-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'),
      )
      await this.#save(current => current)
    }
    await this.#presets.load()
    await this.#presets.loadLibrary()
    await this.#recommendations()
    await this.#readPluginManifests()
  }
  async #recommendations() {
    for (const pack of this.#index.packs) {
      try {
        await this.#indexDirectory(pack.path, { previous: pack })
      } catch (error) {
        // Package files are external to the index; one unavailable package must
        // not hide other games or leave stale author metadata available.
        delete this.#recommended[pack.id]
        delete this.#bundled[pack.id]
        delete this.#characters[pack.id]
        delete this.#covers[pack.id]
        this.#details[pack.id] = {
          description: '',
          hasCover: false,
          error:
            error instanceof PackIdentityError
              ? error.message
              : '世界包无法读取或校验，可能已移动、缺失或损坏；请恢复包文件后重新载入。',
        }
      }
    }
  }
  #validMapping(
    instance: Instance,
    choice: ReturnType<typeof presetChoice>,
    characters = this.#characters[instance.packageId] ?? [],
  ) {
    const ids = new Set(characters.map(c => c.id))
    if ([...Object.keys(choice.characters ?? {}), ...Object.keys(choice.memberships ?? {})].some(id => !ids.has(id)))
      throw new Error('预设引用了此包之外或不可调用的角色。')
  }
  // IPC requests and child messages can overlap. Compute each update only after its
  // predecessor has committed (or failed), never from an earlier snapshot.
  #writes = Promise.resolve()
  #save(update: (current: Index) => Index): Promise<void> {
    const saved = this.#writes.then(() => this.#persist(update(this.#index)))
    this.#writes = saved.catch(() => {}) // Report the error to this caller, but keep the queue usable.
    return saved
  }
  async #persist(next: Index): Promise<void> {
    if (this.#configBlocked) throw new Error('配置尚未成功读取，拒绝覆盖。')
    const retained = new Map<string, Record<string, unknown>>()
    const extensions = (key: string) => {
      const value = this.#extensions.get(key)
      if (value) retained.set(key, value)
      return value
    }
    const temporary = join(this.root, 'launcher.' + randomUUID() + '.tmp')
    await writeFile(
      temporary,
      JSON.stringify(
        {
          ...extensions('root'),
          ...next,
          schemaVersion: 1,
          preferences: { ...extensions('preferences'), ...next.preferences },
          packs: next.packs.map(pack => ({ ...extensions('pack:' + pack.id), ...pack })),
          connections: next.connections.map(connection => ({
            ...extensions('connection:' + connection.id),
            ...connection,
          })),
          instances: next.instances.map(instance => ({
            ...extensions('instance:' + instance.id),
            ...instance,
            storylines: instance.storylines.map(line => ({
              ...extensions('line:' + instance.id + ':' + line.id),
              ...line,
            })),
          })),
        },
        null,
        2,
      ) + '\n',
      'utf8',
    )
    await rename(temporary, join(this.root, 'launcher.json'))
    this.#extensions = retained
    this.#index = next
  }
  #instance(id: unknown): Instance {
    const instance = this.#index.instances.find(i => i.id === id)
    if (!instance) throw new Error('实例不存在。')
    return instance
  }
  #idle(): void {
    if (this.#child) throw new Error('请先结束当前游戏。')
  }
  #connection(id: unknown): ModelConnection {
    const connection = this.#index.connections.find(c => c.id === id)
    if (!connection) throw new Error('模型连接不存在。')
    return connection
  }
  #checkEmbeddingUse(id: string) {
    const selected = this.#index.preferences.embeddings
    if (
      [selected?.memory, selected?.attention].some(choice => typeof choice === 'object' && choice.connectionId === id)
    )
      throw new Error('此连接正在用于嵌入。请先到「嵌入模型」切换连接并应用，再修改地址或删除。')
  }
  /** New instances take the last saved choice, else the launcher's proposal, else wait for one. */
  #newModels(proposed: unknown, packageId: string): InstanceModels | undefined {
    if (this.#index.lastModels && !brokenModels(this.#index.lastModels, this.#index.connections))
      return {
        decision: this.#index.lastModels.decision,
        ...(this.#index.lastModels.memory ? { memory: this.#index.lastModels.memory } : {}),
      }
    return proposed === undefined
      ? undefined
      : instanceModels(
          proposed,
          this.#index.connections,
          (this.#characters[packageId] ?? []).map(c => c.id),
        )
  }
  #storyDirectory(instance: Instance, lineId = instance.currentStorylineId): string {
    if (!instance.storylines.some(l => l.id === lineId)) throw new Error('故事线不存在。')
    const root = join(this.root, 'instances', instance.id)
    return lineId === 'main' ? root : join(root, 'storylines', storyId(lineId))
  }
  #storylinePackHash(instance: Instance, lineId = instance.currentStorylineId): string {
    return instance.storylines.find(line => line.id === lineId)?.packHash ?? instance.packHash
  }
  #resolvePackPathForHash(pack: Pack, targetHash: string): string | undefined {
    if (pack.hash === targetHash) return pack.path
    const path = this.#revisionStore.resolvePackDirectory(targetHash)
    if (path && packManifest(path).packId !== pack.id) throw new PackIdentityError()
    return path
  }
  #resolveRevisionPack(pack: Pack) {
    return (hash: string) => this.#resolvePackPathForHash(pack, hash)
  }
  #launchPath(instance: Instance, pack: Pack) {
    const hash = this.#storylinePackHash(instance)
    if (hash === pack.hash) return pack.path
    const directory = currentWorldDirectory(this.#storyDirectory(instance))
    if (!existsSync(join(directory, 'world.sqlite')) || pendingSaveInitialization(directory, pack.id) === 'new')
      return pack.path
    return this.#resolvePackPathForHash(pack, hash) ?? pack.path
  }
  async #bindRevision(instance: Instance, pack: Pack) {
    const lineId = instance.currentStorylineId
    await this.#save(current => ({
      ...current,
      packs: current.packs.map(p => (p.id === pack.id ? pack : p)),
      instances: current.instances.map(i => {
        if (i.id !== instance.id) return i
        const latest = lineId === 'main' || this.#storylinePackHash(i, lineId) === i.packHash
        return {
          ...i,
          ...(latest && { packHash: pack.hash, packageVersion: pack.version }),
          // Pin siblings from legacy indexes before changing their inherited default.
          storylines: i.storylines.map(line => ({
            ...line,
            packHash: line.id === lineId ? pack.hash : (line.packHash ?? i.packHash),
          })),
        }
      }),
    }))
    delete this.#frontends[instance.id]
  }
  async #upgradeOptions(pack: Pack, directory: string): Promise<PackUpgradeOptions> {
    return {
      packPath: pack.path,
      dataDirectory: directory,
      logicalDirectory: directory,
      composition:
        (await storyValidationComposition(pack.path, this.#index.preferences.hostPlugins)) ?? assembleRoleplay(),
    }
  }
  async #applyUpgrade(
    instance: Instance,
    previous: Pack,
    options: PackUpgradeOptions,
    plan: { fromPackHash: string; toPackHash: string },
  ) {
    const { pack, describe } = await this.#prepareDirectory(previous.path, { previous, expectedHash: plan.toPackHash })
    const previousPackPath = this.#resolvePackPathForHash(pack, plan.fromPackHash)
    const result = await upgradeWorldSave({
      ...options,
      revisionStore: this.#revisionStore,
      ...(previousPackPath && { previousPackPath }),
    })
    if (result.toPackHash !== pack.hash) throw new Error('世界包在升级期间已改变，请重新载入。')
    await this.#bindRevision(instance, pack)
    await describe()
    return pack
  }
  // The host publishes immutable nodes by directory rename. An idle poll needs
  // just the names. Details and regular snapshots also check in-place edits.
  #storyCache = new WeakMap<Storyline, { versions: string[]; nodes: ReturnType<typeof readStoryNodes> }>()
  #displayNodes(line: Storyline, directory: string, poll: boolean) {
    const root = join(directory, 'story-nodes')
    if (!existsSync(root)) {
      this.#storyCache.delete(line)
      return []
    }
    const ids = readdirSync(root).filter(id => !id.startsWith('.'))
    const previous = this.#storyCache.get(line)
    if (
      poll &&
      previous &&
      previous.versions.length === ids.length &&
      previous.versions.every((version, i) => version.startsWith(ids[i] + '/'))
    )
      return previous.nodes
    const versions = ids.map(id => {
      const file = statSync(join(root, storyId(id), 'node.json'), { bigint: true })
      return [id, file.ino, file.size, file.mtimeNs, file.ctimeNs].join('/')
    })
    if (
      previous &&
      previous.versions.length === versions.length &&
      previous.versions.every((version, i) => version === versions[i])
    )
      return previous.nodes
    // Cache only successfully validated rows. A malformed file is retried on the next poll.
    const nodes = readStoryNodes(directory)
    this.#storyCache.set(line, { versions, nodes })
    return nodes
  }
  #storyHistory(instance: Instance, display?: 'full' | 'poll') {
    // Export and fork always validate against current files independently of the display cache.
    const lines = instance.storylines.map(line => {
      const directory = this.#storyDirectory(instance, line.id)
      return {
        line,
        own: display ? this.#displayNodes(line, directory, display === 'poll') : readStoryNodes(directory),
      }
    })
    const owners = new Map<string, Storyline>()
    const broken = new Set<string>()
    const nodes = lines.flatMap(({ line, own }) => {
      // A line can contain siblings. Only the fork point and earlier saves
      // on this same physical line may be parents of a new save.
      const earlier = new Set([line.parentNodeId])
      for (const node of own) {
        if (owners.has(node.id)) throw new Error('故事历史关系损坏。')
        if (!earlier.has(node.parentNodeId)) broken.add(line.id)
        owners.set(node.id, line)
        earlier.add(node.id)
      }
      return own
    })
    const history = {
      currentStorylineId: instance.currentStorylineId,
      nodes: nodes.map(n => ({
        id: n.id,
        storylineId: owners.get(n.id)!.id,
        parentNodeId: n.parentNodeId,
        turn: n.tick,
        title: n.title,
        summary: '',
        createdAt: n.createdAt,
      })),
      storylines: lines.map(({ line, own }) => {
        const parent = instance.storylines.find(p => p.id === line.parentStorylineId)
        const origin = nodes.find(n => n.id === line.parentNodeId)
        return {
          ...line,
          currentNodeId: own.at(-1)?.id ?? line.parentNodeId ?? '',
          source: {
            kind: parent ? 'local' : 'original',
            label: parent?.name ?? '本地实例',
            storylineId: line.parentStorylineId,
            nodeId: line.parentNodeId,
            turn: origin?.tick ?? 0,
          },
        }
      }),
    }
    // A damaged unrelated branch cannot invalidate its healthy siblings. Check
    // the selected lineage and its inherited fork points before resolving a save.
    const selected = history.storylines.find(line => line.id === instance.currentStorylineId)
    const visited = new Set<string>()
    let current = selected
    while (current) {
      if (broken.has(current.id) || visited.has(current.id)) throw new Error('故事历史关系损坏。')
      visited.add(current.id)
      if (current.parentStorylineId === null) {
        if (current.parentNodeId !== null) throw new Error('故事历史关系损坏。')
        break
      }
      const { parentStorylineId, parentNodeId } = current
      const parent = history.storylines.find(line => line.id === parentStorylineId)
      if (!parent || !reachableSaves(history.nodes, parent).some(node => node.id === parentNodeId))
        throw new Error('故事历史节点缺失。')
      current = parent
    }
    const resolveNode = (nodeId: string) => {
      if (!selected || !reachableSaves(history.nodes, selected).some(node => node.id === nodeId))
        throw new Error('请选择当前线路的历史节点。')
      const owner = owners.get(nodeId)
      if (!owner) throw new Error('故事节点不存在。')
      return owner
    }
    return { history, resolveNode }
  }
  #storySnapshot(instance: Instance, poll: boolean) {
    try {
      return { ...this.#storyHistory(instance, poll ? 'poll' : 'full').history, storyError: undefined }
    } catch (error) {
      for (const line of instance.storylines) this.#storyCache.delete(line)
      return {
        currentStorylineId: instance.currentStorylineId,
        nodes: [],
        storyError:
          error instanceof Error && error.message.startsWith('故事节点版本过高')
            ? '故事节点版本过高，请升级 Perspectra 后再打开。'
            : '此实例的故事节点无法读取，可能已损坏。历史恢复与分叉已禁用；原文件未修改。',
        storylines: instance.storylines.map(line => ({
          ...line,
          currentNodeId: '',
          source: {
            kind: 'original',
            label: '本地实例',
            storylineId: line.parentStorylineId,
            nodeId: line.parentNodeId,
            turn: 0,
          },
        })),
      }
    }
  }
  snapshot(options: { poll?: boolean; inspectId?: unknown } = {}) {
    return {
      ...this.#index,
      instances: this.#index.instances.map(i => ({
        ...i,
        ...this.#storySnapshot(i, options.poll === true && options.inspectId !== i.id),
        needsModel: !i.models,
        brokenConnection: i.models ? brokenModels(i.models, this.#index.connections) : false,
      })),
      presets: {
        library: structuredClone(this.#presets.library),
        characters: this.#characters,
        global: this.#presets.global,
        instances: this.#presets.instances,
        recommended: this.#recommended,
        bundled: this.#bundled,
      },
      packDetails: this.#details,
      frontends: this.#frontends,
      dataDirectory: this.root,
      skippedPlugins: this.#skippedPlugins.map(plugin => ({ ...plugin })),
      ...(this.#optionalPluginNote ? { optionalPluginNote: this.#optionalPluginNote } : {}),
      pluginManifests: structuredClone(this.#pluginManifests),
      core: this.#active
        ? {
            state: 'running',
            mode: 'real',
            instanceId: this.#active.instanceId,
            frontendMode: this.#active.frontendMode,
          }
        : this.#error
          ? { state: 'error', mode: 'real', message: this.#error }
          : { state: 'idle', mode: 'real' },
    }
  }
  /** Settings the player changed on the default stage come back as the launcher's own reading, sound and
   * appearance preferences, so the next game starts with them. A malformed message is ignored. */
  async #stagePreferences(child: ChildProcess, value: unknown): Promise<void> {
    if (this.#child !== child || object(value).type !== 'stage-preferences') return
    let next: ReturnType<typeof launcherPreferencesFromStage>
    try {
      next = launcherPreferencesFromStage(object(value).preferences)
    } catch {
      return
    }
    await this.#save(current => ({ ...current, preferences: { ...current.preferences, ...next } })).catch(() => {})
  }

  async handle(value: unknown): Promise<unknown> {
    const request = object(value)
    if (request.operation === 'reset-corrupt-config') {
      this.#idle()
      const file = join(this.root, 'launcher.json')
      if (this.#corrupt === undefined || (await readFile(file, 'utf8')) !== this.#corrupt)
        throw new Error('未确认配置损坏或文件已改变，请重试初始化。')
      await rename(file, join(this.root, 'launcher.corrupt-' + Date.now() + '-' + randomUUID() + '.json'))
      this.#corrupt = undefined
      this.#extensions.clear()
      this.#configBlocked = false
      const empty: Index = { packs: [], instances: [], connections: [], preferences: { largeText: false } }
      await writeFile(file, JSON.stringify({ ...empty, schemaVersion: 1 }), { flag: 'wx', flush: true })
      this.#index = empty
      await this.initialize()
      return this.snapshot()
    }
    if (request.operation !== 'start' && request.operation !== 'instance-upgrade') return this.#dispatch(request)
    if (this.#startingGame) throw new Error('游戏正在启动。')
    this.#editorLaunch = undefined
    this.#startingGame = true
    try {
      await Promise.all([...this.#editorServers.values()].map(server => server.waitForEditorIdle()))
      return await this.#dispatch(request)
    } finally {
      this.#startingGame = false
    }
  }

  async #loadDirectory(path: string, archive?: { source: string; ownership: ManagedImport }) {
    const before = this.#index.packs
    const pack = await this.#indexDirectory(path, archive ? { managedImport: archive.ownership } : {})
    const replaced = before.find(p => p.id === pack.id)
    if (
      replaced?.managedImport &&
      replaced.path !== path &&
      !this.#index.instances.some(
        instance =>
          instance.packageId === replaced.id && instance.packHash === replaced.hash && instance.packHash !== pack.hash,
      )
    ) {
      await retireImport(this.root, replaced, [
        ...this.#index.packs.map(p => p.path),
        ...[...this.#editorServers.values()].map(editor => editor.packPath),
        ...(this.#index.preferences.hostPlugins ?? []).map(plugin => plugin.path).filter(Boolean),
        ...(archive ? [archive.source] : []),
      ])
    }
    return this.snapshot()
  }
  async #prepareDirectory(path: string, options: IndexDirectoryOptions) {
    const { previous, expectedHash } = options
    const compiled = (await compileWorldPackSource(path, [])) as CompiledWorldPackV5
    const expectedId = previous?.id ?? options.expectedId
    if (expectedId && compiled.packId !== expectedId) throw new PackIdentityError()
    if (expectedHash && expectedHash !== compiled.packHash) throw new Error('世界包在检查期间已改变，请重新载入。')
    if (!previous || previous.hash !== compiled.packHash) await inspectPackWeb(path)
    const recommended = await packPreset(path)
    const characters = packCharacters(compiled)
    const bundled = await packRolePresets(path)
    if (bundled) checkBundled(characters, bundled)
    const managedImport =
      options.managedImport ?? this.#index.packs.find(p => p.id === compiled.packId && p.path === path)?.managedImport
    const pack: Pack = {
      ...(managedImport ? { managedImport } : {}),
      id: compiled.packId,
      version: compiled.packVersion,
      title: compiled.content.world.title,
      path,
      hash: compiled.packHash,
    }
    await this.#revisionStore.storePack(path, {
      packId: compiled.packId,
      packVersion: compiled.packVersion,
      packHash: compiled.packHash,
    })
    const describe = async () => {
      this.#recommended[pack.id] = recommended
      this.#characters[pack.id] = characters
      this.#setBundled(pack.id, bundled)
      await this.#describe(pack, compiled)
    }
    return { pack, describe }
  }
  async #indexDirectory(path: string, options: IndexDirectoryOptions = {}): Promise<Pack> {
    const { previous } = options
    const { pack, describe } = await this.#prepareDirectory(path, options)
    // Directory changes never retarget an existing instance or silently change its package ID.
    if (!previous) {
      await this.#save(current => ({ ...current, packs: [...current.packs.filter(p => p.id !== pack.id), pack] }))
    } else if (pack.hash !== previous.hash || pack.title !== previous.title || pack.version !== previous.version) {
      await this.#save(current => ({ ...current, packs: current.packs.map(p => (p.id === pack.id ? pack : p)) }))
    }
    await describe()
    return pack
  }
  async #dispatch(request: ReturnType<typeof object>): Promise<unknown> {
    switch (request.operation) {
      case 'snapshot':
        return {
          ...this.snapshot({ poll: request.poll === true, inspectId: request.inspectId }),
          ...(request.poll === true && this.#editorLaunch && { editorLaunch: this.#editorLaunch.packageId }),
        }
      case 'editor-prepare': {
        // Only consume on the desktop's explicit acknowledgement. An old poll can be discarded by the UI.
        const launch = this.#editorLaunch
        if (!launch || launch.packageId !== request.packageId) throw new Error('工作台启动请求已失效，请重新启动。')
        this.#editorLaunch = undefined
        this.#idle()
        if (request.blocked) throw new Error('请先完成启动器中正在进行的操作，再从工作台启动。')
        const previous = this.#index.packs.find(p => p.id === launch.packageId)
        if (previous && realpathSync(previous.path) !== launch.path)
          throw new Error('游戏库中的同一作品来自其他目录。请先在启动器中确认并导入当前目录。')
        await this.#indexDirectory(
          previous?.path ?? launch.path,
          previous ? { previous } : { expectedId: launch.packageId },
        )
        return this.snapshot()
      }
      case 'pack-cover':
        return { packageId: request.packageId, dataUrl: this.#covers[text(request.packageId, '包 ID', 200)] ?? null }
      case 'connection-save': {
        const connection = modelConnection(request.connection)
        await this.#save(current => {
          const exists = current.connections.find(c => c.id === connection.id)
          if (exists && (exists.endpoint !== connection.endpoint || exists.protocol !== connection.protocol))
            this.#checkEmbeddingUse(connection.id)
          return {
            ...current,
            connections: exists
              ? current.connections.map(c => (c.id === connection.id ? connection : c))
              : [...current.connections, connection],
          }
        })
        return this.snapshot()
      }
      case 'connection-remove': {
        await this.#save(current => {
          const id = this.#connection(request.connectionId).id
          this.#checkEmbeddingUse(id)
          return { ...current, connections: current.connections.filter(c => c.id !== id) }
        })
        return this.snapshot()
      }
      case 'list-models': {
        const connection = this.#connection(request.connectionId)
        return { models: await listModels(connection, apiKeys(request.apiKeys)[connection.id]) }
      }
      case 'thinking-levels': {
        const connection = this.#connection(request.connectionId)
        return {
          levels: supportedThinkingLevels({
            protocol: connection.protocol,
            endpoint: new URL(connection.endpoint),
            model: text(request.model, '模型标识', 120),
          }),
        }
      }
      case 'test-model': {
        const slot = request.slot === 'attention' ? 'attention' : 'memory'
        if (request.embedding === true && request.connectionId === undefined) {
          const { testEmbedding } = await import('../../host/src/memory-composition.ts')
          return testEmbedding({ provider: 'auto', parameters: embeddingParameters(slot, true, request.parameters) })
        }
        const connection = this.#connection(request.connectionId)
        const model = text(request.model, '模型标识', 120)
        if (request.embedding === true || connection.endpoint.endsWith('/embeddings')) {
          if (connection.protocol !== 'openai') throw new Error('请选择 OpenAI 兼容的嵌入接口。')
          const { testEmbedding } = await import('../../host/src/memory-composition.ts')
          const apiKey = apiKeys(request.apiKeys)[connection.id]
          return testEmbedding({
            parameters: embeddingParameters(slot, false, request.parameters),
            provider: {
              endpoint: embeddingEndpoint(connection.endpoint).href,
              model,
              ...(apiKey && { apiKey }),
            },
          })
        }
        try {
          await testTextCall(
            {
              protocol: connection.protocol,
              endpoint: modelEndpoint(connection.endpoint, connection.protocol, model),
              model,
            },
            apiKeys(request.apiKeys)[connection.id],
            AbortSignal.timeout(15000),
          )
        } catch (error) {
          const status = Number(/HTTP (\d{3})/.exec(error instanceof Error ? error.message : '')?.[1] ?? NaN)
          if (status === 401 || status === 403) throw new Error('模型接口拒绝认证；请检查 API Key 与访问权限。')
          if (status === 429) throw new Error('模型接口限流或额度不足，请稍后重试并检查额度。')
          if (status >= 400) throw new Error('模型接口返回 HTTP ' + status + '；请检查模型标识与接口配置。')
          if (error instanceof ChatTransportError && /流式|有效文本|API Key/.test(error.message))
            throw new Error(error.message)
          throw new Error('模型连接失败或超过 15 秒；请检查接口地址、服务是否启动和网络。')
        }
        return { message: '模型接口已响应。此测试不验证游戏所需的结构化输出。' }
      }
      case 'preset-library-add': {
        await this.#presets.addLibrary([namedPreset(request.entry)])
        return this.snapshot()
      }
      case 'preset-library-update': {
        if (typeof request.id !== 'string') throw new Error('预设不存在。')
        await this.#presets.updateLibrary(request.id, request.entry)
        return this.snapshot()
      }
      case 'preset-library-remove': {
        if (typeof request.id !== 'string') throw new Error('预设不存在。')
        await this.#presets.removeLibrary(request.id)
        return this.snapshot()
      }
      case 'preset-library-import': {
        if (typeof request.text !== 'string') throw new Error('导入内容无效。')
        await this.#presets.addLibrary(
          importPresets(request.text, typeof request.name === 'string' ? request.name : undefined),
        )
        return this.snapshot()
      }
      case 'preset-export-file': {
        if (typeof request.path !== 'string' || !request.path.toLowerCase().endsWith('.json'))
          throw new Error('请选择 JSON 文件。')
        if (typeof request.text !== 'string') throw new Error('导出内容无效。')
        const entries = importPresets(request.text)
        const document = JSON.parse(request.text) as { presets?: unknown }
        const single = !Array.isArray(document) && !Array.isArray(document.presets)
        await writeFile(request.path, exportPresets(entries, single), 'utf8')
        return { saved: true }
      }
      case 'preset-save': {
        const instance = this.#instance(request.instanceId),
          choice = presetChoice(request.choice)
        this.#validMapping(instance, choice)
        await this.#presets.save(rolePreset(request.global), { ...this.#presets.instances, [instance.id]: choice })
        return this.snapshot()
      }
      case 'preset-inspect':
        await this.#recommendations()
        return this.snapshot()
      case 'preset-apply-bundle': {
        // Copies the package's character and group presets into one instance; other mappings stay as they are.
        const instance = this.#instance(request.instanceId)
        const bundle = this.#bundled[instance.packageId]
        if (!bundle) throw new Error('这个游戏包没有随包角色预设。')
        const { mode, override, ...mapping } = this.#presets.instances[instance.id] ?? {
          mode: 'auto' as const,
          override: {},
        }
        const choice = presetChoice({ mode, override, ...assignPackRolePresets(mapping, bundle, randomUUID) })
        this.#validMapping(instance, choice)
        await this.#presets.save(this.#presets.global, { ...this.#presets.instances, [instance.id]: choice })
        if (request.library === true) {
          const title = (this.#index.packs.find(p => p.id === instance.packageId)?.title ?? '游戏包').slice(0, 40)
          const names = new Map((this.#characters[instance.packageId] ?? []).map(c => [c.id, c.name]))
          await this.#presets.addLibrary([
            ...Object.entries(bundle.characters).map(([id, preset]) => ({
              name: title + ' · ' + (names.get(id) ?? id).slice(0, 30) + ' 专属',
              preset,
            })),
            ...bundle.groups.map(group => ({ name: title + ' · ' + group.name.slice(0, 30), preset: group.preset })),
          ])
        }
        return this.snapshot()
      }
      case 'preset-global':
        await this.#presets.save(rolePreset(request.preset), this.#presets.instances)
        return this.snapshot()
      case 'preset-instance': {
        const instance = this.#instance(request.instanceId)
        const choice = presetChoice(request.choice)
        this.#validMapping(instance, choice)
        await this.#presets.save(this.#presets.global, { ...this.#presets.instances, [instance.id]: choice })
        return this.snapshot()
      }
      case 'frontend-inspect': {
        await this.#inspect(this.#instance(request.instanceId))
        return this.snapshot()
      }
      case 'frontend-grant': {
        this.#idle()
        const instance = this.#instance(request.instanceId)
        const { identity, web } = await this.#inspect(instance)
        if (!web) throw new Error('此包使用官方默认前端，无需授权。')
        if (request.confirmed !== true || request.expectedDigest !== web.digest)
          throw new Error('前端已变化或尚未确认；请重新检查后明确授权。')
        await this.#authorizations().grant(identity)
        await this.#inspect(instance)
        return this.snapshot()
      }
      case 'frontend-revoke': {
        const instance = this.#instance(request.instanceId)
        await this.#authorizations().revoke(instance.id)
        await this.#revokeRunning(instance.id)
        await this.#inspect(instance)
        return this.snapshot()
      }
      case 'pack-config-read': {
        const pack = this.#index.packs.find(pack => pack.id === request.packageId)
        if (!pack) throw new Error('请先载入游戏包。')
        const document = await readPackConfiguration(pack.path, this.#index.preferences.hostPlugins ?? [], pack.id)
        if (document.packHash !== pack.hash)
          await this.#indexDirectory(pack.path, { previous: pack, expectedHash: document.packHash })
        return document
      }
      case 'pack-config-save': {
        this.#idle()
        const pack = this.#index.packs.find(pack => pack.id === request.packageId)
        if (!pack) throw new Error('请先载入游戏包。')
        const packHash = text(request.packHash, '包版本')
        if (packHash !== pack.hash) throw new Error('配置所用的包版本已变化，请重新载入。')
        await savePackConfiguration(
          pack.path,
          this.#index.preferences.hostPlugins ?? [],
          {
            id: text(request.configId, '配置标识'),
            packId: pack.id,
            packHash,
            value: request.value,
          },
          () => this.#idle(),
        )
        await this.#indexDirectory(pack.path, { previous: pack })
        return this.snapshot()
      }
      case 'load': {
        this.#idle()
        const path = resolve(text(request.path, '世界包目录'))
        if (path.toLowerCase().endsWith('.zip')) {
          const id = randomUUID()
          const target = join(this.root, 'imported-packs', id)
          await mkdir(join(this.root, 'imported-packs'), { recursive: true })
          await mkdir(target)
          try {
            const directory = await extractPack(path, target)
            return await this.#loadDirectory(directory, {
              source: path,
              ownership: { id, revision: await importRevision(target) },
            })
          } catch (error) {
            if (!this.#index.packs.some(p => p.path === target || dirname(p.path) === target))
              await rm(target, { recursive: true, force: true })
            throw error
          }
        }
        return this.#loadDirectory(path)
      }
      case 'tree-backup': {
        const instance = this.#instance(request.instanceId)
        const pack = this.#index.packs.find(p => p.id === instance.packageId)!
        await exportStoryTree(
          join(this.root, 'instances', instance.id),
          {
            name: instance.name,
            packHash: instance.packHash,
            currentStorylineId: instance.currentStorylineId,
            // The backup format stores revision identities on nodes, never on the line descriptors.
            storylines: instance.storylines.map(({ packHash: _hash, ...line }) => line),
          },
          text(request.path, '备份路径'),
          pack.path,
          await storyValidationComposition(pack.path, this.#index.preferences.hostPlugins),
          { resolveRevisionPack: this.#resolveRevisionPack(pack) },
        )
        return this.snapshot()
      }
      case 'tree-restore': {
        this.#idle()
        const pack = this.#index.packs.find(p => p.id === request.packageId)
        if (!pack) throw new Error('请先载入对应游戏包。')
        const name = text(request.name, '新实例名称', 80)
        const imported = await importStoryTree(
          text(request.path, '备份文件'),
          join(this.root, 'instances'),
          pack.path,
          pack.hash,
          await storyValidationComposition(pack.path, this.#index.preferences.hostPlugins),
          { resolveRevisionPack: this.#resolveRevisionPack(pack) },
        )
        const instance: Instance = {
          ...imported.tree,
          id: imported.id,
          name,
          packageId: pack.id,
          packageVersion: pack.version,
          lastPlayedAt: null,
        }
        try {
          for (const line of instance.storylines) {
            // A fork without its own save restores the parent node, possibly from an older revision.
            line.packHash = readSnapshotRevision(this.#storyDirectory(instance, line.id)).activePackHash
          }
          if (instance.packHash !== pack.hash)
            instance.packageVersion = this.#revisionStore.readMetadata(instance.packHash)!.packVersion
          const models = this.#newModels(undefined, pack.id)
          if (models) instance.models = models
          await this.#save(current => ({ ...current, instances: [...current.instances, instance] }))
        } catch (error) {
          await rm(join(this.root, 'instances', imported.id), { recursive: true, force: true })
          throw error
        }
        return this.snapshot()
      }
      case 'story-excerpt': {
        const instance = this.#instance(request.instanceId)
        const perspective = request.perspective ?? 'player'
        if (perspective !== 'player' && perspective !== 'world') throw new TypeError('视角无效。')
        if (request.rounds !== undefined && typeof request.rounds !== 'number') throw new TypeError('回合数无效。')
        exportStoryExcerpt(this.root, instance.id, text(request.path, '导出路径'), {
          perspective,
          expectedLine: text(request.lineId, '故事线'),
          ...(request.rounds === undefined ? {} : { rounds: request.rounds }),
          ...(request.nodeId === undefined ? {} : { nodeId: storyId(request.nodeId) }),
        })
        return this.snapshot()
      }
      case 'story-export': {
        const instance = this.#instance(request.instanceId),
          nodeId = storyId(request.nodeId)
        const owner = this.#storyHistory(instance).resolveNode(nodeId)
        const pack = this.#index.packs.find(pack => pack.id === instance.packageId)!
        await exportStoryNode(
          this.#storyDirectory(instance, owner.id),
          nodeId,
          text(request.path, '导出路径'),
          pack.path,
          await storyValidationComposition(pack.path, this.#index.preferences.hostPlugins),
          { resolveRevisionPack: this.#resolveRevisionPack(pack) },
        )
        return this.snapshot()
      }
      case 'story-import': {
        this.#idle()
        const pack = this.#index.packs.find(pack => pack.id === request.packageId)
        if (!pack) throw new Error('请先载入对应游戏包。')
        const name = text(request.name, '实例名称', 80)
        const imported = await importStoryNode(
          text(request.path, '故事线文件'),
          join(this.root, 'instances'),
          pack.path,
          pack.hash,
          await storyValidationComposition(pack.path, this.#index.preferences.hostPlugins),
          { resolveRevisionPack: this.#resolveRevisionPack(pack) },
        )
        const instance: Instance = {
          id: imported.id,
          packageId: pack.id,
          packageVersion:
            imported.node.packHash === pack.hash
              ? pack.version
              : this.#revisionStore.readMetadata(imported.node.packHash)!.packVersion,
          packHash: imported.node.packHash,
          name,
          currentStorylineId: 'main',
          storylines: [
            {
              id: 'main',
              name: '导入 · ' + imported.node.title,
              packHash: imported.node.packHash,
              parentStorylineId: null,
              parentNodeId: null,
            },
          ],
          lastPlayedAt: null,
        }
        const models = this.#newModels(undefined, pack.id)
        if (models) instance.models = models
        await this.#save(current => ({ ...current, instances: [...current.instances, instance] }))
        return this.snapshot()
      }
      case 'story-select': {
        this.#idle()
        const instance = this.#instance(request.instanceId)
        if (!instance.storylines.some(l => l.id === request.storylineId)) throw new Error('故事线不存在。')
        await this.#save(current => ({
          ...current,
          instances: current.instances.map(i =>
            i.id === instance.id ? { ...i, currentStorylineId: String(request.storylineId) } : i,
          ),
        }))
        delete this.#frontends[instance.id]
        return this.snapshot()
      }
      case 'story-fork': {
        this.#idle()
        const instance = this.#instance(request.instanceId),
          name = text(request.name, '故事线名称', 80)
        const nodeId = storyId(request.nodeId)
        const owner = this.#storyHistory(instance).resolveNode(nodeId)
        const pack = this.#index.packs.find(p => p.id === instance.packageId)!
        const source = this.#storyDirectory(instance, owner.id)
        const node = readStoryNodes(source).find(n => n.id === nodeId)
        if (!node) throw new Error('故事节点不存在。')
        const nodePackPath = this.#resolvePackPathForHash(pack, node.packHash)
        if (!nodePackPath) throw new Error('缺少该故事节点所需的世界包修订，无法恢复分叉。')
        await this.checkPackPlugins(nodePackPath)
        const preflight = await preflightSave(nodePackPath, join(source, 'story-nodes', nodeId))
        if (preflight.kind !== 'resume' || (preflight.activationPackHash ?? preflight.packHash) !== node.packHash)
          throw new Error('游戏包内容已变化。')
        const line: Storyline = {
          id: randomUUID(),
          name,
          packHash: node.packHash,
          parentStorylineId: instance.currentStorylineId,
          parentNodeId: nodeId,
        }
        const next = { ...instance, currentStorylineId: line.id, storylines: [...instance.storylines, line] }
        restoreStoryNode(source, nodeId, this.#storyDirectory(next), node.packHash, { allowRevisionRestore: true })
        await this.#save(current => ({
          ...current,
          instances: current.instances.map(i =>
            i.id === instance.id ? { ...i, currentStorylineId: line.id, storylines: [...i.storylines, line] } : i,
          ),
        }))
        delete this.#frontends[instance.id]
        return this.snapshot()
      }
      case 'create': {
        this.#idle()
        const previous = this.#index.packs.find(p => p.id === request.packageId)
        if (!previous) throw new Error('请先载入世界包。')
        const pack = await this.#indexDirectory(previous.path, { previous })
        const instance: Instance = {
          currentStorylineId: 'main',
          storylines: [
            { id: 'main', name: '主时间线', packHash: pack.hash, parentStorylineId: null, parentNodeId: null },
          ],
          id: randomUUID(),
          packageId: pack.id,
          packageVersion: pack.version,
          packHash: pack.hash,
          name: text(request.name, '实例名称', 80),
          lastPlayedAt: null,
        }
        const models = this.#newModels(request.models, pack.id)
        if (models) instance.models = models
        await this.#save(current => ({ ...current, instances: [...current.instances, instance] }))
        return this.snapshot()
      }
      case 'instance-upgrade': {
        this.#idle()
        const instance = this.#instance(request.instanceId)
        const pack = this.#index.packs.find(p => p.id === instance.packageId)!
        const directory = this.#storyDirectory(instance)
        if (!existsSync(join(currentWorldDirectory(directory), 'world.sqlite'))) throw new Error('未找到可升级的存档。')
        const options = await this.#upgradeOptions(pack, directory)
        // Inspect first: preflight rejects incompatible revisions, while dry runs must return their issues.
        const report = await inspectPackUpgrade(options)
        if (report.pack.packId !== pack.id) throw new PackIdentityError()
        const { compatible, plan, issues } = report
        const { kind, fromPackHash, toPackHash, revisionId } = plan
        if (compatible) {
          const preflight = await preflightSave(pack.path, directory, { allowUpgrade: true })
          if (preflight.activePackHash !== fromPackHash || preflight.packHash !== toPackHash)
            throw new Error('预检期间世界包或存档已改变，请重新检查。')
        }
        if (request.dryRun === true) return { compatible, kind, fromPackHash, toPackHash, revisionId, issues }
        if (!compatible) throw new Error('世界包升级不兼容，' + issues[0]!.path + ' ' + issues[0]!.message)
        if (kind === 'unchanged') return this.snapshot()
        await this.checkPackPlugins(pack.path)
        await this.#applyUpgrade(instance, pack, options, plan)
        return this.snapshot()
      }
      case 'instance-remove': {
        this.#idle()
        const instance = this.#instance(request.instanceId)
        if (request.confirmed !== true) throw new Error('删除实例需要先确认。')
        // The index goes first: if removing files fails halfway, no listed instance points at a broken save.
        await this.#save(current => ({ ...current, instances: current.instances.filter(i => i.id !== instance.id) }))
        if (instance.id in this.#presets.instances) {
          const { [instance.id]: _removed, ...rest } = this.#presets.instances
          await this.#presets.save(this.#presets.global, rest)
        }
        await this.#authorizations().revoke(instance.id)
        await rm(join(this.root, 'instances', instance.id), { recursive: true, force: true })
        return this.snapshot()
      }
      case 'play-settings': {
        const pack = this.#index.packs.find(pack => pack.id === request.packageId)
        if (!pack) throw new Error('请先载入游戏包。')
        await this.#save(current => ({
          ...current,
          playSettings: { ...current.playSettings, [pack.id]: playSettings(request.settings) },
        }))
        return this.snapshot()
      }
      case 'preferences': {
        if (request.memoryNone !== undefined && typeof request.memoryNone !== 'boolean')
          throw new TypeError('记忆选项无效。')
        if (
          typeof request.theme !== 'string' ||
          !['system', 'light', 'dark'].includes(request.theme) ||
          typeof request.largeText !== 'boolean'
        )
          throw new TypeError('外观设置无效。')
        const { memoryNone, largeText } = request
        const plugins =
          request.hostPlugins === undefined
            ? undefined
            : await checkedPluginConfig(hostPluginSettings(request.hostPlugins))
        await this.#save(current => ({
          ...current,
          preferences: {
            ...current.preferences,
            ...(request.embeddings === undefined
              ? {}
              : { embeddings: embeddingPreferences(request.embeddings, current.connections) }),
            theme: request.theme as 'system' | 'light' | 'dark',
            ...(memoryNone === undefined ? {} : { memoryNone }),
            largeText,
            ...(request.reading === undefined ? {} : { reading: readingPreferences(request.reading) }),
            ...(request.audio === undefined ? {} : { audio: audioPreferences(request.audio) }),
            ...(plugins === undefined
              ? {}
              : { hostPlugins: preserveHostPluginConsent(current.preferences.hostPlugins ?? [], plugins) }),
          },
        }))
        await this.#readPluginManifests()
        return this.snapshot()
      }
      case 'plugin-inspect': {
        const [plugin] = hostPluginSettings([
          { id: 'inspect', path: request.path, enabled: false, nativeAllowed: false },
        ])
        return inspectPlugin(plugin!.path)
      }
      case 'settings': {
        if (request.largeText !== undefined && typeof request.largeText !== 'boolean')
          throw new TypeError('字体设置无效。')
        const { largeText } = request
        await this.#save(current => ({
          ...current,
          preferences: { ...current.preferences, largeText: largeText ?? current.preferences.largeText },
        }))
        return this.snapshot()
      }
      case 'configure': {
        const instance = this.#instance(request.instanceId)
        const models = instanceModels(
          request.models,
          this.#index.connections,
          (this.#characters[instance.packageId] ?? []).map(c => c.id),
        )
        await this.#save(current => ({
          ...current,
          lastModels: { decision: models.decision, ...(models.memory ? { memory: models.memory } : {}) },
          instances: current.instances.map(i => (i.id === instance.id ? { ...i, models } : i)),
        }))
        return this.snapshot()
      }
      case 'start': {
        this.#idle()
        this.#error = ''
        this.#skippedPlugins = []
        await this.#readPluginManifests()
        const enabledPlugins = new Set(
          (this.#index.preferences.hostPlugins ?? [])
            .filter(plugin => shouldLoadHostPlugin(plugin))
            .map(plugin => plugin.id),
        )
        const pluginSecrets = Object.fromEntries(
          Object.entries(pluginSecretValues(request.pluginSecrets ?? {})).filter(([id]) => enabledPlugins.has(id)),
        )
        let instance = this.#instance(request.instanceId)
        let pack = this.#index.packs.find(p => p.id === instance.packageId)!
        const directory = this.#storyDirectory(instance)
        const allowUpgrade = request.allowUpgrade === true
        const launchPackPath = allowUpgrade ? pack.path : this.#launchPath(instance, pack)
        const historical = launchPackPath !== pack.path
        const packError = this.#details[instance.packageId]?.error
        if (packError && !historical) throw new Error(packError)
        if (!instance.models) throw new Error('请先在模型配置中选择模型。')
        const { embeddings, memoryNone } = this.#index.preferences
        const modelEnv = modelEnvironment(
          instance.models,
          this.#index.connections,
          apiKeys(request.apiKeys),
          embeddings && memoryNone ? { ...embeddings, memory: 'e5' } : embeddings,
        )
        const characters = historical
          ? packCharacters(await compileWorldPackSource(launchPackPath, []))
          : (this.#characters[instance.packageId] ?? [])
        // A stored choice the model's declaration no longer allows is caught here, not when the Launcher opens.
        instanceModels(
          instance.models,
          this.#index.connections,
          characters.map(c => c.id),
        )
        const preflight = await preflightSave(launchPackPath, directory, { allowUpgrade })
        if (!historical && !preflight.upgrade && preflight.packHash !== pack.hash)
          pack = await this.#indexDirectory(pack.path, { previous: pack, expectedHash: preflight.packHash })
        this.#optionalPluginNote = await this.checkPackPlugins(launchPackPath, { startingGame: true })
        if (preflight.upgrade) {
          pack = await this.#applyUpgrade(
            instance,
            pack,
            await this.#upgradeOptions(pack, directory),
            preflight.upgrade,
          )
          instance = this.#instance(instance.id)
        } else if ((preflight.activationPackHash ?? preflight.packHash) !== this.#storylinePackHash(instance)) {
          if (preflight.kind === 'resume') throw new Error('已有进度与所选世界包修订不一致，请升级存档或恢复原包。')
          await this.#bindRevision(instance, pack)
          instance = this.#instance(instance.id)
        }
        try {
          await mkdir(directory, { recursive: true })
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'EACCES' || code === 'EPERM') {
            throw new Error(
              '无法创建游戏存档目录（权限不足）。请检查启动器的运行权限，或在全局设置选择可写的数据目录。',
            )
          }
          throw error
        }
        const frontend = await this.#inspect(instance, launchPackPath)
        if (!historical) this.#recommended[pack.id] = await packPreset(launchPackPath)
        const choice = this.#presets.instances[instance.id]
        if (choice) this.#validMapping(instance, choice, historical ? characters : this.#characters[pack.id])
        const child = spawn(
          process.execPath,
          [
            // Reclaim short-lived world script contexts early, without capping the live game heap.
            '--optimize-for-size',
            ...(process.env.PERSPECTRA_RUNTIME_ROOT
              ? [join(process.env.PERSPECTRA_RUNTIME_ROOT, 'playtest.mjs')]
              : ['--import', 'tsx', join(this.repository, 'apps/host/src/runtime/web-entry.ts')]),
            '--pack',
            launchPackPath,
            '--data-dir',
            directory,
            this.#index.preferences.memoryNone ? '--memory-none' : '--memory-core',
            '--play-settings',
            JSON.stringify(this.#index.playSettings?.[pack.id] ?? playSettings({})),
          ],
          {
            cwd: this.repository,
            windowsHide: true,
            env: {
              ...process.env,
              // The Launcher's own environment must not leak a model target or key into the game process.
              HCW_LOCAL_MODEL: undefined,
              HCW_LOCAL_ENDPOINT: undefined,
              HCW_LOCAL_API_KEY: undefined,
              HCW_MODEL_PROTOCOL: undefined,
              HCW_THINKING_LEVEL: undefined,
              PERSPECTRA_MODEL_ENDPOINT: undefined,
              PERSPECTRA_MODEL: undefined,
              PERSPECTRA_MODEL_API_KEY: undefined,
              PERSPECTRA_MODEL_PROTOCOL: undefined,
              PERSPECTRA_THINKING_LEVEL: undefined,
              ...modelEnv,
              PERSPECTRA_REVISION_STORE: join(this.root, 'revisions'),
              PERSPECTRA_ALLOW_PACK_UPGRADE: allowUpgrade ? '1' : '',
              PERSPECTRA_STORY_PARENT_NODE:
                instance.storylines.find(l => l.id === instance.currentStorylineId)?.parentNodeId ?? '',
              PERSPECTRA_STORY_NAME: instance.storylines.find(l => l.id === instance.currentStorylineId)!.name,
              PERSPECTRA_READING: JSON.stringify(this.#index.preferences.reading ?? DEFAULT_READING),
              PERSPECTRA_AUDIO: JSON.stringify(this.#index.preferences.audio ?? DEFAULT_AUDIO),
              PERSPECTRA_APPEARANCE: this.#index.preferences.theme ?? 'system',
              PERSPECTRA_HOST_PLUGINS: JSON.stringify(this.#index.preferences.hostPlugins ?? []),
              // Read from the credential store by the desktop shell for this launch only; never saved here.
              PERSPECTRA_PLUGIN_SECRETS: JSON.stringify(pluginSecrets),
              PERSPECTRA_PRESET_ROOT: this.root,
              PERSPECTRA_PRESET_INSTANCE: instance.id,
              PERSPECTRA_ROLE_PRESET: undefined,
              PERSPECTRA_ROLE_MAPPING: undefined,
              PERSPECTRA_FRONTEND_APPROVED_SHA256: frontend.mode === 'trusted' ? frontend.identity.digest : '',
            },
            stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          },
        )
        this.#child = child
        child.stdout?.resume()
        let stderr = Buffer.alloc(0)
        const captureStderr = (chunk: Buffer) => {
          stderr = Buffer.from(Buffer.concat([stderr, chunk.subarray(-4096)]).subarray(-4096))
        }
        child.stderr?.on('data', captureStderr)
        child.once('exit', () => {
          if (this.#child !== child) return
          this.#child = undefined
          this.#active = undefined
          this.#error = '游戏进程已退出，请重新启动；已提交进度保留。'
        })
        try {
          const ready = await new Promise<{ port: number; token: string; frontendMode: 'sandbox' | 'trusted' }>(
            (done, reject) => {
              const timer = setTimeout(() => finish(new Error('Core 启动或故事线恢复超时；原线保留，可重试。')), 60_000)
              const finish = (
                error?: Error,
                result?: { port: number; token: string; frontendMode: 'sandbox' | 'trusted' },
              ) => {
                clearTimeout(timer)
                child.off('message', message)
                child.off('close', exit)
                child.stderr?.off('data', captureStderr)
                child.stderr?.resume()
                stderr = Buffer.alloc(0)
                child.off('error', failed)
                if (error) reject(error)
                else done(result!)
              }
              const exit = () => finish(new Error(startupFailure({}, stderr.toString())))
              const failed = () => finish(new Error('无法启动本机 Node/Core 进程。'))
              const message = (value: unknown) => {
                const data = object(value)
                if (data.type === 'startup-error') {
                  this.#skippedPlugins = skippedPlugins(data.skippedPlugins)
                  finish(new Error(startupFailure(data, stderr.toString())))
                }
                if (
                  data.type === 'ready' &&
                  Number.isInteger(data.port) &&
                  Number(data.port) > 0 &&
                  Number(data.port) <= 65535 &&
                  typeof data.token === 'string' &&
                  /^[a-f0-9]{64}$/.test(data.token)
                ) {
                  this.#skippedPlugins = skippedPlugins(data.skippedPlugins)
                  finish(undefined, {
                    port: Number(data.port),
                    token: data.token,
                    frontendMode: data.frontendMode === 'trusted' ? 'trusted' : 'sandbox',
                  })
                }
              }
              child.on('message', message)
              child.once('close', exit)
              child.once('error', failed)
            },
          )
          await this.#save(current => ({
            ...current,
            instances: current.instances.map(i =>
              i.id === instance.id ? { ...i, lastPlayedAt: new Date().toISOString() } : i,
            ),
          }))
          // The exit handler or a stop may have released this child while the index was being written.
          if (this.#child !== child) throw new Error(this.#error || '游戏启动已取消。')
          child.on('message', value => void this.#stagePreferences(child, value))
          this.#active = {
            instanceId: instance.id,
            url: 'http://127.0.0.1:' + ready.port + '/#token=' + ready.token,
            frontendMode: ready.frontendMode,
          }
          return this.snapshot()
        } catch (error) {
          if (this.#child === child) await this.stop()
          throw error
        }
      }
      case 'open-creator': {
        if (!this.#active) throw new Error('游戏尚未启动。')
        const target = new URL(this.#active.url)
        target.pathname = '/creator/'
        return { url: target.href }
      }
      case 'open': {
        if (!this.#active) throw new Error('游戏尚未启动。')
        return { url: this.#active.url }
      }
      case 'editor-open': {
        // Only an explicit Studio home request may select another directory. A pack window stays scoped.
        const home = request.home === true && request.packageId === undefined
        const pack = this.#index.packs.find(p => p.id === request.packageId)
        if (!home && !pack) throw new Error('世界包不存在。')
        // A pack that fails validation still opens: the page shows why, which is when the author needs it most.
        if (this.#child || this.#startingGame) throw new Error('请结束游戏后再编辑作品。')
        if (pack) checkEditorPack(pack)
        const key = pack?.id ?? ''
        const directory = pack?.path ?? this.root
        const known = this.#editorServers.get(key)
        if (known?.packPath === resolve(directory)) return { url: known.url }
        await known?.close()
        const server = await startEditorServer(directory, {
          home,
          picker: home,
          requestLaunch: directory => {
            if (this.#editorLaunch) throw new Error('已有启动请求，请回到启动器查看。')
            const path = realpathSync(directory)
            const packageId = packManifest(path).packId
            this.#editorLaunch = { packageId, path }
          },
          ...(pack ? { assertWorkspace: () => checkEditorPack(pack) } : {}),
          installedPlugins: () => this.#index.preferences.hostPlugins ?? [],
          editingAllowed: () => !this.#child && !this.#startingGame,
        })
        this.#editorServers.set(key, server)
        return { url: server.url }
      }
      case 'editor-close':
        await this.#closeEditorServers()
        return {}
      case 'stop':
        await this.stop()
        return this.snapshot()
      default:
        throw new Error('不支持的 Launcher 操作。')
    }
  }
  async stop(): Promise<void> {
    const child = this.#child
    this.#child = undefined
    this.#active = undefined
    this.#error = ''
    if (child) await terminate(child)
  }
  /** Launcher shutdown: the game and any open pack editor. `stop` alone ends only the game. */
  async close(): Promise<void> {
    try {
      await this.stop()
    } finally {
      await this.#writes
      await this.#closeEditorServers()
    }
  }
}
