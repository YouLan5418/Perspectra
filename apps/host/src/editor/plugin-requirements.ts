import { readFileSync, realpathSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { parseWorldPackSourceManifestV5, readStrictJson, type WorldPackSourceManifestV5 } from '@perspectra/world-pack'
import { authoringPlugins } from '../authoring-installation.ts'
import { manifestFile, packPath } from '../pack-source.ts'
import { packPluginRequirementNotices } from '../pack-validation.ts'
import { readPluginManifest } from '../plugin-manifest-file.ts'
import { satisfiesVersion } from '../plugin-requirements.ts'
import { EditConflict } from './edit-conflict.ts'
import { locked, writeAtomic } from './source-files.ts'

// Only provider *requirements* are editable. Selection and permission belong to the host.
const serviceFields = [
  { key: 'scheduler', title: '调度' },
  { key: 'characterLoop', title: '角色循环' },
  { key: 'memory', title: '记忆' },
  { key: 'llm', title: '语言模型' },
  { key: 'status', title: '状态' },
  { key: 'activities', title: '活动' },
  { key: 'communication', title: '通信' },
  { key: 'knowledge', title: '知识' },
] as const

// Only inspect static sidecars from the host's installation. Never import a selected plugin or expose settings.
async function installation() {
  const warnings: string[] = []
  const discovered = await Promise.all(
    authoringPlugins().map(async setting => {
      try {
        return { setting, manifest: await readPluginManifest(setting.path) }
      } catch (e) {
        if (!(e instanceof TypeError)) throw e
        warnings.push('有本机插件的静态清单无法核对，请在启动器检查。')
        return { setting, manifest: undefined }
      }
    }),
  )
  return { discovered, warnings }
}
async function read(root: string) {
  const raw = await readStrictJson(packPath(root, manifestFile))
  const manifest = parseWorldPackSourceManifestV5(raw)
  return { raw: raw as Record<string, unknown>, manifest }
}
const baseOf = (m: WorldPackSourceManifestV5) => ({ packId: m.packId, requiresPlugins: m.requiresPlugins ?? null })
function inspect(m: WorldPackSourceManifestV5, local: Awaited<ReturnType<typeof installation>>, saving = false) {
  const notices = [...local.warnings]
  const rows = m.requiresPlugins ?? []
  for (const row of rows) {
    try {
      // The source grammar accepts leading zeroes and arbitrarily large numbers, but the Host cannot match them.
      if (!satisfiesVersion(row.version.replace(/^(?:\^|>=)/u, ''), row.version))
        throw new TypeError(row.id + ' 的版本范围无法由宿主匹配，请检查前导零和版本数字')
      notices.push(...packPluginRequirementNotices({ ...m, requiresPlugins: [row] }, local.discovered))
    } catch (e) {
      if (saving || !(e instanceof TypeError)) throw e
      notices.push(e.message)
    }
  }
  return {
    base: baseOf(m),
    rows,
    notices,
    plugins: m.plugins ?? {},
    serviceFields,
    services: m.services ?? {},
    serviceBase: m.services ? { ...m.services } : null,
  }
}
export async function pluginRequirements(source: string) {
  const local = await installation()
  return inspect((await read(realpathSync(source))).manifest, local)
}
// Service patches are optional for existing row-only clients. An empty string clears a
// known field. Leave unknown keys and bad types intact for the V5 source parser.
function patchServices(m: WorldPackSourceManifestV5, body: Record<string, unknown>) {
  if (body.services === undefined) return m.services
  if (!Object.hasOwn(body, 'serviceBase')) throw new TypeError('请提供原服务声明')
  const base = m.services ?? null
  if (!isDeepStrictEqual(body.serviceBase, base))
    throw new EditConflict('services', body.serviceBase, base, body.services)
  const patch = body.services
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch
  const next = { ...m.services, ...patch }
  for (const { key } of serviceFields) if (next[key] === '') delete next[key]
  if (isDeepStrictEqual(next, m.services ?? {})) return m.services
  return Object.keys(next).length ? next : undefined
}

export async function savePluginRequirements(source: string, body: Record<string, unknown>) {
  if (!Array.isArray(body.rows) || !body.base) throw new TypeError('请提供原依赖声明和新的依赖列表')
  const root = realpathSync(source),
    local = await installation(),
    rows = body.rows
  const bytes = readFileSync(packPath(root, manifestFile))
  const { raw, manifest } = await read(root)
  return locked(root, () => {
    if (!readFileSync(packPath(root, manifestFile)).equals(bytes)) throw new TypeError('读取期间源清单已更改，请重试')
    const base = baseOf(manifest)
    if (!isDeepStrictEqual(base, body.base)) throw new EditConflict('requiresPlugins', body.base, base, rows)
    const services = patchServices(manifest, body)
    const rowsChanged = !isDeepStrictEqual(rows, manifest.requiresPlugins ?? [])
    if (!rowsChanged && services === manifest.services) return inspect(manifest, local)
    if (rowsChanged) {
      if (rows.length) raw.requiresPlugins = rows
      else delete raw.requiresPlugins
    }
    if (services === undefined) delete raw.services
    else raw.services = services
    const book = inspect(parseWorldPackSourceManifestV5(raw), local, true)
    const text = JSON.stringify(raw, null, 2) + '\n'
    writeAtomic(root, manifestFile, Buffer.byteLength(text) > 1024 * 1024 ? JSON.stringify(raw) : text)
    return book
  })
}
