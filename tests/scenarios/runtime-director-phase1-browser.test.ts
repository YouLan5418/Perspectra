import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { randomBytes } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { greenhouseBatch, makeGreenhousePhase1Pack } from '../../examples/runtime-creation/greenhouse.ts'
import { startStubModel } from '../support/stub-model.ts'

/** Real browser test in a fresh disposable profile, never a user's browser/session. No network sites. */
async function attachChrome(exe: string, profile: string) {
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

const exe = process.env.PERSPECTRA_DIRECTOR_CHROME_EXE
it.skipIf(!exe)(
  'keeps the actual default frontend draft and caret while the published location appears',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'director-phase1-draft-'))
    const pack = join(root, 'pack')
    makeGreenhousePhase1Pack(pack)
    const model = await startStubModel()
    let runtime: WorldHostRuntime | undefined, browser: Awaited<ReturnType<typeof attachChrome>> | undefined
    let server: ReturnType<typeof createHostServer> | undefined
    try {
      runtime = await WorldHostRuntime.create({
        packPath: pack,
        dataDirectory: join(root, 'save'),
        models: model.models,
        runtimeCreation: true,
      })
      const token = randomBytes(32).toString('hex')
      server = createHostServer(runtime, token)
      const port = await listenOnSafePort(server)
      browser = await attachChrome(exe!, join(root, 'chromium'))
      const page = browser
      await page.request('Page.bringToFront')
      await page.request('Page.navigate', { url: 'http://127.0.0.1:' + port + '/#token=' + token })
      const inFrame = await vi.waitFor(
        async () => {
          const evidence: unknown[] = []
          for (const context of page.contexts.values()) {
            const readout = await page
              .evaluate(
                context,
                '[location.pathname,document.getElementById("scene")?.textContent,!!document.getElementById("move-list")]',
              )
              .catch(() => undefined)
            if (readout?.[1]?.includes('前室') && readout[2]) return context
            if (readout) evidence.push(readout)
          }
          throw new Error('default frontend not ready in the real browser: ' + JSON.stringify(evidence))
        },
        { timeout: 8000 },
      )
      const draft = '这句话先不发送，保留在对话区。'
      const baseline = await page.evaluate(inFrame, 'performance.timeOrigin')
      expect(await page.evaluate(inFrame, 'document.getElementById("move-list").textContent')).not.toContain('旧温室')
      await page.evaluate(
        inFrame,
        'document.getElementById("reply-open").click();document.getElementById("input").focus()',
      )
      await page.evaluate(
        inFrame,
        '(()=>{const input=document.getElementById("input");input.value=' +
          JSON.stringify(draft) +
          ';input.dispatchEvent(new Event("input",{bubbles:true}));input.focus()})()',
      )
      const initialFocus = await page.evaluate(inFrame, 'document.activeElement.id')
      expect(await page.evaluate(inFrame, 'document.getElementById("input").readOnly')).toBe(false)
      const text = () => page.evaluate(inFrame, 'document.getElementById("input").value')
      expect(await text()).toBe(draft)
      await page.evaluate(inFrame, 'document.getElementById("input").setSelectionRange(3,5)')
      const prepared = runtime.director.prepare(greenhouseBatch)
      runtime.director.propose(prepared.ticket!)
      await expect(runtime.confirmDirector(prepared.ticket!)).resolves.toMatchObject({ status: 'loaded' })
      await vi.waitFor(
        async () => {
          expect(await page.evaluate(inFrame, 'document.getElementById("move-list").textContent')).toContain('旧温室')
        },
        { timeout: 6000 },
      )
      expect(await text()).toBe(draft)
      expect(
        await page.evaluate(
          inFrame,
          '[document.getElementById("input").selectionStart,document.getElementById("input").selectionEnd,document.activeElement.id,performance.timeOrigin]',
        ),
      ).toEqual([3, 5, initialFocus, baseline])
      expect((await runtime.state()).transcript.some(row => row.text.includes(draft))).toBe(false)
    } finally {
      await browser?.close()
      if (server) {
        const http = server
        http.closeAllConnections()
        await new Promise<void>(resolve => http.close(() => resolve()))
      }
      await runtime?.close()
      await model.close()
      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
  },
  45_000,
)
