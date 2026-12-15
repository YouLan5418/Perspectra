import { appendFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CommunicationInstance, SeamProvider } from '@perspectra/sdk'
import { parseCommunicationDefinition, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { composeWorldSeams } from '../../apps/host/src/official-bundle.ts'
import { makeEmptyCampus } from './campus.ts'

/** A comparison fixture. Only the original characters have authored contacts.
 * Both activities ask for a partner at play time, without knowing any future character ID. */
export function makeSocialCampus(path: string) {
  const places = makeEmptyCampus(path)
  const examples = fileURLToPath(new URL('../world-packs/', import.meta.url))
  const source = join(examples, 'cross-scene-activity')
  const activities = join(path, 'scripts/activities')
  mkdirSync(activities)
  cpSync(join(source, 'communication.json'), join(path, 'communication.json'))
  cpSync(join(examples, 'multiple-activities/scripts/activities/invite.js'), join(activities, 'invite.js'))
  const guess = readFileSync(join(source, 'scripts/activities/guess.js'), 'utf8')
  writeFileSync(
    join(activities, 'guess.js'),
    guess +
      "\ndelete activityScript.definition.npcIds\nactivityScript.definition.participants = { mode: 'player-select', min: 1, max: 1 }\n",
  )
  const file = join(path, 'worldpack.source.json')
  const config = JSON.parse(readFileSync(file, 'utf8'))
  config.plugins['official-communication'] = {}
  config.assetFiles.push('communication.json', 'scripts/activities/guess.js', 'scripts/activities/invite.js')
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n')
  return places
}

/** Only this temporary world opts into introductions. Never patch an installed pack or its contact list. */
export function makeExchangeCampus(path: string) {
  const places = makeSocialCampus(path)
  const file = join(path, 'worldpack.source.json')
  const config = JSON.parse(readFileSync(file, 'utf8'))
  config.packId = 'pack:director-campus-exchange'
  config.assetFiles.push('scripts/activities/exchange.js')
  cpSync(new URL('./exchange.js', import.meta.url), join(path, 'scripts/activities/exchange.js'))
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n')
  const policy = join(path, 'director.json')
  writeFileSync(
    policy,
    JSON.stringify({ ...JSON.parse(readFileSync(policy, 'utf8')), allowPrivateDefaults: true }) + '\n',
  )
  appendFileSync(
    join(path, 'scripts/status.js'),
    `
statusScript.definition.statuses.push({
  key: 'campus-contacts', label: '已交换联系方式', owner: 'character', type: 'array',
  schema: { type: 'array', uniqueItems: true, items: { type: 'string', minLength: 1 } },
})
const initial = statusScript.initialize
statusScript.initialize = ids => {
  const state = initial(ids)
  for (const id of ids) state.characters[id]['campus-contacts'] = []
  return state
}
`,
  )
  return places
}

/** This campus allows introductions only between the player and an NPC. Existing directed contacts
 * remain available. Core filters inactive characters and checks the narrowed list at send time too. */
export const campusCommunication: SeamProvider<CommunicationInstance> = {
  id: 'campus-exchange',
  version: '1.0.0',
  async open(world, signal) {
    const authored = parseCommunicationDefinition(world.communicationSource?.config)
    const { playerId, characterIds } = world.cast
    const contacts = { ...authored.contacts }
    contacts[playerId] = [...new Set([...(contacts[playerId] ?? []), ...characterIds])]
    for (const id of characterIds) contacts[id] = [...new Set([...(contacts[id] ?? []), playerId])]
    const messages = await composeWorldSeams().communication.open(
      {
        ...world,
        communicationSource: { config: { medium: authored.medium, contacts } },
      },
      signal,
    )
    const select = messages.contacts?.bind(messages)
    messages.contacts = input => {
      const own = (input.knownState.self as WorldJsonObject | undefined)?.['campus-contacts']
      return (select?.(input) ?? input.recipientIds).filter(
        id => authored.contacts[input.actorId]?.includes(id) || (Array.isArray(own) && own.includes(id)),
      )
    }
    return messages
  },
}
