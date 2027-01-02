import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import type { CompiledWorldPackV5 } from '@perspectra/world-pack'

export interface LockedPackAssetOptions {
  readonly layerPaths?: readonly string[] | undefined
  readonly maximumBytes?: number | undefined
  readonly insideMessage?: string | undefined
  readonly mismatchMessage?: string | undefined
}

/** 统一校验基础包与已编译扩展层中的锁定资产：保持包内路径约束、内容哈希锁定与跨层唯一来源。 */
export function readLockedPackAsset(
  packPath: string,
  pack: CompiledWorldPackV5,
  entry: string,
  options?: LockedPackAssetOptions,
): string | undefined {
  const lock = pack.assets.find(asset => asset.path === entry)
  if (!lock) return undefined
  const insideMessage = options?.insideMessage ?? '配置必须是包内普通文件：' + entry
  const mismatchMessage = options?.mismatchMessage ?? '配置与编译包不一致：' + entry
  const roots: string[] = []
  const seen = new Set<string>()
  for (const candidate of [packPath, ...(options?.layerPaths ?? [])]) {
    const absolute = resolve(candidate)
    if (seen.has(absolute)) continue
    seen.add(absolute)
    roots.push(absolute)
  }
  const matches: string[] = []
  for (const root of roots) {
    const file = resolve(root, entry)
    let stat: ReturnType<typeof lstatSync>
    try {
      stat = lstatSync(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    if (!stat.isFile() || relative(realpathSync(root), realpathSync(file)).replaceAll('\\', '/') !== entry)
      throw new TypeError(insideMessage)
    matches.push(file)
  }
  if (matches.length === 0) throw new TypeError(mismatchMessage)
  if (matches.length > 1) throw new TypeError('包资产同时出现在多个层目录中，无法唯一确定来源：' + entry)
  const bytes = readFileSync(matches[0]!)
  if (
    (options?.maximumBytes !== undefined && bytes.length > options.maximumBytes) ||
    bytes.length !== lock.size ||
    'sha256:' + createHash('sha256').update(bytes).digest('hex') !== lock.contentHash
  )
    throw new TypeError(mismatchMessage)
  return bytes.toString('utf8')
}

/** Only explicitly compiled, unchanged local assets are runtime configuration. */
export function packJsonAsset(
  root: string,
  pack: CompiledWorldPackV5,
  entry: string,
  maximumBytes = 65536,
  layerPaths?: readonly string[],
): unknown {
  const text = readLockedPackAsset(root, pack, entry, {
    layerPaths,
    maximumBytes,
    insideMessage: '配置必须是包内普通文件：' + entry,
    mismatchMessage: '配置与编译包不一致：' + entry,
  })
  return text === undefined ? undefined : JSON.parse(text)
}
