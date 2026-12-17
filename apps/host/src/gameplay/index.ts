import type { GameplayAccess, WorldApplication } from '@perspectra/core'
import type { WorldAddress } from '@perspectra/sdk/contracts'
import { GameplayRuntime, type GameplayRuntimeOptions } from './gameplay-runtime.ts'
import { gameplayWorldView } from './world-view.ts'

export function createGameplayRuntime(
  application: WorldApplication,
  { address, ...options }: Omit<GameplayRuntimeOptions, keyof GameplayAccess> & { readonly address: WorldAddress },
): Promise<GameplayRuntime> {
  return application.attachGameplay({
    scope: options.scope,
    engine: options.engine,
    address,
    create: (access, worldPath) =>
      new GameplayRuntime({
        ...options,
        ...access,
        projectWorld:
          options.projectWorld ??
          ((events, actorId) =>
            gameplayWorldView(worldPath, access.manifest.address, access.manifest, events, actorId)),
      }),
  })
}
