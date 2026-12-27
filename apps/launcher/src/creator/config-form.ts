import type {
  ConfigField,
  ConfigObject,
  ConfigRecords,
  ConfigValue,
  FormKind,
} from '@perspectra/world-pack/editor-config'
import { configObject } from '@perspectra/world-pack/editor-config'
const labels: Record<string, string> = {
  plugin: '玩法声明',
  id: '标识',
  version: '版本',
  sheet: '角色卡模板',
  stats: '数值',
  skills: '技能',
  characters: '角色卡',
  hosts: '可担任主持的角色',
  scenarios: '预写剧本',
  themes: '预设题目',
  dice: '检定骰',
  key: '键',
  label: '显示名',
  max: '上限',
  min: '下限',
  modifier: '修正值',
  title: '标题',
  opening: '开场',
  truth: '主持人掌握的真相',
  endings: '结局',
  content: '剧本内容',
  kind: '类型',
  name: '名称',
  description: '描述',
  public: '公开',
  location: '所在地点',
  scope: '作用范围',
  target: '目标',
  effects: '技能效果',
  cost: '属性消耗',
  resourceCost: '资源消耗',
  requires: '使用条件',
  amount: '基础数值',
  adjustments: '数值修正',
  multiplier: '乘数',
  value: '引用数值',
  atLeast: '至少达到',
  element: '元素',
  resistance: '抗性属性',
  status: '战斗状态',
  turns: '持续回合',
  polarity: '性质',
  delta: '改变量',
  combatStatuses: '战斗状态',
  timing: '结算时机',
  modifiers: '战斗修正',
  attributeModifiers: '属性修正',
  tick: '每次结算效果',
  fireResistance: '火焰抗性',
  battleValues: '战斗数值',
  shared: '全场共享',
  attributes: '单位属性',
  resources: '单位资源',
  initial: '初始值',
  onHpLoss: '损失生命时消耗',
  onZeroStatus: '归零时施加状态',
  equipment: '装备',
  consumables: '消耗品',
  slot: '装备槽',
  slots: '装备槽位',
  resistances: '抗性',
  attack: '攻击',
  defense: '防御',
  speed: '速度',
  restore: '恢复',
  rest: '休息',
  enemies: '敌人',
  hp: '生命',
  strategy: '策略',
  lines: '台词',
  encounter: '开战',
  defeated: '战败',
  vault: '物品暂存地点',
  maps: '遭遇地图',
  locationId: '入口地点',
  locations: '适用地点',
  narration: '地点描述',
  first: '初次到达',
  again: '再次到达',
  engage: '开战方式',
  drops: '战利品',
  chest: '宝箱物品',
  exits: '出口',
  to: '目的地',
  holds: '需要持有物品',
  lockedReason: '未解锁提示',
  scripted: '演出',
  when: '触发时机',
  round: '回合',
  characterId: '角色',
  say: '台词',
  skill: '使用技能',
  defeat: '战败返回',
  retreat: '撤退',
  party: '队伍',
  leader: '领队',
  lockDuringBattle: '战斗中锁定队伍',
  damage: '伤害',
  heal: '治疗',
  shield: '护盾',
  cleanse: '净化',
  negative: '负面',
  positive: '正面',
  fire: '火焰',
  ally: '己方',
  opponent: '敌方',
  self: '自己',
  one: '单体',
  all: '全体',
  actor: '行动者',
  attribute: '属性',
  resource: '资源',
  place: '地点',
  item: '物品',
  npc: '剧中角色',
  'round-end': '回合结束',
  'after-action': '行动后',
  'lowest-hp': '生命最低优先',
  random: '随机',
  full: '全部恢复',
  stay: '原地',
  back: '返回',
  turn: '指定回合',
  enter: '首次到达',
  'enemy-defeated': '敌人全灭',
  'on-enter': '进入即开战',
  optional: '玩家选择',
}
export const fieldLabel = (key: string) => (Object.hasOwn(labels, key) ? labels[key]! : key)
export const formNames = {
  plugin: '玩法配置',
  rpg: 'RPG',
  trpg: '跑团',
  communication: '通讯录',
  autonomy: '自主机会',
  stage: '舞台',
  components: '舞台组件',
  world: '世界开局',
  portrayal: '人物设定',
  cognition: '初始认知',
  memory: '记忆设置',
}
const setupLabels: Record<string, string> = {
  roundQueueLimit: '每轮队列上限',
  playerInputPolicy: '玩家输入方式',
  initialFacts: '开局事实',
  factId: '事实标识',
  proposition: '命题内容',
  initialAudience: '开局知情角色',
  'legacy-speech/v1': '玩家发言',
  'player-intent/v1': '玩家表达行动意图',
  summary: '摘要',
  speakingStyle: '说话风格',
  backgroundTextRef: '背景正文',
  drives: '动机',
  principles: '原则',
  text: '正文',
  profile: '记忆容量档位',
  attentionTopics: '关注话题',
  compact: '精简',
  standard: '标准',
  deep: '深入',
  initialAttention: '初始关注（仅 NPC，每条写一件值得留意的事）',
  observations: '观察',
  claims: '判断',
  goals: '目标',
  relationships: '关系',
  affects: '情绪',
  innerTensions: '内心冲突',
  commitments: '承诺',
  openLoops: '未了事项',
  content: '内容',
  value: '内容',
  epistemicKind: '信息来源',
  basisKeys: '依据',
  saliencePermille: '显著度（千分）',
  confidencePermille: '确信度（千分）',
  awareness: '自觉程度',
  stance: '立场',
  status: '状态',
  objective: '目标内容',
  priorityPermille: '优先级（千分）',
  parentGoalKey: '上级目标',
  targetKeys: '目标指向',
  blockerKeys: '阻碍',
  targetKey: '指向对象',
  target: '关系对象',
  type: '类型',
  facet: '关系侧面',
  intensityPermille: '强度（千分）',
  cause: '起因',
  expressionMode: '表露方式',
  duration: '持续时间',
  pressurePermille: '压力（千分）',
  poles: '冲突倾向',
  tendency: '倾向',
  impulseText: '内在冲动',
  strengthPermille: '力度（千分）',
  origin: '承诺来源',
  direct_observation: '亲眼所见',
  observed_action: '目睹行动',
  reported_speech: '听人转述',
  subjective_inference: '主观推断',
  self_intention: '自身意图',
  conscious: '清楚意识到',
  partially_conscious: '部分意识到',
  unrecognized: '未意识到',
  believed: '相信',
  suspected: '猜测',
  doubted: '怀疑',
  denied: '否认',
  active: '进行中',
  blocked: '受阻',
  completed: '完成',
  abandoned: '放弃',
  failed: '失败',
  registered: '已注册目标',
  narrative: '叙事目标',
  resolved: '已解决',
  affection: '好感',
  trust: '信任',
  distrust: '不信任',
  respect: '尊敬',
  dependence: '依赖',
  obligation: '义务',
  resentment: '怨恨',
  fear: '害怕',
  envy: '嫉妒',
  rivalry: '竞争',
  joy: '喜悦',
  sadness: '悲伤',
  anger: '愤怒',
  anxiety: '焦虑',
  shame: '羞耻',
  guilt: '内疚',
  relief: '释然',
  hope: '希望',
  disgust: '厌恶',
  pride: '自豪',
  loneliness: '孤独',
  surprise: '惊讶',
  curiosity: '好奇',
  concealed: '隐藏',
  restrained: '克制',
  leaking: '无意流露',
  overt: '公开表露',
  momentary: '瞬时',
  short_lived: '短暂',
  sustained: '持续',
  persistent_until_resolved: '直到解决',
  pursue: '追求',
  avoid: '回避',
  preserve: '维持',
  change: '改变',
  express: '表达',
  conceal: '隐瞒',
  promise: '许诺',
  agreement: '约定',
  accepted_request: '接受请求',
  duty: '职责',
  self_commitment: '自我承诺',
  fulfilled: '已履行',
  breached: '已违背',
  released: '已解除',
  renounced: '已撤回',
  question: '问题',
  request: '请求',
  offer: '提议',
  decision_pending: '待定决定',
  follow_up: '待跟进',
  open: '待处理',
  answered: '已回答',
  dismissed: '已搁置',
  expired: '已过期',
}
export function formLabel(mode: FormKind, key: string) {
  if (mode === 'plugin') return key
  if (mode === 'stage' || mode === 'components') {
    const names: Record<string, string> = {
      characters: '角色立绘',
      framing: '立绘取景',
      top: '头顶高度',
      waist: '腰线高度',
      face: '默认面部框',
      sheets: '拼合图',
      rows: '行数',
      columns: '列数',
      expressions: '表情',
      image: '图片',
      sheet: '拼合图',
      cell: '格子编号（从 0 开始）',
      at: '贴片位置',
      defaultExpression: '初始表情',
      poses: '姿势',
      autoplay: '开场自动推进',
      activity: mode === 'stage' ? '活动' : '活动入口',
      operation: '推进操作',
      components: '舞台组件',
      inventory: '物品栏',
      nearby: '附近角色',
      sendAudience: '发送对象',
      identity: '身份栏',
      location: '地点',
      history: '历史',
      statusSummary: '状态摘要',
      narrow: '窄屏设置',
      anchor: '位置',
      size: '大小',
      tone: '色调',
      shape: '形状',
      icon: '图标',
      order: '排序',
      label: '组件文字',
      toolbar: '工具栏',
      story: '叙事区',
      index: '目录',
      'footer-end': '底栏末端',
      'footer-inset': '底栏内侧',
      'above-waist': '腰线上方',
      heading: '标题区',
      standard: '标准',
      large: '大',
      forest: '森林绿',
      indigo: '靛蓝',
      soft: '圆角',
      pill: '胶囊',
      bag: '背包',
      diamond: '菱形',
      arrow: '箭头',
      dots: '圆点',
      compass: '罗盘',
      book: '书本',
      flag: '旗帜',
      meter: '仪表',
    }
    if (mode === 'components' && key === 'waist') return '腰部'
    if (Object.hasOwn(names, key)) return names[key]!
  }
  if (mode === 'autonomy') {
    const names: Record<string, string> = {
      characters: '自主角色',
      triggers: '触发条件',
      everyPlayerTurns: '每几次触发分配机会',
      opportunities: '每次可用机会数',
      interactions: '允许的交互',
      locationIds: '可活动地点',
      targetIds: '允许交互的对象',
      actionType: '行动类型',
      definitionId: '指定交互',
      activityKey: '活动',
      operation: '活动操作',
      statusKey: '状态键',
      from: '原值',
      to: '新值',
      speak: '说话',
      move: '移动',
      interact: '交互',
    }
    if (Object.hasOwn(names, key)) return names[key]!
  }
  return mode !== 'rpg' && mode !== 'trpg' && Object.hasOwn(setupLabels, key) ? setupLabels[key]! : fieldLabel(key)
}
export function fieldHint(records: ConfigRecords, path: string[]) {
  return records.hints?.find(
    h => h.path.length === path.length && h.path.every((part, i) => part === '*' || part === path[i]),
  )
}
export function fieldTitle(mode: FormKind, records: ConfigRecords, path: string[], field?: ConfigField) {
  return field?.title?.trim() || fieldHint(records, path)?.title || formLabel(mode, path.at(-1)!)
}

