// Guards P0 frozen public contracts (@perspectra/sdk and @perspectra/world-pack).
// Intentional contract changes require explicitly updating tests/host/p0-public-exports.snapshot.json (do not use Vitest -u).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

interface SnapshotEntry {
  runtime: string[]
  typesAndValues: string[]
}

interface ExportSnapshot {
  entrypoints: Record<string, SnapshotEntry>
  packageExports: Record<string, Record<string, string>>
}

const root = process.cwd()
const snapshot = JSON.parse(
  readFileSync(resolve(root, 'tests/host/p0-public-exports.snapshot.json'), 'utf8'),
) as ExportSnapshot

const entrypoints: ReadonlyArray<readonly [string, string]> = [
  ['@perspectra/sdk', 'packages/sdk/src/index.ts'],
  ['@perspectra/sdk/debug', 'packages/sdk/src/debug/index.ts'],
  ['@perspectra/sdk/contracts', 'packages/sdk/src/contracts/index.ts'],
  ['@perspectra/world-pack', 'packages/world-pack/src/index.ts'],
  ['@perspectra/world-pack/editor-fields', 'packages/world-pack/src/editor-fields.ts'],
  ['@perspectra/world-pack/editor-config', 'packages/world-pack/src/editor-config.ts'],
  ['@perspectra/world-pack/editor-knowledge', 'packages/world-pack/src/editor-knowledge.ts'],
  ['@perspectra/world-pack/cli', 'packages/world-pack/src/creator-cli.ts'],
]

describe('P0 public export-surface contracts', () => {
  it('keeps package.json exports maps stable for @perspectra/sdk and @perspectra/world-pack', () => {
    const sdkPkg = JSON.parse(readFileSync(resolve(root, 'packages/sdk/package.json'), 'utf8')) as {
      exports: Record<string, string>
    }
    const worldPackPkg = JSON.parse(readFileSync(resolve(root, 'packages/world-pack/package.json'), 'utf8')) as {
      exports: Record<string, string>
    }
    expect({
      '@perspectra/sdk': sdkPkg.exports,
      '@perspectra/world-pack': worldPackPkg.exports,
    }).toEqual(snapshot.packageExports)
  })

  it('keeps TypeScript exports and runtime ESM exports stable across all P0 entrypoints', async () => {
    const configPath = resolve(root, 'tsconfig.json')
    const parsed = ts.parseJsonConfigFileContent(
      ts.readConfigFile(configPath, path => readFileSync(path, 'utf8')).config,
      ts.sys,
      root,
    )
    const program = ts.createProgram(
      entrypoints.map(([, rel]) => resolve(root, rel)),
      parsed.options,
    )
    const checker = program.getTypeChecker()

    for (const [name, rel] of entrypoints) {
      const expected = snapshot.entrypoints[name]
      expect(expected, `missing snapshot entry for ${name}`).toBeDefined()
      if (!expected) continue

      const abs = resolve(root, rel)
      const sourceFile = program.getSourceFile(abs)
      expect(sourceFile, `missing source file for ${name}`).toBeDefined()
      if (!sourceFile) continue

      const symbol = checker.getSymbolAtLocation(sourceFile)
      expect(symbol, `missing module symbol for ${name}`).toBeDefined()
      if (!symbol) continue

      const typesAndValues = checker
        .getExportsOfModule(symbol)
        .map(exported => exported.getName())
        .sort()
      expect(typesAndValues, `TypeScript exports changed for ${name}`).toEqual(expected.typesAndValues)

      const runtimeModule = (await import(pathToFileURL(abs).href)) as Record<string, unknown>
      const runtimeKeys = Object.keys(runtimeModule).sort()
      expect(runtimeKeys, `runtime exports changed for ${name}`).toEqual(expected.runtime)

      for (const key of runtimeKeys) {
        expect(typesAndValues, `runtime export ${key} missing from TypeScript exports of ${name}`).toContain(key)
      }
    }
  })
})
