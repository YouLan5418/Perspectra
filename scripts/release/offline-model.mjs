import { once } from 'node:events'
import { createServer } from 'node:http'

/** Run packaged processes without development plugins, model keys or a shared SQLite temp directory. */
export function releaseEnvironment(scratch) {
  const env = { TEMP: scratch, TMP: scratch, TMPDIR: scratch }
  for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'PATH', 'LANG']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  return env
}

/** Count requests at the configured model endpoint through shutdown. Never read or log request bodies. */
export async function verifyOffline(run) {
  let modelRequests = 0
  const server = createServer((request, response) => {
    modelRequests++
    request.resume()
    response.writeHead(400, { 'Content-Type': 'application/json', Connection: 'close' })
    response.end('{"error":{"message":"offline verification"}}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let result
  try {
    result = await run('http://127.0.0.1:' + server.address().port + '/v1/chat/completions')
  } finally {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
  if (modelRequests) throw new Error('Unexpected model requests: ' + modelRequests)
  return { ...result, modelRequests }
}
