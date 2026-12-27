// Each entry describes what can be seen. Only the selected actions go in the diary.
export const scenes = {
  train: [
    '3 月 15 日 · 周五',
    '离海还有一站',
    'train-car',
    '坐了八个小时的火车，车窗终于有了海的颜色。\n一只水蓝的蝶影掠过玻璃。手机上，阿布发来的接站位置还亮着。',
    [
      ['station', '看接站位置 · 出站第二根柱子'],
      ['room', '我记得路，直接回家'],
    ],
  ],
  station: [
    '落客站台',
    '第二根柱子',
    'station-day',
    '一、二。柱子旁空荡荡的。\n行李箱的轮子忽然往前挪了一寸。',
    [
      ['found', '往下看'],
      ['room', '先把行李送回去'],
    ],
  ],
  found: [
    '落客站台',
    '在箱子这一边',
    'station-day',
    '一抬箱子，就和仰起脸的阿布对上了视线。小时候总以为他站得很高。现在看来，是那时候的自己太矮了。',
    [['room', '一起回家', '在第二根柱子旁见到了阿布。']],
    'abu',
  ],
  room: [
    '阿布家 · 傍晚',
    '一间空房，一张旧车票',
    'home-eve',
    '行李暂时靠墙。窗下正好空了一块。\n最先从口袋里掉出来的，是折了角的返乡车票。',
    [
      ['pot', '把车票放在窗边', '车票摆在窗边。'],
      ['pot', '收进书架', '车票夹进了书架。'],
      ['pot', '随身带着'],
    ],
  ],
  pot: [
    '千咲家家庭餐厅',
    '锅里少了一块豆腐',
    'restaurant-eve',
    '阿布坐在你对面，千咲刚端上接风火锅。墙上的海报写着「5 月 23 日 · 百年校庆」。锅边的小托盘捞走了浮沫，顺便也捞走了你的豆腐。',
    [
      ['feedback', '把豆腐拨回锅里', '试过了浮沫分离器，滤网会带走豆腐。'],
      ['morning', '吃完接风火锅，收好碗筷'],
    ],
    'chisa',
  ],
  feedback: [
    '餐厅 · 吧台',
    '留给做机器的人',
    'restaurant-eve',
    '铅笔和一沓反馈单就放在吧台。手写的那一联会留在这里。',
    [
      ['morning', '写下「把滤网抬高一点？」', '在吧台留了分离器反馈。'],
      ['morning', '放回铅笔'],
    ],
  ],
  morning: [
    '3 月 16 日 · 周六',
    '餐桌上的信封',
    'home-day',
    '纸条上画着一只咖啡饼干盒，旁边用铅笔圈出「学院商店」。\n信封里 12 枚是替家里买饼干的钱。自己的 50 枚还在口袋里。',
    [
      ['bus', '带上家用款'],
      ['bus', '今天只去认路'],
    ],
  ],
  bus: [
    '海风巴士站',
    '车门旁的蝶影',
    'stop-day',
    '水蓝发色的女孩站在站牌旁。车门开了，又一抹蓝色滑过视野。路牌最后一行写着「第二索拉学院」。',
    [
      ['store', '坐到终点，去商店看看'],
      ['poster', '先去广场听听'],
    ],
  ],
  store: [
    '学院商店',
    '会动的纸箱',
    'shop-day',
    '纸箱动了一下。敲敲箱盖，眼前多了一个小小的收银台。咖啡饼干还剩一盒。',
    [
      ['parcel', '家用款付 12 枚 · 自己剩 50', '用家用款买了咖啡饼干，待交。'],
      ['poster', '不买，离开柜台'],
    ],
    'roccia',
  ],
  parcel: [
    '阿布家 · 门口',
    '还热着的饼干',
    'home-day',
    '回家路上，广场传来跑调的低音。海报上有一行「3/23 16:00 公开练习」。进门时，阿布就在桌边。',
    [
      ['classroom', '亲手交给阿布', '把代买的饼干交给了阿布。'],
      ['classroom', '放在家里的餐桌上', '代买的饼干放在餐桌上。'],
      ['classroom', '先放在包里'],
    ],
    'abu',
  ],
  poster: [
    '学院广场',
    '慢了一拍的低音',
    'plaza-day',
    '乐声停了两拍，又从同一个小节试起。海报贴得很低，走近才能看清。',
    [
      ['classroom', '读海报再回去', '看见了 3/23 16:00 的公开练习海报。'],
      ['classroom', '今天到这里'],
    ],
  ],
  classroom: [
    '3 月 17 日 · 周日',
    '靠窗的那张桌子',
    'class-day',
    '来认教室，门却已经开着。窗边的长离把一份理事会材料朝门口推来。她似乎在等别人。',
    [
      ['monday', '说明自己是来认路的', '在教室和长离说明了来意。'],
      ['monday', '留下听了一会儿', '见过长离，还没解释自己的来意。'],
      ['monday', '没进门，先回家'],
    ],
  ],
  monday: [
    '3 月 18 日 · 周一',
    '同桌',
    'class-day',
    '旧合照从报到材料里滑了出来。老师递来学生证，座位在靠窗的第二排。',
    [['gate', '收好学生证，等到放学']],
  ],
  gate: [
    '3 月 18 日 · 16:00',
    '今天想往哪边走？',
    'gate-day',
    '巴士在校门外等着。回镇上要 15 分钟。\n柜台卖花种，栈桥能借鱼竿，沿小径向东还有间排练室。随时都能改主意。',
    [['play', '坐巴士去海风小径 · 15 分钟']],
  ],
}
export function sceneView(s) {
  const [when, title, bg, base, answers, person] = scenes[s.scene]
  let line = base
  if (s.scene === 'monday')
    line +=
      '\n' +
      (s.met === 'explain'
        ? '昨天说明过来意的长离，正好坐在旁边。'
        : s.met === 'listen'
          ? '邻座就是昨天的长离。现在，点名册上有了你的名字。'
          : '你第一次从点名册上认识了邻座的长离。')
  if (s.scene === 'store' && !s.fund) line += '\n信封留在家里，今天只看看。'
  return {
    when,
    title,
    bg,
    line,
    person,
    answers: answers.map(([to, label], i) => ({ i, label, to })).filter(a => a.to !== 'parcel' || s.fund === 12),
  }
}
// Only committed transitions establish who was there. Also used to recover witnessed
// scenes in a notebook started before the separate opening memories were added.
export function rememberArrival(s, from) {
  const to = s.scene
  const add = (who, text) => (s.opening[who] ??= []).push(text)
  if (to === 'found') add('abu', '3/15 周五接站。在出站口第二根柱子旁，漂泊者提起行李箱，低头看见了我。')
  if (from === 'found' && to === 'room') add('abu', '3/15 周五在车站见面后，我们一起回了家。')
  if (to === 'pot') {
    add('chisa', '3/15 周五漂泊者来我家的家庭餐厅吃接风火锅。我在桌边，看到浮沫分离器的小托盘连豆腐也捞走了。')
    add('abu', '3/15 周五和漂泊者在千咲家的家庭餐厅吃接风火锅，小托盘把豆腐也捞走了。')
  }
  if (from === 'pot' && to === 'feedback') add('chisa', '3/15 周五我看到漂泊者把那块豆腐拨回了锅里。')
  if (to === 'store') add('roccia', '3/16 周六漂泊者敲了学院商店的纸箱，来到收银台前。')
  if (to === 'parcel') add('roccia', '3/16 周六漂泊者花 12 枚徽记买了最后一盒咖啡饼干。')
  if (from === 'parcel' && to === 'classroom') {
    if (s.display.cookie) add('abu', '3/16 周六我在桌边，看见漂泊者把咖啡饼干放在餐桌上。没有当面交到我手里。')
    else if (!s.bag.cookie) add('abu', '3/16 周六在家里，漂泊者亲手把代买的一盒咖啡饼干交给了我。')
  }
  if (from === 'classroom' && to === 'monday' && s.met)
    add(
      'changli',
      s.met === 'explain'
        ? '3/17 周日在教室窗边，漂泊者说明是来认路的。'
        : '3/17 周日漂泊者在窗边听了一会儿，没有说明来意。',
    )
  if (to === 'monday') add('changli', '3/18 周一开学点名，漂泊者坐在我旁边，靠窗第二排。')
}

