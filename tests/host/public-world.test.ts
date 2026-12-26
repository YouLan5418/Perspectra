import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { executeWorldPackCli } from '@perspectra/world-pack'
import { readProject } from '../../apps/host/src/editor/project.ts'
import { officialPackPlugins } from '../../apps/host/src/official-pack-metadata.ts'
import { authoringValidators } from '../../apps/host/src/pack-validation.ts'
import { parseScenario, runScenario } from '../../apps/host/src/simulation/scenario.ts'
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
  const project = readProject(source)
  expect(project.items).toContainEqual({ id: 'entity:opener', name: '开信刀' })
  expect(project.graphs.map(graph => graph.key)).toContain('read-note')
  await loadBoundFrontend(source)
  const options = { interactionPackages: [], content: officialPackPlugins, ...authoringValidators(source) }
  const cli = async (command: string, ...args: string[]) =>
    JSON.parse(await executeWorldPackCli([command, source, ...args], options))
  const validated = await cli('validate')
  expect(validated).toMatchObject({ status: 'valid', packId: 'pack:porch-note' })
  expect(await cli('compile', '--out', output)).toMatchObject({ status: 'compiled', packHash: validated.packHash })
  expect(JSON.parse(readFileSync(output, 'utf8'))).toMatchObject({ packHash: validated.packHash })
  expect(await cli('test')).toMatchObject({ report: { status: 'compiled', packHash: validated.packHash } })
})

// worldpack test checks adaptation. Only a simulation actually evaluates gameplay expectations.
it.each([
  ['empty', 2],
  ['opener', 3],
] as const)(
  'executes the public %s scenario in a temporary Host',
  async (name, stepCount) => {
    const source = resolve('examples/public-world')
    const scenario = parseScenario(JSON.parse(readFileSync(join(source, name + '.scenario.json'), 'utf8')))
    // Keep the simulator's stale-copy sweep local to the test.
    const root = mkdtempSync(join(tmpdir(), 'public-scenario-'))
    try {
      for (const key of ['TMP', 'TEMP', 'TMPDIR']) vi.stubEnv(key, root)
      const result = await runScenario(source, scenario)
      expect(result.passed, JSON.stringify(result.steps.map(step => step.expectations))).toBe(true)
      expect(result.steps).toHaveLength(stepCount)
      for (const step of result.steps) expect(step.expectations?.length ?? 0).toBeGreaterThan(0)
    } finally {
      vi.unstubAllEnvs()
      rmSync(root, { recursive: true, force: true })
    }
  },
  30_000,
)

it('uses the checkout fixture for the portable command and creator source examples', () => {
  const instructions = readFileSync('scripts/release/BUILD.md', 'utf8')
  const verify = instructions.split(/\r?\n/).find(line => line.startsWith('node scripts/release/verify-portable.mjs '))
  expect.soft(verify?.split(/\s+/).slice(-2)).toEqual(['examples/public-world', 'offline'])
  const references = readFileSync('skills/perspectra-creator/references/tavern/perspectra.md', 'utf8')
  expect.soft(references.match(/examples\/world-packs\/[^\s`]+/g) ?? []).toEqual([])
  for (const file of ['cognition.json', 'scripts/status.js']) {
    expect.soft(references).toContain('examples/public-world/' + file)
  }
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
    expect
      .soft(
        rows.filter(row => row[1] === name).map(row => row[2]),
        name,
      )
      .toEqual([String(version)])
  }
})
