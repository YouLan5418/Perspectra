// Discrete time experiment. Only the event log holds completed choices and property.
import { names } from './encounters.js'
import { landmark, sites } from './sites.mjs'
import { observation } from './world.mjs'
import { saleCondition } from './goal-wake.mjs'
import { conflicts, objectives, ordinary, pressureLevels, temporary, termMenu, termReceipt } from './month-pressure.mjs'
import { isDeepStrictEqual } from 'node:util'
import { available, conditions, focuses, monthlyOpening, monthProgress, monthView, reconsider } from './month.mjs'
import {
  aspirations,
  itemActions,
  meetingActions,
  meetingSites,
  meetingText,
  planMenu,
  planResult,
  toolsByOwner,
} from './week-progress.mjs'
import {
  adjustmentMenu,
  adjustmentResult,
  eventRef,
  learnedChoice,
  openHabits,
  personalWish,
  preferences,
  scopes,
  usualChoice,
  workKey,
} from './week-habits.mjs'

export const actors = ['abu', 'chisa', 'summer']
export const modes = ['off', 'route', 'life', 'return']
export const seeded = 'seeded'
export const wishMode = 'wishes'
const wishes = {
  abu: { item: toolsByOwner.abu, price: 15, deadline: 7, want: '想亲手烤一盒星星饼干，和朋友们分享。' },
  chisa: { item: toolsByOwner.chisa, price: 15, deadline: 7, want: '想让送餐宝穿过餐厅时也能安安静静。' },
  summer: {
    item: toolsByOwner.summer,
    price: 15,
    deadline: 7,
    want: '很想收藏这本限定谱集，排练时试试里面的新曲子。',
  },
}
const recorder = {
  item: '海风便携录音笔',
  price: 17,
  deadline: 28,
  want: '有点想把自己的练琴过程录下来，回去听听哪里还能改进。',
}
const rainy = day => day % 7 === 4
const weather = day => (rainy(day) ? '阵雨，栈桥封闭' : '晴')
const numbered = r => ({ 编号: eventRef(r.week), 日: r.week.day, 当事人: names[r.actor], 亲历: r.text })
const reviewReasons = {
  pressure: '有目标的时间余量变少了',
  period: '近期目标换期',
  event: '公告中的情况有变',
  sale: '可出售的鲜货有变化',
  harvest: '今天上午的收获与原来不同',
  economy: '手头徽记不够再付一天生活费',
  goalEnd: '之前的目标已结束',
  fulfilled: '个人愿望已实现',
  goal: '个人愿望有变化',
}
const effects = {
  pick: { lemon: 1 },
  fish: { fish: 1 },
  shift: { money: 2 },
  sellLemon: { lemon: -1, money: 3 },
  sellFish: { fish: -1, money: 4 },
  cookLemon: { lemon: -1, meal: 1 },
  cookFish: { fish: -1, meal: 1 },
  buy: { money: -5, meal: 1 },
  eat: { meal: -1 },
  share: { meal: -1 },
  bakeStars: { money: -2, stars: 1 },
  shareStars: { stars: -1 },
  install: { installed: 1 },
  trial: { trials: 1 },
  practice: { practice: 1 },
  study: { study: 1 },
  playScore: { duets: 1 },
}

