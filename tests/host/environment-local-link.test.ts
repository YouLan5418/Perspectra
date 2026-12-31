import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EnvironmentLinks,
  checkEnvironmentLine,
  connectEnvironment,
} from '../../apps/host/src/simulation/environment/local-link.ts'
import { MAX_REQUEST_BYTES } from '../../apps/host/src/simulation/environment/protocol.ts'

vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, writeFileSync: vi.fn(fs.writeFileSync), unlinkSync: vi.fn(fs.unlinkSync) }
})

let directory: string
const dispose: Array<() => void> = []
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'perspectra-env-test-'))
})
afterEach(() => {
  vi.resetAllMocks()
  for (const close of dispose.splice(0).reverse()) close()
  rmSync(directory, { recursive: true, force: true })
})

async function listen(handler: RequestListener) {
  const server = createServer(handler)
  dispose.push(() => {
    server.close()
    server.closeAllConnections()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('需要回环端口')
  return { server, port: address.port }
}
function descriptor(file: string) {
  return JSON.parse(readFileSync(file, 'utf8')) as {
    pid: number
    port: number
    startedAt: string
    secret: string
    service: string
  }
}
const deadPid = 2147483647
const marker = (pid: number) => pid + '-' + 'a'.repeat(32)

describe('environment local registration', () => {
  it('disables every credential before close I/O and collects errors without skipping later files', async () => {
    const owner = new EnvironmentLinks(directory)
    const first = await owner.publish(1234, 'first')
    const second = await owner.publish(1234, 'second')
    const last = await owner.publish(1234, 'last')
    const secrets = [first, second, last].map(link => descriptor(link.file).secret)
    const resolveAll = () => secrets.map(secret => owner.resolve(secret))
    expect(resolveAll()).toEqual(['first', 'second', 'last'])
    const failures = [new Error('first unlink failed'), new Error('second unlink failed')]
    const duringClose: (string | undefined)[][] = []
    vi.mocked(unlinkSync).mockImplementation(file => {
      if (file === first.file || file === second.file) {
        duringClose.push(resolveAll())
        throw failures[file === first.file ? 0 : 1]
      }
      fs.unlinkSync(file)
    })
    try {
      owner.close()
      assert.fail('expected cleanup errors')
    } catch (error) {
      assert.instanceOf(error, AggregateError)
      expect(error.errors).toEqual(failures)
    }
    const disabled = [undefined, undefined, undefined]
    expect(duringClose).toEqual([disabled, disabled])
    expect(resolveAll()).toEqual(disabled)
    expect(readdirSync(directory).sort()).toEqual(['first.json', 'second.json'])
    await expect(owner.publish(1234, 'new')).rejects.toThrow(/关闭/)
    vi.mocked(unlinkSync).mockReset()
    owner.close()
    expect(readdirSync(directory)).toEqual([])
  })

  it('does not remove an existing file when exclusive temporary creation fails', async () => {
    const owner = new EnvironmentLinks(directory)
    vi.mocked(writeFileSync).mockImplementation((file, data, options) => {
      if (String(file).endsWith('.tmp')) fs.writeFileSync(file, 'prior', options)
      fs.writeFileSync(file, data, options)
    })
    await expect(owner.publish(1234, 'study')).rejects.toMatchObject({ code: 'EEXIST' })
    const [file] = readdirSync(directory)
    expect(file).toMatch(/\.tmp$/)
    expect(readFileSync(join(directory, file!), 'utf8')).toBe('prior')
  })

  it.each([false, true])('preserves ENOSPC and cleans up temporary descriptors (partial write: %s)', async partial => {
    const owner = new EnvironmentLinks(directory)
    const error = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    vi.mocked(writeFileSync).mockImplementation((file, data, options) => {
      if (!String(file).endsWith('.tmp')) return fs.writeFileSync(file, data, options)
      if (partial) fs.writeFileSync(file, '{', options)
      throw error
    })
    await expect(owner.publish(1234, 'study')).rejects.toBe(error)
    expect(readdirSync(directory)).toEqual([])
    owner.close()
  })

  it('publishes a private descriptor, probes without credentials and never replaces a living PID', async () => {
    const owner = new EnvironmentLinks(directory)
    let probes = 0
    let sentCredential = false
    const { port, server } = await listen((req, res) => {
      if (req.method === 'HEAD' && req.url === '/api/environment') probes++
      sentCredential ||= req.headers['x-env-session'] !== undefined
      res.writeHead(401).end()
    })
    const published = await owner.publish(port, 'study')
    const data = descriptor(published.file)
    expect(Object.keys(data).sort()).toEqual(['pid', 'port', 'secret', 'service', 'startedAt'])
    expect([data.pid, data.port, data.service]).toEqual([process.pid, port, 'study'])
    expect(Date.parse(data.startedAt)).toBeGreaterThan(0)
    expect(Object.hasOwn(published, 'secret')).toBe(false)
    expect(owner.resolve(data.secret)).toBe('study')
    expect(owner.resolve('a'.repeat(64))).toBeUndefined()
    if (process.platform !== 'win32') expect(statSync(published.file).mode & 0o777).toBe(0o600)
    const other = new EnvironmentLinks(directory)
    await expect(other.publish(port, 'study')).rejects.toThrow(/同名/)
    expect(probes).toBe(1)
    expect(sentCredential).toBe(false)
    server.close()
    await once(server, 'close')
    await expect(other.publish(port, 'study')).rejects.toThrow(/同名/)
    expect(owner.resolve(descriptor(published.file).secret)).toBe('study')
    owner.close()
    expect(owner.resolve(data.secret)).toBeUndefined()
    expect(readdirSync(directory)).toEqual([])
    await expect(owner.publish(port, 'study')).rejects.toThrow(/关闭/)
  })

  it('serializes stale takeover, preserves a successor on revoke/close and reclaims a dead lock owner', async () => {
    const first = new EnvironmentLinks(directory)
    const { port, server } = await listen((_req, res) => res.end())
    server.close()
    await once(server, 'close')
    const { file } = await first.publish(port, 'study')
    const old = descriptor(file)
    writeFileSync(file, JSON.stringify({ ...old, pid: deadPid }))
    const lock = file + '.acquiring'
    mkdirSync(lock, { mode: 0o700 })
    writeFileSync(join(lock, marker(deadPid)), '')
    const contenders = [new EnvironmentLinks(directory), new EnvironmentLinks(directory)]
    const outcome = await Promise.allSettled(contenders.map(links => links.publish(port, 'study')))
    expect(outcome.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    const winner = contenders[outcome.findIndex(r => r.status === 'fulfilled')]!
    const current = descriptor(file)
    expect(current.pid).toBe(process.pid)
    expect(winner.resolve(old.secret)).toBeUndefined()
    first.revoke('study')
    first.close()
    expect(winner.resolve(descriptor(file).secret)).toBe('study')
    expect(readdirSync(directory)).toEqual(['study.json'])
    writeFileSync(file, JSON.stringify({ ...current, secret: old.secret }))
    winner.close()
    expect(existsSync(file)).toBe(true)
  })

  it('recovers a real killed process and rejects a live acquisition lock', async () => {
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '--eval',
        `
      import { createServer } from 'node:http'
      import { EnvironmentLinks } from './apps/host/src/simulation/environment/local-link.ts'
      const server=createServer((_req,res)=>res.end())
      server.listen(0,'127.0.0.1',async()=>{
        const link=await new EnvironmentLinks(process.argv[1]).publish(server.address().port,'recover')
        process.send(link.port)
      })
    `,
        directory,
      ],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
    )
    dispose.push(() => {
      if (child.exitCode === null && !child.killed) child.kill('SIGKILL')
    })
    const exit = once(child, 'exit')
    const [port] = await Promise.race([
      once(child, 'message'),
      exit.then(() => {
        throw new Error('子服务提前终止')
      }),
    ])
    const links = new EnvironmentLinks(directory)
    await expect(links.publish(port, 'recover')).rejects.toThrow(/同名/)
    child.kill('SIGKILL')
    await exit
    const { file } = await links.publish(port, 'recover')
    expect(descriptor(file).pid).toBe(process.pid)
    const lock = join(directory, 'other.json.acquiring')
    mkdirSync(lock, { mode: 0o700 })
    writeFileSync(join(lock, marker(process.pid)), '')
    await expect(links.publish(port, 'other')).rejects.toThrow(/同名/)
    expect(readdirSync(lock)).toEqual([marker(process.pid)])
    links.close()
    expect(existsSync(file)).toBe(false)
  })

  it('refuses malformed files and invalid names without including credentials in errors', async () => {
    const owner = new EnvironmentLinks(directory)
    await expect(owner.publish(1234, '../other')).rejects.toThrow(/服务名/)
    await expect(owner.publish(65536, 'study')).rejects.toThrow(/端口/)
    const file = join(directory, 'study.json')
    const broken = '{"secret":"' + 'a'.repeat(64) + '"'
    writeFileSync(file, broken, { mode: 0o600 })
    await expect(owner.publish(1234, 'study')).rejects.toThrow(/^本机环境连接文件无效或不可访问。$/)
    await expect(connectEnvironment('study', '{}', directory)).rejects.toThrow(/^本机环境连接文件无效或不可访问。$/)
    expect(readFileSync(file, 'utf8') === broken).toBe(true)
  })
})

describe('environment HTTP/1.1 client', () => {
  it('forwards bytes unchanged, multiplexes concurrent requests across sockets and reuses idle sockets', async () => {
    const owner = new EnvironmentLinks(directory)
    const first = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const peers = new Set<number>()
    const { port } = await listen(async (req, res) => {
      peers.add(req.socket.remotePort!)
      const parts: Buffer[] = []
      for await (const part of req) parts.push(part)
      const body = Buffer.concat(parts).toString('utf8')
      if (body === 'advance') {
        first.resolve()
        await resume.promise
      }
      res.end(
        JSON.stringify({
          version: req.httpVersion,
          method: req.method,
          path: req.url,
          service: owner.resolve(req.headers['x-env-session']),
          body,
        }),
      )
    })
    await owner.publish(port, 'study')
    const send = (body: string | Uint8Array) => connectEnvironment('study', body, directory)
    const advance = send('advance')
    await first.promise
    const raw = ' {"同名":1,"同名":2} '
    try {
      await expect(send(Buffer.from(raw))).resolves.toEqual({
        version: '1.1',
        method: 'POST',
        path: '/api/environment',
        service: 'study',
        body: raw,
      })
      await expect(send('freeze')).resolves.toMatchObject({ body: 'freeze' })
      expect(peers.size).toBe(2)
    } finally {
      resume.resolve()
      await advance
      owner.close()
    }
  })
  it('does not echo credentials from rejected, redirected or malformed responses', async () => {
    const links = new EnvironmentLinks(directory)
    const statuses = [403, 302, 200]
    const { port } = await listen((req, res) => {
      req.resume()
      res.writeHead(statuses.shift()!, { location: '/other' })
      res.end('!' + req.headers['x-env-session'])
    })
    await links.publish(port, 'study')
    for (let i = 0; i < 3; i++)
      await expect(connectEnvironment('study', '{}', directory)).rejects.toThrow(
        /^无法连接本机环境服务，请检查服务名与运行状态。$/,
      )
    links.close()
  })
  it('checks only the single-line byte limit in the CLI', () => {
    expect(checkEnvironmentLine('中')).toBe(3)
    expect(checkEnvironmentLine(Buffer.alloc(MAX_REQUEST_BYTES, 32))).toBe(MAX_REQUEST_BYTES)
    for (const bad of ['', 'x\ry', Buffer.from('x\ny'), '中'.repeat(Math.ceil(MAX_REQUEST_BYTES / 3))])
      expect(() => checkEnvironmentLine(bad)).toThrow()
  })
})
