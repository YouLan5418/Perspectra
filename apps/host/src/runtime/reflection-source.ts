import type { parseReflectionConfig } from '@perspectra/providers/mind'
import type { CompiledWorldPackV5 } from '@perspectra/world-pack'
import { packJsonAsset } from './pack-json-asset.ts'

export function loadReflectionConfig(
  root: string,
  pack: CompiledWorldPackV5,
  parse: typeof parseReflectionConfig,
  layerPaths?: readonly string[],
) {
  return parse(packJsonAsset(root, pack, 'cognition-reflection.json', undefined, layerPaths), pack.content)
}
