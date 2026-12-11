import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { startDirectorPhase2Lab } from '../../examples/runtime-creation/phase2-demo.ts'
import { greenhousePhase2Batch, greenhouseRetirement } from '../../examples/runtime-creation/greenhouse.ts'
import { attachChrome } from '../support/director-browser.ts'

const exe = process.env.PERSPECTRA_DIRECTOR_CHROME_EXE
it.skipIf(!exe)(
  'operates the independent owner card in real Chromium and cannot approve an edited draft without rechecking',
  async () => {
    const lab = await startDirectorPhase2Lab()
    let browser: Awaited<ReturnType<typeof attachChrome>> | undefined
    try {
      const draft = lab.runtime.director.prepare(greenhousePhase2Batch)
      lab.runtime.director.propose(draft.ticket!)
      browser = await attachChrome(exe!, join(lab.root, 'chrome'))
      const chrome = browser
      await chrome.request('Page.navigate', { url: lab.review.origin + '/#owner=' + lab.ownerToken })
      const context = await vi.waitFor(
        async () => {
          for (const ctx of chrome.contexts.values()) {
            if (
              await chrome
                .evaluate(ctx, 'document.querySelector("[data-operation=withdraw]")?.textContent')
                .then(x => typeof x === 'string')
                .catch(() => false)
            )
              return ctx
          }
          throw new Error('Director review card not ready')
        },
        { timeout: 9000 },
      )
      const js = (source: string) => chrome.evaluate(context, source)
      const expectText = async (selector: string, text: string) =>
        vi.waitFor(
          async () => {
            expect(await js('document.querySelector(' + JSON.stringify(selector) + ')?.textContent')).toContain(text)
          },
          { timeout: 8000 },
        )
      const enter = async (value: object) =>
        js(
          '(()=>{const draft=document.querySelector("#draft");draft.value=' +
            JSON.stringify(JSON.stringify(value)) +
            ';draft.dispatchEvent(new Event("input"));})()',
        )
      const click = (selector: string) => js('document.querySelector(' + JSON.stringify(selector) + ').click()')
      const approve = '[data-operation=confirm]'
      expect(await js('location.hash')).toBe('')
      await expectText('#cards', '尚未提交')
      await click('[data-operation=withdraw]')
      await expectText('#state', '已撤回')
      expect((await lab.frontend.view()).actions.some(a => a.label === '前往 旧温室')).toBe(false)
      await enter(greenhousePhase2Batch)
      await click('#prepare')
      await expectText('#state', '预检通过')
      await vi.waitFor(async () => {
        expect(await js('document.querySelector("[data-operation=confirm]")?.disabled')).toBe(false)
      })
      await enter({
        ...greenhousePhase2Batch,
        operations: greenhousePhase2Batch.operations.map(op =>
          op.kind === 'append-location' ? { ...op, name: '校舍旧温室' } : op,
        ),
      })
      expect(await js('document.querySelector("[data-operation=confirm]").disabled')).toBe(true)
      await click('#prepare')
      await expectText('#cards', '校舍旧温室')
      await vi.waitFor(async () => {
        expect(await js('document.querySelector("[data-operation=confirm]")?.disabled')).toBe(false)
      })
      await click(approve)
      await expectText('#state', '已落盘并加载')
      expect((await lab.frontend.view()).actions.map(a => a.label)).toContain('前往 校舍旧温室')
      await enter(greenhouseRetirement)
      await click('#prepare')
      await expectText('#cards', 'update-location-access')
      await click('[data-operation=withdraw]')
      await expectText('#state', '已撤回')
      await click('#revoke')
      await expectText('#state', '已结束本机审阅会话')
      expect(await js('document.getElementById("prepare").disabled')).toBe(true)
    } finally {
      await browser?.close()
      await lab.close()
    }
  },
  55_000,
)
