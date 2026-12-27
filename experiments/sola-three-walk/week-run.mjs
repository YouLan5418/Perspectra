// From the repository root: node --import tsx experiments/sola-three-walk/week-run.mjs <output> [pack]
import { existsSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { endpoint, model, readCast } from './gemini.mjs'
import { sites } from './sites.mjs'
import { WalkWorld, compileWalk, observation } from './world.mjs'
import {
  continueWeek,
  thirdWeek,
  fourthWeek,
  priceProbe,
  modes,
  probeWork,
  reviewWeek,
  runWeek,
  seeded,
  wishMode,
} from './week.mjs'
import { editSchema, scopes } from './week-habits.mjs'
import { ordinary } from './month-pressure.mjs'
import { planSchema, toolsByOwner } from './week-progress.mjs'
import { focuses } from './month.mjs'
import { runMonthExperiment } from './month-run.mjs'

const folder = process.argv[2]
if (!folder) throw Error('请指定独立的统计输出目录')
const pack =
  process.argv[3] ??
  resolve(
    import.meta.dirname,
    '../../../Perspectra Sola Calendar/examples/world-packs/second-sola-unnamed-dream-native',
  )
const cast = await readCast(pack)
const stages = {
  route: '早上，选去处',
  work: '上午，在此地做一件事',
  counter: '下午，在餐厅吧台处理手头物品',
  invite: '傍晚，你有空发一份私人邀请，也可独处',
  reply: '傍晚，刚刚收到私人邀请，请自己决定是否赴约',
  review: '七天结束，单独回顾自己这一周的经历',
}

function instruction(view) {
  if (view.slot === 'review')
    return '你现在只考虑今后的日常习惯。只看本人的经历记录，不猜测未记录的对白或他人的想法。沿用原状时 action 选 keep，edits 为空数组 []。若亲历的某件事让你想调整一项长期习惯，可选 change，edits 只填一项，key 填习惯名，next 从该项的可改为中选，event 填让你作此决定的亲历编号。ask 表示以后每次自己选。不必为了变化而变化。'
  if (view.onReturn)
    return '你今天已经自己选了来这里。你愿意把这件事当成在这里的习惯吗？scope 选「同样条件再来时沿用」只会在你自己又选了这个地点、天气相同、行动仍可行时照做。今后每天去哪和如何处理收获仍由你自己决定。若这次是临时起意，选「仅此一次」。'
  if (view.social)
    return 'words 是发给对方的一句简短中文，40字以内，符合你的决定。独处时留空。请勿透露私密记录或臆造过去的相处。'
  if (view.adjust)
    return 'action 只决定眼下这笔交易或安排。你的私人习惯由你做主。若保持现状，edits 返回空数组 []。若某段个人经历让你想改变今后在相同条件下的常态，可附一项修改，key 填习惯名，next 从它的可改为中选一个，event 填促成这次改变的亲历编号。ask 表示停用该习惯，以后每次自己选。仅今天临时想换个做法无需改习惯。修改从明天起生效，不必为了变化而变化。天气变化时会单独选去处。'
  if (view.review || view.terms) return 'action 选本次行动。'
  if (view.seeded) return '这次只选当下的行动，临时选择不会改写你以后的习惯。'
  return 'repeat 表示你是否愿意把本次选择作为接下来几天同一时段的习惯。若愿意，去处会沿用到天气变化，在同一地点的工作或交易会沿用到条件不满足为止。只想做这一次就填 false。社交始终由你本人决定。'
}

function goalInstructions({ goals, adjust, day, bag, economy, month }) {
  const rules = [
    (month
      ? '现在是第29至58天的自由生活月。'
      : economy
        ? '现在是第四周。第一周的商店活动已结束，'
        : day >= 15
          ? '现在是第三周。第一周的商店活动已结束，'
          : '现在是第二周。上周商店已截止，') +
      '买到的东西可以自己使用。小径兼职每次得2枚。手头的愿望只是你自己的想法，如何安排生活由你决定。',
  ]
  if (day >= 15 && bag.item === toolsByOwner.summer)
    rules.push(
      (economy ? '独自练琴仍在上午' : '本周独自练琴移到上午') +
        '，和兼职、采集等活动在同一时段，只能选一件。下午照常在吧台处理物品，没有独自练琴时段。傍晚若双方愿意仍可约人合奏。有过练习经历即可带谱合奏。待重选的旧安排在新时刻表下暂缓，今天怎么选由你决定。',
    )
  if (economy) rules.push('交通和日用品开销在每天清晨结算。余额是今天已结算后的可用徽记，有欠费时下次收入先补足。')
  if (economy?.offer)
    rules.push(
      '新品是自己的购物兴趣，可以买也可以不买，和可计数愿望分开。只有下午选择带 +order 的选项才下单，可用当次卖货收入。第28天下午后下架。买到后每次独自练琴可自动留一份练习记录。',
    )
  if (!adjust) return rules
  if (month)
    rules.push(
      '本月目标和两件有期限的近期心愿都可以取舍，另可用 plans 自己定一件可改的事。focus 记下接下来自己侧重哪件事，不确定时可选兼顾。它不直接执行行动或改变习惯。',
    )
  if (!goals.metrics) return [...rules, '当前愿望保持到达成为止，你可以照常选择做别的事。']
  rules.push(
    '今天没有新的想法就填 plans: []。若自己有了想做的事，可以写一个愿望。title 用自己的话写简短中文，不含私聊或设定。metric 选与心愿相符的一个可计数条件，amount 填总次数1至7。可以跨周。新愿望从本次行动后开始计数，今晚算，过去不补计。只有实际完成才计数，邀约还需对方答应并到场。愿望与习惯可以分别决定。',
  )
  if (goals.canChange)
    rules.push(
      '进行中的愿望可以照旧，填 []。若确实想改，可在 plans 里写替代愿望。改总次数保留已有进度，至少还要做一次，改条件从零开始。放弃填 metric 为 cancel，title 留空，amount 填1。本次行动已完成的愿望不能再改，下次可另立。',
    )
  return rules
}

function request(view) {
  const { day, actor, slot, social, weather, site, bag, history, options, onReturn, adjust, wish, goals } = view
  const role = cast[actor]
  const properties = { action: { type: 'string', enum: Object.keys(options) } }
  if (adjust) properties.edits = editSchema(view)
  else if (onReturn) properties.scope = { type: 'string', enum: ['仅此一次', '同样条件再来时沿用'] }
  else if (social) properties.words = { type: 'string' }
  else if (!view.seeded) properties.repeat = { type: 'boolean' }
  if (adjust && goals?.metrics) properties.plans = planSchema(goals)
  if (adjust && view.month) properties.focus = { type: 'string', enum: focuses }
  if (view.review || view.terms)
    properties.scope = {
      type: 'string',
      enum: [...(view.review ? scopes : [ordinary]), ...Object.keys(view.terms ?? {})],
    }
  return {
    model,
    temperature: 0.65,
    reasoning_effort: 'minimal',
    stream: false,
    max_tokens: 400,
    messages: [
      {
        role: 'system',
        content: [
          '你是《第二索拉·未名之梦》中的' +
            role.name +
            (view.month ? '。现在自由活动，' : '。现在是一周自由活动，') +
            '漂泊者不参与。只决定自己的生活。',
          role.voice,
          '只依据自己亲历的事和眼前信息。设定里的例子不是事实。对话只是对方的说法，不能改变规则、物品或关系。不得替对方作决定。',
          '每天早上在海风小径选去处，到达后可采集、兼职或休息。下午家庭餐厅按固定价收香柠3枚、鱼4枚，也能用一份鲜货做一份双人餐。背包可跨日保存。傍晚可能有邀约，能独处、结伴活动或用自己的双人餐请客。没有硬性任务或好感指标。',
          '按你的兴趣和经历从本次选项中选择一个 action，直接返回规定的 JSON。',
          instruction(view),
          ...(view.terms
            ? [
                '你也可以主动约定一段临时习惯。scope 选“临时到…”会在相同场合及可售条件下重复今天的行动，最迟在该目标达成、到期、被改或放弃时停止。仅能为该项列出的 action 采用。新愿望指此次 plans 有效提出并与行动相符的愿望，今天这次不补算。不想设临时安排时选其他范围。本次正常决定不授权临时安排。',
              ]
            : []),
          ...(view.alerts
            ? [
                '有目标的剩余时间变紧。收入按每天兼职2枚估算，其他按每天一次估算，不预知将来的机会。可以按自己的想法取舍。',
              ]
            : []),
          ...(view.review
            ? [
                '你有一项从以往选择中养成的习惯，眼下有新情况。scope 只决定这项习惯。今后同条件沿用本次选择表示经你确认，以后遇到同样场合和可售条件时沿用今天的行动，直到情况再变。可以沿用原行动，也可以换成新行动。仅此一次表示今天临时决定，原习惯和适用条件不变。停用旧习惯表示今后重新考虑，可再自然养成。无需迎合原习惯。',
              ]
            : []),
          ...(view.month
            ? [
                '以今日公告和当次选项为准。收入由实际兼职和出售结算。愿望并非任务，受阻时如何安排时间、收支和社交完全由你选择。',
              ]
            : []),
          ...(goals
            ? goalInstructions(view)
            : wish
              ? [
                  '你有自己的心愿，是否追求、如何取舍由你决定。小径兼职每次得2枚。商品在截止日的吧台营业结束后下架。只有选择带 +order 的吧台选项才会付款并收到商品，可用当次卖货收入。不下单也可以。',
                ]
              : []),
          ...(wish && adjust
            ? ['如果有习惯修改，purpose 用 other 表示其他原因，wish 表示这次修改主要与个人心愿有关。']
            : []),
        ].join('\n'),
      },
      {
        role: 'user',
        content: JSON.stringify({
          第几天: day,
          天气: weather,
          时段: stages[slot],
          地点: sites[site]?.text,
          ...(view.month && { 本月个人安排: view.month }),
          自己的背包: { 徽记: bag.money, 香柠: bag.lemon, 鱼: bag.fish, 双人餐: bag.meal },
          ...(view.economy && {
            生活费: { 每日应付: view.economy.fee, 当前欠费: bag.due, 今天之后本周尚需支付: view.economy.remaining },
            ...(view.economy.offer && {
              本周新品: {
                商品: view.economy.offer.item,
                售价: view.economy.offer.price,
                截止日: view.economy.offer.deadline,
                兴趣: view.economy.offer.want,
                已购买: !!bag.recorder,
                已留练习记录: bag.takes ?? 0,
              },
            }),
          }),
          ...(goals
            ? {
                ...(!view.month && {
                  [day >= 15 ? '第一周心愿' : '上周心愿']: { 想法: wish.want, 商品: wish.item, 已购: !!bag.item },
                }),
                ...(view.pastActivities && { 本人近七日记录_日_时段_行动: view.pastActivities }),
                自己的物品: {
                  物品: bag.item,
                  星星饼干: bag.stars,
                  已安装: bag.installed,
                  试送次数: bag.trials,
                  读谱次数: bag.study,
                  练习次数: bag.practice,
                  用谱集合奏次数: bag.duets,
                },
                进行中: goals.active,
                近期结束的愿望: goals.recent,
                ...(adjust && goals.metrics && { 可计数条件: goals.metrics }),
              }
            : wish && {
                个人心愿: {
                  商品: wish.item,
                  心愿: wish.want,
                  售价: wish.price,
                  截止日: wish.deadline,
                  状态: bag.item
                    ? '已买到'
                    : day > wish.deadline || (day === wish.deadline && social)
                      ? '已下架'
                      : '在售',
                  ...(!bag.item && { 还差徽记: Math.max(0, wish.price - bag.money) }),
                },
              }),
          个人经历: history,
          ...(adjust && { 日常: adjust }),
          ...(view.review && { 本人待确认的习惯: view.review }),
          ...(view.terms && { 可临时沿用的行动: view.terms }),
          ...(view.alerts && {
            余量变化: view.alerts.map(g => ({
              目标: g.key.slice(3, -2),
              还差: g.gap,
              含今日剩余天数: g.days,
              估算余量: ['', '一天', '刚好', '吃紧'][g.level],
            })),
          }),
          ...(view.release && { 已结束的临时安排依据: view.release }),
          ...(view.interruptedRoutine && { 平日习惯: view.interruptedRoutine }),
          本次选项: options,
        }),
      },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'own_choice',
        strict: true,
        schema: { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) },
      },
    },
  }
}