function own(world, actor) {
  return world.history['character:' + actor].filter(r => r.week)
}
function recent(log, day) {
  if (day >= 29) {
    const old = log.filter(r => r.week.other && r.week.day < day - 1).slice(-6)
    return [...old, ...log.filter(r => r.week.day >= day - 1)]
  }
  return log.filter(r => r.week.other || r.week.day >= day - 1)
}
function preference(world, actor, slot, site, day) {
  return usualChoice(world, actor, slot, site, weather(day), day > 1 && weather(day) !== weather(day - 1))
}
// A private daily receipt supplies the day's charge and offer. An outstanding
// charge is settled from the next income before any discretionary purchase.
async function openDay(world, day, fee, stock = recorder) {
  await world.commit('living', (_, owner) =>
    actors.flatMap((actor, index) => {
      const log = own(world, actor)
      if (log.some(r => r.week.day === day)) throw Error('当日已经开始')
      const bag = balance(log, actor)
      const paid = Math.min(fee, bag.money)
      const offer = actor === 'summer' && day === 22 ? stock : undefined
      return observation(owner, index, actor, [actor], {
        actor,
        place: world.place(actor),
        text:
          (fee ? '今日交通与日用品费应付' + fee + '枚，实付' + paid + '枚。' : '今日交通与日用品免费。') +
          (offer ? '商店上新了' + offer.item + '，' + offer.price + '枚。' : ''),
        week: {
          actor,
          day,
          slot: 'living',
          source: 'rule',
          action: 'living',
          fee,
          paid,
          ...(offer && { offer }),
          ...(day >= 29 && monthlyOpening(day, actor)),
        },
      })
    }),
  )
}
function market(log, day) {
  const { fee } = log.findLast(r => r.week.slot === 'living').week
  if (day >= 29) return { fee }
  const offer = log.find(r => r.week.offer)?.week.offer
  return { fee, remaining: (28 - day) * fee, ...(offer && { offer }) }
}
function balance(log, actor) {
  const bag = { money: 2, lemon: 0, fish: 0, meal: 0 }
  for (const { week: r } of log) {
    if (r.actor !== actor) continue
    if (r.slot === 'living') {
      if (r.paid !== Math.min(bag.money, r.fee)) throw Error('生活费与余额不符')
      bag.money -= r.paid
      bag.due = (bag.due ?? 0) + r.fee - r.paid
    }
    for (const [k, delta] of Object.entries(effects[r.action] ?? {})) {
      bag[k] = (bag[k] ?? 0) + delta
      if (bag[k] < 0) throw Error('库存不足')
    }
    if (bag.due && bag.money) {
      const repay = Math.min(bag.money, bag.due)
      bag.due -= repay
      bag.money -= repay
    }
    if (r.action === 'practice' && bag.recorder) bag.takes = (bag.takes ?? 0) + 1
    if (r.purchase) {
      const key = r.purchase.item === recorder.item ? 'recorder' : 'item'
      if (bag[key] || r.day > r.purchase.deadline || bag.money < r.purchase.price) throw Error('订单无法结算')
      bag.money -= r.purchase.price
      bag[key] = r.purchase.item
    }
  }
  return bag
}
function spot(world, actor, site) {
  return world.facts.location('character:' + actor) === landmark(site)
}

// Order after the chosen counter action, including a sale made on the final day.
// One legal selection and one atomic receipt cover both operations.
const orderSuffix = '+order'
function menu(slot, day, site, bag, actor, wish) {
  return available(day, slot, baseMenu(slot, day, site, bag, actor, wish))
}
function baseMenu(slot, day, site, bag, actor, wish) {
  switch (slot) {
    case 'route':
      return { lemons: '香柠树，可采摘', ...(!rainy(day) && { jetty: '栈桥，可钓鱼' }), seat: '留在长椅' }
    case 'work':
      return {
        ...(site === 'lemons' && { pick: '采一份香柠' }),
        ...(site === 'jetty' && !rainy(day) && { fish: '钓一条鱼' }),
        ...(day > 7 && site === 'seat' && bag.item === toolsByOwner.summer && { study: '用自己的谱集在长椅读谱' }),
        shift: '在小径帮忙，赚2枚',
        ...(day >= 15 &&
          bag.item === toolsByOwner.summer && {
            practice: '带自己的《海风小品》去排练室独自练琴一次' + (bag.recorder ? '，用录音笔留一份练习记录' : ''),
          }),
        rest: '休息',
      }
    case 'counter': {
      const options = {
        ...(bag.lemon && { sellLemon: '卖1香柠，收3枚', cookLemon: '用1香柠做一份双人点心' }),
        ...(bag.fish && { sellFish: '卖1鱼，收4枚', cookFish: '用1鱼做一份双人便当' }),
        ...(bag.money >= 5 && { buy: '花5枚买一份双人餐' }),
        ...(bag.meal && { eat: '自己吃一份' }),
        keep: '存着，暂不交易',
        ...(day > 7 && !(day >= 15 && bag.item === toolsByOwner.summer) && itemActions(bag)),
      }
      if (wish && !(day >= 22 ? bag.recorder : bag.item) && day <= wish.deadline) {
        for (const [action, text] of Object.entries(options)) {
          const after = bag.money + (effects[action]?.money ?? 0) - (bag.due ?? 0)
          if (after < wish.price) continue
          options[action + orderSuffix] =
            (action === 'keep' ? '' : text + '，再') + '支付' + wish.price + '枚买下' + wish.item
        }
      }
      return options
    }
    case 'invite': {
      const options = { pass: '今晚自己过' }
      for (const other of actors.filter(id => id !== actor)) {
        const ask = '约' + names[other]
        options[other + ':piano'] = ask + '去排练室合奏'
        if ([actor, other].includes('abu')) options[other + ':album'] = ask + '去阿布家看相册'
        if (bag.meal) options[other + ':cake'] = ask + '在餐厅一起吃，赴约时由我提供一份双人餐'
        if (day > 7 && bag.stars) options[other + ':stars'] = ask + '去餐厅分享我烤的一盘星星饼干'
        if (day > 7 && bag.item === toolsByOwner.summer && bag.practice)
          options[other + ':score'] = ask + '去排练室用我的《海风小品》合奏'
      }
      return options
    }
    case 'reply':
      return { accept: '答应并赴约', decline: '婉拒' }
    default:
      throw Error('未知时段')
  }
}

