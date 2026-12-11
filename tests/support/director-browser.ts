import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { vi } from 'vitest'

/** Real browser test in a fresh disposable profile, never a user's browser/session. No network sites. */
export async function attachChrome(exe: string, profile: string) {
  const browser = spawn(
    exe,
    [
      '--headless=new',
      '--disable-gpu',
      '--disable-background-networking',
      '--disable-sync',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      '--user-data-dir=' + profile,
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  )
  const exited = once(browser, 'exit').catch(() => [])
  let websocket: WebSocket | undefined
  let closeBrowser: (() => Promise<unknown>) | undefined
  async function close() {
    if (browser.exitCode === null && closeBrowser) {
      await Promise.race([closeBrowser().catch(() => {}), delay(1000)])
    }
    websocket?.close()
    if (browser.exitCode === null) browser.kill()
    await Promise.race([exited, delay(3000)])
  }
  try {
    const port = await vi.waitFor(
      () => {
        const path = join(profile, 'DevToolsActivePort')
        return Number(readFileSync(path, 'utf8').trim().split(/\r?\n/u)[0]!)
      },
      { timeout: 7000 },
    )
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
    const debuggerUrl = targets.find((target: { type: string }) => target.type === 'page')?.webSocketDebuggerUrl
    const socket = new WebSocket(debuggerUrl)
    websocket = socket
    const replies = new Map<number, { resolve(value: any): void; reject(message: Error): void }>()
    const contexts = new Map<string, { context: number; session?: string }>()
    socket.addEventListener('message', event => {
      const packet = JSON.parse(String(event.data))
      const session = packet.sessionId as string | undefined
      const label = (id: number) => (session ?? '') + ':' + id
      if (packet.method === 'Target.attachedToTarget') {
        const child = String(packet.params.sessionId)
        void request('Runtime.enable', {}, child).catch(() => {})
        void request(
          'Target.setAutoAttach',
          { autoAttach: true, flatten: true, waitForDebuggerOnStart: false },
          child,
        ).catch(() => {})
      }
      if (packet.method === 'Runtime.executionContextCreated')
        contexts.set(label(packet.params.context.id), {
          context: packet.params.context.id,
          ...(session ? { session } : {}),
        })
      if (packet.method === 'Runtime.executionContextDestroyed')
        contexts.delete(label(packet.params.executionContextId))
      if (packet.method === 'Runtime.executionContextsCleared')
        for (const [key, value] of contexts) if (value.session === session) contexts.delete(key)
      const entry = replies.get(packet.id)
      if (!entry) return
      replies.delete(packet.id)
      if (packet.error) entry.reject(new Error('test browser method failed: ' + packet.error.code))
      else entry.resolve(packet.result)
    })
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true })
      socket.addEventListener('error', () => reject(new Error('test browser did not connect')), { once: true })
    })
    let next = 0
    function request(method: string, params = {}, sessionId?: string): Promise<any> {
      return new Promise((resolve, reject) => {
        const id = ++next
        replies.set(id, { resolve, reject })
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
        const timer = setTimeout(() => {
          if (replies.delete(id)) reject(new Error('test browser timeout: ' + method))
        }, 3500)
        timer.unref()
      })
    }
    closeBrowser = () => request('Browser.close')
    await request('Runtime.enable')
    await request('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false })
    const evaluate = async (target: { context: number; session?: string }, expression: string) => {
      const result = await request(
        'Runtime.evaluate',
        { contextId: target.context, expression, returnByValue: true },
        target.session,
      )
      if (result.exceptionDetails) throw new Error('test browser expression failed')
      return result.result.value
    }
    return { request, evaluate, contexts, close }
  } catch (error) {
    await close()
    throw error
  }
}