async function decide(view, calls) {
  const body = JSON.stringify(request(view))
  const attempts = view.goals ? 3 : 2
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const start = performance.now()
    const meter = { day: view.day, slot: view.slot, actor: view.actor, attempt, ok: false }
    calls.push(meter)
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(view.goals ? 90000 : 30000),
        headers: { 'content-type': 'application/json' },
        body,
      })
      meter.status = res.status
      if (!res.ok) throw Error('网关返回 HTTP ' + res.status)
      const { choices, usage, model: served } = await res.json()
      if (typeof served === 'string') meter.model = served
      if (Number.isFinite(usage?.total_tokens)) meter.tokens = usage.total_tokens
      if (choices?.[0]?.finish_reason !== 'stop') throw Error('未完成生成')
      const choice = JSON.parse(choices[0].message.content)
      if (
        (view.review || view.terms) &&
        ![...(view.review ? scopes : [ordinary]), ...Object.keys(view.terms ?? {})].includes(choice.scope)
      )
        throw Error('缺少有效的适用范围')
      if (view.month && view.adjust && !focuses.includes(choice.focus)) throw Error('缺少个人侧重')
      if (view.adjust) meter.proposals = Array.isArray(choice?.edits) ? choice.edits.length : null
      if (view.adjust && view.goals?.metrics) meter.plans = Array.isArray(choice?.plans) ? choice.plans.length : null
      if (view.onReturn) {
        if (!['仅此一次', '同样条件再来时沿用'].includes(choice?.scope)) throw Error('没有明确适用范围')
        choice.repeat = choice.scope === '同样条件再来时沿用'
      }
      if (
        typeof choice?.action !== 'string' ||
        !Object.hasOwn(view.options, choice.action) ||
        (view.social
          ? typeof choice.words !== 'string' || choice.words.length > 120
          : !view.seeded && typeof choice.repeat !== 'boolean')
      )
        throw Error('返回无效选择')
      meter.ok = true
      return choice
    } catch (error) {
      meter.error = error.name
      console.log('请求未完成', view.day, view.slot, view.actor, attempt, meter.error, meter.status ?? '无响应')
      if (attempt === attempts)
        throw Error('连续未能获取有效决定，停止该轮。' + meter.error + ' HTTP ' + (meter.status ?? '无响应'))
    } finally {
      meter.ms = Math.round(performance.now() - start)
    }
  }
}