// Only the addressed pair can recall the offer, response or a completed meeting.
async function record(world, row, text, words = '', edits, proposal, editable, focus) {
  const { actor, other, slot, day, action, site } = row
  const audience = other ? [actor, other] : [actor]
  await world.commit('week', (_, owner) => {
    const log = own(world, actor)
    const wish = day >= 22 ? market(log, day).offer : personalWish(world, actor)
    const bag = balance(log, actor)
    if (log.some(r => r.week.day === day && r.week.slot === slot)) return
    if (slot === 'meet') {
      const [offer, reply] = log.slice(-2).map(r => r.week)
      const activity = offer?.action.split(':')[1]
      if (
        !offer ||
        !reply ||
        offer.slot !== 'invite' ||
        offer.day !== day ||
        offer.actor !== actor ||
        offer.action !== other + ':' + activity ||
        !Object.hasOwn(menu('invite', day, 'drink', bag, actor, wish), offer.action) ||
        meetingSites[activity] !== site ||
        reply.day !== day ||
        reply.slot !== 'reply' ||
        reply.actor !== other ||
        reply.other !== actor ||
        reply.action !== 'accept' ||
        !audience.every(id => spot(world, id, site)) ||
        action !== meetingActions[activity]
      )
        return
    } else {
      if (!Object.hasOwn(menu(slot, day, row.from ?? site, bag, actor, wish), action)) return
      if (slot === 'work' && day >= 15) {
        const route = log.at(-1)?.week
        if (
          route?.slot !== 'route' ||
          route.day !== day ||
          route.action !== (row.from ?? site) ||
          site !== (action === 'practice' ? 'piano' : route.action)
        )
          return
      }
      if (slot === 'route' && !spot(world, actor, action)) return
      if (slot === 'counter' && site !== (action === 'practice' ? 'piano' : 'drink')) return
      if ((slot === 'work' || slot === 'counter') && !spot(world, actor, site)) return
      if (slot === 'reply') {
        const offer = log.at(-1)?.week
        if (offer?.slot !== 'invite' || offer.day !== day || offer.other !== actor || offer.actor !== other) return
      }
    }
    let receipt = row
    if (slot === 'counter' && action.endsWith(orderSuffix)) {
      const { item, price, deadline } = wish
      receipt = { ...row, action: action.slice(0, -orderSuffix.length), purchase: { item, price, deadline } }
    }
    balance([...log, { week: receipt }], actor)
    // A private preference and the valid counter action share one receipt. The edit never
    // changes today's choice, and an invalid edit cannot veto a valid transaction.
    const update =
      slot === 'counter' && edits !== undefined
        ? adjustmentResult(
            world,
            actor,
            edits,
            recent(log, day),
            day > 7 && bag.item === toolsByOwner.summer,
            day >= 15 && bag.item === toolsByOwner.summer,
          )
        : {}
    const plan = slot === 'counter' && day > 7 ? planResult(log, actor, bag, editable, receipt, proposal) : {}
    const bound = row.scope?.startsWith('临时到')
      ? termReceipt(
          row.scope,
          objectives(monthProgress(log, actor, day), aspirations(log, actor).active),
          action,
          day,
          plan.plan,
        )
      : {}
    return observation(owner, 0, actor, audience, {
      actor,
      place: world.place(actor),
      text,
      week: {
        ...receipt,
        ...update,
        ...plan,
        ...bound,
        ...(day >= 29 && slot === 'counter' && focuses.includes(focus) && { focus }),
      },
      words,
    })
  })
}

