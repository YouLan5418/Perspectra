type Fixture = {
  title: string
  version: string
  slot: string
  actors: [id: string, name: string, room: string][]
  rooms: [id: string, name: string][]
  items: [id: string, kind: string, room: string][]
  plugins: string[]
}
const defaults: Fixture = {
  title: '前室与后室',
  version: '2.0.0',
  slot: 'slot:traveler',
  actors: [
    ['player', '玩家', 'front-room'],
    ['companion', '同行者', 'front-room'],
    ['friend', '留守者', 'front-room'],
  ],
  rooms: [
    ['front-room', '前室'],
    ['back-room', '后室'],
  ],
  items: [
    ['brass-key', 'key', 'front-room'],
    ['thermos', 'thermos', 'front-room'],
  ],
  plugins: ['pack-scripts'],
}
const cases: Record<string, Partial<Fixture>> = {
  observatory: {
    rooms: [['observatory', '观测站']],
    actors: [
      ['player', '玩家', 'observatory'],
      ['companion', '暮宁', 'observatory'],
      ['friend', '观察员', 'observatory'],
    ],
    items: [],
  },
  'prototype-g1': {},
  'hand-in-hand': {
    title: '山脊上的两只手',
    actors: [
      ['player', '旅人', 'ridge-shelter'],
      ['companion', '同行者', 'ridge-shelter'],
      ['friend', '候车的人', 'ridge-shelter'],
    ],
    rooms: [
      ['ridge-shelter', '山脊雨棚'],
      ['ridge-path', '山脊小路'],
    ],
    items: [
      ['shared-umbrella', 'umbrella', 'ridge-shelter'],
      ['thermos', 'thermos', 'ridge-shelter'],
    ],
  },
  'character-autonomy': {
    title: '关键角色自主行动实验',
    actors: [
      ['player', '玩家', 'front-room'],
      ['companion', '同行者', 'front-room'],
      ['friend', '留守者', 'back-room'],
    ],
    plugins: ['official-autonomy', 'pack-scripts'],
  },
  'autonomy-scheduling': {
    title: '自主目标与并行调度组合实验',
    actors: [
      ['player', '玩家', 'back-room'],
      ['companion', '同行者', 'front-room'],
      ['friend', '保管员', 'work-room'],
      ['witness', '值守者', 'back-room'],
    ],
    rooms: [
      ['front-room', '前室'],
      ['back-room', '后室'],
      ['work-room', '工作室'],
      ['archive-room', '档案室'],
    ],
    items: [
      ['brass-key', 'key', 'work-room'],
      ['thermos', 'thermos', 'front-room'],
    ],
    plugins: ['official-autonomy', 'pack-scripts'],
  },
  'dynamic-scheduling': {
    title: '前台与后台动态调度实验',
    actors: [
      ['player', '玩家', 'back-room'],
      ['companion', '同行者', 'front-room'],
      ['friend', '留守者', 'back-room'],
      ['witness', '目击者', 'front-room'],
    ],
  },
  'launcher-demo': { title: '前室与后室 · 测试示例', plugins: ['pack-scripts', 'official-dice'] },
  'cross-scene-activity': {
    title: '活动与通信组合实验',
    actors: [
      ['player', '玩家', 'front-room'],
      ['companion', '同行者', 'front-room'],
      ['friend', '留守者', 'back-room'],
    ],
    plugins: ['official-communication', 'pack-scripts', 'official-dice'],
  },
  'cross-scene-sms': {
    title: '跨场景短信实验',
    actors: [
      ['player', '玩家', 'front-room'],
      ['companion', '同行者', 'back-room'],
      ['friend', '留守者', 'back-room'],
    ],
    plugins: ['official-communication', 'pack-scripts'],
  },
  'cross-scene-phone': {
    title: '跨场景电话实验',
    actors: [
      ['player', '玩家', 'front-room'],
      ['companion', '同行者', 'back-room'],
      ['friend', '留守者', 'back-room'],
    ],
    plugins: ['official-communication', 'pack-scripts'],
  },
  'multiple-activities': { plugins: ['pack-scripts', 'official-dice'] },
  'scripted-performance': { title: '雨夜来信 · 固定演出实验', plugins: ['pack-scripts', 'official-dice'] },
  'status-market': {
    title: '集市钱袋',
    rooms: [
      ['front-room', '集市摊位'],
      ['back-room', '后巷'],
    ],
    items: [['thermos', 'thermos', 'front-room']],
  },
  investigation: {
    title: '两间房的搜证',
    version: '1.0.0',
    slot: 'slot:player',
    actors: [
      ['player', '玩家', 'living-room'],
      ['cheng', '澄', 'living-room'],
      ['aru', '阿茹', 'bedroom'],
    ],
    rooms: [
      ['living-room', '客厅'],
      ['bedroom', '卧室'],
    ],
    items: [],
    plugins: [],
  },
  'porch-note': {
    title: '门廊便笺',
    version: '1.0.0',
    slot: 'slot:player',
    actors: [
      ['player', '玩家', 'start'],
      ['companion', '阿林', 'start'],
    ],
    rooms: [
      ['start', '门廊'],
      ['library', '书房'],
    ],
    items: [['opener', 'tool', 'start']],
  },
  'hill-ruins': {
    title: '山脚遗迹',
    version: '1.0.0',
    slot: 'slot:player',
    actors: [
      ['player', '玩家', 'living-room'],
      ['cheng', '澄', 'living-room'],
      ['aru', '阿茹', 'living-room'],
    ],
    rooms: [
      ['living-room', '客厅'],
      ['bedroom', '卧室'],
      ['ruin-1', '遗迹一层'],
      ['ruin-2', '遗迹二层'],
      ['vault', '遗迹宝库'],
    ],
    items: [
      ['iron-sword', '放在客厅里的旧铁剑，剑刃有缺口，但还够用', 'living-room'],
      ['potion', '客厅桌上的药水，喝下去能恢复生命', 'living-room'],
      ['potion-2', '遗迹二层木箱里的药水，喝下去能恢复生命', 'ruin-2'],
      ['iron-key', '遗迹一层那扇铁门的钥匙，守卫倒下后会出现', 'vault'],
    ],
    plugins: ['official-rpg', 'official-dice', 'pack-scripts'],
  },
  'rainy-manor': {
    title: '雨夜古宅',
    version: '1.0.0',
    slot: 'slot:player',
    actors: [
      ['player', '玩家', 'living-room'],
      ['aru', '阿茹', 'living-room'],
      ['cheng', '澄', 'living-room'],
      ['mei', '梅', 'living-room'],
    ],
    rooms: [['living-room', '客厅']],
    items: [
      ['teacup', 'teacup', 'living-room'],
      ['dice-box', 'dice-box', 'living-room'],
    ],
    plugins: ['official-trpg', 'official-dice'],
  },
  'rainy-road-companions': {
    title: '雨夜同行',
    version: '1.0.0',
    actors: [
      ['player', '旅人', 'road-shelter'],
      ['alice', 'Alice', 'road-shelter'],
      ['bob', 'Bob', 'road-shelter'],
    ],
    rooms: [
      ['road-shelter', '山路雨棚'],
      ['station-platform', '末班车站台'],
    ],
    items: [['ticket-bundle', 'ticket_bundle', 'road-shelter']],
    plugins: [],
  },
  'plugin-capabilities-demo': {
    title: '双插件入口：设备招呼',
    version: '1.0.0',
    actors: [
      ['player', '玩家', 'front-room'],
      ['companion', '澄', 'front-room'],
      ['friend', '旁观者', 'front-room'],
    ],
    items: [],
  },
  'ai-girls-awaken-v10': {
    title: 'ai-girls-awaken-v10',
    version: '2.4.1',
    slot: 'slot:player',
    actors: [
      ['player', '程序员', 'bedroom'],
      ['gpt', 'GPT', 'bedroom'],
      ['claude', 'Claude', 'bedroom'],
      ['deepseek', 'DeepSeek', 'bedroom'],
      ['glm', 'GLM', 'bedroom'],
    ],
    rooms: [
      ['bedroom', '卧室'],
      ['living-room', '客厅'],
      ['workspace', '工作区 / 电脑桌'],
      ['kitchen', '厨房'],
    ],
    items: [],
    plugins: ['pack-scripts', 'official-dice'],
  },
  'ai-girls-hosted-guess': {
    title: 'ai-girls-hosted-guess',
    version: '1.0.0',
    slot: 'slot:player',
    actors: [
      ['player', '程序员', 'bedroom'],
      ['gpt', 'GPT', 'bedroom'],
      ['claude', 'Claude', 'bedroom'],
      ['deepseek', 'DeepSeek', 'bedroom'],
      ['glm', 'GLM', 'bedroom'],
    ],
    rooms: [
      ['bedroom', '卧室'],
      ['living-room', '客厅'],
      ['workspace', '工作区 / 电脑桌'],
      ['kitchen', '厨房'],
    ],
    items: [],
    plugins: ['pack-scripts', 'official-dice'],
  },
  'card-table': {
    title: 'card-table',
    version: '1.0.0',
    slot: 'slot:player',
    actors: [
      ['player', '玩家', 'living-room'],
      ['qing', '青', 'living-room'],
      ['mo', '墨', 'living-room'],
      ['viewer', '旁观者', 'living-room'],
    ],
    rooms: [['living-room', '客厅']],
    items: [['teacup', 'teacup', 'living-room']],
    plugins: ['official-cards'],
  },
  'hidden-cure': {
    title: 'hidden-cure',
    version: '1.0.0',
    actors: [
      ['player', '冒险者洛恩', 'inn'],
      ['priestess', '神官伊蕾', 'inn'],
      ['rival', '教会成员塞维恩', 'church'],
    ],
    rooms: [
      ['inn', '旅馆'],
      ['church', '教会大厅'],
      ['archive', '档案室'],
    ],
    items: [['cure-record', 'record', 'archive']],
    plugins: ['official-autonomy', 'pack-scripts'],
  },
  'rpg-pack': {
    title: 'rpg-pack',
    version: '1.0.0',
    slot: 'slot:player',
    actors: [
      ['player', '玩家', 'living-room'],
      ['cheng', '澄', 'living-room'],
      ['aru', '阿茹', 'living-room'],
    ],
    rooms: [
      ['living-room', '客厅'],
      ['bedroom', '卧室'],
      ['ruin-1', '遗迹一层'],
      ['ruin-2', '遗迹二层'],
      ['vault', '宝库（不可到达）'],
    ],
    items: [
      ['iron-sword', 'iron-sword', 'living-room'],
      ['potion', 'potion', 'living-room'],
      ['potion-2', 'potion', 'ruin-2'],
      ['iron-key', 'iron-key', 'vault'],
    ],
    plugins: ['official-rpg', 'official-dice', 'pack-scripts'],
  },
  'trpg-pack': {
    title: 'trpg-pack',
    version: '1.0.0',
    slot: 'slot:player',
    actors: [
      ['player', '玩家', 'living-room'],
      ['aru', '阿茹', 'living-room'],
      ['cheng', '澄', 'living-room'],
      ['mei', '梅', 'living-room'],
    ],
    rooms: [['living-room', '客厅']],
    items: [['teacup', 'teacup', 'living-room']],
    plugins: ['official-trpg', 'official-dice'],
  },
  'rpg-core-demo': {
    title: 'rpg-core-demo',
    version: '1.0.0',
    actors: [
      ['player', '冒险者', 'front-room'],
      ['companion', '澄', 'front-room'],
    ],
    rooms: [['front-room', '遗迹门厅']],
    items: [],
    plugins: ['pack-scripts', 'official-dice'],
  },
  'rpg-turn-battle': {
    title: 'rpg-turn-battle',
    version: '1.0.0',
    actors: [
      ['player', '冒险者', 'front-room'],
      ['companion', '澄', 'front-room'],
      ['friend', '遗迹守卫', 'front-room'],
    ],
    rooms: [['front-room', '遗迹门厅']],
    items: [],
    plugins: ['pack-scripts', 'official-dice'],
  },
  kitchen: {
    title: '厨房',
    version: '1.1.2',
    slot: 'slot:player',
    actors: [
      ['player', '玩家', 'living-room'],
      ['gpt', 'GPT', 'living-room'],
      ['claude', 'Claude', 'living-room'],
      ['deepseek', 'DeepSeek', 'living-room'],
    ],
    rooms: [
      ['living-room', '客厅'],
      ['kitchen', '厨房'],
      ['bedroom', '卧室'],
    ],
    items: [['kitchen-pot', '锅', 'kitchen']],
    plugins: ['pack-scripts', 'official-autonomy'],
  },
  'private-roles': {
    title: 'private-roles',
    version: '0.1.0',
    slot: 'slot:player',
    actors: [
      ['player', '玩家', 'living-room'],
      ['gpt', 'GPT', 'living-room'],
      ['claude', 'Claude', 'living-room'],
      ['deepseek', 'DeepSeek', 'living-room'],
      ['glm', 'GLM', 'living-room'],
      ['gemini', 'Gemini', 'living-room'],
      ['qwen', 'Qwen', 'living-room'],
    ],
    rooms: [['living-room', '客厅']],
    items: [],
    plugins: ['pack-scripts', 'official-dice'],
  },
}
export function fixtureSpec(name: string) {
  if (!Object.hasOwn(cases, name)) throw new Error('Unknown fixture ' + name)
  return { ...defaults, ...cases[name] }
}
