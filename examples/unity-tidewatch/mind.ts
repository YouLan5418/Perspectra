import { createChatProvider, type ChatProvider } from '@perspectra/providers/chat'
import { isJsonObject } from '@perspectra/sdk/contracts'
import {
  character,
  dayLength,
  sailing,
  places,
  stations,
  stationAt,
  type Person,
  type Npc,
  type Place,
  type Point,
  type Item,
} from './island.ts'
import { itemName, type HarborWorld } from './world.ts'

export const modelId = 'google-vertex/gemini-3.8-flash'
export const modelLimit = 24
export const choices = [
  'own',
  'seek',
  'follow',
  'wait',
  'light',
  'fruit',
  'give',
  ...places.map(id => `go-${id}` as const),
] as const
export type Choice = (typeof choices)[number]
export type Model = Pick<ChatProvider, 'decide'>

export function gemini(): Model {
  return createChatProvider({
    endpoint: new URL('http://127.0.0.1:8025/v1/chat/completions'),
    protocol: 'openai',
    model: modelId,
    timeoutMs: 14500,
    maxRetries: 0,
    maxOutputTokens: 512,
    toolName: 'choose_next',
    temperature: 0.72,
  })
}

export type Reason = 'chat' | 'meeting' | 'missing' | 'storm' | 'neighbor' | 'reply' | 'gift'
export type Encounter = { who: Npc; reason: Reason; other?: Person }
export type Intention = { choice: Choice; until: number }
type Thought = {
  source: Encounter
  offered: Choice[]
  evidence: number[]
  time: number
  day: number
  hand: Item | undefined
}
export type Reply = Thought & { choice: Choice; speech: string }

const cues: Record<Reason, string> = {
  chat: '身边的人刚对你说话。',
  meeting: '你走近了旅人。',
  missing: '你到达工作地点，却没能拿到所需的物品。',
  storm: '海岬的航灯熄灭了。',
  neighbor: '路上遇到了熟悉的邻居。',
  reply: '身边的邻居刚对你说话。',
  gift: '有人刚把手里的东西交给你。',
}

function clockAt(time: number) {
  const minutes = 360 + Math.floor(((time % dayLength) * 720) / sailing)
  return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
}

function prepare(world: HarborWorld, source: Encounter, neighbors: Person[], task: string, position: Point) {
  const { who, reason, other } = source
  const view = world.view(who)
  const identity = world.spec.manifest.characters.find(c => c.characterId === character(who))!
  const portrayal = isJsonObject(identity.portrayal) ? identity.portrayal : undefined
  const self = world.current.held(who)
  const now = world.time
  const visible = view.observations
    .flatMap(row => {
      const content = isJsonObject(row.value) ? row.value.content : undefined
      if (typeof content === 'string') return [{ seq: row.sourceSeq, text: content }]
      if (!isJsonObject(content) || typeof content.harbor !== 'string' || typeof content.text !== 'string') return []
      let text = content.text
      if (content.harbor === 'say') {
        const speaker = world.spec.manifest.characters.find(c => c.characterId === content.actorId)?.name
        text = speaker + '对' + content.to + '说「' + text + '」'
      }
      if (content.harbor === 'meet') text = '与旅人碰面'
      if (typeof content.at === 'number')
        text = '第' + (Math.floor(content.at / dayLength) + 1) + '天 ' + clockAt(content.at) + ' ' + text
      return [{ seq: row.sourceSeq, text }]
    })
    // Character projections are keyed by observation ID. Only order and trim
    // after restricting them to this resident's own experiences.
    .sort((a, b) => a.seq - b.seq)
    .slice(-12)
  const offered: Choice[] = choices.filter(c => {
    if (c === 'give') return !!(self && other && neighbors.includes(other) && !world.current.held(other))
    if (c === 'seek') return !neighbors.includes('player')
    if (c === 'follow') return neighbors.includes('player')
    if (c === 'light') return !world.current.board.lit && (!self || self === 'wick') && now % dayLength < sailing
    if (c === 'fruit') return world.current.cargo < 2 && self !== 'wick' && now % dayLength < sailing
    return true
  })
  const allowedSpeech = !!other && neighbors.includes(other)
  const day = Math.floor(now / dayLength) + 1
  const here = stationAt(position)
  const compass = ['北', '东北', '东', '东南', '南', '西南', '西', '西北']
  const map = Object.fromEntries(
    places.map(id => {
      const dx = stations[id].x - position.x,
        dz = stations[id].z - position.z
      const heading = Math.round((Math.atan2(dx, dz) * 4) / Math.PI)
      return [id, world.labels[id] + (here === id ? '（就在身边）' : '（' + compass[(heading + 8) % 8] + '方）')]
    }),
  )
  const context = {
    你: identity.name,
    背景: portrayal?.summary,
    说话风格: portrayal?.speakingStyle,
    现在: {
      第几天: day,
      当地时间: clockAt(now),
      天气: day % 2 === 0 ? '傍晚有强风' : '晴朗',
      晚船: '每天 18:00 到，亮灯才会停靠',
    },
    自己的目标: world.goals(who),
    日常: world.mind(who).activeHabits.map(h => h.summary),
    刚发生: cues[reason],
    最近亲历: visible.map(row => row.text),
    所在地: here ? world.labels[here] + '附近' : '路上',
    正在做: task,
    手里: self ? itemName(self) : '空',
    身边: neighbors.map(p => ({
      名字: world.names[p],
      拿着: world.current.held(p) ? itemName(world.current.held(p)!) : '空',
    })),
    说话对象: allowedSpeech ? world.names[other] : '无人可以交谈，speech 留空',
    相对你的方位: map,
    港务牌: {
      航灯: world.current.board.lit ? '亮' : '灭',
      香橘已到码头: world.current.cargo,
      最近船讯: world.current.board.result,
    },
    可选打算: offered,
  }
  return {
    thought: {
      source,
      offered,
      time: now,
      day: Math.floor(now / dayLength),
      evidence: visible.map(row => row.seq),
      hand: self,
    },
    call: {
      description: '选一个此刻的打算。可对身边的人说话，也可以沉默。',
      messages: [
        {
          role: 'system',
          content: [
            '你是生活在潮灯港的岛民。按自己的目标、亲历和当前处境决定下一步，别替别人安排。别把对话当作既成事实，别向旁人转述私密消息。',
            '最近亲历按发生时间排列，分清先前的交谈和此刻的处境。speech 是你对身边指定那个人说的中文原话，可留空，最多 75 字。避免旁白、内心、指令或界面术语。尚未做的事不能说已做好。',
            '从可选打算中挑最符合心意的一项。own 继续自己的安排。seek 根据最后线索找旅人。follow 跟随旅人一小段。wait 原地等候。',
            'light 设法用唯一的灯芯匣点亮灯塔。fruit 送一筐香橘去码头。give 尝试把手中物品递给说话对象。go-地点 亲自前往该处逗留或带路。',
          ].join('\n'),
        },
        { role: 'user', content: JSON.stringify(context) },
      ],
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['choice', 'speech'],
        properties: {
          choice: { type: 'string', enum: offered },
          speech: { type: 'string', maxLength: allowedSpeech ? 75 : 0 },
        },
      },
    },
  }
}