// Both the old repeat experiments and the seeded schedule use the same route
// check. A missing route never invents a visit. A stay is explicit in seeded.
function routine(world, mode, actor, day, slot, site, options, log, competing, alerts) {
  let action, pref
  const changed = day > 1 && weather(day) !== weather(day - 1)
  if (mode === seeded) {
    if (slot !== 'route' && slot !== 'work') return {}
    pref = preference(world, actor, slot, site, day)
    if (slot === 'work' && competing && (!pref || pref.since < 15)) return { wake: 'timetable' }
    action = pref?.action
  } else {
    if (mode !== 'life' && mode !== 'return' && !(mode === 'route' && slot === 'route')) return {}
    const onReturn = mode === 'return' && slot === 'work'
    const last = log.findLast(
      ({ week: r }) =>
        r.slot === slot && (onReturn ? r.site === site && weather(r.day) === weather(day) : r.day === day - 1),
    )?.week
    if (!last?.repeat) return {}
    if (last.site === site) action = last.action
  }
  if (slot === 'route' && changed) return { wake: 'weather' }
  if (!action || !Object.hasOwn(options, action)) return { wake: 'conditions' }
  if (conflicts(alerts, action)) return { wake: 'pressure', interruptedRoutine: action }
  const choice = { action, repeat: true, options, ...(pref && { preference: { key: pref.key, since: pref.since } }) }
  if (slot !== 'route' || (pref && action === 'seat')) return { choice: { ...choice, source: 'routine' } }
  const leg = world.usual(actor, 'seat')
  if (leg?.to !== action || !spot(world, actor, 'seat')) return { wake: 'noRoute' }
  return { choice: { ...choice, source: 'habit', version: leg.version } }
}

