import { createServer } from 'node:http'
import { readFile, readdir, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { schoolModel } from './minds.mjs'
import { notebook } from './save.mjs'

const root = dirname(fileURLToPath(import.meta.url))
const host = '127.0.0.1',
  port = Number(process.env.SOLA_SPRING_PORT || 17831)
const origin = 'http://' + host + ':' + port
const saves = resolve(process.env.SOLA_SPRING_SAVES || join(root, '手账存档'))
await mkdir(saves, { recursive: true })
const html = await readFile(join(root, 'index.html'))
const cast = JSON.parse(await readFile(join(root, 'roles.json'), 'utf8'))
process.env.PERSPECTRA_RUNTIME_ROOT = join(root, 'runtime')
const ask = schoolModel(cast)
const books = new Map()
async function run({ slot, cmd, seq }) {
  if (slot === 'list') {
    const all = (await readdir(saves))
      .filter(k => /^week-[1-9]\d{0,3}$/.test(k))
      .map(k => Number(k.slice(5)))
      .sort((a, b) => b - a)
    return { all }
  }
  if (!Number.isInteger(slot) || slot < 1 || slot > 9999) throw Error('无效的手账编号')
  if (!books.has(slot))
    books.set(slot, { pending: notebook(join(saves, 'week-' + slot), ask, { memory: true, life: true }), busy: false })
  const current = books.get(slot)
  const book = await current.pending
  if (!cmd) return book.view()
  if (current.busy) throw Error('正在保存，请稍等')
  current.busy = true
  try {
    return await book.run(seq, cmd)
  } finally {
    current.busy = false
  }
}
const server = createServer(async (req, res) => {
  const send = (code, type, body) => {
    res.writeHead(code, {
      'Content-Type': type + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(body)
  }
  if (req.headers.host !== host + ':' + port) return send(403, 'text/plain', '仅限本机')
  if (req.method === 'GET' && req.url === '/ready') return send(200, 'text/plain', 'sola-spring')
  if (req.method === 'GET' && req.url === '/') return send(200, 'text/html', html)
  if (
    req.method !== 'POST' ||
    req.url !== '/api' ||
    req.headers.origin !== origin ||
    req.headers['content-type'] !== 'application/json'
  )
    return send(404, 'text/plain', '')
  try {
    let raw = ''
    req.setEncoding('utf8')
    for await (const part of req) {
      raw += part
      if (raw.length > 4096) throw Error('消息太长')
    }
    const reply = await run(JSON.parse(raw))
    send(200, 'application/json', JSON.stringify(reply))
  } catch (err) {
    const known = /^[\u4e00-\u9fa5]/.test(err.message)
    if (!known) console.error(err.name, err.stack?.split('\n').slice(1, 4))
    send(
      400,
      'application/json',
      JSON.stringify({ error: known ? err.message : '暂时无法读取或提交手账，请刷新后重试。' }),
    )
  }
})
function browser() {
  console.log('未名之梦 · 开学第一周   ' + origin + '   按 Ctrl+C 停止')
  if (process.argv.includes('--open'))
    spawn('rundll32.exe', ['url.dll,FileProtocolHandler', origin], {
      windowsHide: true,
      stdio: 'ignore',
      detached: true,
    }).unref()
}
server.once('error', async err => {
  if (err.code === 'EADDRINUSE') {
    const check = await fetch(origin + '/ready', { redirect: 'error', signal: AbortSignal.timeout(2000) })
    if (check.ok && (await check.text()) === 'sola-spring') return browser()
  }
  throw err
})
function shutdown() {
  server.close(async () => {
    for (const b of books.values()) await (await b.pending).close()
  })
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
server.listen(port, host, browser)
