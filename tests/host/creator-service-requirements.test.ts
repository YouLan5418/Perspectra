import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileWorldPackSource, verifyCompiledWorldPackV5 } from '@perspectra/world-pack'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import type { pluginRequirements } from '../../apps/host/src/editor/plugin-requirements.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { writeFixture } from '../fixtures/world-source.ts'

let dir: string, root: string, file: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'creator-services-'))
  root = join(dir, 'pack')
  file = join(root, 'worldpack.source.json')
  writeFixture(root, 'dynamic-scheduling')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const source = () => JSON.parse(readFileSync(file, 'utf8'))
type Book = Awaited<ReturnType<typeof pluginRequirements>>
const read = async () => (await runEditorCli(['plugin-requirements', root])) as Book
async function save(body: Record<string, unknown>) {
  const request = join(dir, 'request.json')
  writeFileSync(request, JSON.stringify(body))
  return runEditorCli(['plugin-requirements-save', root, request])
}
function patch({ base, rows, serviceBase }: Book, services: unknown) {
  return save({ base, rows, serviceBase, services })
}
const rows = [{ id: 'lamp', version: '^1.0.0', optional: true }]

it('round-trips eight provider IDs via CLI and compiler, exposing only the selected pack plugin metadata', async () => {
  const original = source()
  writeFileSync(join(root, 'custom.json'), '{}')
  original.assetFiles.push('custom.json')
  const plugins = { ...original.plugins, 'handwritten-content': { version: '2.1.0', config: 'custom.json' } }
  writeFileSync(file, JSON.stringify({ ...original, plugins }))
  const book = await read()
  expect(book.plugins).toEqual(plugins)
  expect(book.serviceBase).toBeNull()
  const services = {
    scheduler: 'my:scheduler',
    characterLoop: 'actor.loop',
    memory: 'storage',
    llm: 'studio/model',
    status: 'official-status',
    activities: 'events',
    communication: 'radio',
    knowledge: '中文提供方',
  }
  expect(book.serviceFields.map(field => field.key).sort()).toEqual(Object.keys(services).sort())
  await save({ base: book.base, serviceBase: book.serviceBase, services, rows, plugins: {} })
  expect(source()).toEqual({ ...original, plugins, services, requiresPlugins: rows })
  const compiled = verifyCompiledWorldPackV5(await compileWorldPackSource(root, []))
  expect(compiled.services).toEqual(services)
  expect(compiled.plugins).toEqual(plugins)
  expect(await read()).toMatchObject({ services, serviceBase: services, rows })
  const next = await read()
  await patch(next, { memory: '', status: 'custom.status' })
  const { memory: _, ...remaining } = services
  expect(source().services).toEqual({ ...remaining, status: 'custom.status' })
  await patch(await read(), Object.fromEntries(Object.keys(services).map(key => [key, ''])))
  expect(source()).toEqual({ ...original, plugins, requiresPlugins: rows })
})

it('keeps old row-only clients compatible and detects stale service writes before changing either field', async () => {
  const original = source()
  const book = await read()
  const services = { status: 'official-status' }
  writeFileSync(file, JSON.stringify({ ...original, services }))
  const bytes = readFileSync(file, 'utf8')
  expect(
    await save({ base: book.base, serviceBase: book.serviceBase, services: { status: 'other' }, rows }),
  ).toMatchObject({ field: 'services', current: services })
  expect(readFileSync(file, 'utf8')).toBe(bytes)
  await save({ base: { packId: original.packId, requiresPlugins: original.requiresPlugins ?? null }, rows })
  expect(source()).toEqual({ ...original, services, requiresPlugins: rows })
  const next = await read()
  await expect(save({ base: next.base, rows: [], services: { status: '' } })).rejects.toThrow('原服务声明')
  expect(source()).toEqual({ ...original, services, requiresPlugins: rows })
})

it('rejects unknown or ill-typed service fields through the pack parser and writes nothing on invalid dependencies', async () => {
  const book = await read()
  const bytes = readFileSync(file, 'utf8')
  for (const services of [
    { illegal: '' },
    { bogus: 'foo' },
    { memory: null },
    { knowledge: 4 },
    { llm: '  ' },
    null,
    [],
  ]) {
    await expect(save({ base: book.base, serviceBase: book.serviceBase, services, rows })).rejects.toThrow('/services')
    expect(readFileSync(file, 'utf8')).toBe(bytes)
  }
  await expect(
    save({
      base: book.base,
      serviceBase: book.serviceBase,
      services: { status: 'official-status' },
      rows: [...rows, ...rows],
    }),
  ).rejects.toThrow()
  expect(readFileSync(file, 'utf8')).toBe(bytes)
})

it('retains explicit empty objects and lists on no-op and independent service changes', async () => {
  writeFileSync(file, JSON.stringify({ ...source(), services: {}, requiresPlugins: [] }))
  const bytes = readFileSync(file, 'utf8')
  await patch(await read(), { status: '' })
  expect(readFileSync(file, 'utf8')).toEqual(bytes)
  await patch(await read(), { status: 'official-status' })
  expect(source()).toMatchObject({ services: { status: 'official-status' }, requiresPlugins: [] })
})

it('checks the actual selected status provider only on opening an isolated simulation', async () => {
  await patch(await read(), { status: 'official-status' })
  const { directory } = await exportProject(root, join(dir, 'out'))
  const sim = await LensSimulation.open(directory)
  try {
    expect(await sim.state()).toBeDefined()
  } finally {
    await sim.close()
  }
  await patch(await read(), { status: 'absent-provider' })
  const pack = verifyCompiledWorldPackV5(await compileWorldPackSource(root, []))
  expect(pack.services).toEqual({ status: 'absent-provider' })
  await expect(LensSimulation.open(root).then(sim => sim.close())).rejects.toThrow(
    '/services/status requires absent-provider, selected official-status',
  )
})
