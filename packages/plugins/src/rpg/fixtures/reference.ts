import { readFileSync } from 'node:fs'

/** Shared with the generated runtime fixture. */
export const referenceJson = (): Record<string, any> =>
  JSON.parse(readFileSync(new URL('./reference.json', import.meta.url), 'utf8'))
export const referencePack = {
  characterIds: ['character:player', 'character:cheng', 'character:aru'],
  locationIds: ['location:living-room', 'location:bedroom', 'location:ruin-1', 'location:ruin-2', 'location:vault'],
  entityIds: ['entity:iron-sword', 'entity:potion', 'entity:potion-2', 'entity:iron-key'],
  entityLocations: {
    'entity:iron-sword': 'location:living-room',
    'entity:potion': 'location:living-room',
    'entity:potion-2': 'location:ruin-2',
    'entity:iron-key': 'location:vault',
  } as Record<string, string | null>,
}