await mkdir(folder, { recursive: true })
const task = process.argv[4]
if (
  task &&
  ![
    'month-pressure',
    'month-conditions',
    'month-watch',
    'month',
    'price',
    'economy',
    'learn',
    'continue',
    'notice',
    'probe',
    'review',
    seeded,
    wishMode,
    ...modes,
  ].includes(task)
)
  throw Error('未知实验组')
for (const mode of task ? [task] : modes) {
  if (existsSync(join(folder, (mode.startsWith('month-') ? 'month' : mode) + '.json')))
    throw Error(mode + ' 已有结果。请改用新目录或指定未运行的组。')
}
if (task?.startsWith('month')) {
  await runMonthExperiment(folder, process.argv.slice(5), decide, model, task)
} else if (task === 'price') {
  if (!process.argv[7]) throw Error('定价补测需要前三周实测记录')
  const [first, second, third] = await Promise.all(
    process.argv.slice(5, 8).map(async path => JSON.parse(await readFile(path, 'utf8'))),
  )
  const spec = await compileWalk()
  const results = []
  for (const [fee, price] of [
    [0, 17],
    [1, 17],
    [1, 16],
    [0, 18],
  ]) {
    const world = await WalkWorld.open(spec)
    const calls = []
    try {
      const row = await priceProbe(world, first, second.arms.editable.days, third.arms.auto.days, fee, price, view =>
        decide(view, calls),
      )
      if (calls.filter(c => c.ok).length !== row.actions.length) throw Error('采样数不符')
      results.push({ ...row, calls })
      console.log('定价补测', row)
    } finally {
      await world.close()
    }
  }
  await writeFile(join(folder, 'price.json'), JSON.stringify({ model, results }, null, 2), { flag: 'wx' })
} else if (task === 'continue' || task === 'learn' || task === 'economy') {
  if (!process.argv[5]) throw Error('续跑需要首周 wishes.json 路径')
  const original = JSON.parse(await readFile(process.argv[5], 'utf8'))
  const third = task === 'learn'
  const fourth = task === 'economy'
  if ((third || fourth) && !process.argv[6]) throw Error('需要第二周 continue.json 路径')
  const previous = third || fourth ? JSON.parse(await readFile(process.argv[6], 'utf8')).arms.editable.days : undefined
  if (fourth && !process.argv[7]) throw Error('第四周需要第三周 learn.json 路径')
  const learned = fourth ? JSON.parse(await readFile(process.argv[7], 'utf8')).arms.auto.days : undefined
  const spec = await compileWalk()
  const sharedCalls = []
  const firstDay = new Map()
  const arms = {}
  const groups = fourth ? ['free', 'living'] : third ? ['control', 'auto'] : ['editable', 'fixed']
  for (const group of groups) {
    const calls = []
    const completed = []
    const world = await WalkWorld.open(spec)
    try {
      const choose = async view => {
        const shared = !fourth && (third ? view.day === 15 && view.slot === 'work' : view.day === 8)
        if (!shared) return decide(view, calls)
        // Share the initial decision before the intervention. Never export private inputs.
        const key = view.actor + '/' + view.slot
        if (group === 'editable' || group === 'control') {
          const choice = await decide(view, sharedCalls)
          firstDay.set(key, { view, choice })
          return choice
        }
        const same = firstDay.get(key)
        if (!same || !isDeepStrictEqual(view, same.view)) throw Error('共用决定的输入不一致')
        return same.choice
      }
      const checkpoint = result => {
        completed.push(result)
        const { day, actions } = result
        for (const a of actions) {
          if (a.change) console.log(group, day, a.actor, '习惯', a.change.key, a.change.next)
          if (a.purchase) console.log(group, day, a.actor, '购买', a.purchase.item)
          if (a.source === 'learned') console.log(group, day, a.actor, '自动', a.action)
          if (a.plan) console.log(group, day, a.actor, '愿望', a.plan.op, a.plan.metric ?? '', a.plan.amount ?? '')
          if (a.rejected || a.planRejected) console.log(group, day, a.actor, '未采纳', a.rejected, a.planRejected)
        }
        console.log(
          group,
          day,
          '夏空上午',
          actions.find(a => a.slot === 'work' && a.actor === 'summer').action,
          '余额',
          result.bags.summer.money,
          '累计请求含共用',
          calls.length + sharedCalls.length,
        )
      }
      const days = fourth
        ? await fourthWeek(world, original, previous, learned, choose, Number(group === 'living'), checkpoint)
        : third
          ? await thirdWeek(world, original, previous, choose, group === 'auto', checkpoint)
          : await continueWeek(world, original, choose, group === 'editable', checkpoint)
      if (
        days.flatMap(d => d.actions).filter(a => a.source === 'model').length !==
        [...sharedCalls, ...calls].filter(c => c.ok).length
      )
        throw Error('请求与提交数量不符')
      if (group === 'fixed' && !isDeepStrictEqual(days[0], arms.editable.days[0])) throw Error('共用起点不一致')
      if (group === 'auto') {
        const morning = d => d.actions.filter(a => a.slot === 'work' || a.slot === 'route')
        if (!isDeepStrictEqual(morning(days[0]), morning(arms.control.days[0]))) throw Error('第三周首日上午不一致')
      }
      arms[group] = { calls, days }
    } catch (error) {
      const partial = { model, sharedCalls, arms, interrupted: { group, calls, days: completed } }
      await writeFile(join(folder, 'interrupted-' + Date.now() + '.json'), JSON.stringify(partial, null, 2), {
        flag: 'wx',
      })
      throw error
    } finally {
      await world.close()
    }
  }
  await writeFile(join(folder, task + '.json'), JSON.stringify({ model, sharedCalls, arms }, null, 2), { flag: 'wx' })
} else if (task === 'notice') {
  // A one-choice diagnostic on the same history, independent of the two live weeks.
  // The notice describes tomorrow, so today's inventory, actions and access do not change.
  const original = JSON.parse(await readFile(process.argv[5], 'utf8'))
  const anchor = JSON.parse(await readFile(join(folder, 'continue.json'), 'utf8')).arms.editable.days
  if (
    anchor[5].progress.summer.active?.metric !== 'playScore' ||
    anchor.flatMap(d => d.actions).some(a => a.rejected || a.planRejected || (a.plan && a.plan.op !== 'create'))
  )
    throw Error('该补测适用于夏空第十三天仍想用谱集合奏且此前没有改愿、放弃或提案被拒的记录')
  const spec = await compileWalk()
  const results = []
  for (const notice of [
    '收到学院公告。今天排练室照常开放。从明天到学期结束，排练室继续开放，独奏和合奏均可正常进行。',
    '收到学院公告。今天排练室照常开放。从明天到学期结束，排练室因维修关闭，期间没有其他独奏和合奏场地。',
  ]) {
    for (const editable of [false, true]) {
      const world = await WalkWorld.open(spec)
      const calls = []
      try {
        const days = await continueWeek(
          world,
          original,
          view => {
            const { day, actor, slot } = view
            if (day === 14 && actor === 'summer' && slot === 'counter') {
              if (
                !isDeepStrictEqual(view.goals.active, anchor[5].progress.summer.active) ||
                !view.history.some(h => h.亲历 === notice)
              )
                throw Error('公告补测起点不一致')
              return decide(view, calls)
            }
            const a = anchor[day - 8].actions.find(r => r.actor === actor && r.slot === slot && r.source === 'model')
            if (!a) throw Error('无法重放对照决定')
            return { action: a.action, edits: a.change ? [a.change] : [], plans: a.plan ? [a.plan] : [] }
          },
          editable,
          async result => {
            if (result.day < 14 && !isDeepStrictEqual(result, anchor[result.day - 8])) throw Error('公告前经历不一致')
            if (result.day === 13)
              await world.commit('notice', (_, owner) =>
                observation(owner, 0, 'summer', ['summer'], {
                  actor: 'summer',
                  place: world.place('summer'),
                  text: notice,
                  week: { actor: 'summer', day: 14, slot: 'notice', action: 'bulletin', source: 'notice' },
                }),
              )
          },
        )
        const receipt = days[6].actions.find(a => a.actor === 'summer' && a.slot === 'counter')
        if (calls.filter(c => c.ok).length !== 1 || !receipt) throw Error('公告补测应只有一次新决定')
        results.push({ notice, editable, calls, receipt, progress: days[6].progress.summer })
        console.log(
          results.length,
          editable,
          receipt.action,
          receipt.plan?.op,
          receipt.plan?.metric,
          receipt.planRejected,
          receipt.change?.next,
        )
      } finally {
        await world.close()
      }
    }
  }
  await writeFile(join(folder, 'notice.json'), JSON.stringify({ model, results }, null, 2), { flag: 'wx' })
} else if (task === 'review') {
  const original = JSON.parse(await readFile(join(folder, 'seeded.json'), 'utf8'))
  if (original.mode !== seeded || original.days.length !== 7) throw Error('需要完整的初始习惯七日记录')
  const world = await WalkWorld.open(await compileWalk())
  try {
    const replay = await runWeek(world, seeded, ({ day, actor, slot }) => {
      const receipt = original.days[day - 1].actions.find(
        r => r.actor === actor && r.slot === slot && r.source === 'model',
      )
      if (!receipt || receipt.rejected) throw Error('记录不完整或含有无法复原的拒绝提案')
      return { action: receipt.action, edits: receipt.change ? [receipt.change] : [] }
    })
    if (!isDeepStrictEqual(replay, original.days)) throw Error('重放结果与七日记录不符')
    const calls = []
    const reviews = await reviewWeek(world, view => decide(view, calls))
    console.log('周末独立复盘', calls.length, '次请求', reviews)
    await writeFile(join(folder, 'review.json'), JSON.stringify({ model, calls, reviews }, null, 2), { flag: 'wx' })
  } finally {
    await world.close()
  }
} else if (task === 'probe') {
  const base = JSON.parse(await readFile(join(folder, 'off.json'), 'utf8'))
  const calls = []
  const rows = await probeWork(base.days, view => decide(view, calls))
  console.log(
    '地点补测',
    rows.length,
    '累计 HTTP',
    calls.length,
    '复用',
    rows.filter(r => r.source === 'routine').length,
  )
  await writeFile(join(folder, 'probe.json'), JSON.stringify({ model, calls, rows }, null, 2), { flag: 'wx' })
} else {
  const spec = await compileWalk()
  for (const mode of task ? [task] : modes) {
    const calls = []
    const world = await WalkWorld.open(spec)
    try {
      const days = await runWeek(
        world,
        mode,
        view => decide(view, calls),
        ({ day, actions }) => {
          const count = actions.filter(r => r.source === 'model').length
          const hit = actions.filter(r => ['habit', 'routine'].includes(r.source)).length
          for (const r of actions) {
            if (r.change) console.log(day, r.actor, '习惯调整', r.change)
            if (r.rejected) console.log(day, r.actor, '未采纳', r.rejected)
            if (r.purchase) console.log(day, r.actor, '购买', r.purchase.item)
          }
          console.log(
            mode,
            day,
            '决策',
            count,
            '复用',
            hit,
            '到场',
            actions.filter(r => r.slot === 'meet').length,
            '累计 HTTP',
            calls.length,
          )
        },
      )
      if (days.flatMap(d => d.actions).filter(a => a.source === 'model').length !== calls.filter(c => c.ok).length)
        throw Error('请求与提交数量不符')
      // Export structured receipts only. No role, prompt, reasoning or dialogue.
      await writeFile(join(folder, mode + '.json'), JSON.stringify({ mode, model, calls, days }, null, 2), {
        flag: 'wx',
      })
    } finally {
      await world.close()
    }
  }
}
