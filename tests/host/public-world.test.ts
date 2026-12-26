import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { executeWorldPackCli } from '@perspectra/world-pack'
import { officialPackPlugins } from '../../apps/host/src/official-pack-metadata.ts'
import { authoringValidators } from '../../apps/host/src/pack-validation.ts'
import { loadBoundFrontend } from '../../apps/host/src/runtime/activity-page-catalog.ts'
import { CONTEXT_SCHEMA_VERSION } from '../../packages/core/src/agents/context-database.ts'
import { MEMORY_SCHEMA_VERSION } from '../../packages/core/src/memory/memory-schema.ts'
import { AUDIT_SCHEMA_VERSION } from '../../packages/core/src/store/operational-audit.ts'
import { SESSION_SCHEMA_VERSION } from '../../packages/core/src/store/session-delivery.ts'
import { WORLD_SCHEMA_VERSION } from '../../packages/core/src/store/world-schema.ts'

it('validates, compiles and adapts the documented public pack without any local world directory', async ({
  onTestFinished,
}) => {
  const source = resolve('examples/public-world')
  const root = mkdtempSync(join(tmpdir(), 'public-world-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const output = join(root, 'pack.json')
  await loadBoundFrontend(source)
  const options = { interactionPackages: [], content: officialPackPlugins, ...authoringValidators(source) }
  const cli = async (command: string, ...args: string[]) =>
    JSON.parse(await executeWorldPackCli([command, source, ...args], options))
  const validated = await cli('validate')
  expect(validated).toMatchObject({ status: 'valid', packId: 'pack:porch-note' })
  expect(await cli('compile', '--out', output)).toMatchObject({ status: 'compiled', packHash: validated.packHash })
  expect(JSON.parse(readFileSync(output, 'utf8'))).toMatchObject({ packHash: validated.packHash })
  expect(await cli('test')).toMatchObject({ report: { assertionsExecuted: 0, packHash: validated.packHash } })
})

it('keeps documented SQLite versions aligned with the migration owners', () => {
  const rows = readFileSync('docs/current/architecture/versions.md', 'utf8')
    .split(/\r?\n/)
    .filter(line => line.startsWith('|'))
    .map(line => line.split('|').map(cell => cell.trim()))
  for (const [name, version] of Object.entries({
    'world.sqlite': WORLD_SCHEMA_VERSION,
    'memory.sqlite': MEMORY_SCHEMA_VERSION,
    'context.sqlite': CONTEXT_SCHEMA_VERSION,
    'session.sqlite': SESSION_SCHEMA_VERSION,
    运维审计库: AUDIT_SCHEMA_VERSION,
  })) {
    expect.soft(rows.filter(row => row[1] === name).map(row => row[2]), name).toEqual([String(version)])
  }
})
