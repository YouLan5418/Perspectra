import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve, join } from 'node:path'
import { it, onTestFinished, expect } from 'vitest'

function check(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'boundary-syntax-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  for (const [name, text] of Object.entries({ 'package.json': '{}', ...files })) {
    const path = join(root, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  const run = spawnSync(process.execPath, [resolve('scripts/check-host-boundaries.mjs'), root], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (run.error) throw run.error
  return run
}

it('detects real module edges and committed operations in supported script syntaxes', () => {
  const files = {
    'packages/core/src/dynamic.ts': 'const m = import( /* worker */ `@perspectra/providers/chat` )',
    'packages/core/src/side.mts': "import /* side-effect */ '@perspectra/plugins/rpg'",
    'packages/core/src/loader.cts': "import implementation = require( /* scoped */ '@perspectra/memory-core' )",
    'packages/core/src/export.ts': "export { impl } from /* through facade */ '@perspectra/host'",
    'packages/core/src/resolve.cjs': 'const pkg = require(`@perspectra/providers/chat`)',
    'apps/host/src/write.ts': "db?.['commitRound']?.(input)",
    'apps/host/src/another.ts': 'db.commitRound /* tracked */ (input)',
    'apps/launcher/src/view.vue': "<script setup lang='ts'>\nconst io = import(`node:fs`)\n</script>",
    'tests/support/runner.ts': 'import( /* case */ `../experiments/rehearse.ts` )',
    'packages/sdk/src/wrong.ts':
      "export type Broken = import( /* erased but forbidden for SDK */ '@perspectra/core/store' ).WorldStore",
  }
  const result = check(files)
  for (const file of Object.keys(files)) expect.soft(result.stderr, file).toContain(file + ':')
  expect(result.status).toBe(1)
})

it('does not treat comments, example strings, Vue templates or erased browser types as runtime imports', () => {
  const result = check({
    'packages/core/src/notes.ts': [
      "// import { sample } from '@perspectra/providers/chat'",
      'const example = "require(\'@perspectra/memory-core\')"',
      "/* export { demo } from '@perspectra/host' */",
      'export const api = example',
    ].join('\n'),
    'apps/host/src/text.ts': "// db.commitRound(row)\nconst note = 'db.commitRound(row)'",
    'apps/launcher/src/notes.vue':
      "<template><p>import 'node:net'</p></template>\n<script setup lang='ts'>\nimport type { X } from '@perspectra/core/store'\ntype Y = import('node:fs').Stats\n</script>",
    'tests/support/notes.ts': "// import '../" + "experiments/synthetic.ts'",
  })
  expect(result.status, result.stderr).toBe(0)
})

it('keeps the non-TS path rules and checks the shipped author fixture', () => {
  const files = {
    'scripts/release/stage.py': "resolve(repository, 'tests', 'experiments', 'fixture.ts')",
    'apps/host/src/load.ts': "const path = join(root, 'experiments', 'hindsight-core', 'memory')",
    'examples/public-world/scripts/plugin.js': "import /* native only */ '@perspectra/sdk'",
    'apps/launcher/src/entry.vue': '<script src="node:fs"></script>',
    'packages/core/src/ui.tsx': "import './view'",
    'apps/launcher/src/runner.ts': "import { type A, open } from 'node:fs'",
  }
  const result = check(files)
  for (const file of Object.keys(files)) expect.soft(result.stderr, file).toContain(file + ':')
  expect(result.status).toBe(1)
})