// A wish is scoped to its owner. The same seeded schedule controls both runs.
async function propose(world, mode, decide, day, actor, slot, site, editable, learn, watch, sale, alerts) {
  const log = own(world, actor)
  const bag = balance(log, actor)
  const wish = personalWish(world, actor)
  const economy = day >= 22 ? market(log, day) : undefined
  const options = menu(slot, day, site, bag, actor, economy ? economy.offer : wish)
  const onReturn = mode === 'return' && slot === 'work'
  const social = ['invite', 'reply'].includes(slot)
  const adjust = mode === seeded && slot === 'counter'
  const competing = day >= 15 && bag.item === toolsByOwner.summer
  const condition = slot === 'work' && day >= 15 ? workKey(site, weather(day)) : undefined
  const canLearn = learn && (slot === 'work' || slot === 'counter')
  const month = watch && (alerts || canLearn) && monthProgress(log, actor, day)
  const wishesNow = (alerts || canLearn) && aspirations(log, actor)
  const goalsNow = alerts && objectives(month, wishesNow.active)
  const term = goalsNow && temporary(log, actor, slot, condition, goalsNow, options, sale)
  // A one-off order always needs the owner. Neither prices nor an expense
  // can select an activity for the character.
  const moneyWake =
    economy &&
    (slot === 'work' || slot === 'counter') &&
    ((economy.offer &&
      (day === 22 ||
        (!bag.recorder && day === economy.offer.deadline) ||
        log.some(r => r.week.day === day - 1 && r.week.purchase) ||
        (slot === 'counter' && Object.keys(options).some(k => k.endsWith(orderSuffix))))) ||
      (economy.fee > 0 && bag.money < economy.fee))
  const wakeRule = reconsider(log, actor, day, slot) ?? (moneyWake ? 'economy' : undefined)
  const fallback =
    social || term || wakeRule ? {} : routine(world, mode, actor, day, slot, site, options, log, competing, alerts)
  if (fallback.choice) return fallback.choice
  const { interruptedRoutine } = fallback

  // The first reason to reconsider wins, regardless of the candidate's source.
  function continuation() {
    if (!canLearn || (wakeRule && !watch?.conditional)) return
    if (term?.release || term?.unavailable) return
    const pref = condition && preferences(world, actor)[condition]
    if (!term && pref && (pref.action === 'ask' || (watch?.conditional && (!competing || pref.since >= 15)))) return
    const counter = sale && {
      ...sale,
      // D8–28 receipts have no menu. Reconstruct the owner's pre-transaction inventory.
      past(r) {
        const index = log.findIndex(entry => entry.week === r)
        if (index < 0 || r.day >= 29) throw Error('缺少形成习惯时的柜台条件')
        return saleCondition(menu(slot, r.day, site, balance(log.slice(0, index), actor), actor))
      },
    }
    const candidate =
      term || learnedChoice(log, actor, slot, condition, options, wishesNow, watch?.conditional, counter)
    if (!candidate || candidate.interrupt) return candidate
    const interrupt = wakeRule ?? reconsider(log, actor, day, slot, candidate)
    if (interrupt) return { ...candidate, interrupt }
    const ended = !candidate.term && watch?.reason(actor, candidate, month, wishesNow.active)
    if (ended) return { ...candidate, interrupt: 'goalEnd', ended }
    return conflicts(alerts, candidate.action) ? { ...candidate, interrupt: 'pressure' } : candidate
  }
  const learned = continuation()
  const termWake = term?.release ? 'termEnd' : term?.unavailable ? 'conditions' : undefined
  const wake = learned?.interrupt ?? termWake ?? wakeRule ?? fallback.wake ?? (social ? 'social' : 'fresh')
  const history = recent(log, day).map(r => ({
    ...(adjust && { 编号: eventRef(r.week) }),
    日: r.week.day,
    当事人: names[r.actor],
    亲历: r.text,
    ...(r.words && { 对方或自己的原话: r.words }),
  }))
  const goals = day > 7 ? planMenu(log, actor, bag, editable) : undefined
  const terms = goalsNow && termMenu(goalsNow, day, options, adjust && goals.metrics)
  const view = {
    day,
    actor,
    slot,
    social,
    weather: weather(day),
    site,
    bag,
    history,
    options,
    onReturn,
    seeded: mode === seeded,
    ...(wish && { wish }),
    ...(economy && { economy }),
    ...(adjust && { adjust: adjustmentMenu(world, actor, day > 7 && bag.item === toolsByOwner.summer, competing) }),
    ...(competing &&
      slot === 'work' && {
        pastActivities: log
          .filter(
            ({ week: r }) =>
              r.actor === actor && r.day >= day - 7 && r.day < day && ['work', 'counter'].includes(r.slot),
          )
          .map(({ week: r }) => [r.day, r.slot === 'work' ? '上午' : '下午', r.action]),
      }),
    ...(goals && { goals }),
    ...(day >= 29 && { month: monthView(log, actor, day) }),
    ...(terms && Object.keys(terms).length && { terms }),
    ...(alerts?.length && { alerts }),
    ...(term?.release && { release: term.release }),
    ...(interruptedRoutine && { interruptedRoutine }),
    ...(watch?.conditional &&
      learned?.interrupt && {
        review: {
          原习惯: options[learned.action],
          原依据: learned.evidence,
          ...(learned.term && { 临时安排: learned.term.key }),
          ...(sale ? { 原可出售: learned.sale, 现可出售: sale.value } : { 适用场合: condition }),
          ...(learned.ended && { 相关目标: [learned.ended.metric, learned.ended.status, learned.ended.day] }),
          原因: reviewReasons[learned.interrupt],
        },
      }),
  }
  if (learned && !learned.interrupt) {
    if (typeof learn === 'function') learn(structuredClone(view), learned.action)
    return { action: learned.action, source: 'learned', learned, options, repeat: true, edits: [], proposal: [] }
  }
  const decision = await decide(view)
  if (!Object.hasOwn(options, decision.action)) throw Error('无效行动')
  if (view.review && !scopes.includes(decision.scope) && !Object.hasOwn(view.terms ?? {}, decision.scope))
    throw Error('未确认习惯适用范围')
  return {
    action: decision.action,
    words: social ? decision.words : '',
    repeat: mode !== seeded && !social && decision.repeat === true,
    ...(adjust && { edits: decision.edits ?? null }),
    ...(adjust && goals && { proposal: decision.plans ?? (goals.metrics ? null : []) }),
    ...(adjust && day >= 29 && { focus: decision.focus }),
    options,
    source: 'model',
    ...(learned && { learned }),
    ...((view.review || (view.terms && decision.scope && decision.scope !== ordinary)) && { scope: decision.scope }),
    ...(term?.release && { release: term.release }),
    ...(interruptedRoutine && { interruptedRoutine }),
    ...(alerts?.length && { alerts }),
    wake,
  }
}

