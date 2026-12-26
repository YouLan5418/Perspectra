import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// This suite also ships as a standalone node:test entry. Vitest cannot collect it directly.
it('runs the creator card extractor suite in the desktop regression', () => {
  const entry = fileURLToPath(new URL('./creator-tavern-tools.test.mjs', import.meta.url))
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', entry], {
    encoding: 'utf8',
    timeout: 25_000,
    windowsHide: true,
  })
  if (run.error) throw run.error
  expect(run.status, run.stdout + run.stderr).toBe(0)
  expect(run.stdout).toMatch(/^# pass [1-9]\d*$/m)
})
