import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DirectorProposal } from '../../apps/host/src/runtime/runtime-director.ts'

const source = fileURLToPath(new URL('../world-packs/plugin-capabilities-demo/', import.meta.url))
export const greenhouse: DirectorProposal = {
  id: 'greenhouse-opening-v1', key: 'greenhouse',
  locationName: '旧温室', characterName: '园艺社学姐',
  portrayal: '园艺社学姐，正检查温室里的花盆，喜欢把种子分给来访者。',
  activityTitle: '温室开放日', quest: '整理种子包',
  day: 2, slot: '午后', announcement: '旧温室的开放日开始了。园艺社可以接待来访者。',
}

/** Create a fresh, small authored V5 pack for the example. Runtime creation never rewrites this copy. */
export function makeGreenhouseDemoPack(pack: string): void {
  mkdirSync(pack, { recursive: false })
  for (const name of ['characters.json','cognition.json','entities.json','interactions.json',
    'locations.json','manifestation.json','memory.json','player-slots.json','presentation.json','reaction.json','scenes.json']) {
    cpSync(join(source, name), join(pack, name), { force: false, errorOnExist: true })
  }
  const json = (file: string, value: unknown) => writeFileSync(join(pack, file), JSON.stringify(value, null, 2) + '\n')
  const read = (file: string) => JSON.parse(readFileSync(join(source, file),'utf8'))
  json('world.json', { ...read('world.json'), title: '临时故事线：旧温室开放日', description: '通过本地授权可以在开放日新建温室。',
    playerInputPolicy: { version: 'legacy-speech/v1' },
  })
  json('worldpack.source.json', { ...read('worldpack.source.json'), packId: 'pack:director-greenhouse',
    assetFiles: ['director.json', 'scripts/status.js'],
  })
  json('director.json', { template: 'encounter-quest/v1', dayKey: 'day', slotKey: 'slot',
    slots: ['清晨', '午后', '深夜'],
  })
  mkdirSync(join(pack, 'scripts'))
  writeFileSync(join(pack, 'scripts/status.js'), `
globalThis.statusScript = {
  definition: {
    statuses: [
      { key: 'day', label: '天数', owner: 'public', type: 'number', alwaysKnown: true, bar: true },
      { key: 'slot', label: '时段', owner: 'public', type: 'string', alwaysKnown: true, bar: true },
    ],
    operations: [
      { id: 'fast-forward', label: '快进到两天后的深夜', actors: 'player',
        schema: { type: 'object', properties: {}, additionalProperties: false } },
    ],
  },
  initialize(ids) { return { public: { day: 1, slot: '清晨' }, characters: Object.fromEntries(ids.map(id => [id, {}])) } },
  policy(_view, actorId) { return { operations: actorId === 'character:player' ? ['fast-forward'] : [] } },
  resolve(truth, _actor, operation) {
    if (operation !== 'fast-forward') return { rejectReason: '不是日历操作' }
    return { changes: [{ holderId: null, key: 'day', value: truth.public.day + 2 },
                       { holderId: null, key: 'slot', value: '深夜' }],
      reveals: [], audience: 'self', description: '你跳到了两天后的深夜。' }
  },
}
`.trimStart())
}

// Public Phase 1 slice. These facts and interaction rules belong to the immutable authored pack.
export const greenhouseNpc = 'character:director-greenhouse-guide'
export const greenhouseLocation = 'location:director-greenhouse'
export const greenhouseKeyItem = 'entity:water-valve-key'
export const greenhouseBatch = {
  version: 2,
  id: 'greenhouse-quest-phase1',
  operations: [
    { kind: 'append-location', key: 'greenhouse', name: '旧温室' },
    { kind: 'append-character', key: 'greenhouse-guide', name: '园艺社学姐', locationId: greenhouseLocation,
      portrayal: '园艺社学姐，负责温室，只依据自己的见闻说话。' },
    { kind: 'schedule-world-event', key: 'greenhouse-opening', locationId: greenhouseLocation,
      day: 2, slot: '午后', observation: '温室开放了，找到水阀钥匙就可以帮忙。' },
    { kind: 'instantiate-activity', key: 'greenhouse-quest', title: '温室委托', quest: '帮学姐打开水阀',
      locationId: greenhouseLocation, characterId: greenhouseNpc, template: 'encounter-quest/v1',
      eventId: 'director.greenhouse-opening', resultPoint: 'greenhouse-water-restored' },
  ],
} satisfies import('../../apps/host/src/runtime/runtime-director.ts').DirectorProposal