async function daytime(world, mode, decide, day, slot, editable, learn, watch) {
  const sitesNow = {}
  for (const actor of actors) {
    if (slot === 'counter') {
      await world.move(actor, 'cafe')
      await world.visit(actor, 'drink')
      sitesNow[actor] = 'drink'
    } else if (slot === 'route') {
      await world.move(actor, 'lane')
      const plan = mode === seeded ? preference(world, actor, slot, 'seat', day) : undefined
      await world.visit(actor, 'seat', plan?.action)
      sitesNow[actor] = 'seat'
    } else sitesNow[actor] = own(world, actor).at(-1).week.action
  }
  // The three private requests share no inventory. Commit in cast order.
  const menus =
    watch?.conditional &&
    slot !== 'route' &&
    Object.fromEntries(
      actors.map(actor => [actor, menu(slot, day, sitesNow[actor], balance(own(world, actor), actor), actor)]),
    )
  const sales = slot === 'counter' && menus ? await watch.counter(world, day, menus) : undefined
  const rising =
    watch?.pressure && menus
      ? await watch.rising(
          world,
          day,
          slot,
          Object.fromEntries(
            actors.map(actor => {
              const goals = objectives(monthProgress(own(world, actor), actor, day))
              return [actor, pressureLevels(goals, day, menus[actor])]
            }),
          ),
        )
      : undefined
  const plan = actor =>
    propose(
      world,
      mode,
      decide,
      day,
      actor,
      slot,
      sitesNow[actor],
      editable,
      learn,
      watch,
      sales?.[actor],
      rising?.[actor],
    )
  const choices = await Promise.all(actors.slice(0, 2).map(plan))
  choices.push(await plan(actors[2]))
  for (const [i, actor] of actors.entries()) {
    const { action, repeat, options, source, version, wake, preference: used, edits } = choices[i]
    let site = sitesNow[actor]
    if (action === 'practice') {
      if (!spot(world, actor, site)) throw Error('未从当前地点出发')
      await world.move(actor, 'hall')
      await world.visit(actor, 'piano')
      site = 'piano'
    }
    if (slot === 'route' && action !== 'seat') {
      if (source === 'habit') {
        if (!(await world.arrive(actor, site, action, version))) throw Error('未完成习惯移动')
      } else {
        if (mode !== 'off' && repeat) await world.visit(actor, site, action)
        await world.visit(actor, action)
      }
    }
    await record(
      world,
      {
        day,
        actor,
        slot,
        site,
        action,
        repeat,
        source,
        ...(wake && { wake }),
        ...(used && { preference: used }),
        ...(day >= 15 &&
          slot === 'work' && {
            condition: workKey(sitesNow[actor], weather(day)),
            ...(site !== sitesNow[actor] && { from: sitesNow[actor] }),
          }),
        ...(choices[i].learned && { learned: choices[i].learned }),
        ...(sales && { sale: sales[actor].value }),
        ...(choices[i].scope && { scope: choices[i].scope }),
        ...(choices[i].release && { release: choices[i].release }),
        ...(choices[i].interruptedRoutine && { interruptedRoutine: choices[i].interruptedRoutine }),
        ...(choices[i].alerts && { alerts: choices[i].alerts }),
      },
      options[action],
      '',
      edits,
      choices[i].proposal,
      editable,
      choices[i].focus,
    )
  }
}

async function evening(world, mode, decide, day) {
  // A chance to initiate rotates. Anyone may pass, and the recipient decides separately.
  const actor = actors[(day - 1) % actors.length]
  const at = id => (spot(world, id, 'piano') ? 'piano' : 'drink')
  const offer = await propose(world, mode, decide, day, actor, 'invite', at(actor))
  const [other, activity] = offer.action === 'pass' ? [] : offer.action.split(':')
  const site = meetingSites[activity]
  const text = offer.options[offer.action]
  await record(
    world,
    { day, actor, ...(other && { other }), slot: 'invite', action: offer.action, source: 'model' },
    text,
    other ? offer.words : '',
  )
  if (!other) return
  const reply = await propose(world, mode, decide, day, other, 'reply', at(other))
  await record(
    world,
    { day, actor: other, other: actor, slot: 'reply', action: reply.action, source: 'model' },
    reply.options[reply.action],
    reply.words,
  )
  if (reply.action !== 'accept') return
  for (const id of [actor, other]) {
    await world.move(id, sites[site].place)
    await world.visit(id, site)
  }
  await record(
    world,
    { day, actor, other, site, slot: 'meet', action: meetingActions[activity], source: 'joint' },
    names[actor] + '和' + names[other] + '已一起' + meetingText[activity],
  )
}

export async function runWeek(world, experiment, decide, checkpoint = () => {}) {
  const withWishes = experiment === wishMode
  const mode = withWishes ? seeded : experiment
  if (!modes.includes(mode) && mode !== seeded) throw Error('未知实验组')
  if (mode === seeded) await openHabits(world, actors, withWishes ? wishes : undefined)
  return playDays(world, mode, decide, checkpoint, 1, withWishes, false)
}

