import type { ContentGameplay, HostServices } from '@perspectra/sdk'

const gameplayServices = ['status', 'activities', 'dice'] as const satisfies readonly (keyof HostServices)[]
export type GameplayService = (typeof gameplayServices)[number]

export function availableGameplayServices(
  services: Partial<Record<GameplayService, unknown>>,
): readonly GameplayService[] {
  return gameplayServices.filter(service => Boolean(services[service]))
}

/** Author validation can check support without knowing the eventual provider selection. */
export function assertGameplayServices(
  definition: Pick<ContentGameplay, 'id' | 'requiredServices'>,
  available?: readonly GameplayService[],
): void {
  const { id, requiredServices } = definition
  if (!Array.isArray(requiredServices))
    throw new TypeError(`GAMEPLAY_SERVICE_MISSING: ${id} (requiredServices must be an array)`)
  for (const service of requiredServices) {
    if (!gameplayServices.some(name => name === service))
      throw new TypeError(`GAMEPLAY_SERVICE_MISSING: ${id} (unsupported: ${String(service)})`)
    if (available && !available.some(name => name === service))
      throw new TypeError(`GAMEPLAY_SERVICE_MISSING: ${id} (not provided: ${service})`)
  }
}
