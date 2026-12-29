import type {
  FlowEndingDeclaration,
  FlowNode,
  FlowTerm,
  FlowTrigger,
  PackFlowReport,
} from '../../../host/src/editor/pack-flow.ts'

export const destinations = {
  character: '角色',
  map: '地点',
  knowledge: '知识库',
  activity: '活动画布',
  scripts: '规则脚本',
  rules: '变量与世界事件',
  interactions: '日常交互',
  presets: '文风与模型预设',
  communication: '角色通讯录',
  autonomy: '角色自主机会',
}
export type Destination = keyof typeof destinations
export const layers = ['事件', '活动', '知识', '变量', '节奏', '配置'] as const
export type Layer = (typeof layers)[number]
export type FlowLane = 'trigger' | 'activity' | 'goal' | 'support'
export interface DistrictLink {
  from: string
  to: string
  label: string
  tier: 'wings' | 'context'
  kind: 'story' | 'data'
}
export interface FlowCard {
  edgeLabel?: string
  nodeId?: string
  lane?: FlowLane
  kind: string
  title: string
  layer?: Layer
  lines: string[]
  relations?: string[]
  children?: FlowCard[]
  field?: string
  target?: Destination
  id?: string | undefined
  raw?: unknown
}
export interface District {
  key?: string
  next?: string[]
  exits?: Map<string, string>
  outcomes?: boolean
  core: FlowCard
  cards: FlowCard[]
  links?: DistrictLink[]
}
const labels: Record<string, string> = {
  day: '日间',
  eve: '傍晚',
  council: '理事会',
  club: '管弦乐社',
  rumor: '校园传闻',
  general: '综合',
  none: '无',
  public: '世界公共',
  character: '角色个人',
  compact: '精简',
  standard: '标准',
  deep: '深入',
  plain: '简洁自然',
  dramatic: '戏剧舞台',
  low: '低强度',
  medium: '中强度',
  high: '高强度',
  speech: '当面对话',
  message: '飞讯私信',
  setup: '准备定调',
  practice: '中段推进',
  finale: '收官冲刺',
  briefing: '确定分工',
  execute: '现场推进',
  wrap: '核对收口',
  finished: '已完成',
  withdrawn: '中途退出',
  cue: '开场幕启',
  done: '已结束',
  completed: '演完序章',
  skipped: '跳过序章',
  settled: '完成结算',
  'lifecycle.start': '活动开始时',
  initialize: '开场初始化',
  resolve: '操作结算',
  policy: '许可与步骤控制',
  canStart: '发起条件检查',
  autoStart: '自动触发检查',
  simulate: '固定开场演出',
  onPublished: '发言后收束',
  projectState: '玩家视图与状态投影',
  playerView: '界面面板数据生成',
  afterAction: '行动后自动结算',
  onRoundEnd: '回合结束结算',
  onCycleEnd: '周期收尾结算',
}
type Lookup = (key: string) => string | undefined
function chinese(value: string | undefined, fallback: string) {
  return value && /\p{Script=Han}/u.test(value) ? value : fallback
}
const translate: Lookup = key => (Object.hasOwn(labels, key) ? labels[key] : undefined)
export function formatInitialSummary(key: string, value: unknown, lookup: Lookup = translate): string {
  if (value === undefined) return '未提供'
  if (value === null) return '空'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (Array.isArray(value)) return value.length ? '初始包含 ' + value.length + ' 项记录' : '空列表'
  if (typeof value === 'object') {
    const items = Object.values(value)
    if (key === 'projects')
      return (
        '内置 ' +
        items.length +
        ' 个项目（共 ' +
        items.reduce((n, p) => n + Object.keys(p?.milestones ?? {}).length, 0) +
        ' 项里程碑）'
      )
    if (key === 'world-events') return '内置 ' + items.length + ' 个动态关键事件'
    if (key === 'graduation-choice') return 'chosen' in value && value.chosen ? '已确认毕业去向' : '尚未选择毕业去向'
    return items.length ? '包含 ' + items.length + ' 项字段' : '空记录'
  }
  const text = String(value)
  if (!text) return '（空文本）'
  if (key === 'phase' && /^\d+$/u.test(text)) return '第 ' + text + ' 阶段'
  if (key === 'active-event-key' && text === 'none') return '无进行中事件'
  if (key === 'bond-stage') return ['初识', '已加飞讯', '熟络可主动相邀'][Number(text)] ?? '其他关系阶段'
  if (typeof value === 'number') return text
  return lookup(text) ?? chinese(text, '自定义取值')
}
export function formatSchemaTerm({ path, tests }: FlowTerm, lookup: Lookup = translate) {
  const field = path.at(-1) ?? ''
  const scope = path[0] === 'public' ? '世界状态' : path[0] === 'self' ? '本人状态' : ''
  const label =
    field === 'locationId'
      ? '当前地点'
      : field === 'activityKey'
        ? '当前参与活动'
        : path[0] === 'activity' && field === 'phase'
          ? '活动所处步骤'
          : (lookup(field) ?? '指定状态')
  const subject = scope ? scope + '「' + label + '」' : label
  const value = (v: unknown) => formatInitialSummary(field, v, lookup)
  const parts = []
  if (tests.const !== undefined) parts.push('为 ' + value(tests.const))
  if (tests.enum) parts.push('属于 ' + tests.enum.map(value).join(' / '))
  if (tests.minLength != null) parts.push('长度至少为 ' + tests.minLength)
  if (tests.minimum != null) parts.push('≥ ' + tests.minimum)
  if (tests.maximum != null) parts.push('≤ ' + tests.maximum)
  return subject + ' ' + (parts.join('，') || '满足指定条件')
}
export function formatNodeTitle(node: FlowNode, lookup: Lookup = translate) {
  const [key, fn] = node.id.split('.')
  if (node.kind === '活动') return chinese(node.label, '活动') + ' · ' + (translate(fn ?? '') ?? '活动逻辑')
  if (node.kind === '活动钩子')
    return (lookup(node.activityKey ?? '') ?? '活动') + ' · ' + (translate(node.point ?? '') ?? '规则联动')
  if (node.kind === '限制') return prose(node.messages?.[0] ?? '规则限制').slice(0, 50)
  if (node.kind === '节奏') return '节奏停滞检测'
  if (node.kind === '唤醒') return (lookup(key!) ?? '角色') + '的自主机会'
  return chinese(node.label, lookup(node.id) ?? node.kind)
}
function trigger(t: FlowTrigger, lookup: Lookup) {
  const key = t.statusKey ?? t.key ?? ''
  const title = lookup(key) ?? '指定状态'
  if (t.kind === 'conversation')
    return (
      (t.channels ?? ['speech']).map(c => translate(c) ?? '对话').join('或') +
      '累计满 ' +
      (t.minimumObservations ?? 6) +
      ' 条'
    )
  if (t.kind === 'activity-end') return '完成「' + title + '」后'
  if (t.kind === 'world-event' || t.kind === 'beat') return '发生「' + title + '」后'
  if (t.definitionId || t.actionType) return '执行「' + (lookup(t.definitionId ?? t.actionType!) ?? '指定行动') + '」时'
  return title + (t.to == null ? '变化时' : '变为 ' + formatInitialSummary(key, t.to, lookup) + ' 时')
}
function condition(text: string) {
  const result = text
    .replaceAll("!examTier.startsWith('坎坷')", '终考至少稳妥')
    .replaceAll("examTier.startsWith('优胜')", '终考优胜')
    .replaceAll("nationalsTier === '金奖'", '全国赛金奖')
    .replaceAll("p2Tier.startsWith('优胜')", '校庆优胜')
    .replaceAll("nationalsTier !== '止步复赛（收获掌声）'", '全国赛至少入围决赛')
    .replaceAll('outreachOk', '已有外联和解凭证')
    .replaceAll('council', '理事会筹备')
    .replaceAll('club', '乐社备赛')
    .replaceAll('festivalDone', '校庆项目完成数')
    .replaceAll('finalExamDone', '已完成终考备考')
    .replaceAll('finalNationalsDone', '已完成总决赛汇演')
    .replaceAll('done', '核心项目完成数')
    .replaceAll('>=', '≥')
    .replaceAll('&&', ' 且 ')
    .replaceAll('||', ' 或 ')
    .replaceAll("'", '')
    .replaceAll(' ? ', ' → ')
    .replaceAll(' : ', '，否则 ')
  return /[a-zA-Z]/u.test(result) ? '含自定义判定，开启代码视图核对' : result
}
// 只在展示层替换源文中的动态占位、状态路径和记录标识，原文保留在详情里。
export function prose(text: string) {
  return text
    .replace(/\x60?knownStatus\.bond\x60?|\bbond\b/gu, '关系阶段')
    .replace(/\$\{([^}]+)\}/gu, (_, key: string) =>
      key.includes('LOCATION')
        ? '对应地点'
        : key.includes('targetId')
          ? '对方'
          : key.includes('name')
            ? '该物品'
            : '相应数量',
    )
    .replace(/\x60[^\x60]*\x60/gu, '指定条件')
    .replace(/\b(?:character|location|entity|proj|evt|scene|document|cue|activity):[\w:-]+/gu, '对应条目')
}
const lines = (...parts: (string | undefined)[]) => parts.filter((p): p is string => !!p)
export function flowContent(d: PackFlowReport) {
  const stages = d.flow?.stages ?? []
  const endings = d.flow?.endings ?? []
  const claimed = new Set(stages.flatMap(s => s.activities ?? []))
  const aliases = new Map(Object.entries(d.flow?.labels ?? {}).filter(([, v]) => chinese(v, '')))
  const description = (value?: string) => {
    if (!value) return
    if (aliases.has(value)) return aliases.get(value)
    return /[a-zA-Z_$]{2,}|===?|!==?|&&|\|\|/u.test(value) ? '含自定义内容，开启代码视图核对' : value
  }
  const names = new Map<string, string>()
  const register = (key: string, label: string | undefined, fallback: string) =>
    names.set(key, chinese(label, fallback))
  d.characters.forEach((c, i) => register(c.characterId, c.displayName, '角色 ' + (i + 1)))
  d.locations.forEach((l, i) => register(l.locationId, l.name, '地点 ' + (i + 1)))
  d.entities.forEach(e => register(e.entityId, e.name, '物品'))
  d.states.forEach((s, i) => register(s.key, s.label, '变量 ' + (i + 1)))
  d.activities.forEach((a, i) => {
    register(a.key, a.title, '活动 ' + (i + 1))
    for (const [key, label] of Object.entries(a.phaseLabels)) register(key, label, '活动步骤')
  })
  d.projects.forEach(p => register(p.id, p.title, '项目'))
  d.events.forEach(e => {
    register(e.id, e.title, '动态事件')
    names.set(e.id + ':settled', names.get(e.id) + '已结算')
  })
  d.knowledge.forEach((k, i) => register(k.documentId, k.title, '知识条目 ' + (i + 1)))
  d.worldEvents.rules?.forEach((rule, i) => register(rule.id, rule.type, '世界事件 ' + (i + 1)))
  d.operations.forEach(o => register(o.id, o.label, '操作'))
  d.pacing.beats.forEach((b, i) => register(b.id, b.hints[0], '节拍 ' + (i + 1)))
  for (const draft of d.drafts)
    if (draft.data.key && !names.has(draft.data.key) && stages.length)
      register(draft.data.key, draft.data.title, '活动草稿')
  const lookup: Lookup = key => aliases.get(key) ?? names.get(key) ?? translate(key)
  const name = (id: string) => lookup(id) ?? '未命名'
  const list = (ids?: readonly string[]) => ids?.map(name).join('、')
  const place = (id?: string): FlowCard[] =>
    id ? [{ kind: '地点', title: name(id), lines: [], target: 'map', id }] : []
  const actor = (id?: string): FlowCard[] =>
    id ? [{ kind: '角色', title: name(id), lines: [], target: 'character', id }] : []
  const script = (a: PackFlowReport['activities'][number]) => {
    const key = a.file === 'scripts/activity.js' ? 'default' : a.file.split('/').at(-1)!.slice(0, -3)
    if (stages.length && d.drafts.some(x => x.data.key === a.key)) return { target: 'activity' as const, id: a.key }
    return a.editable || d.drafts.some(x => x.data.key === key)
      ? { target: 'activity' as const, id: key }
      : { target: 'scripts' as const, id: 'activity/' + key }
  }
  const knowledge: FlowCard[] = d.knowledge.map(k => ({
    kind: k.constant ? '常驻知识' : '按需知识',
    title: name(k.documentId),
    lines: lines(
      (k.size ?? 0) + ' 字' + (k.percent != null ? ' · 占预算 ' + k.percent + '%' : ''),
      k.characterIds?.length ? '专属角色 · ' + list(k.characterIds) : undefined,
      k.keywords?.length ? '关键词 · ' + k.keywords.join('、') : undefined,
      ...k.terms.map(t => formatSchemaTerm(t, lookup)),
      k.summary ? prose(k.summary) : undefined,
    ),
    target: 'knowledge',
    id: k.documentId,
    raw: k,
  }))
  const wakes: FlowCard[] = d.wakes.map(w => ({
    kind: '自主机会',
    title: name(w.actor),
    lines: [trigger(w, lookup)],
    target: 'autonomy',
    raw: w,
  }))
  const reflections: FlowCard[] = d.reflections.map(t => ({
    kind: '反思',
    title: trigger(t, lookup),
    lines: lines(
      t.actors === 'present' ? '触发时的在场角色' : t.actors === 'witnesses' ? '触发时的目击角色' : list(t.actors),
    ),
    raw: t,
  }))
  const beats: FlowCard[] = d.pacing.beats.map(b => ({
    kind: '节拍',
    title: name(b.id),
    target: 'rules',
    raw: b,
    lines: lines(
      translate(b.intensity ?? ''),
      ...b.hints.slice(1),
      ...b.preview.notices.map(n => '旁白 · ' + n.text),
      ...b.preview.stimuli.map(s => (s.characterId ? name(s.characterId) : '角色') + '的心念 · ' + s.text),
    ),
  }))
  function cause(index: number): FlowCard {
    const n = d.nodes[index]!
    const a = d.activities.find(x => x.file === n.file || x.key === n.activityKey)
    if (n.kind === '知识') return knowledge.find(k => k.id === n.id)!
    const wake = d.wakes.findIndex(w => w.actor + '.triggers[' + w.index + ']' === n.id)
    if (wake >= 0) return wakes[wake]!
    if (n.kind === '反思') return reflections[Number(n.id.match(/\d+/u)?.[0])]!
    return {
      kind: n.kind,
      title: aliases.get(n.id) ?? formatNodeTitle(n, lookup),
      lines: lines(n.whenToUse, ...(n.messages ?? [])).map(prose),
      raw: n,
      ...(n.interactionTab
        ? { target: 'interactions' as const, id: n.id, field: n.interactionTab }
        : a
          ? script(a)
          : { target: 'rules' }),
    }
  }
  const graph: FlowCard[] = d.graph.map(g => {
    const state = d.states.find(s => s.key === g.key)
    const writers = g.writers.map(cause),
      readers = g.readers.map(cause)
    return {
      kind: translate(g.owner) ?? chinese(g.owner, '状态'),
      title: name(g.key),
      lines: lines(
        state ? '初值 · ' + formatInitialSummary(g.key, state.initial, lookup) : undefined,
        writers.length + ' 处写入 → ' + readers.length + ' 处读取',
      ),
      ...(state?.interactionTab
        ? { target: 'interactions' as const, field: state.interactionTab }
        : { target: 'rules' as const }),
      id: g.key,
      raw: { ...g, state },
      children: [
        ...writers.map(c => ({ ...c, kind: '写入 · ' + c.kind })),
        ...readers.map(c => ({ ...c, kind: '读取 · ' + c.kind })),
      ],
    }
  })
  const roles: FlowCard[] = d.characters.map(c => {
    const id = c.characterId,
      memory = d.memory.characters?.find(m => m.characterId === id)
    const contacts = d.communication.contacts?.[id]
    const auto = d.autonomy.characters?.find(a => a.characterId === id)
    const opportunities: FlowCard[] = auto
      ? [
          {
            kind: '自主机会',
            title: '角色自主行动',
            target: 'autonomy',
            lines: lines(
              auto.everyPlayerTurns
                ? '每 ' + auto.everyPlayerTurns + ' 个玩家回合最多唤醒 ' + (auto.opportunities ?? 1) + ' 次'
                : undefined,
              auto.interactions
                ?.map(k => lookup(k) ?? (k === 'experiment:message' ? '发送消息' : '自定义互动'))
                .join('、'),
            ),
            raw: auto,
          },
        ]
      : []
    const schedule: FlowCard[] = d.phases.flatMap(p => {
      if (p.stage) {
        const slots = p.stage.schedules?.filter(row => Object.hasOwn(row.places, id)) ?? []
        return slots.length
          ? [
              {
                kind: '日程',
                title: chinese(p.stage.title, '阶段日程'),
                lines: slots.map(
                  row =>
                    (aliases.get(row.slot) ??
                      chinese(row.slot, /^\d+$/u.test(row.slot) ? '时段 ' + row.slot : '指定时段')) +
                    ' · ' +
                    name(row.places[id]!),
                ),
                children: [...new Set(slots.map(row => row.places[id]))].flatMap(place),
                raw: slots,
              },
            ]
          : []
      }
      const slots = p.slots.filter(s => s.places[id])
      return slots.length
        ? [
            {
              kind: '日程',
              title: p.title ?? '所在地点',
              lines: slots.map(
                s => '时段 ' + s.slot + ' · ' + (translate(s.part ?? '') ?? '') + ' ' + name(s.places[id]!),
              ),
              children: [...new Set(slots.map(s => s.places[id]))].flatMap(place),
            },
          ]
        : []
    })
    return {
      kind: id === d.playerId ? '玩家' : '角色',
      title: name(id),
      id,
      target: 'character',
      raw: c,
      lines: lines(
        c.initialLocationId ? '开局 · ' + name(c.initialLocationId) : undefined,
        memory ? '记忆 · ' + (translate(memory.profile ?? '') ?? '默认') : undefined,
        memory?.attentionTopics?.join('、'),
        c.portrayal?.summary ? prose(c.portrayal.summary) : undefined,
      ),
      children: [
        ...place(c.initialLocationId),
        {
          kind: '通讯录',
          title: d.communication.medium ?? '角色通讯录',
          lines: lines(list(contacts)),
          target: 'communication',
          id,
        },
        ...schedule,
        ...opportunities,
        ...knowledge.filter((_, i) => d.knowledge[i]?.characterIds?.includes(id)),
        ...wakes.filter((_, i) => d.wakes[i]?.actor === id),
        ...reflections.filter((_, i) => {
          const audience = d.reflections[i]?.actors
          return typeof audience === 'string' ? id !== d.playerId : !audience?.length || audience.includes(id)
        }),
        ...beats.filter((_, i) => d.pacing.beats[i]?.actors.includes(id)),
      ],
    }
  })
  const preset = d.presets.packPreset
  const presets: FlowCard = {
    nodeId: 'presets',
    lane: 'support',
    kind: '模型预设',
    layer: '配置',
    title: preset ? '随包推荐预设' : '沿用宿主默认预设',
    lines: lines(
      '角色 → 分组 → 默认',
      preset?.temperature != null ? '温度 ' + preset.temperature : undefined,
      preset?.prompt ? '附加提示 ' + preset.prompt.length + ' 字' : undefined,
      preset?.maxOutputTokens ? '输出上限 ' + preset.maxOutputTokens : undefined,
      '额外预设 ' + d.presets.extraPresets.length + ' 份',
    ),
    target: 'presets',
    raw: d.presets,
  }
  const communication: FlowCard = {
    nodeId: 'communication',
    lane: 'support',
    kind: '通讯与记忆',
    layer: '配置',
    title:
      (d.communication.medium ?? '通讯录') +
      ' · 已配置 ' +
      Object.keys(d.communication.contacts ?? {}).length +
      ' 名角色',
    target: 'communication',
    lines: lines(
      (d.memory.characters?.length ?? 0) + ' 人配置记忆',
      translate(d.presentation.style ?? '') ?? '默认表达',
      d.presentation.locale === 'zh-CN' ? '简体中文' : undefined,
      ...(d.memory.characters ?? []).map(m => name(m.characterId) + ' · ' + (translate(m.profile ?? '') ?? '默认')),
    ),
    raw: [d.communication, d.presentation, d.memory],
  }
  const scene = d.scenes.find(s => s.participantIds?.includes(d.playerId ?? ''))
  const opening = scene?.locationId ?? d.characters.find(c => c.characterId === d.playerId)?.initialLocationId
  const prologues: FlowCard[] = d.activities
    .filter(a => a.beats.length)
    .map(a => ({
      nodeId: 'activity:' + a.key,
      lane: 'activity',
      kind: '序章',
      layer: '活动',
      title: name(a.key),
      lines: [a.beats.length + ' 幕开场剧情', ...a.beats.map(b => b.chapter)],
      ...script(a),
      raw: a,
      children: a.beats.map((b, i) => ({
        kind: '第 ' + (i + 1) + ' 幕',
        title: b.chapter,
        lines: lines(b.speaker, b.text),
        children: place(b.locationId),
        ...script(a),
        raw: b,
      })),
    }))
  function draftCard(x: PackFlowReport['drafts'][number]): FlowCard {
    return {
      nodeId: 'activity:' + (x.data.key ?? x.file),
      lane: 'activity',
      kind: '低代码草稿',
      layer: '活动',
      title: aliases.get(x.data.key ?? '') ?? chinese(x.data.title, '活动草稿'),
      lines: [],
      target: 'activity',
      id: x.data.key,
      raw: x,
    }
  }
  function activityLink(key: string): FlowCard[] {
    const draft = d.drafts.find(x => x.data.key === key)
    if (draft) return [draftCard(draft)]
    const a = d.activities.find(x => x.key === key)
    return a ? [{ kind: '活动', title: name(key), lines: [], ...script(a), raw: a }] : []
  }
  function eventCard(
    item: FlowEndingDeclaration & { kind?: string; activityKey?: string },
    kind: string,
    nodeId?: string,
  ): FlowCard {
    return {
      ...(nodeId && { nodeId }),
      lane: 'goal',
      kind: chinese(item.kind, kind),
      title: aliases.get(item.id ?? '') ?? chinese(item.title, kind),
      layer: '事件',
      target: 'rules',
      raw: item,
      lines: lines(description(item.summary), description(item.condition), list(item.variables)),
      children: [
        ...place(item.locationId),
        ...(item.characterIds ?? []).flatMap(actor),
        ...(item.activityKey ? activityLink(item.activityKey) : []),
        ...graph.filter(c => item.variables?.includes(c.id!)),
      ],
    }
  }
  const targets = new Map<string, { key: string; title: string }>()
  const groups = new Map<string, FlowCard[]>()
  for (const e of endings) {
    const group = e.group ?? '结局'
    const key = 'ending:' + group
    const card = eventCard(e, '结局')
    card.edgeLabel = description(e.condition) ?? '可达结局'
    const cards = groups.get(group) ?? []
    cards.push(card)
    groups.set(group, cards)
    targets.set(group, { key, title: aliases.get(group) ?? chinese(group, '结局') })
    if (e.id) targets.set(e.id, { key, title: card.title })
  }
  for (const s of stages) targets.set(s.id, { key: 'stage:' + s.id, title: chinese(s.title, '阶段') })
  const openingPrologues = prologues.filter(c => !claimed.has((c.raw as PackFlowReport['activities'][number]).key))
  const findings = [...d.audit.references, ...d.audit.notes]
  const districts: District[] = [
    {
      key: 'opening',
      core: {
        kind: '开局',
        title: opening ? name(opening) : chinese(d.world.title, '世界起点'),
        lines: lines(
          list(scene?.participantIds),
          d.world.description,
          ...d.activityHooks
            .filter(h => h.targetSlot)
            .map(h => (translate(h.point ?? '') ?? '活动结束') + ' → 时段 ' + h.targetSlot),
        ),
        children: [...actor(d.playerId), ...place(opening), ...openingPrologues],
        raw: d.flow?.labels ? { world: d.world, labels: d.flow.labels } : d.world,
      },
      cards: [
        ...openingPrologues,
        ...d.drafts.filter(x => !claimed.has(x.data.key ?? '')).map(draftCard),
        presets,
        communication,
        {
          nodeId: 'audit',
          lane: 'support',
          kind: '静态体检',
          title: findings.length + ' 条待核对提示',
          lines: findings.map(x => (/[a-zA-Z]/u.test(x) ? '引用或脚本需要核对，请开启代码视图查看来源' : x)),
          raw: findings,
        },
        {
          nodeId: 'cast-places',
          lane: 'support',
          kind: '角色与地点',
          title: d.characters.length + ' 名角色 · ' + d.locations.length + ' 处地点',
          lines: lines(list(scene?.participantIds)),
          children: [
            ...d.characters.flatMap(c => actor(c.characterId)),
            ...d.locations.flatMap(l => place(l.locationId)),
          ],
        },
      ],
    },
  ]

  for (const p of d.phases) {
    const stage = p.stage
    const phase = stage?.when?.phase
    const matches = (t: { phase?: number }) =>
      !p.n ||
      !t.phase ||
      (stage ? phase == null || (Array.isArray(phase) ? phase.includes(t.phase) : phase === t.phase) : t.phase === p.n)
    const cards: FlowCard[] = []
    const stageLinks: DistrictLink[] = []
    const linkKeys = new Set<string>()
    const cardById = new Map<string, FlowCard>()
    const pushCard = (card: FlowCard) => {
      cards.push(card)
      if (card.nodeId) cardById.set(card.nodeId, card)
      return card
    }
    const pushLink = (link: DistrictLink) => {
      const pair = link.from + '->' + link.to
      if (link.from === link.to || linkKeys.has(pair)) return
      if (!cardById.has(link.from) || !cardById.has(link.to)) return
      linkKeys.add(pair)
      stageLinks.push(link)
    }
    const tagRelation = (card: FlowCard | undefined, text: string | undefined) => {
      if (!card || !text) return
      card.relations ??= []
      if (!card.relations.includes(text) && card.relations.length < 2) card.relations.push(text)
    }
    const stageMilestones: { nodeId: string; item: NonNullable<NonNullable<typeof stage>['milestones']>[number] }[] = []
    for (const [idx, item] of (stage?.milestones ?? []).entries()) {
      const nodeId = 'milestone:' + (item.id ?? idx)
      pushCard(eventCard(item, '关键事件', nodeId))
      stageMilestones.push({ nodeId, item })
    }
    for (const x of d.drafts)
      if (stage?.activities?.includes(x.data.key ?? '') && !d.activities.some(a => a.key === x.data.key))
        pushCard(draftCard(x))
    const projects = d.projects.filter(matches)
    const stageEvents = d.events.filter(matches)
    for (const ev of stageEvents)
      pushCard({
        nodeId: 'event:' + ev.id,
        lane: 'trigger',
        kind: '事件窗',
        layer: '事件',
        title: name(ev.id),
        target: 'rules',
        lines: lines(
          ev.triggerSlot != null && ev.deadlineSlot != null
            ? '时段 ' + ev.triggerSlot + '–' + ev.deadlineSlot
            : undefined,
          ev.summary,
        ),
        children: place(ev.locationId),
        raw: ev,
      })
    for (const pr of projects)
      pushCard({
        nodeId: 'project:' + pr.id,
        lane: 'goal',
        kind: '项目',
        layer: '事件',
        title: name(pr.id),
        target: 'rules',
        lines: lines(
          pr.deadlineSlot ? '截止时段 ' + pr.deadlineSlot : undefined,
          ...Object.values(pr.milestones).map(
            m =>
              m.label +
              ' · 消耗 ' +
              (m.cost ?? 1) +
              ' 格' +
              (m.needItemId ? ' · 推荐 ' + name(m.needItemId) : '') +
              (m.rewardAttr ? ' · ' + name(m.rewardAttr) + ' +' + (m.rewardDelta ?? 0) : ''),
          ),
        ),
        children: [...actor(pr.leadId), ...place(pr.locationId)],
        raw: pr,
      })
    const stageCues: PackFlowReport['activities'][number]['cues'] = []
    const stageActivities: {
      activity: PackFlowReport['activities'][number]
      links: PackFlowReport['activities'][number]['links']
    }[] = []
    for (const a of d.activities) {
      const mounted = stage?.activities?.includes(a.key)
      if (claimed.has(a.key) && !mounted) continue
      if (a.beats.length) {
        if (mounted) for (const c of prologues.filter(c => c.raw === a)) pushCard({ ...c })
        continue
      }
      for (const c of a.cues.filter(c => !p.n || c.phases.includes(p.n))) {
        const tests = []
        if (a.match?.includes('prologue-done')) tests.push('序章已结束')
        if (a.match?.includes('!fired.includes')) tests.push('同一幕启只触发一次')
        for (const [, field, op, num] of (c.test ?? '').matchAll(/\bpub\.(phase|slot)\)?\s*(===?|>=?|<=?)\s*(\d+)/gu))
          tests.push(
            (field === 'slot' ? '时段' : '阶段') +
              ' ' +
              op!.replace(/==+/u, '为').replace('>=', '≥').replace('<=', '≤') +
              ' ' +
              num,
          )
        for (const [, project, key] of (c.test ?? '').matchAll(
          /!pub\.projects\?\.\['([^']+)'\]\?\.milestones\?\.\['([^']+)'\]\?\.completedBy/gu,
        )) {
          const milestone = d.projects.find(pr => pr.id === project)?.milestones[key!]
          if (milestone) tests.push('尚未完成「' + milestone.label + '」')
        }
        for (const [, key] of (c.test ?? '').matchAll(
          /!\(pub\['activity-history'\][\s\S]*?entry\.activityKey === '([^']+)' && entry\.status === 'settled'/gu,
        ))
          tests.push('尚未结算「' + name(key!) + '」')
        stageCues.push(c)
        pushCard({
          nodeId: 'cue:' + c.id,
          lane: 'trigger',
          kind: '自动幕启',
          layer: '活动',
          title: aliases.get(c.id) ?? (stage ? chinese(c.label, '自动幕启') : c.label),
          ...script(a),
          lines: lines(
            c.speech ? '「' + c.speech + '」' : undefined,
            c.sceneNotice,
            c.narration,
            ...tests,
            list(c.events),
            c.actors.length ? '同场 · ' + list(c.actors) : undefined,
            list(c.locations),
          ),
          children: [...new Set([c.leadNpcId, ...c.actors])].flatMap(actor).concat(c.locations.flatMap(place)),
          raw: c,
        })
      }
      if (a.cues.length && !mounted) continue
      const links = a.links.filter(
        l => projects.some(pr => pr.id === l.projectId) && matches(l.override ? { phase: l.override } : {}),
      )
      if (a.links.length && !links.length && p.n && !mounted) continue
      const cost = p.costs?.[a.key]
      const outreach = a.outreach.match(
        /livePhase\s*>=\s*(\d+).*topic === 'outreach-negotiation'.*tier !== 'low'.*includes\('([^']+)'\)/u,
      )
      stageActivities.push({ activity: a, links })
      pushCard({
        nodeId: 'activity:' + a.key,
        lane: 'activity',
        kind: '正式活动',
        title: name(a.key),
        layer: '活动',
        ...script(a),
        lines: lines(
          a.phases
            .map((step, i) => aliases.get(step) ?? chinese(a.phaseLabels[step], translate(step) ?? '步骤 ' + (i + 1)))
            .join(' → '),
          cost != null ? '行动点 ' + cost : undefined,
          a.definition.opening,
          outreach
            ? '第 ' +
                outreach[1] +
                ' 阶段起，与' +
                name(outreach[2]!) +
                '共同完成外联协商且评级至少稳妥，可达成外联和解'
            : undefined,
          ...links.map(l => l.label),
          ...a.operations.map(o => o.label),
        ),
        children: [...a.locations.flatMap(place), ...(a.definition.participants?.candidates ?? []).flatMap(actor)],
        raw: a,
      })
    }
    const docs = knowledge.filter(k => p.knowledge.includes(k.id!))
    const knowledgeCard = pushCard({
      nodeId: 'knowledge',
      lane: 'support',
      kind: '条件知识库',
      title: docs.length + ' 篇候选知识',
      target: 'knowledge',
      layer: '知识',
      lines: ['常驻 ' + p.total + (d.budget ? ' / 预算 ' + d.budget : '') + ' 字', ...docs.map(k => k.title)],
      children: docs,
      raw: docs.map(k => k.raw),
    })
    const vars = graph.filter(g => !p.n || p.variables.includes(g.id!))
    const varsCard = pushCard({
      nodeId: 'vars',
      lane: 'support',
      kind: '权威状态变更',
      title: vars.length + ' 项关联变量与事件',
      layer: '变量',
      lines: vars.map(v => v.title + ' · ' + v.lines.at(-1)),
      target: 'rules',
      children: vars,
    })
    const rhythm = beats.filter((_, i) => !p.n || d.pacing.beats[i]!.phases.includes(p.n))
    const def = d.pacing.definition
    const rhythmCard = pushCard({
      nodeId: 'rhythm',
      lane: 'support',
      kind: '节奏与反思',
      layer: '节奏',
      title: rhythm.length + ' 节拍 · ' + p.reflections.length + ' 反思',
      target: 'rules',
      lines: lines(
        def.chance != null ? '基础概率 ' + Math.round(def.chance * 100) + '%' : undefined,
        def.cooldownRounds
          ? '冷却轮数 · 低 ' +
              (def.cooldownRounds.low ?? '—') +
              ' / 中 ' +
              (def.cooldownRounds.medium ?? '—') +
              ' / 高 ' +
              (def.cooldownRounds.high ?? '—')
          : undefined,
        def.repeatAfterRounds ? '同类默认隔 ' + def.repeatAfterRounds + ' 轮再现' : undefined,
        def.cycleRounds ? '起伏周期 ' + def.cycleRounds + ' 轮' : undefined,
        def.stagnation?.afterRounds ? '停滞 ' + def.stagnation.afterRounds + ' 轮后提升触发概率' : undefined,
        ...rhythm.map(b => b.title),
        rhythm[0]?.lines.at(-1),
      ),
      children: [...rhythm, ...p.reflections.map(i => reflections[i]!)],
      raw: def,
    })
    const wakesCard = pushCard({
      nodeId: 'wakes',
      lane: 'support',
      kind: '自主机会',
      layer: '节奏',
      title: p.wakes.length + ' 条唤醒条件',
      target: 'autonomy',
      lines: ['给角色机会，不代写', ...new Set(p.wakes.map(i => wakes[i]!.title))],
      children: p.wakes.map(i => wakes[i]!),
    })
    pushCard(presets)
    pushCard(communication)

    // 建立本阶段卡片之间的真实语义关联（上层玩法链 + 下层状态与认知驱动链）。
    const activityProjects = new Map<string, Set<string>>()
    for (const { activity, links } of stageActivities) {
      const actId = 'activity:' + activity.key
      const actCard = cardById.get(actId)
      const linked = new Set<string>()
      for (const l of links) {
        const projId = 'project:' + l.projectId
        const projCard = cardById.get(projId)
        if (!projCard) continue
        linked.add(l.projectId)
        pushLink({ from: actId, to: projId, label: '推进里程碑', tier: 'wings', kind: 'story' })
        tagRelation(actCard, '推进 · ' + projCard.title)
        tagRelation(projCard, '活动 · ' + (actCard?.title ?? name(activity.key)))
      }
      activityProjects.set(activity.key, linked)
    }
    for (const { nodeId, item } of stageMilestones) {
      const mCard = cardById.get(nodeId)
      if (item.activityKey) {
        const actId = 'activity:' + item.activityKey
        const actCard = cardById.get(actId)
        if (actCard) {
          pushLink({ from: actId, to: nodeId, label: '推进里程碑', tier: 'wings', kind: 'story' })
          tagRelation(actCard, '推进 · ' + (mCard?.title ?? ''))
          tagRelation(mCard, '活动 · ' + actCard.title)
        }
      }
    }
    for (const ev of stageEvents) {
      const evId = 'event:' + ev.id
      const evCard = cardById.get(evId)
      const projId = ev.linkedProjectId ? 'project:' + ev.linkedProjectId : undefined
      const projCard = projId ? cardById.get(projId) : undefined
      if (projId && projCard) {
        pushLink({ from: evId, to: projId, label: '对应项目', tier: 'wings', kind: 'story' })
        tagRelation(evCard, '对应 · ' + projCard.title)
        tagRelation(projCard, '事件 · ' + (evCard?.title ?? name(ev.id)))
      }
    }
    for (const c of stageCues) {
      const cueId = 'cue:' + c.id
      const cueCard = cardById.get(cueId)
      let connected = false
      for (const evKey of c.events) {
        const evId = 'event:' + evKey
        const evCard = cardById.get(evId)
        if (!evCard) continue
        pushLink({ from: evId, to: cueId, label: '触发幕启', tier: 'wings', kind: 'story' })
        tagRelation(cueCard, '事件 · ' + evCard.title)
        connected = true
      }
      const linkedActs: string[] = []
      for (const actKey of c.activities) {
        const actId = 'activity:' + actKey
        const actCard = cardById.get(actId)
        if (!actCard) continue
        pushLink({ from: cueId, to: actId, label: '引出', tier: 'wings', kind: 'story' })
        tagRelation(cueCard, '引出 · ' + actCard.title)
        linkedActs.push(actKey)
        connected = true
      }
      for (const projKey of c.projects) {
        const projId = 'project:' + projKey
        const projCard = cardById.get(projId)
        if (!projCard) continue
        tagRelation(cueCard, '关联 · ' + projCard.title)
        const bridged = linkedActs.some(k => activityProjects.get(k)?.has(projKey))
        if (!bridged) pushLink({ from: cueId, to: projId, label: '关联', tier: 'wings', kind: 'story' })
        connected = true
      }
      if (!connected && c.leadNpcId && c.locations.length) {
        const peer = projects.find(
          pr => pr.leadId === c.leadNpcId && pr.locationId && c.locations.includes(pr.locationId),
        )
        if (peer) {
          const via = stageActivities.find(
            x =>
              activityProjects.get(x.activity.key)?.has(peer.id) &&
              peer.locationId &&
              x.activity.locations.includes(peer.locationId),
          )
          if (via) {
            const actId = 'activity:' + via.activity.key
            pushLink({ from: cueId, to: actId, label: '同场', tier: 'wings', kind: 'story' })
            tagRelation(cueCard, '同场 · ' + (cardById.get(actId)?.title ?? name(via.activity.key)))
          } else {
            const projId = 'project:' + peer.id
            pushLink({ from: cueId, to: projId, label: '同场', tier: 'wings', kind: 'story' })
            tagRelation(cueCard, '同场 · ' + (cardById.get(projId)?.title ?? name(peer.id)))
          }
        }
      }
    }
    const dataLink = (from: string, to: string, label: string) =>
      pushLink({ from, to, label, tier: 'context', kind: 'data' })
    dataLink('vars', 'knowledge', '按状态筛选')
    dataLink('vars', 'rhythm', '触发节拍')
    dataLink('rhythm', 'wakes', '监听唤醒')
    dataLink('knowledge', 'presets', '组装上下文')
    dataLink('presets', 'communication', '联络与记忆')
    if (vars.length) {
      const varDrivers: string[] = []
      if (docs.length) {
        const docKeys = [
          ...new Set(
            d.knowledge
              .filter(k => p.knowledge.includes(k.documentId))
              .flatMap(k =>
                k.terms
                  .filter(t => ['public', 'self'].includes(t.path[0]!) && t.path.length === 2)
                  .map(t => t.path[1]!),
              ),
          ),
        ]
        if (docKeys.length) tagRelation(knowledgeCard, '依据 · ' + docKeys.slice(0, 2).map(name).join('、'))
        varDrivers.push('条件知识')
      }
      if (rhythm.length || p.reflections.length) {
        const rhythmKeys = [
          ...new Set([
            ...d.pacing.beats.filter(b => !p.n || b.phases.includes(p.n)).flatMap(b => b.reads),
            ...p.reflections.map(i => (d.reflections[i]?.kind === 'status' ? d.reflections[i]!.key : undefined)),
          ]),
        ].filter((k): k is string => !!k)
        if (rhythmKeys.length) tagRelation(rhythmCard, '依据 · ' + rhythmKeys.slice(0, 2).map(name).join('、'))
        varDrivers.push('节奏反思')
      }
      if (p.wakes.length) {
        const wakeKeys = [...new Set(p.wakes.map(i => d.wakes[i]?.statusKey).filter((k): k is string => !!k))]
        if (wakeKeys.length) tagRelation(wakesCard, '监听 · ' + wakeKeys.slice(0, 2).map(name).join('、'))
        varDrivers.push('自主机会')
      }
      if (varDrivers.length) tagRelation(varsCard, '驱动 · ' + varDrivers.join('、'))
    }
    const section = stage ? '' : (d.rules.sections[p.n ?? 0] ?? '')
    const thresholds = [
      ...section.matchAll(/const (?:tier|examMockTier|qualifiersTier|examTier|nationalsTier) = ([^;]+);/gu),
    ].map(m => condition(m[1]!))
    const core: FlowCard = {
      kind: chinese(stage?.kind, p.n ? '第 ' + p.n + ' 阶段' : '全包'),
      title: stage ? chinese(stage.title, '阶段指引') : (p.title ?? '阶段指引'),
      ...(stage && { id: stage.id }),
      lines: lines(
        description(stage?.range),
        description(stage?.summary),
        ...Object.entries(stage?.when ?? {}).map(([key, value]) =>
          formatSchemaTerm(
            { path: ['public', key], tests: Array.isArray(value) ? { enum: value } : { const: value } },
            lookup,
          ),
        ),
        ...(stage?.next ?? []).map(n => {
          const edge = typeof n === 'string' ? { to: n } : n
          return lines(
            description(edge.label),
            '→ ' + (targets.get(edge.to)?.title ?? '待核对去向'),
            description(edge.condition),
          ).join(' · ')
        }),
        p.from ? '时段 ' + p.from + '–' + p.to : undefined,
        p.guide,
        p.boundary ? '结束后 → ' + p.boundary.label : undefined,
        ...thresholds,
      ),
      children: cards,
      raw: { ...p, section },
    }
    const next = new Set<string>()
    const exits = new Map<string, string>()
    for (const item of stage?.next ?? []) {
      const target = targets.get(typeof item === 'string' ? item : item.to)
      if (target) {
        next.add(target.key)
        const label = typeof item === 'string' ? undefined : (description(item.condition) ?? description(item.label))
        exits.set(target.key, label ?? target.title)
      }
    }
    if (stage)
      for (const e of endings) {
        if (typeof e.from === 'string' ? e.from === stage.id : e.from?.includes(stage.id)) {
          const key = 'ending:' + (e.group ?? '结局')
          if (!next.has(key)) core.lines.push('→ ' + (aliases.get(e.group ?? '') ?? chinese(e.group, '结局')))
          next.add(key)
          if (!exits.has(key)) exits.set(key, description(e.condition) ?? targets.get(e.group ?? '结局')!.title)
        }
      }
    const settlement = section.includes('academyOutcome') && d.rules.outcomes.length > 0
    const departure =
      !stage && p === (d.phases.findLast(phase => phase.to) ?? d.phases.at(-1)) && d.rules.choices.length > 0
    const groupedEndings =
      groups.size > 0 &&
      p === d.phases.at(-1) &&
      !stages.some(s => s.next?.length) &&
      !endings.some(e => e.from?.length)
    if (groupedEndings) for (const [group] of groups) core.lines.push('→ ' + targets.get(group)!.title)
    if (p.boundary || thresholds.length || next.size || settlement || departure || groupedEndings) {
      const title =
        next.size > 1 || (groupedEndings && groups.size > 1)
          ? '路线分叉判定'
          : settlement
            ? '学院归宿判定'
            : departure
              ? '选择毕业去向'
              : p.boundary
                ? '时段 ' + p.to + ' · 进入' + p.boundary.label.split(' · ').at(-1)
                : next.size
                  ? '确认下一站'
                  : '阶段结算'
      pushCard({
        nodeId: 'exit',
        kind: '出口判定',
        title: title + '？',
        edgeLabel: p.boundary && !settlement ? '时段 ' + p.to + ' 结束' : '完成结算',
        lines: lines(...core.lines, settlement ? '按优先顺序裁定学院归宿' : departure ? '核对可选去向' : undefined),
        raw: core.raw,
        target: 'rules',
      })
    }
    districts.push({
      exits,
      key: stage ? 'stage:' + stage.id : 'phase:' + (p.n ?? 0),
      core,
      cards,
      next: [...next],
      links: stageLinks,
    })
    if (settlement) {
      const endings = d.rules.outcomes.map(
        (o, i): FlowCard => ({
          kind: '结局 ' + (i + 1),
          title: o.label,
          edgeLabel: !o.condition
            ? '兜底'
            : o.condition.includes('优胜')
              ? '优胜条件'
              : o.condition.includes('outreachOk')
                ? '和解条件'
                : '符合条件',
          lines: [o.condition ? condition(o.condition) : '前序条件未命中时'],
          target: 'rules',
          raw: o,
        }),
      )
      districts.push({
        key: 'academy:' + p.n,
        core: { kind: '结局', title: '学院归宿', lines: ['按优先顺序裁定'], children: endings },
        outcomes: true,
        cards: endings,
      })
    }
    if (departure) {
      const choices = d.rules.choices.map(
        (o): FlowCard => ({
          kind: '去向',
          edgeLabel:
            ({ music: '参与音乐项目', council: '参与理事会', outreach: '参与外联或会谈' } as Record<string, string>)[
              o.test ?? ''
            ] ?? (o.condition ? '符合条件' : '随时可选'),
          title: o.label,
          lines: [
            (
              {
                music: '参与音乐项目或合排',
                council: '参与理事会筹备或校园协同',
                outreach: '参与外联或家庭会谈',
              } as Record<string, string>
            )[o.test ?? ''] ?? (o.condition ? '符合指定条件' : '随时可选'),
          ],
          target: 'rules',
          raw: o,
        }),
      )
      districts.push({
        key: 'choices',
        core: { kind: '离校', title: '毕业去向', lines: [choices.length + ' 种选择'], children: choices },
        outcomes: true,
        cards: choices,
      })
    }
  }
  for (const [group, cards] of groups)
    districts.push({
      outcomes: true,
      key: 'ending:' + group,
      core: {
        kind: '结局',
        title: aliases.get(group) ?? chinese(group, '结局'),
        lines: cards.map(c => c.title),
        children: cards,
        raw: cards.map(c => c.raw),
      },
      cards,
    })
  if (stages.length && districts.some(r => r.next?.length)) districts[0]!.next = [districts[1]!.key!]
  // 同一幕启或专题可能跨越多个阶段，角色视角只保留首次出现的卡片。
  const related = new Map<unknown, FlowCard>()
  for (const district of districts)
    for (const card of district.cards) {
      if (
        (['项目', '自动幕启', '正式活动'].includes(card.kind) || (d.flow && card.layer === '事件')) &&
        !related.has(card.raw)
      )
        related.set(card.raw, card)
    }
  for (const role of roles) {
    const linked = [...related.values()].filter(card =>
      card.children?.some(child => child.target === 'character' && child.id === role.id),
    )
    role.children?.push(...linked)
  }
  const visited = new Set<FlowCard>()
  function localize(card: FlowCard) {
    if (visited.has(card)) return
    visited.add(card)
    card.title = prose(card.title)
    card.lines = card.lines.map(prose)
    if (card.relations) card.relations = card.relations.map(prose)
    card.children?.forEach(localize)
  }
  for (const { core, cards } of districts) {
    localize(core)
    cards.forEach(localize)
  }
  graph.forEach(localize)
  roles.forEach(localize)
  return { districts, graph, roles }
}

