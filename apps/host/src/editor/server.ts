import { randomBytes, timingSafeEqual } from 'node:crypto'
import { PackCompositionError } from '@perspectra/world-pack'
import { existsSync, realpathSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { listenOnSafePort } from '../safe-port.ts'
import { headers } from '../runtime/http-server.ts'
import { servePageAsset } from '../runtime/creator-assets.ts'
import { previewRpg } from './rpg-play.ts'
import { previewActivityPage, previewInteractions } from './activity-page-preview.ts'
import type { HostPluginSettings } from '../host-plugin-settings.ts'
import { authoringPlugins, withAuthoringPlugins } from '../authoring-installation.ts'
import { editorCommand } from './commands.ts'
import { EditConflict } from './project.ts'
import { worldRecords } from './world-records.ts'
import { DebugLinks } from '../simulation/debug/local-link.ts'
import { DebugSessionService, type DebugClient } from '../simulation/debug/service.ts'
import { parseDebugFragment, decodeDebugWire, rejectedCommand } from '../simulation/debug/validate.ts'
import { CaseTextError } from '../simulation/debug/case-text.ts'
import { openDebugProject } from './debug-project.ts'
import { createWorld } from './workspace.ts'
// Editor writes carry both the base and the proposed row, each with metadata, JSON Schema and JSON-escaped Markdown.
const MAXIMUM_EDITOR_BODY_BYTES = 8 * 1024 * 1024
const TOKEN = /^[a-f0-9]{64}$/

export interface EditorServer {
  readonly packPath: string
  /** The page address, with the token in its fragment so it never reaches a request line. */
  readonly url: string
  /** Time of the last authorized request, so an unattended CLI server can leave. */
  lastActivity(): number
  waitForEditorIdle(): Promise<void>
  close(): Promise<void>
}
export interface EditorServerOptions {
  /** Opt-in companion CLI. Never copy an editor token into its settings. */
  readonly debugService?: { name: string; access: DebugClient['access'] }
  readonly home?: boolean
  readonly picker?: boolean
  readonly editingAllowed?: () => boolean
  /** Recheck the Launcher binding even for a previously opened workbench URL. */
  readonly assertWorkspace?: () => void
  /** Read only from the embedding host at the start of a command, never from HTTP input. */
  readonly installedPlugins?: () => readonly HostPluginSettings[]
  /** Built page files; defaults to the packaged or repository build. */
  readonly assets?: URL | null
}

export function editorAssetDirectory(): URL | null {
  const directory = new URL(
    import.meta.url.endsWith('.mjs') ? './editor-assets/' : '../../../launcher/dist-editor/',
    import.meta.url,
  )
  return existsSync(directory) ? directory : null
}

function json(response: ServerResponse, status: number, value: unknown): void {
  headers(response, 'application/json; charset=utf-8')
  response.statusCode = status
  response.end(JSON.stringify(value))
}

async function readBody(request: IncomingMessage, maximumBytes: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > maximumBytes) throw new Error('请求内容过大。')
    chunks.push(chunk)
  }
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  const external = request.url?.startsWith('/api/debug')
  const value: unknown = external ? decodeDebugWire(raw) : JSON.parse(raw)
  if (!external && (value as { operation?: unknown } | null)?.operation === 'debug') decodeDebugWire(raw, true)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('请求内容无效。')
  return value as Record<string, unknown>
}

