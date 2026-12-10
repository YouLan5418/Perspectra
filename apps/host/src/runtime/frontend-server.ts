import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { FRONTEND_SDK, defaultFrontendAssets } from '@perspectra/frontend'
import { officialStageRenderers } from '../official-bundle.ts'
import type { PackWeb } from './pack-frontend.ts'
import { ACTIVITY_PAGE_RUNTIME } from './activity-page-runtime.ts'
import { readFileSync } from 'node:fs'

const DEFAULT_STYLESHEET = '<link rel="stylesheet" href="/frontend/default.css">'
// Fixed public asset only; never expose pic/ or a caller-selected filesystem path.
const defaultPortrait = readFileSync(
  import.meta.url.endsWith('.mjs')
    ? new URL('./frontend-assets/gpt-6.png', import.meta.url)
    : new URL('../../../../packages/frontend/assets/gpt-6.png', import.meta.url),
)
export interface FrontendPolicy {
  mode: 'sandbox' | 'trusted'
  origin: string
  revision: number
}
export function frontendAsset(
  request: IncomingMessage,
  response: ServerResponse,
  pack: PackWeb | undefined,
  hostOrigin: string,
  mode: 'sandbox' | 'trusted',
  defaults = defaultFrontendAssets(officialStageRenderers),
): boolean {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  if (request.method !== 'GET' || !url.pathname.startsWith('/frontend/')) return false
  const origin = 'http://' + request.headers.host
  const builtins: Record<string, { contentType: string; bytes: string | Buffer }> = {
    '/frontend/assets/gpt-6.png': { contentType: 'image/png', bytes: defaultPortrait },
    '/frontend/sdk.js': { contentType: 'text/javascript; charset=utf-8', bytes: FRONTEND_SDK },
    '/frontend/activity-runtime.js': { contentType: 'text/javascript; charset=utf-8', bytes: ACTIVITY_PAGE_RUNTIME },
    // A pack that only restyles the stage adds its theme.css after the stage's own styles.
    '/frontend/default.html': {
      contentType: 'text/html; charset=utf-8',
      bytes:
        pack?.theme && url.searchParams.get('theme') === '1'
          ? defaults.page.replace(
              DEFAULT_STYLESHEET,
              DEFAULT_STYLESHEET + '<link rel="stylesheet" href="/frontend/custom/theme.css">',
            )
          : defaults.page,
    },
    '/frontend/default.css': { contentType: 'text/css; charset=utf-8', bytes: defaults.style },
    '/frontend/default.js': { contentType: 'text/javascript; charset=utf-8', bytes: defaults.script },
  }
  let path = ''
  try {
    path = decodeURIComponent(url.pathname)
  } catch {
    /* unknown asset */
  }
  const activityAsset = path.startsWith('/frontend/activity/activities/')
  const asset = activityAsset
    ? pack?.assets.get(path.replace('/frontend/activity/', '/frontend/custom/'))
    : (builtins[path] ?? pack?.assets.get(path))
  response.setHeader('cache-control', 'no-store')
  response.setHeader('x-content-type-options', 'nosniff')
  response.setHeader('referrer-policy', 'no-referrer')
  response.setHeader('x-dns-prefetch-control', 'off')
  response.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()')
  response.setHeader('access-control-allow-origin', '*')
  response.setHeader('cross-origin-resource-policy', 'cross-origin')
  const sandbox =
    "default-src 'none'; sandbox allow-scripts; script-src " +
    origin +
    '/frontend/; style-src ' +
    origin +
    "/frontend/ 'unsafe-inline'; img-src " +
    origin +
    '/frontend/ data:; font-src ' +
    origin +
    '/frontend/; media-src ' +
    origin +
    "/frontend/; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors " +
    hostOrigin
  const trusted =
    "default-src 'none'; sandbox allow-scripts allow-same-origin; script-src 'self' 'unsafe-inline' 'unsafe-eval' http: https:; style-src 'self' 'unsafe-inline' http: https:; img-src 'self' data: blob: http: https:; font-src 'self' data: http: https:; media-src 'self' blob: http: https:; connect-src http: https:; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors " +
    hostOrigin
  const activityKey = url.searchParams.get('activity')
  const boundDocument =
    activityAsset &&
    activityKey &&
    pack?.activityPages &&
    Object.hasOwn(pack.activityPages, activityKey) &&
    path === '/frontend/activity/' + pack.activityPages[activityKey]!.html
  const activityScripts = boundDocument
    ? "sandbox allow-scripts; script-src 'unsafe-inline' " +
      origin +
      '/frontend/activity-runtime.js ' +
      origin +
      '/frontend/activity/activities/;'
    : "sandbox; script-src 'none';"
  const activityCsp =
    "default-src 'none'; " +
    activityScripts +
    " connect-src 'none'; worker-src 'none'; style-src 'unsafe-inline' " +
    origin +
    '/frontend/activity/activities/; img-src ' +
    origin +
    '/frontend/activity/activities/ data:; font-src ' +
    origin +
    '/frontend/activity/activities/; media-src ' +
    origin +
    "/frontend/activity/activities/; base-uri 'none'; form-action 'none'; frame-ancestors " +
    hostOrigin
  response.setHeader('content-security-policy', activityAsset ? activityCsp : mode === 'trusted' ? trusted : sandbox)
  if (!asset) {
    response.statusCode = 404
    response.end('包资源不存在')
    return true
  }
  response.setHeader('content-type', asset.contentType)
  if (boundDocument) {
    // Initialize the page API before any authored script, preserving the HTML document's rendering mode.
    const boot = '<script src="/frontend/activity-runtime.js"></script>'
    const html = asset.bytes.toString()
    const prolog = /^(?:\s|<!--[\s\S]*?-->)*(?:<!doctype\s+html\b[^>]*>)?/i
    response.end(html.replace(prolog, prefix => prefix + boot))
  } else response.end(asset.bytes)
  return true
}

export function createTrustedFrontendServer(pack: PackWeb, policy: FrontendPolicy, hostOrigin: () => string) {
  return createServer((request, response) => {
    if (policy.mode !== 'trusted' || !/^127\.0\.0\.1:[0-9]+$/.test(request.headers.host ?? '')) {
      response.writeHead(410)
      response.end()
      return
    }
    if (!frontendAsset(request, response, pack, hostOrigin(), 'trusted')) {
      response.writeHead(404)
      response.end()
    }
  })
}