/** Render only shapes this form can round-trip. The complete JSON editor remains available for other schemas. */
export function pluginFormSupported(schema: unknown, value?: unknown): boolean {
  function supports(raw: unknown, current: unknown, root = false): boolean {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
    const field = raw as ConfigField
    if (
      [
        'oneOf',
        'anyOf',
        'allOf',
        '$ref',
        'if',
        'then',
        'else',
        'not',
        'patternProperties',
        'prefixItems',
        'dependencies',
      ].some(k => Object.hasOwn(raw, k))
    )
      return false
    if (root && field.type !== 'object') return false
    if (field.title !== undefined && typeof field.title !== 'string') return false
    if ((field.type === 'object' || field.type === 'array') && (field.const !== undefined || field.enum)) return false
    const primitive = (v: unknown) => ['number', 'string', 'boolean'].includes(typeof v)
    if (field.const !== undefined) return primitive(field.const) && (current === undefined || current === field.const)
    if (field.enum) {
      return (
        Array.isArray(field.enum) &&
        field.enum.length > 0 &&
        field.enum.every(primitive) &&
        new Set(field.enum.map(String)).size === field.enum.length &&
        (current === undefined || field.enum.some(v => v === current))
      )
    }
    if (field.type === 'object') {
      if (current !== undefined && configObject(current) !== current) return false
      const row = configObject(current)
      const props = field.properties ?? {}
      const dict = field.additionalProperties
      if (!Object.keys(props).length && (root || typeof dict !== 'object')) return false
      if (configObject(props) !== props) return false
      if (
        field.required !== undefined &&
        (!Array.isArray(field.required) || field.required.some(k => typeof k !== 'string' || !Object.hasOwn(props, k)))
      )
        return false
      if (!Object.entries(props).every(([k, child]) => supports(child, Object.hasOwn(row, k) ? row[k] : undefined)))
        return false
      if (dict && typeof dict === 'object') {
        if (root || !supports(dict, undefined)) return false
        return Object.entries(row).every(([k, v]) => Object.hasOwn(props, k) || supports(dict, v))
      }
      return true
    }
    if (field.type === 'array') {
      return (
        supports(field.items, undefined) &&
        (current === undefined || (Array.isArray(current) && current.every(v => supports(field.items, v))))
      )
    }
    if (field.type === 'null') return current === undefined || current === null
    if (!field.type || !['string', 'number', 'integer', 'boolean'].includes(field.type)) return false
    // Keep the number input mounted while the author clears it to enter a replacement.
    if (field.type === 'integer' || field.type === 'number')
      return current === undefined || current === '' || typeof current === 'number'
    return current === undefined || typeof current === field.type
  }
  return supports(schema, value, true)
}

