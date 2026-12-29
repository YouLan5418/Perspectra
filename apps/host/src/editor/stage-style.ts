import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FRONTEND_CAPABILITIES } from '../runtime/pack-frontend.ts'
import { buildSource } from './export.ts'
import { EditConflict, packPath } from './project.ts'
import { acquireSourceLock, writeAtomic } from './source-files.ts'

const colors = ['bg', 'surface', 'text', 'muted', 'say', 'act', 'narr', 'accent', 'accent-ink'] as const
type Colors = Partial<Record<(typeof colors)[number], string>>
type Palette = { light: Colors; dark: Colors }
const marker = '\n/* Perspectra Studio palette '
function paletteCSS(palette: Palette) {
  if (!palette || Object.keys(palette).sort().join(',') !== 'dark,light') throw new TypeError('请提供浅色与深色配色')
  const rules = (['light', 'dark'] as const)
    .map(mode => {
      const row = palette[mode]
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new TypeError('需要颜色配置')
      const fields = Object.entries(row).map(([key, value]) => {
        if (!colors.some(c => c === key) || typeof value !== 'string' || !/^#[\da-f]{6}$/iu.test(value))
          throw new TypeError('舞台颜色无效：' + key)
        return '  --' + key + ': ' + value + ';'
      })
      if (!fields.length) return ''
      const block = ' {\n' + fields.join('\n') + '\n}\n'
      const other = mode === 'light' ? 'dark' : 'light'
      return (
        '@media (prefers-color-scheme: ' +
        mode +
        ') {\n:root:not([data-appearance="' +
        other +
        '"])' +
        block +
        '}\n:root[data-appearance="' +
        mode +
        '"]' +
        block
      )
    })
    .join('')
  return rules ? marker + JSON.stringify(palette) + ' */\n' + rules : ''
}

// An author can edit any CSS. Only a fully intact generated block belongs to the form.
function splitTheme(source: string): { source: string; palette: Palette } {
  const line = source.lastIndexOf(marker)
  const start = line > 0 && source[line - 1] === '\r' ? line - 1 : line
  if (start >= 0) {
    const tail = source.slice(start).replaceAll('\r\n', '\n')
    try {
      const data = JSON.parse(tail.slice(marker.length, tail.indexOf(' */\n'))) as Palette
      if (paletteCSS(data) === tail) return { source: source.slice(0, start), palette: data }
    } catch (e) {
      if (!(e instanceof SyntaxError || e instanceof TypeError)) throw e
    }
  }
  return { source, palette: { light: {}, dark: {} } }
}

const supported = (key: string) => FRONTEND_CAPABILITIES.some(c => c === key)
export function stageStyle(source: string) {
  const root = realpathSync(source)
  const custom = existsSync(packPath(root, 'frontend/index.html'))
  const file = custom ? 'frontend/manifest.json' : 'frontend/theme.css'
  const path = packPath(root, file)
  const bytes = existsSync(path) ? readFileSync(path) : undefined
  const text = bytes ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) : ''
  const info = {
    file,
    exists: bytes !== undefined,
    base: createHash('sha256')
      .update(file + (bytes ? ':1' : ':0'))
      .update(text)
      .digest('hex'),
  }
  if (!custom) return { ...info, kind: 'theme' as const, colors, ...splitTheme(text) }
  const raw = bytes ? JSON.parse(text) : { apiVersion: 1, capabilities: [] }
  if (
    raw?.apiVersion !== 1 ||
    Object.keys(raw).sort().join(',') !== 'apiVersion,capabilities' ||
    !Array.isArray(raw.capabilities) ||
    raw.capabilities.some((v: unknown) => typeof v !== 'string')
  )
    throw new TypeError('frontend/manifest.json 需要 apiVersion 1 和 capabilities 字符串数组')
  const declared = raw.capabilities as string[]
  return {
    ...info,
    kind: 'manifest' as const,
    available: FRONTEND_CAPABILITIES,
    declared,
    capabilities: [...new Set(declared.filter(supported))],
    ignored: declared.filter(c => !supported(c)),
  }
}

export async function saveStageStyle(source: string, body: Record<string, unknown>) {
  const root = realpathSync(source),
    release = acquireSourceLock(root)
  try {
    const check = () => {
      const current = stageStyle(root)
      if (body.kind !== current.kind || body.base !== current.base)
        throw new EditConflict(current.file, body.base, current.base, body.kind)
      return current
    }
    const before = check()
    let text: string
    if (before.kind === 'theme') {
      if (typeof body.source !== 'string') throw new TypeError('请提供主题 CSS 源码')
      text = body.source + paletteCSS(body.palette as Palette)
    } else {
      const selected = body.capabilities
      if (
        !Array.isArray(selected) ||
        selected.some(v => typeof v !== 'string' || !supported(v)) ||
        new Set(selected).size !== selected.length
      )
        throw new TypeError('请选择有效且不重复的前端能力')
      // Keep unknown declarations and untouched duplicates in their original order.
      const capabilities = before.declared.filter(v => !supported(v) || selected.includes(v))
      capabilities.push(...selected.filter(v => !capabilities.includes(v)))
      text = JSON.stringify({ apiVersion: 1, capabilities }, null, 2) + '\n'
    }
    const stage = mkdtempSync(join(tmpdir(), 'perspectra-stage-style-'))
    try {
      await buildSource(root, stage, undefined, target => writeAtomic(target, before.file, text))
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
    check()
    writeAtomic(root, before.file, text)
    return stageStyle(root)
  } finally {
    release()
  }
}
