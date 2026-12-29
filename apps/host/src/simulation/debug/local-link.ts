import { randomBytes, timingSafeEqual } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const directoryForUser = () => join(homedir(), '.perspectra-debug')
const secretPattern = /^[0-9a-f]{64}$/u

function address(directory: string, service: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(service))
    throw new TypeError('调试服务名须为 1 至 64 位字母、数字、短横线或下划线，以字母或数字开头。')
  return join(directory, service + '.json')
}

function privateEntry(path: string, directory: boolean) {
  const stat = lstatSync(path)
  if (
    !(directory ? stat.isDirectory() : stat.isFile()) ||
    (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))
  )
    throw new Error('调试服务需要当前用户独占的本地目录与连接文件。')
}

/** The service name is shareable. Its local credential grants only debug commands in one workspace. */
export class DebugLinks {
  #directory: string
  #links = new Map<string, { service: string; secret: string; file: string }>()

  constructor(directory = directoryForUser()) {
    this.#directory = directory
  }

  publish(port: number, workspace: string, name?: string) {
    const existing = this.#links.get(workspace)
    if (existing) return existing.service
    const service = name ?? 'frame-' + randomBytes(8).toString('hex')
    const file = address(this.#directory, service)
    mkdirSync(this.#directory, { mode: 0o700, recursive: true })
    privateEntry(this.#directory, true)
    const secret = randomBytes(32).toString('hex')
    try {
      writeFileSync(file, JSON.stringify({ port, secret }), { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new Error('此调试服务名已被占用，请使用另一个名字。')
      throw error
    }
    this.#links.set(workspace, { service, secret, file })
    return service
  }

  resolve(secret: unknown): string | undefined {
    if (typeof secret !== 'string' || !secretPattern.test(secret)) return
    for (const [key, entry] of this.#links) {
      if (timingSafeEqual(Buffer.from(entry.secret), Buffer.from(secret))) return key
    }
  }

  revoke(workspace: string) {
    const entry = this.#links.get(workspace)
    if (!entry) return
    this.#links.delete(workspace)
    const { file, secret } = entry
    try {
      if (JSON.parse(readFileSync(file, 'utf8')).secret === secret) unlinkSync(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  close() {
    for (const workspace of this.#links.keys()) this.revoke(workspace)
  }
}

/** A fresh process connects to the existing session. Never select a new project or host here. */
export async function connectDebug(service: string, body: string, directory = directoryForUser()): Promise<unknown> {
  const file = address(directory, service)
  let descriptor: unknown
  try {
    privateEntry(directory, true)
    privateEntry(file, false)
    descriptor = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new Error('没有找到可用的本机调试服务，请在工作台启用连接并核对服务名。')
  }
  const { port, secret } = (descriptor ?? {}) as Record<string, unknown>
  if (
    typeof port !== 'number' ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    typeof secret !== 'string' ||
    !secretPattern.test(secret)
  )
    throw new TypeError('调试连接文件无效。')
  const response = await fetch('http://127.0.0.1:' + port + '/api/debug', {
    method: 'POST',
    body,
    redirect: 'error',
    headers: { 'content-type': 'application/json', 'x-debug-session': secret },
  })
  if (!response.ok) throw new Error('调试服务拒绝连接，请重新核对工作台中的服务名。')
  return response.json()
}
