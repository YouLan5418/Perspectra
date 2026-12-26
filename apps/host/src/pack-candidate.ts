import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { declaredSourceFiles, manifest, manifestFile, packPath } from './pack-source.ts'
import type { HostPluginSettings } from './host-plugin-settings.ts'
import { validateInstalledPack } from './pack-validation.ts'
import { loadBoundFrontend } from './runtime/activity-page-catalog.ts'

/** Validate the exact bytes to be published. Copy only declared inputs, never the surrounding workspace. */
export async function validatePackCandidate(
  source: string,
  edits: ReadonlyMap<string, string>,
  settings: readonly HostPluginSettings[],
) {
  const root = realpathSync(source)
  const files = declaredSourceFiles(manifest(root))
  files.add(manifestFile)
  for (const name of edits.keys()) if (!files.has(name)) throw new TypeError('未声明的源包文件：' + name)
  const originals = new Map<string, Buffer>()
  const stage = mkdtempSync(join(tmpdir(), 'perspectra-candidate-'))
  try {
    for (const name of files) {
      const before = readFileSync(packPath(root, name))
      originals.set(name, before)
      const target = packPath(stage, name)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, edits.get(name) ?? before, { flag: 'wx' })
    }
    await validateInstalledPack(stage, settings)
    // Frontend resources are local to the source, outside the compiler's immutable file list.
    await loadBoundFrontend(root)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  return () => {
    for (const [name, before] of originals)
      if (!before.equals(readFileSync(packPath(root, name))))
        throw new TypeError('源包已被其他编辑修改，请重新载入：' + name)
  }
}