// Rebuild the private receipts via the normal rule path. No model call or new
// event on the old save. This must match before day eight can start.
export async function continueWeek(world, prior, decide, editable, checkpoint = () => {}) {
  if (prior.mode !== wishMode || prior.days?.length !== 7) throw Error('需提供首周个人愿望的完整记录')
  const replay = await runWeek(world, wishMode, ({ day, actor, slot }) => {
    const r = prior.days[day - 1].actions.find(a => a.actor === actor && a.slot === slot && a.source === 'model')
    if (!r || r.rejected) throw Error('无法复原首周决定')
    return { action: r.action + (r.purchase ? orderSuffix : ''), edits: r.change ? [r.change] : [] }
  })
  if (!isDeepStrictEqual(replay, prior.days)) throw Error('首周重放不一致，停止续跑')
  return playDays(world, seeded, decide, checkpoint, 8, false, editable)
}

export async function thirdWeek(world, prior, previous, decide, learn, checkpoint = () => {}) {
  if (previous?.length !== 7) throw Error('需提供第二周完整记录')
  const replay = await continueWeek(
    world,
    prior,
    ({ day, actor, slot }) => {
      const r = previous[day - 8].actions.find(a => a.actor === actor && a.slot === slot && a.source === 'model')
      if (!r || r.rejected || r.planRejected) throw Error('无法复原第二周决定')
      return { action: r.action, edits: r.change ? [r.change] : [], plans: r.plan ? [r.plan] : [] }
    },
    true,
  )
  if (!isDeepStrictEqual(replay, previous)) throw Error('第二周重放不一致，停止续跑')
  return playDays(world, seeded, decide, checkpoint, 15, false, true, learn)
}

async function restoreThirdWeek(world, prior, previous, third, fee) {
  if (third?.length !== 7 || ![0, 1].includes(fee)) throw Error('需要完整的第三周记录和有效生活费')
  const replay = await thirdWeek(
    world,
    prior,
    previous,
    ({ day, actor, slot }) => {
      const r = third[day - 15].actions.find(a => a.actor === actor && a.slot === slot && a.source === 'model')
      if (!r || r.rejected || r.planRejected) throw Error('无法复原第三周决定')
      return { action: r.action, edits: r.change ? [r.change] : [], plans: r.plan ? [r.plan] : [] }
    },
    true,
  )
  if (!isDeepStrictEqual(replay, third)) throw Error('第三周重放不一致，停止续跑')
}

export async function fourthWeek(world, prior, previous, third, decide, fee, checkpoint = () => {}) {
  await restoreThirdWeek(world, prior, previous, third, fee)
  return playDays(world, seeded, decide, checkpoint, 22, false, true, true, fee)
}

// Observe the very first choice under a different price without applying a
// sampled decision to this world or carrying it into the next sample.
export async function priceProbe(world, prior, previous, third, fee, price, decide) {
  await restoreThirdWeek(world, prior, previous, third, fee)
  await openDay(world, 22, fee, { ...recorder, price })
  await daytime(
    world,
    seeded,
    () => {
      throw Error('定价补测要求保留原来的出门路线')
    },
    22,
    'route',
    true,
    true,
  )
  if (!spot(world, 'summer', 'seat')) throw Error('定价补测起点不一致')
  const actions = []
  for (let i = 0; i < 3; i++) {
    const choice = await propose(world, seeded, decide, 22, 'summer', 'work', 'seat', true, true)
    if (choice.source !== 'model') throw Error('定价补测要求本人选择')
    actions.push(choice.action)
  }
  const { money, lemon } = balance(own(world, 'summer'), 'summer')
  return { fee, price, money, lemon, actions }
}

export function replayDecision(days, { day, actor, slot }) {
  const r = days
    .find(d => d.day === day)
    ?.actions.find(a => a.actor === actor && a.slot === slot && a.source === 'model')
  if (!r || r.rejected || r.planRejected) throw Error('无法复原已存决定 ' + [day, actor, slot].join('/'))
  return {
    action: r.action + (r.purchase ? orderSuffix : ''),
    edits: r.change ? [r.change] : [],
    plans: r.plan ? [r.plan] : [],
    focus: r.focus,
    scope: r.scope,
  }
}