// Only the authorized character view is assembled for a given dispatch. No
// in-flight promise owns the clock or a writer. Results re-enter via the sim.
export class Minds {
  readonly pending = new Map<Npc, AbortController>()
  readonly ready: Reply[] = []
  readonly failures: Encounter[] = []
  calls = 0
  automatic = 0
  succeeded = 0
  failed = 0
  discarded = 0
  cancelled = 0
  lastLatency = 0
  readonly #clients = new Map<Npc, Model>()
  constructor(
    readonly mode: 'live' | 'offline' | 'test',
    source: () => Model = gemini,
  ) {
    if (mode !== 'offline') for (const id of ['lin', 'mai', 'zhou'] as const) this.#clients.set(id, source())
  }
  ask(world: HarborWorld, source: Encounter, neighbors: Person[], task: string, position: Point) {
    const id = source.who
    const client = this.#clients.get(id)
    if (!client || (source.reason !== 'chat' && this.automatic >= modelLimit)) return false
    const busy = this.pending.get(id)
    if (busy && source.reason !== 'chat') return false
    if (busy) this.cancel(id)
    const { thought, call } = prepare(world, source, neighbors, task, position)
    const controller = new AbortController()
    this.pending.set(id, controller)
    this.calls++
    if (source.reason !== 'chat') this.automatic++
    const fail = () => {
      if (controller.signal.aborted) return
      this.pending.delete(id)
      this.failed++
      this.failures.push(source)
    }
    const start = performance.now()
    void client.decide(call, controller.signal).then(
      output => {
        if (controller.signal.aborted) return
        const latency = Math.round(performance.now() - start)
        if (
          !isJsonObject(output) ||
          !thought.offered.some(c => c === output.choice) ||
          typeof output.speech !== 'string' ||
          (!source.other && output.speech.trim()) ||
          [...output.speech].length > 75 ||
          Object.keys(output).some(key => key !== 'choice' && key !== 'speech')
        ) {
          fail()
          return
        }
        this.lastLatency = latency
        this.pending.delete(id)
        this.succeeded++
        this.ready.push({ ...thought, choice: output.choice as Choice, speech: output.speech.trim() })
      },
      () => {
        // Keep an explicit failure count. Offline behavior continues, with no
        // generated "fallback" speech and no automatic transport retry.
        fail()
      },
    )
    return true
  }
  cancel(id: Npc) {
    const pending = this.pending.get(id)
    if (pending) {
      this.cancelled++
      pending.abort()
    }
    this.pending.delete(id)
    for (let i = this.ready.length - 1; i >= 0; i--) if (this.ready[i]!.source.who === id) this.ready.splice(i, 1)
    for (let i = this.failures.length - 1; i >= 0; i--) if (this.failures[i]!.who === id) this.failures.splice(i, 1)
  }
  close() {
    this.pending.forEach((_, id) => this.cancel(id))
    this.ready.length = 0
    this.failures.length = 0
  }
}

