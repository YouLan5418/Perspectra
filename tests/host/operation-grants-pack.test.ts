import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { hashWorldJson } from '@perspectra/sdk/contracts'
import {
  canonicalCompiledWorldPackBytes,
  compileWorldPackSource,
  parseWorldPackSourceManifestV5,
  readCompiledPack,
  verifyCompiledWorldPackV5,
} from '@perspectra/world-pack'

const source = resolve('examples/public-world')
const grants = {
  default: { deny: ['porch:leave'] },
  groups: { readers: { members: ['character:player', 'character:companion'], allow: ['porch:read'] } },
  characters: { 'character:companion': { deny: ['porch:read'] }, 'character:player': { allow: [] } },
}

it('locks explicit grants in the v5 envelope without selecting plugins or changing character records', async ({
  onTestFinished,
}) => {
  const legacy = await compileWorldPackSource(source)
  expect(legacy).not.toHaveProperty('operationGrants')
  const root = await mkdtemp(join(tmpdir(), 'operation-grants-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const copy = join(root, 'source')
  await cp(source, copy, { recursive: true })
  const file = join(copy, 'worldpack.source.json')
  const manifest = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify({ ...manifest, operationGrants: grants }))
  const pack = await compileWorldPackSource(copy)
  expect(pack.packHash).not.toBe(legacy.packHash)
  expect(pack).toStrictEqual({ ...legacy, operationGrants: grants, packHash: pack.packHash })

  const output = join(root, 'worldpack.json')
  const bytes = canonicalCompiledWorldPackBytes(pack)
  await writeFile(output, bytes)
  const reopened = await readCompiledPack(output)
  expect(reopened).toStrictEqual(pack)
  expect(canonicalCompiledWorldPackBytes(reopened)).toEqual(bytes)
  expect(() => verifyCompiledWorldPackV5({ ...pack, operationGrants: {} })).toThrow('/packHash')
})

it.each([
  { value: { typo: {} }, at: '/operationGrants/typo' },
  { value: { default: { members: [] } }, at: '/operationGrants/default/members' },
  { value: { default: { allow: 'porch:read' } }, at: '/operationGrants/default/allow' },
  { value: { default: { deny: [' '] } }, at: '/operationGrants/default/deny' },
  { value: { groups: { readers: {} } }, at: '/operationGrants/groups/readers/members' },
  {
    value: { groups: { readers: { members: ['character:player', 'character:player'] } } },
    at: '/operationGrants/groups/readers/members',
  },
  {
    value: { characters: { 'character:player': { allow: ['porch:read', 'porch:read'] } } },
    at: '/operationGrants/characters/character:player/allow',
  },
])('rejects malformed grant declarations at $at in sources and compiled packs', async ({ value, at }) => {
  const manifest = JSON.parse(await readFile(join(source, 'worldpack.source.json'), 'utf8'))
  expect(() => parseWorldPackSourceManifestV5({ ...manifest, operationGrants: value })).toThrow(at)
  const pack = await compileWorldPackSource(source)
  expect(() => verifyCompiledWorldPackV5({ ...pack, operationGrants: value })).toThrow(at)
})

it.each([
  { characters: { 'character:absent': { allow: ['porch:read'] } } },
  { groups: { readers: { members: ['character:absent'] } } },
])('rejects unknown grant recipients even in a correctly hashed envelope %#', async operationGrants => {
  const { packHash, ...legacy } = await compileWorldPackSource(source)
  const unsigned = { ...legacy, operationGrants }
  const hash = hashWorldJson('compiled-world-pack/v5', unsigned)
  expect(hash).not.toBe(packHash)
  expect(() => verifyCompiledWorldPackV5({ ...unsigned, packHash: hash })).toThrow('character:absent')
})
