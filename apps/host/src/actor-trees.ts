import type { ContentGameplay } from '@perspectra/sdk'
import { PackCompositionError, selectedPluginConfig, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { actorTreeDescriptor as plugin, type ActorTrees } from './official-pack-metadata.ts'
import { gameplayDescriptor, mirrorsControl } from './gameplay/operation-descriptor.ts'

/** Resolves stable operation identities only. A reference never adds a grant or fabricates a candidate. */
export function linkActorTrees(
  pack: CompiledWorldPackV5,
  read: (file: string) => string,
  gameplay: readonly ContentGameplay[],
) {
  if (!pack.plugins?.[plugin.id]) return
  const file = selectedPluginConfig(pack, plugin)!
  const data = JSON.parse(read(file)) as ActorTrees
  const versions = new Map(pack.interactions.definitions.map(({ ref }) => [String(ref.id), Number(ref.version)]))
  for (const module of gameplay)
    for (const op of module.operations) {
      if (mirrorsControl(op)) continue
      const descriptor = gameplayDescriptor(op)
      if (descriptor.kind === 'interaction') versions.set(descriptor.id, descriptor.version)
    }
  const issues: { path: string; message: string }[] = []
  for (const [i, tree] of data.characters.entries()) {
    for (const [j, branch] of tree.branches.entries()) {
      const a = branch.action
      if (a.kind === 'operation' && versions.get(a.definitionId) !== a.version)
        issues.push({
          path:
            '/characters/' +
            i +
            '/branches/' +
            j +
            '/action/' +
            (versions.has(a.definitionId) ? 'version' : 'definitionId'),
          message: '操作或版本不存在，行为树只能选择普通交互或它在活动中的绑定：' + a.definitionId + ' v' + a.version,
        })
    }
  }
  if (issues.length)
    throw new PackCompositionError(
      'PACK_COMPOSITION_INVALID',
      file + ' ' + issues[0]!.path + ' ' + issues[0]!.message,
      { pluginId: plugin.id, file, issues },
    )
  return data
}
