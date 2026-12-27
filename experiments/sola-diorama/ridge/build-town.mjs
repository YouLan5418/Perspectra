import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve, join, relative } from 'node:path'
import { build } from 'esbuild'
import { backendBundleOptions } from '../../../scripts/build/backend-bundle-options.ts'
import { copyMemoryAssets, copyMemoryRuntime } from '../../../scripts/build/copy-memory-runtime.mjs'
import { bundle } from './page.mjs'

const here = fileURLToPath(new URL('./', import.meta.url))
const pack = resolve(
  process.argv[3] ||
    join(here, '../../../../Perspectra Sola Calendar/examples/world-packs/second-sola-unnamed-dream-native'),
)
const page = await bundle(pack)
if (!process.argv[2]) {
  const { serveTown } = await import('./afternoon.mjs')
  await serveTown(page, pack)
} else {
  const dir = resolve(process.argv[2])
  await mkdir(dir, { recursive: true })
  const runtime = join(dir, 'ridge-runtime')
  await copyMemoryRuntime(runtime)
  await copyMemoryAssets(runtime)
  const start = `import {serveTown} from './afternoon.mjs'
  import {dirname,resolve} from 'node:path'
  import {fileURLToPath} from 'node:url'
  process.env.PERSPECTRA_RUNTIME_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), 'ridge-runtime')
  await serveTown(${JSON.stringify(page)},resolve(dirname(fileURLToPath(import.meta.url)),${JSON.stringify(relative(dir, pack))}))`
  await build({
    ...backendBundleOptions,
    absWorkingDir: here,
    stdin: { contents: start, resolveDir: here },
    tsconfig: join(here, '../../../tsconfig.json'),
    outfile: join(dir, 'ridge-town.mjs'),
    charset: 'utf8',
  })
  const cmd = ['@echo off', 'node "%~dp0ridge-town.mjs" --open', 'if errorlevel 1 pause', ''].join('\r\n')
  await writeFile(join(dir, '启动同伴漫游.cmd'), cmd)
  console.log('已生成同伴漫游 · ' + dir)
}
