import { build } from 'esbuild'
import { backendBundleOptions } from './backend-bundle-options.ts'
import { copyMemoryAssets, copyMemoryRuntime } from './copy-memory-runtime.mjs'

await build({
  entryPoints: ['apps/host/src/runtime/web-entry.ts'],
  outfile: 'dist/backend/playtest.mjs',
  ...backendBundleOptions,
})
await copyMemoryRuntime('dist/backend')
await copyMemoryAssets('dist/backend')
