import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { brandId } from '@perspectra/sdk/contracts'
import { writeFixture } from '../../../tests/fixtures/world-source.ts'
import { adaptCompiledWorldPack, compileWorldPackSource } from './tooling.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(size: number) {
  const root = mkdtempSync(join(tmpdir(), 'pack-genesis-'))
  roots.push(root)
  writeFixture(root, 'porch-note')
  const read = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8'))
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value))
  const actors = read('characters.json')
  const characterIds = Array.from({ length: size }, (_, i) => 'character:reader-' + i)
  for (const characterId of characterIds) actors.characters.push({ ...actors.characters[1], characterId })
  write('characters.json', actors)
  function documents(count: number, text: string, usage = 'memory_seed') {
    write('worldpack.source.json', {
      ...read('worldpack.source.json'),
      documentFiles: ['documents.json'],
      markdownFiles: ['seed.md'],
    })
    writeFileSync(join(root, 'seed.md'), text)
    write('documents.json', {
      schemaVersion: 'worldpack-documents/v2',
      documents: Array.from({ length: count }, (_, i) => ({
        documentId: 'document:seed-' + i,
        contentRef: 'seed.md',
        usage,
        audience: 'character_private',
        characterIds,
      })),
    })
  }
  function facts(count: number, proposition: unknown) {
    write('world.json', {
      ...read('world.json'),
      initialFacts: Array.from({ length: count }, (_, i) => ({
        factId: 'fact:' + i,
        initialAudience: characterIds,
        proposition,
      })),
    })
  }
  // Never adapt an unbounded source, even on the red side of the regression.
  const compile = async () => (await compileWorldPackSource(root)).packHash
  return { root, read, write, characterIds, documents, facts, compile }
}

const overLimit = (file: string) => ({ diagnostics: [{ code: 'PACK_LIMIT_EXCEEDED', file }] })

it.each([
  ['shared Markdown', 128, 'a'.repeat(128 * 1024)],
  ['UTF-8 bytes', 50, '雨'.repeat(4096)],
  ['JSON escapes', 33, '\t'.repeat(8192)],
] as const)('budgets every private observation before allocating the genesis array (%s)', async (_, copies, body) => {
  const f = fixture(32)
  f.documents(copies, body)
  await expect(f.compile()).rejects.toMatchObject(overLimit('documents'))
})

it('bounds the number of deliveries independently of short text', async () => {
  const f = fixture(128)
  f.documents(257, '雨')
  await expect(f.compile()).rejects.toMatchObject(overLimit('documents'))
})

it('charges fact propositions and memory seeds against the same payload budget', async () => {
  const f = fixture(32)
  f.facts(1, { label: 'a'.repeat(300 * 1024) })
  f.documents(2, 'b'.repeat(128 * 1024))
  await expect(f.compile()).rejects.toMatchObject(overLimit('documents'))
})

it('counts initial facts and explicit beliefs together for the selected memory profile', async () => {
  const f = fixture(1)
  const characterId = f.characterIds[0]!
  const memory = f.read('memory.json')
  memory.characters.push({ characterId, profile: 'compact' })
  f.write('memory.json', memory)
  const cognition = f.read('cognition.json')
  cognition.characters.push({
    characterId,
    claims: [{ key: 'claim:first', proposition: '开门', stance: 'believed', confidencePermille: 1000 }],
  })
  f.write('cognition.json', cognition)
  f.facts(7, '听见雨声')
  await expect(f.compile()).resolves.toMatch(/^sha256:/u)
  f.facts(8, '听见雨声')
  await expect(f.compile()).rejects.toMatchObject(overLimit('cognition'))
})

it('does not count portrayal references or collapse distinct observations with identical content', async () => {
  const f = fixture(32)
  f.documents(128, 'a'.repeat(128 * 1024), 'portrayal')
  await expect(f.compile()).resolves.toMatch(/^sha256:/u)
  f.documents(2, '只告诉读者')
  const pack = await compileWorldPackSource(f.root)
  const spec = adaptCompiledWorldPack(pack, {
    address: {
      tenantId: brandId('tenant:budget', 'TenantId'),
      worldId: brandId('world:budget', 'WorldId'),
      branchId: brandId('branch:main', 'BranchId'),
    },
    principalId: 'principal:player',
    sessionId: brandId('session:budget', 'SessionId'),
  })
  const observations = spec.genesisEvents
    .filter(row => row.eventType === 'observation.upsert')
    .map(row => row.data as { id: string; value: { observerId: string; content: string } })
    .filter(row => row.value.content === '只告诉读者')
  expect(new Set(observations.map(row => row.id)).size).toBe(64)
  expect(observations.map(row => row.value.observerId).sort()).toEqual([...f.characterIds, ...f.characterIds].sort())
})

it('admits the exact delivery count and exact encoded payload bounds', async () => {
  const f = fixture(128)
  f.documents(256, '雨')
  await expect(f.compile()).resolves.toMatch(/^sha256:/u)
  f.documents(1, 'a'.repeat(128 * 1024 - 2)) // Include the two JSON quotes.
  await expect(f.compile()).resolves.toMatch(/^sha256:/u)
  f.documents(1, 'a'.repeat(128 * 1024 - 1))
  await expect(f.compile()).rejects.toMatchObject(overLimit('documents'))
})