export const greenhousePhase2Batch = {
  ...greenhouseBatch,
  id: 'greenhouse-quest-phase2',
  operations: greenhouseBatch.operations.map(op => op.kind === 'append-location'
    ? { ...op, visualArchetypeId: 'garden.greenhouse' }
    : op.kind === 'append-character' ? { ...op, visualArchetypeId: 'garden.guide' } : op),
} satisfies DirectorProposal
export const greenhouseRetirement = {
  version: 2,
  id: 'greenhouse-close-and-depart',
  operations: [
    { kind: 'update-location-access', key: 'close-greenhouse', locationId: greenhouseLocation, access: 'closed' },
    { kind: 'retire-entity', key: 'guide-departs', characterId: greenhouseNpc },
  ],
} satisfies DirectorProposal

export function makeGreenhousePhase1Pack(pack: string, phase2 = false) {
  makeGreenhouseDemoPack(pack)
  const json = (file: string, value: unknown) => writeFileSync(join(pack, file), JSON.stringify(value, null, 2) + '\n')
  const read = (file: string) => JSON.parse(readFileSync(join(pack, file), 'utf8'))
  const entities = read('entities.json')
  entities.entities.push({ entityId: greenhouseKeyItem, kind: 'key', name: '水阀钥匙', locationId: 'location:back-room' })
  json('entities.json', entities)
  json('director.json', {
    ...read('director.json'),
    allowPrivateDefaults: true,
    ...(phase2 ? { visualArchetypes: [
      { id: 'garden.greenhouse', kind: 'location' },
      { id: 'garden.guide', kind: 'character' },
    ] } : {}),
    questBindings: [{ id: 'greenhouse-water-restored', keyItemId: greenhouseKeyItem,
      completedFlag: 'greenhouse-unlocked', rewardKey: 'garden-stamps', reward: 1 }],
  })
  const empty = { type: 'object', properties: {}, additionalProperties: false }
  writeFileSync(join(pack, 'scripts/status.js'), [
    'globalThis.statusScript = {',
    '  definition: ' + JSON.stringify({ statuses: [
      { key: 'day', label: '天数', owner: 'public', type: 'number', alwaysKnown: true, bar: true },
      { key: 'slot', label: '时段', owner: 'public', type: 'string', alwaysKnown: true, bar: true },
      { key: 'greenhouse-unlocked', label: '温室已解锁', owner: 'public', type: 'boolean', alwaysKnown: true, bar: true },
      { key: 'garden-stamps', label: '园艺纪念章', owner: 'public', type: 'number', alwaysKnown: true, bar: true },
      { key: 'private-garden-skill', label: '本人园艺经验', owner: 'character', type: 'number' },
    ], operations: [
      { id: 'fast-forward', label: '快进到两天后的深夜', actors: 'player', schema: empty },
      { id: 'take-key', label: '找出水阀钥匙', actors: 'player', targets: [greenhouseKeyItem], schema: empty },
    ] }) + ',',
    '  initialize(ids) { return { public: { day: 1, slot: "清晨", "greenhouse-unlocked": false, "garden-stamps": 0 },',
    '    characters: Object.fromEntries(ids.map(id => [id, { "private-garden-skill":',
    '      id === "character:player" ? 701 : id.startsWith("character:director-") ? 7 : 59 }])) }; },',
    '  policy(_known, actorId, place) {',
    '    if (actorId !== "character:player") return { operations: [] };',
    '    const keys = place.items.filter(item => item.entityId === "' + greenhouseKeyItem + '" && item.holderId === null);',
    '    return { operations: ["fast-forward", "take-key"], targets: { "take-key": keys.map(item => item.entityId) } };',
    '  },',
    '  resolve(truth, actor, op, _args, world, target) {',
    '    if (op === "fast-forward") return { changes: [{ holderId: null, key: "day", value: truth.public.day + 2 },',
    '          { holderId: null, key: "slot", value: "深夜" }], reveals: [], description: "你跳到了两天后的深夜。", audience: "self" };',
    '    if (op !== "take-key" || !world.items.current.some(item => item.entityId === target && item.holderId === null))',
    '      return { rejectReason: "没有可取的水阀钥匙。" };',
    '    return { changes: [], reveals: [], items: [{ entityId: target, to: { holderId: actor } }],',
    '      description: "你找到了水阀钥匙。", audience: "scene" };',
    '  },',
    '};',
  ].join('\n'))
}
