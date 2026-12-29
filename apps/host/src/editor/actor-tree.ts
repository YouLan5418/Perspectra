import { actorTreeDescriptor } from '../official-pack-metadata.ts'
import { pluginBook, saveModeSource } from './mode-source.ts'
import { capabilityContent } from './capability-content.ts'
import { authorOperations } from './operation-catalog.ts'

export async function actorTreeBook(root: string) {
  const book = pluginBook(root, actorTreeDescriptor)
  const { registry, playerOnly } = await capabilityContent(root)
  const operations = authorOperations(registry.list('operation'))
    .filter(o => o.kind === 'interaction' && !playerOnly.has(o.id))
    .map(o => ({ id: o.id, name: o.label + ' · v' + o.version }))
  return { ...book, hints: actorTreeDescriptor.editorFields, operations }
}
export function saveActorTrees(root: string, body: Record<string, unknown>) {
  return saveModeSource(
    root,
    body,
    actorTreeDescriptor,
    actorTreeBook,
    () => ({ characters: [] }),
    body.operation === 'actor-tree-enable',
  )
}
