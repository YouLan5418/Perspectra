import { SCRIPT_SOURCE_LIMIT } from '@perspectra/sdk/contracts'
import type { PacingSource } from '@perspectra/sdk'
import type { CompiledWorldPackV5 } from '@perspectra/world-pack'
import { readLockedPackAsset } from './pack-json-asset.ts'

/** Validate the locked asset before handing its text to the selected mechanism. */
export function loadPacingSource(
  packPath: string,
  pack: CompiledWorldPackV5,
  layerPaths?: readonly string[],
): PacingSource | undefined {
  if (!pack.plugins?.['official-pacing']) return undefined
  const script = readLockedPackAsset(packPath, pack, 'scripts/pacing.js', {
    layerPaths,
    maximumBytes: SCRIPT_SOURCE_LIMIT,
    insideMessage: '节奏脚本必须位于包内',
    mismatchMessage: '节奏脚本与已编译的包不一致',
  })
  return script === undefined ? undefined : { script }
}