export interface Point {
  x: number
  y: number
}
export interface Camera extends Point {
  z: number
}
export const cardWidth = 236,
  cardHeight = 112
const stride = cardWidth + 34,
  row = cardHeight + 44
function step(card: FlowCard) {
  if (card.nodeId === 'exit') return 5
  if (card.lane === 'trigger') return card.kind === '自动幕启' ? 2 : 1
  return card.lane === 'activity' ? 3 : 4
}
const supportColumns = [
  ['vars', 'rhythm', 'wakes', 'audit', 'cast-places'],
  ['knowledge', 'presets', 'communication'],
]

function planDistrict(d: District) {
  const story = d.cards.filter(c => c.lane !== 'support' && step(c) !== 5)
  const exit = d.cards.find(c => step(c) === 5)
  const links = d.links ?? []
  // 优先把相邻步骤串成竖列。共享项目保留其他入边，不复制卡片。
  const byId = new Map(story.map(c => [c.nodeId, c]))
  const columns = story.map(c => [c])
  const distance = (l: DistrictLink) => step(byId.get(l.to)!) - step(byId.get(l.from)!)
  for (const l of links
    .filter(l => l.kind === 'story' && byId.has(l.from) && byId.has(l.to))
    .sort((a, b) => distance(a) - distance(b))) {
    const a = columns.find(col => col.includes(byId.get(l.from)!))!
    const b = columns.find(col => col.includes(byId.get(l.to)!))!
    if (a.at(-1)?.nodeId !== l.from || b[0]?.nodeId !== l.to || distance(l) <= 0) continue
    a.push(...b)
    columns.splice(columns.indexOf(b), 1)
  }
  // 共享项目两端靠近，并将活动列放在右侧，给状态与上下文留出接线空间。
  const order = (col: FlowCard[]) => {
    const ids = new Set(col.map(c => c.nodeId))
    if (col.some(c => step(c) === 3)) {
      const eventFeedsGoal = links.some(l => ids.has(l.to) && !ids.has(l.from) && l.from.startsWith('event:'))
      return eventFeedsGoal ? 2 : 3
    }
    return links.some(l => ids.has(l.from) && !ids.has(l.to)) ? 1 : 0
  }
  columns.sort((a, b) => order(a) - order(b))
  const support = supportColumns.map(ids => ids.flatMap(id => d.cards.filter(c => c.nodeId === id)))
  const supportRows = Math.max(...support.map(col => col.length))
  const steps = [...new Set(story.map(step))].sort()
  const mainWidth = Math.max(420, columns.length * stride - 34)
  const mainHeight = (steps.length + Number(!!exit)) * row + 160
  const supportHeight = supportRows * row + 94
  const height = Math.max(mainHeight, supportHeight)
  return { columns, steps, support, supportRows, supportHeight, mainWidth, mainHeight, height, exit }
}
type Item = Point & {
  card: FlowCard
  nodeKey: string
  tier: 'core' | 'wings' | 'context'
  width: number
  height: number
  step?: number
  tone: 'world' | 'decision' | 'author' | 'quiet'
}
function shortLabel(value: string) {
  return value.length > 12 ? value.slice(0, 11) + '…' : value
}
function drawLink(a: Item, b: Item, label: string) {
  const context = a.tier === 'context' || b.tier === 'context'
  let sx = a.x,
    sy = a.y + a.height / 2,
    ex = b.x,
    ey = b.y - b.height / 2
  let labelX = (sx + ex) / 2,
    labelY = (sy + ey) / 2,
    angle = 90,
    bends = ''
  if (!context && a.tier === 'core' && b.step !== 5) {
    sx = labelX = ex
    labelY = sy + 25
  } else if (b.step === 5 && a.tier !== 'core') {
    labelX = sx
    labelY = sy + 17
    bends = ' V ' + (ey - 13) + ' H ' + ex
  } else if (context && a.tier !== b.tier) {
    const inject = a.tier === 'context'
    const main = inject ? b : a
    const channel = main.x + main.width / 2
    angle = inject ? 180 : 0
    if (inject) {
      sx = a.x - a.width / 2
      sy = a.y
      ex = channel
      ey = main.y + 24
      const track = a.y + row + cardHeight / 2 + 20
      bends = ' h -26 V ' + track + ' H ' + (ex + 36) + ' V ' + ey
    } else {
      sx = channel
      sy = main.y - 24
      ex = b.x - b.width / 2
      ey = b.y
      bends = ' H ' + (ex - 30) + ' V ' + ey
    }
    labelX = channel + 83
    labelY = inject ? ey : sy
  } else if (a.y === b.y) {
    sx += a.width / 2
    ex -= b.width / 2
    sy = ey = a.y
    angle = 0
  } else if (sx !== ex && ey - sy > row) {
    const dir = Math.sign(ex - sx)
    sx += (dir * a.width) / 2
    sy = a.y
    const side = sx + dir * 17
    bends = ' H ' + side + ' V ' + (ey - 31) + ' H ' + ex
    labelX = side
    labelY = sy + row / 2
  } else if (sx !== ex) {
    bends = ' V ' + (sy + 18) + ' H ' + ex
    labelY = sy + 18
  }
  return {
    fromKey: a.nodeKey,
    toKey: b.nodeKey,
    fromLayer: a.card.layer,
    toLayer: b.card.layer,
    tier: context ? 'context' : 'wings',
    kind: context ? 'data' : 'story',
    d: 'M ' + sx + ' ' + sy + bends + ' L ' + ex + ' ' + ey,
    labelX,
    labelY,
    label: shortLabel(label),
    arrowTransform: 'translate(' + ex + ' ' + ey + ') rotate(' + angle + ')',
  }
}
function placeDistrict(d: District, plan: ReturnType<typeof planDistrict>, key: string, x: number, y: number) {
  const { mainWidth, mainHeight, steps, columns, support, supportRows, exit } = plan
  const left = x - mainWidth / 2,
    right = x + mainWidth / 2,
    top = y - mainHeight / 2
  const items: Item[] = []
  const links: ReturnType<typeof drawLink>[] = []
  const put = (
    card: FlowCard,
    cx: number,
    cy: number,
    tier: Item['tier'],
    tone: Item['tone'],
    width = cardWidth,
    h = cardHeight,
  ) => {
    const item: Item = {
      card,
      nodeKey: key + ':' + (tier === 'core' ? 'core' : (card.nodeId ?? items.length)),
      x: cx,
      y: cy,
      tier,
      tone,
      width,
      height: h,
      ...(tier === 'core' ? { step: 0 } : tier === 'wings' && !d.outcomes ? { step: step(card) } : {}),
    }
    items.push(item)
    return item
  }
  const core = put(d.core, x, top + 80, 'core', 'world', mainWidth, 96)
  for (const [index, col] of columns.entries()) {
    for (const c of col) {
      const cx = x + (index - (columns.length - 1) / 2) * stride
      put(c, cx, core.y + (steps.indexOf(step(c)) + 1) * row, 'wings', [2, 3].includes(step(c)) ? 'decision' : 'world')
    }
  }
  const story = items.slice(1)
  const gate = exit ? put(exit, x, core.y + (steps.length + 1) * row, 'wings', 'decision', 420, 116) : undefined
  const supportTop = y - plan.supportHeight / 2
  for (const [col, group] of support.entries()) {
    for (const [i, c] of group.entries()) {
      put(
        c,
        right + 158 + cardWidth / 2 + col * (cardWidth + 110),
        supportTop + 120 + i * row,
        'context',
        c.nodeId === 'vars' ? 'decision' : col ? 'author' : 'quiet',
      )
    }
  }
  const byId = new Map(items.map(p => [p.card.nodeId, p]))
  const incoming = new Set<Item>(),
    outgoing = new Set<Item>()
  for (const l of d.links ?? []) {
    const a = byId.get(l.from),
      b = byId.get(l.to)
    if (!a || !b) continue
    incoming.add(b)
    outgoing.add(a)
    links.push(drawLink(a, b, l.label))
  }
  for (const p of story) {
    if (!incoming.has(p)) links.push(drawLink(core, p, p.card.edgeLabel ?? '进入本阶段'))
    if (gate && !outgoing.has(p)) links.push(drawLink(p, gate, '到达边界'))
  }
  if (gate && !story.length) links.push(drawLink(core, gate, '结算'))
  const vars = byId.get('vars'),
    presets = byId.get('presets')
  const activity = story.findLast(p => p.step === 3)
  const source = activity ?? story.at(-1) ?? core
  if (vars) links.push(drawLink(source, vars, '读写状态'))
  if (presets) links.push(drawLink(presets, source, '注入上下文'))
  const contacts = byId.get('communication')
  if (presets && contacts && !vars) links.push(drawLink(presets, contacts, '联络与记忆'))
  return {
    key,
    x,
    y,
    core: d.core,
    items,
    links,
    gate,
    zone: { x: left - 34, y: top, width: mainWidth + 68, height: mainHeight },
    support: supportRows ? { x: right + 75, y: supportTop, width: 702, height: plan.supportHeight } : undefined,
  }
}