const slip = '漂泊者 · 把滤网抬高一点？托盘带走了豆腐。'
// Reading the slip at the counter and actually testing the machine are separate.
export function readOpeningSlip(s) {
  const p = s.people.chisa
  if (s.feedback[0] !== slip || (p.place !== 'cafe' && !p.checked)) return
  const text = '在吧台读到漂泊者接风火锅后留的反馈单，上面写着「把滤网抬高一点？」'
  const memories = (s.opening.chisa ??= [])
  if (!memories.includes(text)) memories.push(text)
}
export function progress(s, index) {
  const id = s.scene
  if (!scenes[id] || (!sceneView(s).answers.some(a => a.i === index) && !(index === -1 && id !== 'gate')))
    throw Error('这一页已经翻过了')
  const [next, , note] = index === -1 ? ['gate'] : scenes[id][4][index]
  if (note)
    s.diary.push({
      day: { found: 15, room: 15, pot: 15, feedback: 15, classroom: 17 }[id] || 16,
      time: null,
      text: note,
    })
  if (id === 'room' && note) {
    s.display.ticket = index ? '书架' : '窗边'
    delete s.bag.ticket
  }
  if (id === 'feedback' && note) s.feedback.push(slip)
  if (id === 'morning' && index === 0) s.fund = 12
  if (next === 'parcel') {
    s.fund = 0
    s.bag.cookie = 1
    s.poster = true
  }
  if (id === 'parcel' && note) {
    delete s.bag.cookie
    if (index === 1) s.display.cookie = '餐桌'
  }
  if (id === 'poster' && note) s.poster = true
  if (id === 'classroom' && note) s.met = index ? 'listen' : 'explain'
  if (next === 'gate') {
    s.bag.card = 1
    s.fund = 0
  }
  s.scene = next
  rememberArrival(s, id)
}
