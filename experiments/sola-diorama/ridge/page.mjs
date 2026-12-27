import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = fileURLToPath(new URL('./', import.meta.url))
const read = name => readFile(new URL(name, import.meta.url), 'utf8')
export async function bundle(pack) {
  const [page, css, license, result] = await Promise.all([
    read('index.html'),
    read('style.css'),
    read('../node_modules/three/LICENSE'),
    build({
      absWorkingDir: here,
      entryPoints: ['app.js'],
      define: { 'import.meta.live': JSON.stringify(!!pack) },
      bundle: true,
      write: false,
      format: 'iife',
      target: 'es2022',
      charset: 'utf8',
      minify: true,
    }),
  ])
  let html = page,
    styles = css
  if (pack) {
    const portraits = {
      abu: 'art/standees/abu.png',
      chisa: 'activities/art/standees/chisa.png',
      summer: 'activities/art/standees/summer.png',
    }
    let extras = await read('residents.html')
    for (const [id, file] of Object.entries(portraits)) {
      const image = await readFile(join(pack, 'frontend', file))
      extras = extras.replace('portrait:' + id, () => 'data:image/png;base64,' + image.toString('base64'))
    }
    const [panel, reader] = extras.split('<!--CLOSEUP-->')
    html = html
      .replace("connect-src 'none'", "connect-src 'self'")
      .replace('<title>未名之梦 · 山海漫游', '<title>未名之梦 · 同伴漫游')
      .replace('</main>', () => panel + '</main>' + reader)
    styles += '\n' + (await read('residents.css'))
  }
  return html
    .replace('<!--CSS-->', () => '<style>' + styles + '</style>')
    .replace(
      '<!--JS-->',
      () =>
        '<!-- Three.js r180\n' +
        license +
        '-->\n<script>' +
        result.outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script') +
        '</script>',
    )
}
