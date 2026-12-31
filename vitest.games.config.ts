import { defineConfig } from 'vitest/config'
import config from './vitest.config.ts'

export default defineConfig({
  ...config,
  // Running full worlds concurrently can exhaust the time budget for pack scripts.
  test: {
    ...config.test,
    include: ['tests/local-games/**/*.acceptance.ts'],
    fileParallelism: false,
    // Match the game process's collection policy for short-lived VM contexts.
    execArgv: ['--optimize-for-size'],
  },
})
