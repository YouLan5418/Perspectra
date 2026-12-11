import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { greenhouseBatch, makeGreenhousePhase1Pack } from '../../examples/runtime-creation/greenhouse.ts'
import { startStubModel } from '../support/stub-model.ts'

import { attachChrome } from '../support/director-browser.ts'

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