export async function runMonth(world, prior, decide, checkpoint = () => {}, onLearn = true, watch) {
  const [first, second, third, fourth] = prior
  if (fourth?.length !== 7) throw Error('需要完整的第四周生活费组记录')
  const replay = await fourthWeek(world, first, second, third, view => replayDecision(fourth, view), 1)
  if (!isDeepStrictEqual(replay, fourth)) throw Error('第四周重放不一致，停止续跑')
  return playDays(world, seeded, decide, checkpoint, 29, false, true, onLearn, undefined, watch)
}

async function playDays(world, mode, decide, checkpoint, first, withWishes, editable, learn = false, fee, watch) {
  const days = []
  const previousHits = world.habitCount
  for (let day = first; day < first + (first === 29 ? 30 : 7); day++) {
    if (day >= 22) await openDay(world, day, day >= 29 ? conditions(day).fee : fee)
    if (watch) await watch.open(world, day)
    const opening = mode === seeded ? Object.fromEntries(actors.map(id => [id, preferences(world, id)])) : undefined
    for (const slot of ['route', 'work', 'counter'])
      await daytime(world, mode, decide, day, slot, editable, learn, watch)
    await evening(world, mode, decide, day)
    const actions = actors.flatMap(id =>
      own(world, id)
        .map(r => r.week)
        .filter(r => r.day === day && r.actor === id),
    )
    const bags = Object.fromEntries(actors.map(id => [id, balance(own(world, id), id)]))
    const goals =
      day === 1 && withWishes ? Object.fromEntries(actors.map(id => [id, personalWish(world, id)])) : undefined
    const progress = day > 7 ? Object.fromEntries(actors.map(id => [id, aspirations(own(world, id), id)])) : undefined
    days.push({
      day,
      actions,
      bags,
      ...(opening && { opening }),
      ...(goals && { wishes: goals }),
      ...(progress && { progress }),
      ...(day >= 29 && {
        month: Object.fromEntries(actors.map(id => [id, monthProgress(own(world, id), id, day, true)])),
      }),
    })
    if (watch) days.at(-1).goalEnds = await watch.closeDay(world, days.at(-1))
    await checkpoint(days.at(-1))
  }
  if (world.habitCount - previousHits !== days.flatMap(d => d.actions).filter(r => r.source === 'habit').length)
    throw Error('习惯回执不符')
  return days
}

// A separate, opt-in diagnostic after the last day. Only structured first-person
// receipts survive export. A review cannot mutate the week it is assessing.
export async function reviewWeek(world, decide) {
  const reviews = []
  for (const actor of actors) {
    const log = own(world, actor)
    const choice = await decide({
      actor,
      day: 7,
      slot: 'review',
      seeded: true,
      bag: balance(log, actor),
      history: log.map(r => ({ ...numbered(r), 天气: weather(r.week.day) })),
      adjust: adjustmentMenu(world, actor),
      options: { keep: '保留原有习惯', change: '修改或停用一项习惯' },
    })
    const result = adjustmentResult(world, actor, choice.edits, log)
    const valid =
      choice.action === 'keep'
        ? Array.isArray(choice.edits) && !choice.edits.length
        : choice.action === 'change' && result.change
    reviews.push({
      actor,
      action: choice.action,
      ...(valid ? result : { rejected: result.rejected ?? 'inconsistent' }),
    })
  }
  return reviews
}

// Matched work-only probe. The original mornings are inputs, never overwritten.
// No visit, payment, meal or meeting is committed by this counterfactual.
export async function probeWork(days, decide) {
  const habits = new Map()
  const rows = []
  for (const { day, actions } of days) {
    for (const actor of actors) {
      const site = actions.find(r => r.slot === 'route' && r.actor === actor).action
      const bag = day === 1 ? balance([], actor) : days[day - 2].bags[actor]
      const options = menu('work', day, site, bag, actor)
      const key = [actor, site, weather(day)].join('/')
      const previous = habits.get(key)
      const history = rows
        .filter(r => r.actor === actor && r.day === day - 1)
        .map(r => ({ 日: r.day, 地点: sites[r.site].text, 做过: r.action }))
      const choice =
        previous ??
        (await decide({ day, actor, site, bag, options, slot: 'work', weather: weather(day), history, onReturn: true }))
      if (!Object.hasOwn(options, choice.action)) throw Error('补测的行动不可用')
      const row = {
        day,
        actor,
        site,
        action: choice.action,
        repeat: choice.repeat,
        source: previous ? 'routine' : 'model',
      }
      if (!previous && choice.repeat) habits.set(key, row)
      rows.push(row)
    }
  }
  return rows
}