export async function startEditorServer(packPath: string, options: EditorServerOptions = {}): Promise<EditorServer> {
  const root = resolve(packPath)
  const assets = options.assets === undefined ? editorAssetDirectory() : options.assets
  const token = randomBytes(32).toString('hex')
  let activity = Date.now()
  let closing: Promise<void> | undefined
  const editorWork = new Map<Promise<unknown>, AbortController>()
  const previews = new Map<string, Awaited<ReturnType<typeof previewActivityPage>>>()
  const workspaces = new Map<string, string>()
  const links = new DebugLinks()
  const grants = new Map<string, DebugClient>()
  const services = new Map<string, { plugins: readonly HostPluginSettings[]; service: DebugSessionService }>()
  function publish(workspace: string, access: unknown, name?: string) {
    if (!workspaces.has(workspace)) throw new TypeError('请先打开作品。')
    if (access !== 'read' && access !== 'operate' && access !== 'edit') throw new TypeError('请指定调试连接的权限。')
    const grant = grants.get(workspace)
    if (grant && grant.access !== access) throw new TypeError('请先断开原有调试连接再更改权限。')
    const service = links.publish(port, workspace, name)
    grants.set(workspace, { key: service, access })
    return { service, access }
  }
  if (!options.home) workspaces.set('', root)
  function assertEditingAllowed() {
    if (options.editingAllowed && !options.editingAllowed()) throw new Error('游戏正在启动或运行，请结束游戏后再编辑。')
  }
  async function workbench(body: Record<string, unknown>, signal: AbortSignal, client?: DebugClient) {
    if (body.operation !== 'records' && body.operation !== 'pack-flow' && body.operation !== 'workspace-status')
      assertEditingAllowed()
    if (body.operation === 'workspace-select' && options.picker) {
      if (typeof body.directory !== 'string' || !body.directory.trim()) throw new TypeError('请输入源包目录')
      if (body.create === true) await createWorld(body.directory, body)
      const directory = realpathSync(body.directory)
      worldRecords(directory)
      for (const [key, path] of workspaces) if (path === directory) return { workspace: key }
      const key = randomBytes(12).toString('hex')
      workspaces.set(key, directory)
      return { workspace: key }
    }
    const workspace = String(body.workspace ?? '')
    const path = workspaces.get(workspace)
    if (body.operation === 'workspace-status') return { opened: !!path, picker: !!options.picker }
    if (!path) throw new TypeError('请先打开作品')
    options.assertWorkspace?.()
    if (body.operation === 'debug-fragment') return { value: parseDebugFragment(body.kind, body.source) }
    if (body.operation === 'debug-info') {
      const grant = grants.get(workspace)
      return grant ? { connection: { service: grant.key, access: grant.access } } : {}
    }
    if (body.operation === 'debug-connect') return publish(workspace, body.access)
    if (body.operation === 'debug-disconnect') {
      links.revoke(workspace)
      grants.delete(workspace)
      return { disconnected: true }
    }
    if (body.operation === 'debug') {
      let sessions = services.get(workspace)
      const plugins = authoringPlugins()
      if (sessions && !isDeepStrictEqual(sessions.plugins, plugins)) {
        services.delete(workspace)
        await sessions.service.close()
        throw new Error('本机插件配置已变，旧测试实例已关闭。请重新打开调试器。')
      }
      if (!sessions) {
        sessions = { plugins: structuredClone(plugins), service: new DebugSessionService(openDebugProject(path)) }
        services.set(workspace, sessions)
      }
      return sessions.service.dispatch(client ?? { key: 'workbench', access: 'edit' }, body.request)
    }

    if (
      body.operation === 'activity-page-preview' ||
      body.operation === 'rpg-preview' ||
      body.operation === 'interaction-preview'
    ) {
      const open =
        body.operation === 'interaction-preview'
          ? previewInteractions
          : body.operation === 'rpg-preview'
            ? previewRpg
            : previewActivityPage
      const preview = await open(path, body, signal)
      if (signal.aborted) {
        await preview.close()
        signal.throwIfAborted()
      }
      const previous = previews.get(path)
      previews.set(path, preview)
      await previous?.close()
      return { url: preview.url, started: preview.started }
    }
    return editorCommand(path, body, undefined, signal, () => {
      assertEditingAllowed()
      options.assertWorkspace?.()
      if (!isDeepStrictEqual(authoringPlugins(), options.installedPlugins?.() ?? []))
        throw new Error('已安装插件的设置有变，请重新载入。')
    })
  }

  function authorized(request: IncomingMessage): boolean {
    const given = request.headers['x-editor-token']
    return typeof given === 'string' && TOKEN.test(given) && timingSafeEqual(Buffer.from(given), Buffer.from(token))
  }

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const path = url.pathname
      if (path === '/favicon.ico' && request.method === 'GET') {
        response.writeHead(204)
        response.end()
        return
      }
      if (path === '/api/editor' || path === '/api/debug') {
        const external = path === '/api/debug'
        const workspace = external ? links.resolve(request.headers['x-debug-session']) : undefined
        const client = workspace === undefined ? undefined : grants.get(workspace)
        if (external ? !client : !authorized(request)) return json(response, 401, { error: '编辑器令牌无效' })
        if (request.method !== 'POST') return json(response, 405, { error: '需要 POST 请求' })
        activity = Date.now()
        try {
          const data = await readBody(request, MAXIMUM_EDITOR_BODY_BYTES)
          const body = external ? { operation: 'debug', request: data, workspace } : data
          if (external && (workspace === undefined || grants.get(workspace) !== client))
            return json(response, 401, { error: '调试连接已断开。' })
          if (closing || response.destroyed) throw new Error('工作台已关闭')
          // A model may run while a human edits. Its final save rechecks the fields it read.
          const controller = new AbortController()
          const cancel = () => controller.abort()
          response.once('close', cancel)
          const task = withAuthoringPlugins(options.installedPlugins?.() ?? [], () =>
            workbench(body, controller.signal, client),
          )
          editorWork.set(task, controller)
          try {
            return json(response, 200, await task)
          } finally {
            response.off('close', cancel)
            editorWork.delete(task)
          }
        } catch (error) {
          if (error instanceof CaseTextError) return json(response, 200, rejectedCommand(error))
          if (error instanceof EditConflict) return json(response, 409, error.details())
          if (error instanceof PackCompositionError && error.config)
            return json(response, 400, { error: error.message, ...error.config })
          return json(response, 400, { error: (error as Error).message })
        }
      }
      if (servePageAsset(request, response, assets, '/editor', '包编辑器')) return
      headers(response, 'text/plain; charset=utf-8')
      response.statusCode = 404
      response.end('资源不存在')
    })().catch(error => {
      if (!response.headersSent) json(response, 500, { error: (error as Error).message })
      else response.destroy()
    })
  })
  const port = await listenOnSafePort(server)
  if (options.debugService) {
    try {
      publish('', options.debugService.access, options.debugService.name)
    } catch (error) {
      server.close()
      throw error
    }
  }

  return {
    packPath: root,
    url: `http://127.0.0.1:${port}/editor/#token=${token}`,
    lastActivity: () => activity,
    async waitForEditorIdle() {
      await Promise.allSettled(editorWork.keys())
    },
    close() {
      closing ??= (async () => {
        for (const controller of editorWork.values()) controller.abort()
        server.closeAllConnections()
        await new Promise<void>(done => server.close(() => done()))
        await Promise.allSettled([...services.values()].map(item => item.service.close()))
        links.close()
        await Promise.allSettled(editorWork.keys())
        await Promise.all([...previews.values()].map(p => p.close()))
      })()
      return closing
    },
  }
}
