import { backendBundleOptions } from '../../scripts/build/backend-bundle-options.ts'
import { join, resolve, dirname } from 'node:path'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { readCast } from '../sola-three-walk/gemini.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const dest = resolve(process.argv[3] || join(here, 'dist'))
const pack = resolve(
  process.argv[2] ||
    join(here, '../../../Perspectra Sola Calendar/examples/world-packs/second-sola-unnamed-dream-native'),
)
const modules = resolve(process.env.SOLA_MODULES || join(here, '../../.tmp/sola-three-walk/node_modules'))
process.chdir(resolve(here, '../..'))
const { build } = await import('esbuild')
const art = {}
async function add(id, part) {
  const bin = await readFile(join(pack, 'frontend', part))
  art[id] = 'data:image/' + part.split('.').at(-1) + ';base64,' + bin.toString('base64')
}
for (const id of [
  'station-day',
  'train-car',
  'home-day',
  'home-eve',
  'restaurant-eve',
  'stop-day',
  'shop-day',
  'plaza-day',
  'class-day',
  'gate-day',
  'street-day',
  'street-eve',
])
  await add(id, 'art/bgs/' + id + '.webp')
for (const id of ['abu', 'chisa', 'summer', 'roccia']) {
  await add(id, (id === 'abu' ? '' : 'activities/') + 'art/standees/' + id + '.png')
  await add(id + 'Face', 'art/avatars/' + id + '.png')
}
for (const id of ['coin', 'diary', 'ticket', 'plant', 'phone', 'biscuit', 'scorebook'])
  await add(id, 'art/items/' + id + '.png')
const bundle = await build({
  entryPoints: [join(here, 'main.js')],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  charset: 'utf8',
  metafile: true,
  minify: true,
  nodePaths: [modules],
})
const three = Object.keys(bundle.metafile.inputs).find(p => p.endsWith('three/build/three.module.js'))
const license = await readFile(resolve(dirname(three), '../LICENSE'), 'utf8')
const code = 'const ART=' + JSON.stringify(art) + ';\n' + bundle.outputFiles[0].text
const template = await readFile(join(here, 'index.html'), 'utf8')
const style = await readFile(join(here, 'style.css'), 'utf8')
const html =
  template.replace('/*CSS*/', () => style).replace('/*JS*/', () => code.replaceAll('</script', '<\\/script')) +
  '\n<!-- Three.js\n' +
  license +
  ' -->'
await mkdir(dest, { recursive: true })
await writeFile(join(dest, 'index.html'), html, 'utf8')
await writeFile(join(dest, '试玩说明.md'), await readFile(join(here, 'README.md')))
await writeFile(join(dest, 'roles.json'), JSON.stringify(await readCast(pack)), 'utf8')
await build({
  entryPoints: [join(here, 'server.mjs')],
  ...backendBundleOptions,
  external: ['onnxruntime-node'],
  tsconfig: join(here, '../../tsconfig.json'),
  outfile: join(dest, 'spring.mjs'),
  charset: 'utf8',
})
await writeFile(
  join(dest, '启动开学第一周.cmd'),
  ['@echo off', 'chcp 65001 >nul', 'node "%~dp0spring.mjs" --open', 'if errorlevel 1 pause', ''].join('\r\n'),
)
// Build the same worker and verify the same six assets as the portable Host.
const { copyMemoryRuntime, copyMemoryAssets } = await import('../../scripts/build/copy-memory-runtime.mjs')
const runtime = join(dest, 'runtime')
await copyMemoryRuntime(runtime)
await copyMemoryAssets(runtime)
console.log(dest, Math.ceil(Buffer.byteLength(html) / 1024) + ' KiB')
