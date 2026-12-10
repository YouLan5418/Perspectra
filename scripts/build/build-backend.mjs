import { build } from 'esbuild'
import { copyMemoryAssets, copyMemoryRuntime } from './copy-memory-runtime.mjs'

await build({
  entryPoints: ['apps/host/src/runtime/web-entry.ts'],
  outfile: 'dist/backend/playtest.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // ws bundles as CommonJS; preserve its node built-in requires in the portable ESM entry.
  banner: {
    js: 'import { createRequire as __backendRequire } from "node:module"; const require = __backendRequire(import.meta.url);',
  },
})
await copyMemoryRuntime('dist/backend')
await copyMemoryAssets('dist/backend')
