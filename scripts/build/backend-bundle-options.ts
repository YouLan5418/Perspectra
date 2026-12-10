import type { BuildOptions } from 'esbuild'

// Bundled CommonJS dependencies such as ws need Node's require in the ESM backend.
export const backendBundleOptions = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  banner: {
    js: 'import { createRequire as __backendRequire } from "node:module"; const require = __backendRequire(import.meta.url);',
  },
} satisfies BuildOptions
