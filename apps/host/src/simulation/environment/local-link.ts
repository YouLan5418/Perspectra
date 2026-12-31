import { randomBytes, timingSafeEqual } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { Agent, request } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { MAX_REQUEST_BYTES } from './protocol.ts'

const directoryForUser = () => join(homedir(), '.perspectra-env')
const host = '127.0.0.1'
export const environmentPath = '/api/environment'
const agent = new Agent({ keepAlive: true })
const secretPattern = /^[0-9a-f]{64}$/u
type Link = { pid: number; port: number; secret: string; service: string; startedAt: string }
const nonce = () => randomBytes(16).toString('hex')
const occupied = () => new Error('同名环境服务正在运行或正在取得连接权限。')
const invalid = () => new Error('本机环境连接文件无效或不可访问。')
const offline = () => new Error('无法连接本机环境服务，请检查服务名与运行状态。')
function address(directory: string, service: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(service) || /^(?:CON|NUL|AUX|PRN|COM\d|LPT\d)$/iu.test(service))
    throw new TypeError('环境服务名应为 1 至 64 位字母、数字、短横线或下划线，以字母或数字开头。')
  return join(directory, service + '.json')
}
function privateEntry(file: string, directory: boolean) {
  const stat = lstatSync(file)
  if (
    !(directory ? stat.isDirectory() : stat.isFile()) ||
    (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))
  )
    throw invalid()
}
function validPort(port: number) {
  return Number.isInteger(port) && port > 0 && port <= 65535
}
function readLink(file: string, service: string): Link | undefined {
  try {
    privateEntry(file, false)
    const data: Link = JSON.parse(readFileSync(file, 'utf8'))
    if (
      !data ||
      data.service !== service ||
      !validPort(data.port) ||
      !Number.isSafeInteger(data.pid) ||
      data.pid <= 0 ||
      typeof data.secret !== 'string' ||
      !secretPattern.test(data.secret) ||
      typeof data.startedAt !== 'string' ||
      !Number.isFinite(Date.parse(data.startedAt))
    )
      throw invalid()
    return data
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    // JSON syntax errors may include part of a credential.
    throw invalid()
  }
}
function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 0x7fffffff) throw invalid()
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw new Error('无法核验已有环境进程。')
  }
}
function releaseLock(directory: string, marker: string) {
  try {
    unlinkSync(join(directory, marker))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  try {
    rmdirSync(directory)
  } catch (error) {
    // Another starter can acquire the empty directory after the marker was removed.
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
  }
}

/** Prepare a nonempty mkdir lock and rename it into place atomically. A kill during the
 * short synchronous critical section leaves a PID marker. Reclaim only that exact marker,
 * never recursively delete a directory which may already belong to the next starter. */
function locked<T>(file: string, action: () => T) {
  const lock = file + '.acquiring'
  const marker = process.pid + '-' + nonce()
  const candidate = lock + '.' + marker
  mkdirSync(candidate, { mode: 0o700 })
  let owned = false
  try {
    writeFileSync(join(candidate, marker), '', { flag: 'wx', mode: 0o600 })
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        renameSync(candidate, lock)
      } catch (error) {
        if (
          attempt ||
          !['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')
        )
          throw occupied()
        privateEntry(lock, true)
        const entries = readdirSync(lock)
        if (entries.length) {
          const prior = entries[0]!
          if (entries.length !== 1 || !/^\d+-[0-9a-f]{32}$/u.test(prior) || alive(Number(prior.split('-')[0])))
            throw occupied()
          unlinkSync(join(lock, prior))
        }
        rmdirSync(lock)
        continue
      }
      owned = true
      return action()
    }
    throw occupied()
  } finally {
    releaseLock(owned ? lock : candidate, marker)
  }
}

// Probe without credentials: the port may have been reused by an unrelated program.
// No HTTP failure alone (including a timeout) authorizes takeover of a live PID.
function listening(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const probe = request(
      { host, port, path: environmentPath, method: 'HEAD', agent: false, signal: AbortSignal.timeout(750) },
      response => {
        response.resume()
        resolve(true)
      },
    )
    probe.on('error', () => resolve(false))
    probe.end()
  })
}

