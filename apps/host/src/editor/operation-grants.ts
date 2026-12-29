import { readFileSync, mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { isJsonObject } from '@perspectra/sdk/contracts'
import { declarationSignature } from '../declaration-signature.ts'
import type { OperationGrants } from '../gameplay/operation-grants.ts'
import { capabilityContent } from './capability-content.ts'
import { authorOperations, type AuthorOperation } from './operation-catalog.ts'
import { buildSource } from './export.ts'
import { EditConflict, manifestFile, packPath } from './project.ts'
import { acquireSourceLock, writeAtomic } from './source-files.ts'

export interface OperationGrantBook {
  base: string
  operationGrants: OperationGrants
  operations: AuthorOperation[]
  characters: { id: string; name: string }[]
}

export async function operationGrantBook(source: string): Promise<OperationGrantBook> {
  const root = realpathSync(source)
  const { pack, registry } = await capabilityContent(root)
  const operations = authorOperations(registry.list('operation'))
  const characters = pack.content.characters.map(c => ({ id: c.characterId, name: c.displayName }))
  const operationGrants = pack.operationGrants ?? {}
  // The compiled pack alone does not include unexported drafts.
  const base = declarationSignature({ hash: pack.packHash, operations, characters, operationGrants })
  return { base, operationGrants, operations, characters }
}

function writeGrants(root: string, grants: Record<string, unknown>) {
  const doc = JSON.parse(readFileSync(packPath(root, manifestFile), 'utf8'))
  // An empty request removes the key. Compare with the stored source, since the editor
  // represents both a missing field and an explicitly empty field as the same blank form.
  const next = Object.keys(grants).length ? grants : undefined
  if (isDeepStrictEqual(doc.operationGrants, next)) return false
  if (next) doc.operationGrants = next
  else delete doc.operationGrants
  writeAtomic(root, manifestFile, JSON.stringify(doc, null, 2) + '\n')
  return true
}

export async function saveOperationGrants(source: string, body: Record<string, unknown>, signal?: AbortSignal) {
  const root = realpathSync(source)
  const grants = body.operationGrants
  if (!isJsonObject(grants)) throw new TypeError('请指定操作授权规则。')
  const release = acquireSourceLock(root)
  try {
    const check = async () => {
      signal?.throwIfAborted()
      const current = await operationGrantBook(root)
      if (current.base !== body.base) throw new EditConflict(manifestFile, body.base, current.base, grants)
      return current
    }
    const current = await check()
    const stage = mkdtempSync(join(tmpdir(), 'perspectra-grants-'))
    try {
      // Apply only the grant key to the generated manifest. Never replace a staged manifest with source bytes.
      await buildSource(root, stage, undefined, target => {
        writeGrants(target, grants)
      })
    } finally {
      rmSync(stage, { recursive: true, force: true, maxRetries: 3 })
    }
    await check()
    signal?.throwIfAborted()
    if (!writeGrants(root, grants)) return current
    return await operationGrantBook(root)
  } finally {
    release()
  }
}
