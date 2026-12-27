import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { bundle } from './page.mjs'

if (process.argv[2] === '--build') {
  const dest = process.argv[3] ?? 'mountains.html'
  await writeFile(dest, await bundle())
  console.log('已生成离线试玩', dest)
} else {
  const port = Number(process.env.SOLA_RIDGE_PORT || 17837)
  const host = '127.0.0.1'
  createServer(async (req, res) => {
    const path = req.url.split('?')[0]
    if (path === '/favicon.ico') return res.writeHead(204).end()
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
    if (!['/', '/index.html'].includes(path)) return res.writeHead(404).end()
    try {
      const contents = await bundle()
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(contents),
      })
      res.end(req.method === 'HEAD' ? undefined : contents)
    } catch (err) {
      console.error(err)
      res.writeHead(500).end('Build failed')
    }
  }).listen(port, host, () => console.log('山海漫游 http://' + host + ':' + port + '/'))
}