export class EnvironmentLinks {
  readonly #directory: string
  readonly #links = new Map<string, Link>()
  #closed = false
  constructor(directory = directoryForUser()) {
    this.#directory = directory
  }
  async publish(port: number, service = 'env-' + nonce()) {
    if (!validPort(port)) throw new TypeError('本机环境端口无效。')
    const file = address(this.#directory, service)
    mkdirSync(this.#directory, { recursive: true, mode: 0o700 })
    privateEntry(this.#directory, true)
    const prior = readLink(file, service)
    if (prior) {
      const running = alive(prior.pid)
      const reachable = await listening(prior.port)
      // A restarted service can already be listening on the same port.
      if (running || (reachable && prior.port !== port)) throw occupied()
    }
    if (this.#closed) throw new Error('环境连接管理已关闭。')
    return locked(file, () => {
      const current = readLink(file, service)
      if (current && (current.secret !== prior?.secret || alive(current.pid))) throw occupied()
      const link = {
        pid: process.pid,
        port,
        secret: randomBytes(32).toString('hex'),
        service,
        startedAt: new Date().toISOString(),
      }
      const temporary = file + '.' + nonce() + '.tmp'
      let written = false
      try {
        writeFileSync(temporary, JSON.stringify(link), { flag: 'wx', mode: 0o600 })
        written = true
        if (current) unlinkSync(file)
        renameSync(temporary, file)
      } catch (error) {
        // A failed write may leave a partial file. An exclusive-open collision belongs to someone else.
        if (written || (error as NodeJS.ErrnoException).code !== 'EEXIST') rmSync(temporary, { force: true })
        throw error
      }
      this.#links.set(service, link)
      return { service, port, file }
    })
  }
  resolve(secret: unknown): string | undefined {
    if (this.#closed || typeof secret !== 'string' || !secretPattern.test(secret)) return
    for (const link of this.#links.values()) {
      if (timingSafeEqual(Buffer.from(link.secret), Buffer.from(secret))) return link.service
    }
  }
  revoke(service: string) {
    const link = this.#links.get(service)
    if (!link) return
    privateEntry(this.#directory, true)
    const file = address(this.#directory, service)
    locked(file, () => {
      if (readLink(file, service)?.secret === link.secret) unlinkSync(file)
      this.#links.delete(service)
    })
  }
  close() {
    this.#closed = true
    const errors: unknown[] = []
    for (const service of this.#links.keys()) {
      try {
        this.revoke(service)
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length) throw new AggregateError(errors, '未能撤销全部本机环境连接。')
  }
}

/** The thin CLI forwards original bytes. Lexing, JSON validation and dispatch belong to the service. */
export function checkEnvironmentLine(line: string | Uint8Array) {
  if (typeof line === 'string' ? /[\r\n]/u.test(line) : line.includes(10) || line.includes(13))
    throw new TypeError('每条环境请求必须独占一行。')
  const length = typeof line === 'string' ? Buffer.byteLength(line) : line.byteLength
  if (!length || length > MAX_REQUEST_BYTES) throw new RangeError('单条环境请求应为 1 字节到 8 MiB。')
  return length
}

/** No automatic retries or redirects. In particular, a dropped socket does not cancel a write. */
export async function connectEnvironment(
  service: string,
  body: string | Uint8Array,
  directory = directoryForUser(),
): Promise<unknown> {
  const length = checkEnvironmentLine(body)
  const file = address(directory, service)
  privateEntry(directory, true)
  const link = readLink(file, service)
  if (!link || !alive(link.pid)) throw offline()
  return new Promise((resolve, reject) => {
    const failed = () => reject(offline())
    const client = request(
      {
        host,
        port: link.port,
        path: environmentPath,
        method: 'POST',
        agent,
        headers: { 'content-type': 'application/json', 'content-length': length, 'x-env-session': link.secret },
      },
      response => {
        response.on('error', failed)
        if (response.statusCode !== 200) {
          response.resume()
          failed()
          return
        }
        const parts: Buffer[] = []
        response.on('data', (part: Buffer) => parts.push(part))
        response.on('end', () => {
          try {
            resolve(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts))))
          } catch {
            // Do not expose response fragments, raw socket errors, or request headers.
            failed()
          }
        })
      },
    )
    client.on('error', failed)
    client.end(body)
  })
}
