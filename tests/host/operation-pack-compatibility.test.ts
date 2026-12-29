import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { runtimeManifestFromStored } from '@perspectra/core/kernel'
import { brandId } from '@perspectra/sdk/contracts'
import {
  adaptCompiledWorldPack,
  canonicalCompiledWorldPackBytes,
  compileWorldPackSource,
  verifyCompiledWorldPackV5,
} from '@perspectra/world-pack'

const source = resolve('examples/public-world')
const runtime = {
  address: {
    tenantId: brandId('tenant:porch', 'TenantId'),
    worldId: brandId('world:porch', 'WorldId'),
    branchId: brandId('branch:main', 'BranchId'),
  },
  principalId: 'principal:player',
  sessionId: brandId('session:porch', 'SessionId'),
}

it('keeps omitted actor grants and target bindings absent in a legacy v5 pack', async () => {
  const pack = await compileWorldPackSource(source)
  expect(pack.compiledSchemaVersion).toBe('worldpack/v5')
  expect(pack.packId).toBe('pack:porch-note')
  expect(pack).not.toHaveProperty('operationGrants')
  expect(pack.interactions).toEqual({ version: 'interaction-catalog/v3', packages: [], definitions: [], bindings: [] })
  expect(pack.content.characters).toMatchObject([
    { characterId: 'character:companion', controllerClass: 'scripted', lifecycle: 'active' },
    { characterId: 'character:player', controllerClass: 'manual', lifecycle: 'active' },
  ])
  for (const character of pack.content.characters) {
    expect(character).not.toHaveProperty('interactionBindings')
    expect(character).not.toHaveProperty('operationGrants')
  }
})

it('round-trips the original public v5 envelope and preserves its v10 manifest and genesis', async () => {
  const pack = await compileWorldPackSource(source)
  const bytes = canonicalCompiledWorldPackBytes(pack)
  const decoded = verifyCompiledWorldPackV5(JSON.parse(new TextDecoder().decode(bytes)))
  expect(decoded).toStrictEqual(pack)
  expect(canonicalCompiledWorldPackBytes(decoded)).toEqual(bytes)

  const spec = adaptCompiledWorldPack(decoded, runtime)
  expect(spec).toStrictEqual(adaptCompiledWorldPack(pack, runtime))
  const stored = runtimeManifestFromStored(JSON.parse(JSON.stringify(spec.manifest)))
  expect(stored.interactionCatalog).toEqual(pack.interactions)
  expect(stored.contentPack.packHash).toBe(pack.packHash)
  expect(stored.playerInputPolicy).toEqual({ version: 'player-intent/v1' })
  // Pin the pre-registry build (e93335d2), including the public scripts' asset locks.
  expect({ packHash: pack.packHash, manifestHash: spec.manifestHash, genesisHash: spec.genesisHash }).toEqual({
    packHash: 'sha256:bd9aa307db24e3506799081e31b04e38bbcc7f07aaa8407f16bbb482c3b1b679',
    manifestHash: 'sha256:ab033bd1b38c606bea88ba8cb3f93d45b8ef7fbd2bdd0fb8d2177f1c656e9f9f',
    genesisHash: 'sha256:8ba95a26eea6eba766d8c0b1b23ef160e1c63803d36f888cf26cadd6557bec9f',
  })
})