// 回边只参与绘制，按剩余有向无环图的最长路径分层。
function ranksOf(next: number[][]) {
  const state = next.map(() => 0),
    rank = next.map(() => 0),
    order: number[] = []
  function visit(i: number) {
    state[i] = 1
    for (const j of next[i]!) if (!state[j]) visit(j)
    state[i] = 2
    order.push(i)
  }
  next.forEach((_, i) => {
    if (!state[i]) visit(i)
  })
  for (const i of order.reverse()) {
    state[i] = 3
    for (const j of next[i]!) if (state[j] !== 3) rank[j] = Math.max(rank[j]!, rank[i]! + 1)
  }
  return rank
}
export function landmarkScale(z: number, minLayerGap: number, maxScale: number) {
  return Math.min(1 / z, (minLayerGap * 0.72) / 52, maxScale)
}
export function layoutWorld(districts: District[]) {
  const explicit = districts.some(d => d.next?.length)
  const keys = districts.map((d, i) => d.key ?? String(i))
  const indices = new Map(keys.map((k, i) => [k, i]))
  const endings = districts.flatMap((d, i) => (d.key?.startsWith('ending:') ? [i] : []))
  const next = districts.map((d, i) => {
    if (explicit) return [...new Set(d.next)].flatMap(key => (indices.has(key) ? [indices.get(key)!] : []))
    if (endings.length && i >= endings[0]! - 1) return i === endings[0]! - 1 ? endings : []
    return i + 1 < districts.length ? [i + 1] : []
  })
  const ranks = ranksOf(next)
  if (explicit) {
    const destinations = new Set(next.flat())
    const last = Math.max(...ranks)
    for (const i of endings) if (!destinations.has(i)) ranks[i] = last
  }
  const layers = Array.from({ length: Math.max(0, ...ranks) + 1 }, (): number[] => [])
  ranks.forEach((rank, i) => layers[rank]!.push(i))
  const plans = districts.map(planDistrict)
  const minLayerGap = Math.max(860, ...plans.map(p => p.height + 180))
  const breadth = Math.max(...layers.map(l => l.length))
  const spacing = Math.max(4200, ...plans.map(p => p.mainWidth + 1750))
  const maxScale = breadth > 1 ? spacing / 396 : 20
  const width = spacing * Math.max(1, breadth),
    height = minLayerGap * layers.length
  const regions = districts.map((d, i) => {
    const rank = ranks[i]!,
      layer = layers[rank]!
    const x = width / 2 + (layer.indexOf(i) - (layer.length - 1) / 2) * spacing
    return placeDistrict(d, plans[i]!, keys[i]!, x, (rank + 0.5) * minLayerGap)
  })
  const edges = next.flatMap((targets, i) =>
    targets.map((j, k) => {
      const a = regions[i]!,
        b = regions[j]!,
        dx = b.x - a.x,
        dy = b.y - a.y
      const direct = dy === minLayerGap
      const turn = width - 50 - ((i * 2 + k) % 12) * 9
      const points: Point[] = [a]
      const mid = a.y + minLayerGap / 2
      if (!direct)
        points.push(
          { x: a.x, y: mid },
          { x: turn, y: mid },
          { x: turn, y: b.y - minLayerGap / 2 },
          { x: b.x, y: b.y - minLayerGap / 2 },
        )
      points.push(b)
      const fraction = dx ? 0.56 : 0.5
      const ax = direct ? a.x + dx * fraction : turn,
        ay = direct ? a.y + dy * fraction : (a.y + b.y) / 2
      const angle = direct ? (Math.atan2(dy, dx) * 180) / Math.PI : dy > 0 ? 90 : -90
      const label = districts[i]!.exits?.get(b.key) ?? (a.gate?.card.edgeLabel ?? '进入') + ' · ' + b.core.title
      const endY = b.items[0]!.y - b.items[0]!.height / 2
      const startY = a.gate ? a.gate.y + a.gate.height / 2 : a.zone.y + a.zone.height
      const laneX = a.x + (k - (targets.length - 1) / 2) * 210
      const path =
        'M ' +
        a.x +
        ' ' +
        startY +
        ' v 22 H ' +
        laneX +
        ' V ' +
        mid +
        (direct ? '' : ' H ' + turn + ' V ' + (b.y - minLayerGap / 2)) +
        ' H ' +
        b.x +
        ' V ' +
        endY
      return {
        from: a.key,
        to: b.key,
        points: points.map(p => p.x + ',' + p.y).join(' '),
        branchLabel: direct && targets.length === 2 && dx !== 0 ? { x: ax, y: ay, dir: Math.sign(dx) } : undefined,
        transform: 'translate(' + ax + ' ' + ay + ') rotate(' + angle + ')',
        path,
        label: shortLabel(label),
        labelX: laneX,
        labelY: startY + 48,
        end: 'translate(' + b.x + ' ' + endY + ')',
      }
    }),
  )
  return { regions, width, height, explicit, edges, minLayerGap, maxScale }
}
export function smoothstep(low: number, high: number, z: number) {
  const t = Math.min(1, Math.max(0, (z - low) / (high - low)))
  return t * t * (3 - 2 * t)
}
export function lodWeights(z: number) {
  return {
    overview: 1 - smoothstep(0.42, 0.58, z),
    core: smoothstep(0.44, 0.62, z),
    wings: smoothstep(0.58, 0.8, z),
    context: smoothstep(0.98, 1.16, z),
    detail: smoothstep(1.18, 1.5, z),
    level: z < 0.6 ? 1 : z < 0.98 ? 2 : z < 1.36 ? 3 : 4,
  }
}
export function zoomAt(camera: Camera, point: Point, z: number): Camera {
  const ratio = z / camera.z
  return { x: point.x + (camera.x - point.x) * ratio, y: point.y + (camera.y - point.y) * ratio, z }
}
export function interpolate(a: Camera, b: Camera, t: number): Camera {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }
}
