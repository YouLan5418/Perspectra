import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { listenOnSafePort } from '../safe-port.ts'

const tokenPattern = /^[0-9a-f]{64}$/
const path = '/operator/v1/external-capabilities'

export function takeExternalDiagnosticsToken(env: NodeJS.ProcessEnv): string | undefined {
  const token = env.PERSPECTRA_EXTERNAL_DIAGNOSTICS_TOKEN
  delete env.PERSPECTRA_EXTERNAL_DIAGNOSTICS_TOKEN
  if (token !== undefined && !tokenPattern.test(token))
    throw new TypeError('External capability diagnostics require a separate 32-byte operator token')
  return token
}

/** Loopback, read-only and one grant per mounted runtime. No ordinary web, Carrier or Agent credential is accepted. */
export async function startExternalDiagnostics(
  token: string,
  control: { live(): boolean; read(): object | undefined },
) {
  const instanceId = randomUUID()
  const key = Buffer.from(token, 'hex')
  let port = 0
  let closed = false
  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 5000, headersTimeout: 4000 }, (req, res) => {
    function reply(status: number, payload: object) {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        connection: 'close',
      })
      res.end(JSON.stringify(payload))
    }
    const auth = req.headers.authorization
    if (
      req.socket.remoteAddress !== '127.0.0.1' ||
      req.headers.host !== '127.0.0.1:' + port ||
      req.headers.origin !== undefined ||
      typeof auth !== 'string' ||
      !/^Bearer [0-9a-f]{64}$/.test(auth) ||
      !timingSafeEqual(key, Buffer.from(auth.slice(7), 'hex'))
    )
      return reply(401, { error: 'unauthorized' })
    if (req.headers['x-perspectra-instance'] !== instanceId || closed || !control.live())
      return reply(410, { error: 'instance-ended' })
    if (req.method !== 'GET' || req.url !== path || req.headers['content-length'] || req.headers['transfer-encoding'])
      return reply(404, { error: 'unsupported' })
    try {
      const summary = control.read()
      if (summary === undefined) return reply(409, { error: 'selection-changing' })
      return reply(200, summary)
    } catch {
      return reply(503, { error: 'diagnostics-unavailable' })
    }
  })
  server.maxConnections = 8
  server.setTimeout(5000, socket => socket.destroy())
  port = await listenOnSafePort(server, '127.0.0.1')
  return {
    port,
    instanceId,
    async close() {
      if (closed) return
      closed = true
      await new Promise<void>(resolve => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}
