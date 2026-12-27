import { createServer } from 'node:http'
import { readFile, realpath, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, extname, join, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import manifest from './assets/manifest.json' with { type: 'json' }

const root = dirname(fileURLToPath(import.meta.url))
const host = '127.0.0.1'
const port = Number(process.env.SOLA_DIORAMA_PORT || 17835)
const assets = await realpath(join(root, 'assets'))
const pages = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/showcase', 'showcase.html'],
  ['/showcase.html', 'showcase.html'],
])
if ([...pages.values()].some(name => !existsSync(join(root, 'dist', name)))) {
  console.log('首次启动，正在构建两个预览页…')
  await import('./build.mjs')
}
const types = new Map(
  Object.entries({
    '.glb': 'model/gltf-binary',
    '.gltf': 'model/gltf+json',
    '.bin': 'application/octet-stream',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.json': 'application/json',
  }),
)
async function assetPath(path) {
  if (!path.startsWith('/assets/') || /[\\:]/.test(path) || path.includes('\0') || path.split('/').includes('..'))
    return
  const file = await realpath(join(assets, path.slice(8)))
  const rel = relative(assets, file)
  if (!isAbsolute(rel) && !rel.startsWith('..') && (await stat(file)).isFile()) return file
}
// Avoid failed HTTP requests for optional GLBs while still picking up new files on refresh.
async function availableModels() {
  const urls = Object.values(manifest.slots).map(s => s.glbUrl)
  return (
    await Promise.all(
      urls.map(async url => {
        try {
          if (await assetPath('/' + url)) return url
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
        }
      }),
    )
  ).filter(Boolean)
}
const server = createServer(async (req, res) => {
  function send(status, data = '', type = 'text/plain; charset=utf-8') {
    res.writeHead(status, {
      'Content-Type': type,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self' blob: data:; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'",
    })
    res.end(data)
  }
  const suffix = ':' + server.address().port
  if (req.headers.host !== host + suffix && req.headers.host !== 'localhost' + suffix) return send(403)
  if (!['GET', 'HEAD'].includes(req.method)) return send(405)
  try {
    const path = decodeURIComponent(req.url.split('?')[0])
    if (path === '/ready') return send(200, 'sola-diorama')
    if (path === '/favicon.ico') return send(204)
    if (pages.has(path)) {
      const html = await readFile(join(root, 'dist', pages.get(path)), 'utf8')
      const list = (await availableModels()).map(encodeURIComponent).join(' ')
      return send(
        200,
        html.replace('<html lang="zh-CN"', () => '<html lang="zh-CN" data-models="' + list + '"'),
        'text/html; charset=utf-8',
      )
    }
    const type = types.get(extname(path).toLowerCase())
    const file = type && (await assetPath(path))
    if (file) return send(200, await readFile(file), type)
    send(404)
  } catch (error) {
    if (error instanceof URIError) return send(400)
    if (['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) return send(404)
    console.error(error)
    send(500)
  }
})
server.listen(port, host, () =>
  console.log('第二索拉 · 未名之梦  http://' + host + ':' + server.address().port + '/  Ctrl+C 停止'),
)
