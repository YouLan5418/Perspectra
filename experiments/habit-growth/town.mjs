import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hashWorldJson } from '@perspectra/sdk/contracts'
import {
  WorldBootstrap,
  FrozenInteractionRulebook,
  currentLocation,
  createCoreRulebookRegistry,
} from '@perspectra/core/kernel'
import { WorldStore, WriterLeaseService, CharacterRuntimeAvailabilityService } from '@perspectra/core/store'
import { basicInteractionPackage, frozenInteractionWorld } from '../../tests/fixtures/frozen-interaction-world.ts'
import { CharacterTurn } from '../../packages/core/src/application/character-turn.ts'
import { advanceLogicalTime, executeWorldRound } from '../../packages/core/src/application/world-round-execution.ts'

export const model = 'google-vertex/gemini-3.8-flash'
export const profiles = [
  ['林弦', '修复师，喜欢研究旧报纸的版式，也在跟朋友一起看鸟。最近在整理一本老街图册。'],
  ['顾禾', '温室志愿者，感兴趣的是植物生长和鸟类观察。也想在小镇画展前练习人物速写。'],
  ['钟雨', '刚到小镇的旅行者，喜欢尝试不同活动，写生和查档案都是业余爱好，今天没有工作安排。'],
  [
    '邱云',
    '独立撰稿人。你自己选了一件费工的事，接下来几周想把镇志上的旧地名和馆藏旧报逐页对照。午休是唯一有空的时间。你也喜欢画画。',
  ],
  [
    '唐青',
    '退休园艺师。正在用自己的相机记录新孵的小鸟成长，这是你花了整个春季追踪的一家鸟，巢在温室花园里。你午休才有空，偶尔也会翻报纸。',
  ],
  [
    '柯柔',
    '年轻版画师，最近正在画一组需要分很多次完成的版画，木板和工具寄放在画室里。你只有午休时段能自由安排，也爱逛花园。',
  ],
  [
    '顾时',
    '自由撰稿人。你报名整理旧报的特刊，本月前三天是进馆校对的收尾期，第三晚交稿。你很珍惜午休这段能临时改变主意的时间，讨厌别人替你安排日程。',
  ],
  [
    '宁禾',
    '在镇上短住的植物学研究生，温室里一株珍稀植物开花了，这一周正是你观察它的好时候。你总觉得把日程固定下来会错过很多惊喜。',
  ],
]
export const places = {
  'location:room': '广场',
  'location:library': '图书馆（旧报和地方档案）',
  'location:garden': '温室花园（候鸟观测）',
  'location:studio': '画室（写生活动）',
}
export const actor = 'character:npc'
export const origin = 'location:room'
export const routine = '午间休息开始了，现在在广场，今天有四十分钟自己的时间，各处都正常开放。'
export const change = '今天午休临时加了一场仅此一次的露天速写交流会，就在广场。各处也都正常开放。'

function fixture() {
  const world = frozenInteractionWorld()
  const manifest = {
    ...world.manifest,
    locations: Object.entries(places).map(([locationId, name]) => ({ locationId, name })),
  }
  const manifestHash = hashWorldJson('compiled-world-manifest', manifest)
  const genesisEvents = world.genesisEvents.map(row =>
    row.eventType === 'world.manifest-locked' ? { ...row, data: { ...row.data, manifestHash } } : row,
  )
  return {
    ...world,
    manifest,
    manifestHash,
    genesisEvents,
    genesisHash: hashWorldJson('world-genesis-plan', genesisEvents),
  }
}

export async function withTown(fn) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'habit-route-'))
  const path = join(dir.path, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  const availability = new CharacterRuntimeAvailabilityService(path)
  const world = fixture()
  const { address } = world.manifest
  const input = {
    store,
    leases,
    address,
    availability,
    rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
  }
  try {
    new WorldBootstrap(store, false, new FrozenInteractionRulebook([basicInteractionPackage])).activate(world)
    store.takeControl(address)
    return await fn(input)
  } finally {
    availability.close()
    leases.close()
    store.close()
    dir.remove()
  }
}

export async function lunch(input, day, notice = routine, goal) {
  const { store, address } = input
  await advanceLogicalTime(input, day)
  const place = currentLocation(store.readEvents(address), actor)
  await executeWorldRound({ ...input, owner: address.branchId + '-day-' + day }, () => ({
    authority: { source: 'experiment-clock' },
    events: [
      ...(place === origin
        ? []
        : [
            {
              eventType: 'character.moved',
              eventVersion: 1,
              data: { characterId: actor, fromLocationId: place, toLocationId: origin },
            },
          ]),
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'notice-' + day,
          value: { observerId: actor, content: { eventNotice: notice, ...(goal && { goal }) } },
        },
      },
    ],
  }))

  return {
    actorId: actor,
    origin,
    slot: 'lunch',
    options: Object.keys(places).filter(id => id !== origin),
    known: notice,
    changed: notice !== routine,
    goal,
    noticeSeq: store.head(address).headSeq - 1,
  }
}

export async function perform(input, decide) {
  const turn = new CharacterTurn({
    ...input,
    loop: {
      async run(a) {
        a.prepare({ continuation: false, canPerform: true })
        await a.submit(await a.decide())
        return 'abstained'
      },
    },

    decide: ({ request, signal }) => decide(request, signal),
    propagateDecisionError: () => true,
  })
  return turn.run(actor, { maxCalls: 1 })
}
