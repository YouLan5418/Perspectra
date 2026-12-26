import { createHash } from 'node:crypto'
import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface ManagedImport {
  id: string
  revision: string
}

export function storedImport(value: unknown): ManagedImport | undefined {
  if (!value || typeof value !== 'object') return
  const { id, revision } = value as Record<string, unknown>
  if (
    typeof id !== 'string' ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ||
    typeof revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(revision)
  )
    return
  return { id, revision }
}

// Record the extracted tree, including files outside the pack manifest. If the
// author edits it, adds a file or replaces a directory with a link, leave it alone.
export async function importRevision(root: string): Promise<string> {
  const hash = createHash('sha256')
  async function visit(path: string): Promise<void> {
    const stat = await lstat(path, { bigint: true })
    hash.update(
      JSON.stringify([
        relative(root, path),
        String(stat.ino),
        String(stat.size),
        String(stat.mtimeNs),
        String(stat.ctimeNs),
      ]),
    )
    if (stat.isDirectory()) {
      for (const name of (await readdir(path)).sort()) await visit(join(path, name))
    } else if (!stat.isFile()) hash.update('not an extracted file')
  }
  await visit(root)
  return hash.digest('hex')
}

function contains(root: string, path: string) {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

/** Called only after the new index has been committed. Never infer ownership from the directory name alone. */
export async function retireImport(
  root: string,
  previous: { path: string; managedImport?: ManagedImport },
  references: string[],
) {
  const owned = storedImport(previous.managedImport)
  if (!owned) return
  const base = resolve(root, 'imported-packs')
  const target = resolve(base, owned.id)
  if (dirname(target) !== base || (previous.path !== target && dirname(previous.path) !== target)) return
  try {
    const actual = await realpath(target)
    if (actual !== join(await realpath(root), 'imported-packs', owned.id)) return
    for (const path of references) {
      if (contains(target, path)) return
      const physical = await realpath(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return undefined
      })
      if (physical && contains(actual, physical)) return
    }
    if ((await importRevision(target)) !== owned.revision) return
    await rm(target, { recursive: true, force: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error('新世界包已载入，旧导入副本未能清理。请检查文件是否被占用。')
  }
}
