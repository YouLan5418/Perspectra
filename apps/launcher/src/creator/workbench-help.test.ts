import { expect, it } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import WorkbenchHelp, { helpPosition } from './WorkbenchHelp.vue'

const viewport = { left: 8, top: 8, right: 392, bottom: 292 }
const bubble = { width: 160, height: 52 }

it('places help below a top-edge control and above a bottom-edge control without clipping', () => {
  expect(helpPosition({ left: 8, right: 44, top: 8, bottom: 38 }, bubble, viewport, [])).toEqual({
    left: 8,
    top: 44,
  })
  expect(helpPosition({ left: 356, right: 392, top: 262, bottom: 292 }, bubble, viewport, [])).toEqual({
    left: 232,
    top: 204,
  })
})

it('routes around overlapping controls and code, independent of DOM order', () => {
  const target = { left: 170, right: 230, top: 135, bottom: 165 }
  const boxes = [
    { left: 0, right: 204, top: 0, bottom: 292 },
    { left: 200, right: 392, top: 0, bottom: 174 },
    { left: 0, right: 392, top: 238, bottom: 300 },
  ]
  for (const obstacles of [boxes, boxes.toReversed()]) {
    expect(helpPosition(target, bubble, viewport, obstacles)).toEqual({ left: 210, top: 180 })
  }
  expect(helpPosition(target, { ...bubble, height: 53 }, viewport, boxes)).toBeUndefined()
})

it('offers a named help dialog without exposing a tooltip before hover or focus', async () => {
  const html = await renderToString(createSSRApp(WorkbenchHelp))
  expect(html).toContain('aria-label="操作说明" aria-haspopup="dialog"')
  expect(html).toMatch(/<dialog[^>]*aria-label="操作说明"/)
  expect(html).toContain('aria-label="关闭说明"')
  expect(html).toMatch(/role="tooltip"[^>]*hidden/)
})