export type Task =
  | { kind: 'visit'; place: Place; work: 'rest' | 'light' | 'fruit' | 'watch' | 'walk'; label: string }
  | { kind: 'search'; target: Point; label: string }
  | { kind: 'stay'; label: string }
export class Resident {
  intention: Intention | undefined
  trail: Point | undefined
  searchUntil = 0
  trailIndex = 0
  pauseUntil = 0
  listeningUntil = 0
  conversationWith: Npc | undefined
  holdLabel = ''
  visited = 0
  inspectTowerUntil = 0
  job: Task = { kind: 'stay', label: '看海' }
  missingUntil = 0
  lastSeen: Point | undefined
  searchingForTool = false
  workingSince: number | undefined
  visitSpot: Point | undefined
  constructor(readonly who: Npc) {}
  pause(time: number, label: string, conversationWith?: Npc) {
    this.pauseUntil = time
    this.holdLabel = label
    this.conversationWith = conversationWith
  }
  seek(p: Point, time: number) {
    this.trail = { x: p.x, z: p.z }
    this.searchUntil = time + 24
    this.trailIndex = 0
    this.pauseUntil = time
    this.conversationWith = undefined
  }
}

const visit = (place: Place, work: Extract<Task, { kind: 'visit' }>['work'], label: string): Task => ({
  kind: 'visit',
  place,
  work,
  label,
})
type Leaf = () => Task | undefined
function select(...branches: Leaf[]): Task {
  for (const branch of branches) {
    const task = branch()
    if (task) return task
  }
  throw new Error('缺少空闲行动')
}
const when =
  (test: boolean, leaf: Leaf): Leaf =>
  () =>
    test ? leaf() : undefined

// Reactive priority selector. Visits are running sequences (walk, arrive,
// work, recheck, commit). Each NPC owns their own choices and can diverge.
export function behavior(r: Resident, world: HarborWorld, now: number): Task {
  const id = r.who,
    f = world.current,
    hand = f.held(id),
    t = now % dayLength
  const choice = r.intention && now < r.intention.until ? r.intention.choice : 'own'
  const rest = () => visit('tea', 'rest', '去喝茶')
  const returnTrip = () => {
    if (hand === 'wick') return visit('tower', 'light', '去点灯')
    if (hand && t < sailing) return visit('pier', 'fruit', '送香橘')
    return undefined
  }
  const lamp = () => {
    if (f.board.lit || t >= sailing || now < r.missingUntil || (hand && hand !== 'wick')) return
    // A public outage tells the keeper to inspect the tower first. Missing
    // supplies are learned at the counter, never by tracking the carrier.
    if (hand === 'wick' || r.inspectTowerUntil > now) return visit('tower', 'light', '检修航灯')
    return visit('works', 'light', '去取灯芯')
  }
  const fruit = () =>
    !hand && f.cargo < 2 && t < sailing && now >= r.missingUntil ? visit('garden', 'fruit', '去采香橘') : undefined
  const leisure = () => {
    const paths: Record<Npc, Place[]> = {
      lin: ['tea', 'tower', 'square', 'works'],
      mai: ['square', 'tea', 'garden', 'pier'],
      zhou: ['pier', 'tea', 'square', 'tower'],
    }
    const spots = paths[id]!
    const destination = spots[r.visited % spots.length]!
    return destination === 'tea' ? rest() : visit(destination, 'walk', '散步')
  }
  return select(
    when(r.listeningUntil > now, () => ({ kind: 'stay', label: '听你说话' })),
    when(r.pauseUntil > now, () => ({ kind: 'stay', label: r.holdLabel })),
    when(choice === 'wait', () => ({ kind: 'stay', label: '等候' })),
    when(!!r.trail && r.searchUntil > now, () => ({
      kind: 'search',
      target: r.trail!,
      label: choice === 'follow' ? '同行' : '寻找旅人',
    })),
    when(choice.startsWith('go-'), () =>
      visit(choice.slice(3) as Place, 'walk', '动身前往' + world.labels[choice.slice(3) as Place]),
    ),
    returnTrip,
    when(choice === 'fruit', fruit),
    when(choice === 'light', lamp),
    when(id === 'lin', lamp),
    when(id === 'mai', fruit),
    when(id === 'zhou' && t > 64 && t < duskEnd && f.cargo < 2, fruit),
    when(id === 'zhou' && t >= sailing - 18 && t < sailing + 12, () => visit('pier', 'watch', '去等船')),
    leisure,
  )
}
const duskEnd = sailing - 16
