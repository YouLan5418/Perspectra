// node --import tsx examples/gameplay/build-campus-fair.mjs <new-directory>
// Wait one normal turn. Stamp a card directly or start the booth and stamp it there.
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'

if (process.argv.length !== 3 || !process.argv[2].trim()) throw new Error('请指定尚未创建的世界包目录。')
const target = resolve(process.argv[2])
if (lstatSync(target, { throwIfNoEntry: false })) throw new Error('目标已存在，请指定新目录。')

const hall = 'location:start',
  library = 'location:library'
const player = 'character:player',
  helper = 'character:companion',
  archivist = 'character:archivist'
const open = 'campus-open',
  stamp = 'campus:stamp'
const condition = { kind: 'world', ref: open, value: true }
const cast = [
  {
    id: player,
    name: '小满',
    room: hall,
    summary: '你负责银杏摊位的第一班。',
    seen: '廊下摆着印泥和一沓再生纸卡，开幕钟还没响。',
    goal: '试印一枚银杏叶，看看印泥是否均匀。',
  },
  {
    id: helper,
    name: '青禾',
    room: hall,
    summary: '青禾是刻章社的志愿者，喜欢向人介绍版画。',
    seen: '你把木刻印章放在廊下的摊布上，等着开幕。',
    goal: '给来访的人演示如何压印银杏叶。',
  },
  {
    id: archivist,
    name: '文澜',
    room: library,
    summary: '文澜在校史室整理旧相册。',
    seen: '校史室的隔音门关着，桌上摊着毕业照。',
    goal: '按年份给相册贴上标签。',
  },
]

// Keep the declaration location-sensitive. Only the people in the hall see the sign.
const status = `globalThis.statusScript = {
  definition: {
    statuses: [{ key: '${open}', label: '校庆开幕牌', owner: 'public', type: 'boolean', alwaysKnown: true, locations: ['${hall}'] }],
    operations: []
  },
  initialize(ids) {
    return { public: { '${open}': false }, characters: Object.fromEntries(ids.map(id => [id, {}])) }
  }
}
`

function seed(root) {
  const read = name => JSON.parse(readFileSync(new URL('../public-world/' + name, import.meta.url), 'utf8'))
  const write = (name, data) => writeFileSync(join(root, name), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
  const manifest = read('worldpack.source.json')
  manifest.packId = 'pack:campus-fair'
  manifest.assetFiles = ['scripts/status.js']
  write('worldpack.source.json', manifest)
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'scripts/status.js'), status, { flag: 'wx' })
  for (const [key, files] of Object.entries(manifest)) {
    if (key === 'assetFiles' || !/Files?$/u.test(key)) continue
    for (const file of [files].flat()) {
      const data = read(file)
      if (file === 'world.json') {
        data.title = '银杏印记'
        data.description =
          '先等一回合，听见开幕钟后，可以直接给纸卡盖章，也可以进入银杏摊位盖章，留下本次摆摊的私人印记。'
      }
      if (file === 'characters.json')
        data.characters = cast.map(({ id, name, room, summary }) => ({
          characterId: id,
          displayName: name,
          controllerClass: id === player ? 'manual' : 'scripted',
          pronouns: id === player ? '你' : 'ta',
          initialLocationId: room,
          portrayal: { summary, speakingStyle: '说话简洁，留意手边的细节。' },
        }))
      if (file === 'locations.json')
        data.locations = [
          { locationId: hall, name: '礼堂长廊' },
          { locationId: library, name: '校史室' },
        ]
      if (file === 'scenes.json')
        data.scenes = data.scenes.map(scene => ({
          ...scene,
          lifecycle: 'active',
          participantIds: cast.filter(c => c.room === scene.locationId).map(c => c.id),
        }))
      if (file === 'entities.json') data.entities = []
      if (file === 'memory.json')
        data.characters = cast.map(c => ({ characterId: c.id, profile: 'standard', attentionTopics: [] }))
      if (file === 'cognition.json')
        data.characters = cast.map(({ id, seen, goal }) => ({
          characterId: id,
          observations: [
            { key: 'observation:desk', content: seen, epistemicKind: 'direct_observation', saliencePermille: 400 },
          ],
          goals: [
            {
              key: 'goal:shift',
              objective: { kind: 'narrative', value: goal },
              priorityPermille: 600,
              targetKeys: [],
              basisKeys: ['observation:desk'],
            },
          ],
        }))
      write(file, data)
    }
  }
}

async function author(root) {
  const command = (operation, params = {}) => editorCommand(root, { operation, ...params })
  await command('rule-save', {
    kind: 'variable',
    base: null,
    row: { key: 'stamped', label: '摊位已开印', type: 'boolean', initial: false },
  })
  await command('rule-save', {
    kind: 'event',
    base: null,
    row: {
      id: 'opening',
      type: 'campus.opening@1',
      trigger: 'hard',
      location: hall,
      round: 1,
      observation: '礼堂的铜钟响了三声，志愿者翻过开幕牌。',
      set: { key: open, value: true },
    },
  })
  const { base } = await command('interactions-draft')
  await command('interactions-draft-save', {
    base,
    draft: {
      version: 1,
      travelLocks: [],
      interactions: [
        {
          id: stamp,
          label: '给纸卡盖章',
          targetKind: 'self',
          allowNpc: true,
          responders: 'none',
          tool: { presentation: 'native', name: 'stamp_card', description: '给自己的纸卡压印一枚银杏叶。' },
          when: condition,
          effects: [
            { kind: 'set-world-var', ref: 'stamped', value: true },
            { kind: 'emit-observation', audience: 'self', text: '纸卡上多了一枚银杏叶印。' },
          ],
        },
      ],
    },
  })
  await command('save', {
    base: null,
    graph: {
      key: 'booth',
      title: '银杏摊位',
      opening: '在摊布上摊开纸卡，等开幕牌翻过来。',
      variables: [{ key: 'stamps', label: '本次试印', scope: 'private', type: 'number', initial: 0 }],
      choices: [
        {
          id: 'stamp',
          label: '给纸卡盖章',
          condition,
          operation: { id: stamp, version: 1, mode: 'bind' },
          effect: { kind: 'local', ref: 'stamps', value: 1 },
          result: '在自己的值班簿上记下试印。',
          speech: '',
          next: 'stay',
        },
        {
          id: 'leave',
          label: '离开摊位',
          condition: { kind: 'always' },
          speech: '',
          result: '收好值班簿。',
          next: 'end',
        },
      ],
    },
  })

  // Share the operation directly from its saved draft before the first export.
  const book = await command('autonomy-enable')
  await command('autonomy-save', {
    file: book.file,
    base: book.config,
    config: {
      characters: cast
        .filter(c => c.id !== player)
        .map(c => ({
          characterId: c.id,
          locationIds: [c.room],
          opportunities: 1,
          interactions: [stamp],
          triggers: [{ statusKey: open, from: false, to: true }],
        })),
    },
  })
}

const root = mkdtempSync(join(tmpdir(), 'perspectra-campus-fair-'))
try {
  seed(root)
  await author(root)
  await runEditorCli(['export', root, target])
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
