// Standalone child. No world store, engine imports, role context or model credentials.
import { randomInt } from 'node:crypto'
import { performance } from 'node:perf_hooks'

const captions = ['海边的风声', '木船抵岸', '夜里的灯塔', '海鸥掠过']
let started = null
let elapsed = 0
let table
const completed = data => ({ completion: 'completed', data })
const refused = () => ({ completion: 'rejected', data: null })

function radio(method) {
  const now = performance.now()
  if (method === 'play' && started === null) started = now
  if (method === 'pause' && started !== null) {
    elapsed += now - started
    started = null
  }
  const seconds = Math.floor((elapsed + (started === null ? 0 : now - started)) / 1000)
  return completed({ text: (started === null ? '已暂停' : '播放中') + '，第' + seconds + '秒，字幕《' + captions[Math.floor(seconds / 3) % captions.length] + '》。' })
}

function deal(id) {
  const deck = Array.from({ length: 13 }, (_, i) => i + 1)
  const draw = () => deck.splice(randomInt(deck.length), 1)[0]
  return { id, hands: [[draw(), draw()], [draw(), draw()]], first: null, phase: 'player' }
}

function cards(method, args, seat) {
  if (seat !== 0 && seat !== 1) return refused()
  if (method === 'deal') {
    if (seat !== 0 || table?.id === args.table) return refused()
    table = deal(args.table)
    return completed({ table: table.id, phase: table.phase, text: '发牌完毕。玩家先暗放一张牌，澄随后出牌，同时翻开比大小。' })
  }
  if (table?.id !== args.table) return refused()
  const hand = table.hands[seat]
  if (method === 'hand') return completed({ text: '你的底牌是左' + hand[0] + '、右' + hand[1] + '。这是你自己的看牌窗口。牌桌约定：翻牌前保密，双方出完才公开点数。' })
  if (method !== 'choose' || !['left', 'right'].includes(args.side)) return refused()
  const rank = hand[args.side === 'left' ? 0 : 1]
  if (seat === 0 && table.phase === 'player') {
    table.first = rank
    table.phase = 'guest'
    return completed({ table: table.id, phase: table.phase, text: '玩家已暗放一张牌。轮到澄，可以看自己的底牌并选一张暗放。桌边约定翻牌前不报点数。' })
  }
  if (seat !== 1 || table.phase !== 'guest') return refused()
  table.phase = 'finished'
  const text = '双方翻牌。玩家出了' + table.first + '，澄出了' + rank + '，' + (rank > table.first ? '澄' : '玩家') + '赢了本局。'
  return completed({ table: table.id, phase: table.phase, text })
}

process.on('message', ({ id, method, args, seat }) => {
  const result = ['play', 'pause', 'listen'].includes(method) ? radio(method) : cards(method, args, seat)
  process.send({ id, result })
})