export function fieldRequired(schema: ConfigField, row: ConfigObject, key: string) {
  if (schema.required?.includes(key)) return true
  return (
    !!schema.properties?.[key]?.requiredForActionTriggers &&
    Array.isArray(row.triggers) &&
    row.triggers.some(t => !Object.hasOwn(configObject(t), 'statusKey'))
  )
}

/** Apply on new rows and when editing the trigger list, never while rendering imported data. */
export function withRequiredDefaults(schema: ConfigField, row: ConfigObject): ConfigObject {
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    if (child.requiredForActionTriggers && !Object.hasOwn(row, key) && fieldRequired(schema, row, key))
      return { ...row, [key]: newField(child) }
  }
  return row
}

export const freeTypes = {
  string: '文字',
  integer: '整数',
  boolean: '是 / 否',
  object: '具名字段',
  array: '列表',
  null: '空值',
}
export function freeSchema(value: ConfigValue | undefined): ConfigField {
  if (Array.isArray(value)) return { type: 'array', items: {} }
  if (value === null) return { type: 'null' }
  if (typeof value === 'object') return { type: 'object', additionalProperties: {} }
  return { type: typeof value === 'number' ? 'integer' : typeof value === 'boolean' ? 'boolean' : 'string' }
}
export function branchLabel(schema: ConfigField, index: number) {
  if (schema.title) return schema.title
  const tag =
    schema.properties?.kind?.const ??
    schema.properties?.scope?.const ??
    schema.properties?.scope?.enum?.map(v => fieldLabel(String(v))).join(' / ')
  return tag === undefined ? '类型 ' + (index + 1) : fieldLabel(String(tag))
}
export function branchOf(schema: ConfigField, value: ConfigValue | undefined) {
  const obj = configObject(value)
  return Math.max(
    0,
    (schema.oneOf ?? []).findIndex(
      b =>
        (!b.type ||
          (b.type === 'object'
            ? value !== null && typeof value === 'object' && !Array.isArray(value)
            : typeof value === b.type)) &&
        (b.required ?? []).every(k => Object.hasOwn(obj, k)) &&
        Object.entries(b.properties ?? {}).every(
          ([k, s]) =>
            (s.const === undefined || s.const === obj[k]) &&
            (!s.enum || obj[k] === undefined || s.enum.some(v => v === obj[k])),
        ),
    ),
  )
}
export function newField(schema: ConfigField): ConfigValue {
  if (schema.default !== undefined) return JSON.parse(JSON.stringify(schema.default))
  if (schema.type === 'null') return null
  if (schema.const !== undefined) return schema.const
  if (schema.enum?.length) return schema.enum[0]!
  if (schema.oneOf?.length) return newField(schema.oneOf[0]!)
  if (schema.type === 'object')
    return withRequiredDefaults(
      schema,
      Object.fromEntries((schema.required ?? []).map(key => [key, newField(schema.properties![key]!)])),
    )
  if (schema.type === 'array') return Array.from({ length: schema.minItems ?? 0 }, () => newField(schema.items!))
  if (schema.type === 'boolean') return false
  if (schema.type === 'integer' || schema.type === 'number') return Math.max(0, schema.minimum ?? 0)
  return ''
}
