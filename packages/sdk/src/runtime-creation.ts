/** Installed definitions only. This is not authorization to inspect or change a saved world. */
export const runtimeCreationDefinition = {
  version: 1,
  template: 'encounter-quest/v1',
  policyAsset: 'director.json',
  proposedKinds: ['append-location', 'append-npc', 'instantiate-quest', 'schedule-world-event'],
  maxBatches: 8,
  textLimits: {
    id: 100,
    key: 23,
    locationName: 60,
    characterName: 40,
    portrayal: 600,
    activityTitle: 80,
    quest: 120,
    slot: 64,
    announcement: 400,
  },
  routes: ['inspect', 'prepare', 'propose'],
  requiresOwnerConfirmation: true,
  visibility: 'same-scene',
  wake: false,
} as const
