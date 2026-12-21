import { build } from 'esbuild'
import { cp, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { backendBundleOptions } from '../../scripts/build/backend-bundle-options.ts'

const root = fileURLToPath(new URL('./', import.meta.url))
const dest = join(root, 'UnityProject/Assets/StreamingAssets/Tidewatch')
await mkdir(dest, { recursive: true })
await build({
  ...backendBundleOptions,
  absWorkingDir: root,
  entryPoints: ['host.ts'],
  outfile: join(dest, 'host.mjs'),
  legalComments: 'eof',
  minify: true,
})
await cp(join(root, 'pack'), join(dest, 'pack'), { recursive: true })
