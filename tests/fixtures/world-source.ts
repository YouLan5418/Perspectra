import { scenario } from './authoring.ts'
import { authorHooks } from './author-hooks.ts'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { itemRulesScript } from '../support/item-rules.ts'
import { fixtureSpec } from './fixture-spec.ts'
import { pluginOptions } from './plugin-options.ts'

/** Build real compiler inputs in the caller's temporary directory. Also used by the packaged CLI smoke test. */
export function writeFixture(root: string, name: string) {
  const spec = fixtureSpec(name)
  const legacy = name === 'rainy-road-companions'
  const umbrella = name === 'hand-in-hand'
  const common = spec.items.some(([id]) => id === 'thermos')
  function write(path: string, data: string | Buffer) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
  }
  function json(key: string, data: unknown) {
    write(key + '.json', JSON.stringify(data, null, 2) + '\n')
  }
  function source(key: string, version: number, fields: object) {
    json(key, { schemaVersion: 'worldpack-' + key + '/v' + version, ...fields })
  }
  const actors = spec.actors.map(([id, displayName, room]) => ({
    characterId: 'character:' + id,
    displayName,
    controllerClass: id === 'player' ? 'manual' : 'scripted',
    pronouns: id === 'player' ? '你' : 'ta',
    initialLocationId: 'location:' + room,
    portrayal: {
      summary: displayName + '正在观察周围的环境。',
      speakingStyle: '短句，少解释。',
      ...(legacy
        ? { drives: [{ key: 'drive:' + id, text: '观察' }], principles: [{ key: 'principle:' + id, text: '倾听' }] }
        : {}),
    },
  }))
  const locations = spec.rooms.map(([id, label]) => ({ locationId: 'location:' + id, name: label }))
  const labels: Record<string, string> = {
    thermos: '保温杯',
    'iron-sword': '铁剑',
    potion: '药水',
    'iron-key': '铁钥匙',
    opener: '拆信刀',
  }
  const entities = spec.items.map(([id, kind, room]) => ({
    entityId: 'entity:' + id,
    kind,
    name: labels[kind],
    locationId: 'location:' + room,
  }))
  source('world', 1, {
    title: spec.title,
    description: common ? '前室有一把黄铜钥匙。' : '用于验证角色、场景和物品的测试环境。',
    timeMode: 'TURN_DRIVEN',
    roundQueueLimit: 16,
    coreProfiles: {
      rulebook: { rulebookId: 'builtin:speak-move', version: 2 },
      sceneDecision: { pluginId: 'builtin:scene-decision', version: '2.0.0' },
      agentContext: { pluginId: 'builtin:agent-context', version: '2.0.0' },
      presentation: { profileId: 'builtin:deterministic-presentation', version: '1.0.0' },
    },
    initialFacts: [],
    playerInputPolicy: legacy ? undefined : { version: 'player-intent/v1' },
  })
  source('characters', legacy ? 2 : 3, { characters: actors })
  source('locations', 1, { locations })
  source('entities', legacy ? 1 : 2, { entities })
  source('scenes', 2, {
    scenes: locations.map(({ locationId }) => {
      const participantIds = actors
        .filter(c => c.initialLocationId === locationId)
        .map(c => c.characterId)
        .sort()
      return {
        sceneId: locationId.replace('location:', 'scene:'),
        locationId,
        lifecycle: participantIds.length ? 'active' : 'created',
        participantIds,
      }
    }),
  })
  source('player-slots', 1, {
    playerSlots: [{ slotId: spec.slot, characterId: 'character:player', controlMode: 'manual' }],
  })
  source('presentation', 1, { locale: 'zh-CN', style: 'plain' })
  source('memory', 2, {
    characters: actors.map(({ characterId }) => ({
      characterId,
      profile: 'standard',
      attentionTopics: common ? ['钥匙', '后室'] : [],
    })),
  })
  source('cognition', 2, {
    characters: actors.map(({ characterId }) => {
      const id = characterId.slice(10)
      const key = 'observation:' + id + (id === 'friend' ? '-front-room' : '-key')
      return {
        characterId,
        observations: [
          {
            key,
            content:
              name === 'hidden-cure' && id === 'player'
                ? '灰钟梦兆'
                : name === 'hidden-cure' && id === 'rival'
                  ? '独占议程'
                  : umbrella
                    ? '看见一把伞。'
                    : common && id !== 'friend'
                      ? '前室桌上有一把黄铜钥匙。'
                      : '正在观察周围。',
            epistemicKind: 'direct_observation',
            saliencePermille: 400,
          },
        ],
        goals: [
          {
            key:
              'goal:' +
              id +
              (id === 'companion' ? '-understand-key' : id === 'player' ? '-discuss-next-step' : '-observe-carefully'),
            objective: {
              kind: 'narrative',
              value:
                name === 'character-autonomy' && id === 'friend'
                  ? '想清楚今天自己的安排，准备好后去前室与玩家讨论。'
                  : '了解当前的情况。',
            },
            priorityPermille: 600,
            targetKeys: [],
            basisKeys: [key],
          },
        ],
      }
    }),
  })
  source('assertions', 1, {
    assertions: common
      ? [
          {
            assertionId: 'assertion:companion-knows-the-' + (umbrella ? 'umbrella' : 'key'),
            assertionType: 'view.includes',
            parameters: { characterId: 'character:companion', text: umbrella ? '伞' : '钥匙' },
          },
        ]
      : [],
  })
  const assetFiles: string[] = []
  function asset(path: string, data: string) {
    write(path, data)
    assetFiles.push(path)
  }
  if (name === 'observatory')
    assetFiles.push('plugins.json', 'plugins/observatory.js', 'scripts/activities/observatory.js')
  if (name === 'trpg-pack')
    asset('trpg.json', readFileSync('packages/plugins/src/trpg/fixtures/rainy-manor.trpg.json', 'utf8'))
  for (const [key, data] of Object.entries(pluginOptions(name))) asset(key + '.json', JSON.stringify(data, null, 2))
  if (!legacy) {
    source('reaction', 1, { mode: 'responsive', profile: 'responsive/v2' })
    source('manifestation', 1, { mode: 'enabled' })
    source('interactions', 1, { packages: [], definitions: [], relationBindings: [] })
  }
  authorHooks(name, root, asset, write, json)
  if ((common && name !== 'status-market') || ['hidden-cure', 'porch-note', 'hill-ruins', 'rpg-pack'].includes(name)) {
    const take = entities.map(e => e.entityId)
    const give = take.filter(id => id !== 'entity:thermos')
    asset('scripts/status.js', itemRulesScript({ take, drop: give, give }).replace(/"(take|drop|give)":/gu, '$1:'))
  }
  const entry = 'scripts/gameplay.cjs'
  const investigate = name === 'investigation'
  if (name === 'kitchen')
    asset(
      entry,
      readFileSync('examples/templates/hand-contact.cjs', 'utf8').replace(
        'const CONTACT_TARGETS = {};',
        'const CONTACT_TARGETS = {"character:claude":"Claude","character:gpt":"GPT"};',
      ),
    )
  if (common)
    asset(
      entry,
      readFileSync('examples/templates/hand-contact.cjs', 'utf8').replace(
        'const CONTACT_TARGETS = {};',
        'const CONTACT_TARGETS = {"character:companion":"同行者"};',
      ),
    )
  if (investigate) {
    asset(entry, readFileSync('examples/gameplay/investigation.cjs', 'utf8'))
    json('scenario', scenario)
    json('acceptance', {
      cases: [{ id: 'search', scenario: 'scenario.json', required: ['search', 'repeat', 'exhausted'] }],
    })
  }
  const ids: Record<string, string> = {
    'ai-girls-awaken-v10': 'ai-girls-awaken',
    'rpg-pack': 'rpg-fixture',
    'trpg-pack': 'trpg-fixture',
  }
  json('worldpack.source', {
    sourceSchemaVersion: 'worldpack-source/v' + (legacy ? 2 : 5),
    packId: 'pack:' + (ids[name] ?? name),
    packVersion: spec.version,
    worldFile: 'world.json',
    characterFiles: ['characters.json'],
    locationFiles: ['locations.json'],
    entityFiles: ['entities.json'],
    sceneFiles: ['scenes.json'],
    playerSlotFiles: ['player-slots.json'],
    presentationFiles: ['presentation.json'],
    cognitionFiles: ['cognition.json'],
    memoryFiles: ['memory.json'],
    documentFiles: name === 'status-market' ? ['documents.json'] : [],
    markdownFiles: name === 'status-market' ? ['task-reward.md'] : [],
    assetFiles,
    assertionFiles: ['assertions.json'],
    ...(!legacy
      ? {
          reactionFile: 'reaction.json',
          manifestationFile: 'manifestation.json',
          interactionFile: 'interactions.json',
          plugins: Object.fromEntries(spec.plugins.map(key => [key, {}])),
        }
      : {}),
    ...(common || investigate || name === 'kitchen'
      ? { scripts: { gameplay: { entry, ...(investigate ? { config: { energy: 2 } } : {}) } } }
      : {}),
  })
}
