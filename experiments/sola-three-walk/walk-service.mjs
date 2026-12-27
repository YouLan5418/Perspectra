import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'

// One temporary engine world per tab. There is no network call while a writer is held.
export function serveWalk({ port, page, open, title, service, talk }) {
  const host = '127.0.0.1',
    origin = 'http://' + host + ':' + port
  let opening = 0
  const sessions = new Map()
  function removeSession(id) {
    const s = sessions.get(id)
    if (s) {
      sessions.delete(id)
      void s.life.close().catch(() => console.error('临时世界清理失败'))
    }
  }
  const expire = setInterval(() => {
    for (const [id, s] of sessions) if (Date.now() - s.last > 30 * 60 * 1000) removeSession(id)
  }, 60_000).unref()

  function available() {
    let active = 0
    for (const { life } of sessions.values())
      for (const p of life.npcs) if (p.task && !p.task.choice && !p.task.error) active++
    return active < 2
  }
  async function world(data) {
    if (data.op === 'start') {
      if (sessions.size + opening >= 8) throw Error('试玩窗口过多')
      const id = randomUUID()
      opening++
      let life
      try {
        life = await open(available)
      } finally {
        opening--
      }
      life.allowStay = data.target !== 'walk'
      if (data.target === false) await life.command('habits', false)
      sessions.set(id, { life, last: Date.now() })
      return { id, ...life.snapshot() }
    }
    const session = sessions.get(data.id)
    if (!session) return null
    if (data.op === 'close') {
      removeSession(data.id)
      return {}
    }
    const { life } = session
    return life.run(async () => {
      const now = Date.now()
      const delta = (now - session.last) / 1000
      session.last = now
      if (data.op !== 'leave') await life.position(data.player)
      const detail = await life.command(data.op, data.target)
      if (data.op === 'sync') await life.advance(delta)
      return { ...life.snapshot(), ...detail }
    })
  }
  function browser() {
    if (process.argv.includes('--open') && process.platform === 'win32') {
      const tab = spawn('explorer.exe', [origin], { windowsHide: true, stdio: 'ignore', detached: true })
      tab.unref()
    }
  }

  let active = 0
  const server = createServer(async (req, res) => {
    const plain = (code, detail = '') => {
      res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(detail)
    }
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('x-frame-options', 'DENY')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader(
      'content-security-policy',
      "default-src 'none'; script-src 'unsafe-inline'; img-src data:; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    )
    if (req.headers.host !== host + ':' + port) return plain(403)
    if (req.method === 'GET' && req.url.split('?', 1)[0] === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(page)
    }
    if (req.method === 'GET' && req.url === '/ready') return plain(200, service)
    if (req.method === 'GET' && req.url === '/favicon.ico') return plain(204)
    if (req.method !== 'POST' || !['/world', '/talk'].includes(req.url)) return plain(404)
    if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return plain(403)
    if (req.url === '/talk' && active >= 3) return plain(429)
    const length = Number(req.headers['content-length'])
    if (!Number.isSafeInteger(length) || length < 1 || length > 4096) return plain(413)
    let turn
    try {
      const parts = []
      for await (const chunk of req) parts.push(chunk)
      turn = JSON.parse(Buffer.concat(parts).toString('utf8'))
    } catch {
      return plain(400)
    }
    if (!turn || typeof turn !== 'object') return plain(400)
    if (req.url === '/world') {
      try {
        const data = await world(turn)
        if (!data) return plain(410)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        return res.end(JSON.stringify(data))
      } catch {
        return plain(422)
      }
    }
    const session = sessions.get(turn.id)
    if (!session) return plain(410)
    const life = session.life
    let meeting
    try {
      meeting = await life.run(() => life.beginTalk(turn))
    } catch {
      return plain(422)
    }
    const cancel = new AbortController()
    res.once('close', () => cancel.abort())
    const signal = AbortSignal.any([cancel.signal, meeting.controller.signal, AbortSignal.timeout(45000)])
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' })
    res.flushHeaders()
    const send = event => {
      if (!res.destroyed) res.write(JSON.stringify(event) + '\n')
    }
    active++
    try {
      const answer = await talk(life, meeting.turn, signal, send)
      const settled = await life.run(() => {
        signal.throwIfAborted()
        return life.finishTalk(meeting, answer)
      })
      send({ done: true, ...settled })
    } catch {
      if (!cancel.signal.aborted) send({ problem: signal.aborted ? 'timeout' : 'model' })
    } finally {
      active--
      res.end()
    }
  })
  server.once('error', async err => {
    if (err.code === 'EADDRINUSE') {
      const check = await fetch(origin + '/ready', { redirect: 'error', signal: AbortSignal.timeout(2000) })
      if (check.ok && (await check.text()) === service) {
        browser()
        console.log(title + '已在运行。', origin)
        return
      }
    }
    throw err
  })
  // Stop model requests and dispose temporary event stores on a normal console shutdown.
  function shutdown() {
    clearInterval(expire)
    server.close()
    for (const id of sessions.keys()) removeSession(id)
    server.closeAllConnections()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  server.listen(port, host, () => {
    console.log(title + '  ' + origin + '  关闭此窗口或按 Ctrl+C 停止。')
    browser()
  })
  return { server, shutdown }
}
