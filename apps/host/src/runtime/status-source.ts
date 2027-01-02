import { SCRIPT_SOURCE_LIMIT } from '@perspectra/sdk/contracts'
import type { StatusSource, StatusModuleSource } from '@perspectra/sdk'
import type { CompiledWorldPackV5 } from '@perspectra/world-pack'
import { readLockedPackAsset } from './pack-json-asset.ts'

/** Validate locked assets before handing text to the selected script mechanism. */
export function loadStatusSource(
  packPath: string,
  pack: CompiledWorldPackV5,
  modules?: readonly StatusModuleSource[],
  layerPaths?: readonly string[],
): StatusSource | undefined {
  if (!pack.plugins?.['pack-scripts']) return modules === undefined ? undefined : { modules }
  const script = readLockedPackAsset(packPath, pack, 'scripts/status.js', {
    layerPaths,
    maximumBytes: SCRIPT_SOURCE_LIMIT,
    insideMessage: '状态脚本必须位于包内',
    mismatchMessage: '状态脚本与已编译的包不一致',
  })
  // An explicitly declared empty module bundle still has the existing empty-state initialization.
  if (script === undefined) return modules === undefined ? undefined : { modules }
  return { script, modules: modules ?? [] }
}
