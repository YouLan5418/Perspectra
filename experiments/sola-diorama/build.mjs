import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const pages = join(root, 'src/pages')
const local = join(root, 'node_modules', 'three')
const tarball = resolve(root, '../../.tmp/sola-three-walk/three-0.180.0.tgz')
async function complete(path) {
  const files = [
    'package.json',
    'LICENSE',
    'build/three.module.js',
    'build/three.core.js',
    'examples/jsm/geometries/RoundedBoxGeometry.js',
    'examples/jsm/loaders/GLTFLoader.js',
    'examples/jsm/utils/SkeletonUtils.js',
    'examples/jsm/utils/BufferGeometryUtils.js',
  ]
  return (
    files.every(file => existsSync(join(path, file))) &&
    JSON.parse(await readFile(join(path, 'package.json'), 'utf8')).version === '0.180.0'
  )
}
async function resolveThree() {
  if (await complete(local)) return local
  if (process.env.SOLA_MODULES) {
    const alternate = resolve(process.env.SOLA_MODULES, 'three')
    if (await complete(alternate)) return alternate
  }
  if (existsSync(tarball)) {
    await mkdir(local, { recursive: true })
    execFileSync('tar', ['-xzf', tarball, '-C', local, '--strip-components', '1'], { stdio: 'inherit' })
    if (await complete(local)) return local
  }
  throw new Error('缺少完整的 three@0.180.0。请指定 SOLA_MODULES 为包含 three 的 node_modules 目录，或放置 ' + tarball)
}
const three = await resolveThree()
const dist = join(root, 'dist')
const css = await readFile(join(pages, 'style.css'), 'utf8')
const license = await readFile(join(three, 'LICENSE'), 'utf8')
await mkdir(dist, { recursive: true })

for (const [page, entry] of [
  ['index', 'world-app'],
  ['showcase', 'showcase'],
]) {
  const bundle = await build({
    stdin: { contents: `import { start } from './${entry}.js'; start()`, resolveDir: pages },
    // Resolve the main export and all addons from the very same r180 installation.
    alias: { 'three/addons': join(three, 'examples/jsm'), three: join(three, 'build/three.module.js') },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    write: false,
    minify: true,
    charset: 'utf8',
  })
  const name = page + '.html'
  const template = await readFile(join(pages, name), 'utf8')
  const html = template
    .replace('<!--STYLE-->', () => '<style>' + css + '</style>')
    .replace(
      '<!--CODE-->',
      () =>
        '<!-- Three.js r180\n' +
        license +
        '-->\n<script>' +
        bundle.outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script') +
        '</script>',
    )
  await writeFile(join(dist, name), html)
  console.log(join(dist, name), Buffer.byteLength(html), 'bytes')
}
