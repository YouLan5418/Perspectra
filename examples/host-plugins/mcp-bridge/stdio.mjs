import { spawn } from 'node:child_process'
import { AsyncLocalStorage } from 'node:async_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js'

const maxFrame = 64 * 1024
const malformed = () => new Error('MCP_STDIO_INVALID_FRAME')
const failed = () => new Error('MCP_STDIO_UNAVAILABLE')

/** Only line framing and child ownership here. The official Client handles MCP negotiation and RPC. */
export class BoundedStdio {
  #child
  #closed = false
  #closing
  #exit
  #buffer = Buffer.alloc(maxFrame)
  #length = 0
  #mark = new AsyncLocalStorage()
  protocolVersion
  onclose
  onerror
  onmessage
  constructor(command, args, cwd, env) {
    this.parameters = { command, args, cwd, env }
  }
  get online() {
    return !this.#closed && this.#child?.stdin.writable === true && this.#child.exitCode === null
  }
  start() {
    if (this.#child || this.#closed) return Promise.reject(failed())
    const { command, args, cwd, env } = this.parameters
    const child = spawn(command, args, { cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    this.#child = child
    this.#exit = new Promise(resolve => child.once('close', resolve))
    child.stdout.on('data', bytes => {
      try { this.#receive(bytes) } catch { this.onerror?.(malformed()); void this.close() }
    })
    child.stdin.on('error', () => { void this.close() })
    child.stdout.on('error', () => { void this.close() })
    child.once('close', () => this.#ended())
    return new Promise((resolve, reject) => {
      child.once('spawn', resolve)
      child.on('error', () => { reject(failed()); void this.close() })
    })
  }
  setProtocolVersion(version) {
    this.protocolVersion = version
  }
  withDispatch(mark, fn) {
    return this.#mark.run(mark, fn)
  }
  #receive(bytes) {
    for (let start = 0; start < bytes.length && !this.#closed;) {
      const newline = bytes.indexOf(10, start)
      const end = newline === -1 ? bytes.length : newline
      if (this.#length + end - start >= maxFrame) throw malformed()
      this.#length += bytes.copy(this.#buffer, this.#length, start, end)
      if (newline < 0) return
      const line = new TextDecoder('utf-8', { fatal: true }).decode(this.#buffer.subarray(0, this.#length))
      this.#length = 0
      this.onmessage?.(JSONRPCMessageSchema.parse(JSON.parse(line)))
      start = end + 1
    }
  }
  send(message) {
    if (!this.online) return Promise.reject(failed())
    const data = Buffer.from(JSON.stringify(message) + '\n')
    if (data.length > maxFrame) return Promise.reject(malformed())
    // Once handing an external call to a writable stream, no later error proves it was unsent.
    if (message.method === 'tools/call') this.#mark.getStore()?.()
    return new Promise((resolve, reject) => {
      this.#child.stdin.write(data, error => error ? reject(failed()) : resolve())
    })
  }
  #ended() {
    if (this.#closed) return
    this.#closed = true
    this.onclose?.()
  }
  close() {
    if (this.#closing) return this.#closing
    this.#ended()
    const child = this.#child
    if (!child) return Promise.resolve()
    this.#closing = (async () => {
      child.stdin.end()
      if (await Promise.race([this.#exit.then(() => true), delay(300, false, { ref: false })])) return
      child.kill('SIGKILL')
      if (!(await Promise.race([this.#exit.then(() => true), delay(750, false, { ref: false })]))) {
        child.stdin.destroy()
        child.stdout.destroy()
        child.unref()
      }
    })()
    return this.#closing
  }
}
