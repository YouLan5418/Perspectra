import { deterministicId, type CompiledWorldManifest } from '@perspectra/sdk/contracts'

// Presentation only. The ledger continues to correlate and deduplicate by the complete action ID.
export function privateRequestText(
  manifest: Pick<CompiledWorldManifest, 'playerBindings'>,
  actorId: string,
  actionId: string,
  text: string,
) {
  if (manifest.playerBindings.some(binding => binding.characterId === actorId)) return text
  const ref = deterministicId('private-external-request', { actorId, actionId }).slice(-16)
  return `请求 #${ref}，${text}`
}
