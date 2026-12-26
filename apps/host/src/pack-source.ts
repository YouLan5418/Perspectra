import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { parseWorldPackSourceManifestV5 } from '@perspectra/world-pack'

export const manifestFile = 'worldpack.source.json'
/** Each existing path component must live in this source tree; the final component may be a new file. */
export function packPath(root: string, name: string): string {
  if (
    isAbsolute(name) ||
    name.includes('\\') ||
    name.includes(':') ||
    name.split('/').some(s => !s || s === '..' || s === '.')
  )
    throw new TypeError('无效的包内路径：' + name)
  let path = root
  for (const part of name.split('/')) {
    path = join(path, part)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink() || (stat && relative(root, realpathSync(path)) !== relative(root, path)))
      throw new TypeError('包内路径经过链接：' + name)
  }
  return path
}

export function manifest(root: string) {
  return parseWorldPackSourceManifestV5(JSON.parse(readFileSync(packPath(root, manifestFile), 'utf8')))
}

export function declaredSourceFiles(source: ReturnType<typeof manifest>) {
  const files = new Set<string>()
  for (const [key, value] of Object.entries(source)) {
    if (key.endsWith('Files') && Array.isArray(value)) for (const file of value) files.add(String(file))
    else if (key.endsWith('File') && typeof value === 'string') files.add(value)
  }
  return files
}
