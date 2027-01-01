import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { listenOnSafePort } from '../../safe-port.ts'
import { EnvironmentLinks, environmentPath } from './local-link.ts'
import { MAX_REQUEST_BYTES } from './protocol.ts'
import { EnvironmentService, type EnvironmentServiceOptions } from './service.ts'

async function body(request: IncomingMessage) {
  if (Number(request.headers['content-length']) > MAX_REQUEST_BYTES) return
  const parts: Buffer[] = []
  let length = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    length += chunk.length
    if (length > MAX_REQUEST_BYTES) return
    parts.push(chunk)
  }
  return Buffer.concat(parts, length)
}

export async function startEnvironmentServer(
  options: EnvironmentServiceOptions & { service: string; directory?: string },
) {
  const environment = await EnvironmentService.open(options)
  const links = new EnvironmentLinks(options.directory)
  let closing: Promise<void> | undefined

  async function handle(request: IncomingMessage, response: ServerResponse) {
    response.setHeader('content-type', 'application/json; charset=utf-8')
    response.setHeader('cache-control', 'no-store')
    response.setHeader('x-content-type-options', 'nosniff')
    function reject(status: number, code: string) {
      // Drain without buffering. Closing a socket mid-upload can mask a 413 with ECONNRESET.
      request.resume()
      response.writeHead(status).end(JSON.stringify({ error: code }))
    }
    if (request.url !== environmentPath) return reject(404, 'NOT_FOUND')
    if (!links.resolve(request.headers['x-env-session'])) return reject(401, 'UNAUTHORIZED')
    if (request.method !== 'POST') return reject(405, 'METHOD_NOT_ALLOWED')
    if (closing) return reject(503, 'SERVICE_CLOSED')
    const raw = await body(request)
    if (!raw) return reject(413, 'REQUEST_TOO_LARGE')
    if (closing) return reject(503, 'SERVICE_CLOSED')
    // The service owns a dispatched command even if its client goes away.
    const result = await environment.request(raw)
    if (!response.destroyed) response.end(JSON.stringify(result))
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      // Never return a socket error, request data, or the session header.
      if (!response.destroyed && !response.headersSent)
        response.writeHead(500, { connection: 'close' }).end('{"error":"SERVICE_ERROR"}')
    })
  })

  async function shutdown() {
    const stopped = new Promise<void>(resolve => server.close(() => resolve()))
    try {
      await environment.close()
    } finally {
      // Discard partial uploads and stalled readers only after admitted work drained.
      server.closeAllConnections()
      await stopped
      links.close()
    }
  }
  function close() {
    return (closing ??= shutdown())
  }
  try {
    const port = await listenOnSafePort(server)
    const link = await links.publish(port, options.service)
    return { ...link, close }
  } catch (error) {
    await close()
    throw error
  }
}
