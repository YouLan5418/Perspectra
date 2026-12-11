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
