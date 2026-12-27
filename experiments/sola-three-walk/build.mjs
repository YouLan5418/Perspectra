// The file URL remains offline. The local companion serves the same stage with AI enabled.
import { build } from 'esbuild'
import { backendBundleOptions } from '../../scripts/build/backend-bundle-options.ts'
import { dirname, join, resolve, relative } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pack = resolve(
  process.argv[2] ||
    join(here, '../../../Perspectra Sola Calendar/examples/world-packs/second-sola-unnamed-dream-native'),
)
const dest = resolve(process.argv[3] || join(here, 'dist'))
const modules = process.env.SOLA_MODULES
const images = {
  abu: 'art/standees/abu.png',
  chisa: 'activities/art/standees/chisa.png',
  summer: 'activities/art/standees/summer.png',
}
const data = {}
for (const [id, path] of Object.entries(images)) {
  const file = await readFile(join(pack, 'frontend', path))
  data[id] = 'data:image/png;base64,' + file.toString('base64')
}
const bundle = await build({
  entryPoints: [join(here, 'game.js')],
  bundle: true,
  format: 'iife',
  minify: true,
  platform: 'browser',
  write: false,
  target: 'es2022',
  charset: 'utf8',
  nodePaths: modules ? [resolve(modules)] : [],
  metafile: true,
})
const lib = Object.keys(bundle.metafile.inputs).find(path => path.endsWith('three/build/three.module.js'))
if (!lib) throw Error('未找到 Three.js 运行库')
const license = await readFile(resolve(dirname(lib), '../LICENSE'), 'utf8')
const [skeleton, css] = await Promise.all(['index.html', 'style.css'].map(path => readFile(join(here, path), 'utf8')))
const script = 'const PORTRAITS = ' + JSON.stringify(data) + ';\n' + bundle.outputFiles[0].text
const html = skeleton
  .replace('<!--STYLE-->', () => '<style>' + css + '</style>')
  .replace('<!--CODE-->', () => '<script>' + script.replaceAll('</script', '<\\/script') + '</script>')
  .replace(
    '<!--CREDIT-->',
    () => '<!-- Three.js r180\n' + license + '\nLocal portraits from ' + Object.values(images).join(', ') + ' -->',
  )
await mkdir(dest, { recursive: true })
const output = join(dest, '夏日漫游.html')
await writeFile(output, html, 'utf8')
console.log(output, Buffer.byteLength(html), 'bytes')
await build({
  entryPoints: [join(here, 'server.mjs')],
  ...backendBundleOptions,
  tsconfig: join(here, '../../tsconfig.json'),
  outfile: join(dest, 'walk-ai.mjs'),
  charset: 'utf8',
})
const packArg = relative(dest, pack)
const launch = [
  '@echo off',
  'chcp 65001 >nul',
  'node "%~dp0walk-ai.mjs" "' + packArg + '" --open',
  'if errorlevel 1 pause',
  '',
].join('\r\n')
await writeFile(join(dest, '启动连续习惯漫游.cmd'), launch, 'utf8')
