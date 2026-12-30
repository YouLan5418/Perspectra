import { fields, initialValues, type WorldRecord, type Values } from '@perspectra/world-pack/editor-fields'
import type { saveRecord } from '../../../host/src/editor/world-records.ts'
import type { TestReport } from './scenario-model.ts'

// Search phrases only. Navigation still goes through the ordinary save,
// conflict and section handlers. These links grant no capability.
type Shortcut = {
  kind: import('./capability-directory.ts').CapabilityDestination
  title: string
  field?: 'frames' | 'event' | 'variable' | 'tempo' | 'autoStart' | 'personal' | 'autoplay' | 'kind' | 'goals'
  terms: string
  help?: string
}
const shortcuts: readonly Shortcut[] = [
  {
    kind: 'tests',
    field: 'frames',
    title: '世界帧调试器',
    help: '用桩模型单步查看真实请求与提交，在隔离世界录制和重放用例。',
    terms: '录制用例 录制测试 标准用例 可视化用例 单步推进 冻结 快照 分支重放 桩模型 工具调用 角色决策 真实请求 断言',
  },
  {
    kind: 'knowledge',
    title: '知识库 · 投递条件',
    help: '先指定读者，再设置剧情条件。要看实际投递，请核对角色收到的请求。',
    terms: '条件知识库 条件知识 阶段知识 条件投递 角色知识 剧情线索 认知隔离',
  },
  {
    kind: 'autonomy',
    title: '角色自主机会',
    help: '安排角色获得行动机会的时机和可尝试的操作。世界仍会裁定提议。',
    terms: '角色自主行动 触发条件 主动移动 允许的交互 可活动地点',
  },
  {
    kind: 'actor-tree',
    title: '角色行为树',
    help: '角色获得机会后按分支顺序尝试动作。持续命中时可能不再请求模型。',
    terms: '独立行为树 角色决策树 优先选择 自主分支',
  },
  {
    kind: 'reflection',
    title: '反思与习惯',
    help: '让角色在反思时从经历中学习。学会习惯后，还需在合适机会核对实际执行。',
    terms: '角色习惯 移动习惯 习惯行为 反思触发',
  },
  {
    kind: 'rules',
    field: 'event',
    title: '世界事件 · 唤醒角色',
    help: '确定事件何时发生、谁能观察，以及哪些观察者有机会行动。',
    terms: '选择性唤醒 定时事件 事件触发 回合事件 见证人 受众',
  },
  { kind: 'rules', field: 'variable', title: '世界变量', terms: '世界状态 全局状态 公共变量 可见性 玩家真值' },
  { kind: 'rules', field: 'tempo', title: '全局节奏', terms: '事件节奏 停滞 恢复回合' },
  {
    kind: 'activity',
    field: 'autoStart',
    title: '活动 · 自动开始',
    help: '按普通回合结束时的位置与条件尝试启动，可限制次数。',
    terms: '首访 第一次到访 首次到访 首次到达 初次进入 首次进入 自动进入',
  },
  {
    kind: 'activity',
    title: '活动画布 · 节点与变量',
    help: '设置活动的参与者、阶段、选项和结算，局部变量只在本活动中生效。',
    terms: '活动局部变量 活动变量 活动个人变量 私有变量 参与者限制 条件分支 操作绑定 活动结算',
  },
  {
    kind: 'stage',
    field: 'autoplay',
    title: '舞台 · 开场自动推进',
    terms: '序幕 序章 开场白 开场剧情 开场叙事 片头 开局叙事 开局旁白 开局剧情 初始文本 片头旁白',
    help: '默认序幕使用固定提示。可在活动入口写剧情，再到舞台设置开场自动推进。',
  },
  {
    kind: 'item',
    field: 'kind',
    title: '物品 · 物品种类',
    terms: '物品外观 初始外观 物品新外观 物品类型',
    help: '这里设置初始种类。活动结算里的「物品新外观」更换相同字段。没有单独的外观图片字段。',
  },
  {
    kind: 'setup',
    field: 'goals',
    title: '初始认知 · 角色目标',
    terms: '直接目标 人物目标 个人目标 目标列表 角色动机',
    help: '在角色的初始认知中编辑结构化目标。先核对角色，再添加目标和关联线索。',
  },
  {
    kind: 'interactions',
    title: '日常交互',
    help: '定义普通和活动共用的操作，也能在这里预检并给角色授权。',
    terms: '普通操作 统一操作 可复用操作 地点通行锁 门禁 物品转移',
  },
  {
    kind: 'interactions',
    field: 'personal',
    title: '日常交互 · 操作者个人状态',
    terms: '角色状态 角色数值 角色变量 私有变量 持久变量 每人独立 角色持久状态 个人变量 个人持久值',
  },
  { kind: 'gameplay', title: 'RPG · 角色属性', terms: '角色状态 角色数值 角色变量 装备 消耗品' },
]
export function sectionHelp(kind: Shortcut['kind'], field?: string) {
  return shortcuts.find(entry => entry.kind === kind && (entry.field === field || field === undefined))?.help
}
export function authoringShortcuts(query: string) {
  const q = query.trim().toLowerCase()
  return q ? shortcuts.filter(s => (s.title + ' ' + s.terms).toLowerCase().includes(q)) : []
}

/** Distinguish namesakes before filtering so a search cannot change a visible option's identity. */
export function namedOptions(rows: readonly { id: string; name: string }[]) {
  const counts = new Map<string, number>()
  for (const { name } of rows) counts.set(name, (counts.get(name) ?? 0) + 1)
  return rows.map(({ id, name }) => ({ id, name, label: counts.get(name) === 1 ? name : name + ' · ' + id }))
}

/** Character-scoped setup requires a real ID even when opened directly from a directory entry. */
/** Match the outline across editors without changing the source or adding unavailable candidates. */
export function inOutlineOrder<T extends { id: string }>(items: T[], ids?: readonly string[]): T[] {
  if (!ids?.length) return items
  const order = new Map(ids.map((id, i) => [id, i]))
  return [...items].sort((a, b) => (order.get(a.id) ?? ids.length) - (order.get(b.id) ?? ids.length))
}

export function setupActor(actors: readonly { id: string }[], player: string, requested?: string) {
  return requested || actors.find(actor => actor.id !== player)?.id || actors[0]?.id || ''
}

/** Opening interactions use active scene membership. Merely sharing a location does not imply presence. */
export function openingCast(records: WorldRecord[]) {
  const actors = records.filter(r => r.kind === 'character')
  const scenes = records.filter(r => r.kind === 'scene' && r.values.lifecycle === 'active')
  const members = (scene: WorldRecord) => scene.values.participantIds as string[]
  const present = new Set(scenes.flatMap(members))
  const waiting = actors.filter(a => a.values.initialLocationId && !present.has(a.id))
  return {
    present,
    waiting,
    companions(player: string) {
      const alongside = new Set(scenes.filter(s => members(s).includes(player)).flatMap(members))
      return actors.filter(a => a.id !== player && alongside.has(a.id))
    },
  }
}

export type TestAssertion = TestReport['cases'][number]['assertions'][number]
export function assertionTarget(issue?: Pick<TestAssertion, 'kind' | 'expected'>) {
  const value = issue?.expected
  if (
    !issue ||
    !value ||
    typeof value !== 'object' ||
    !('characterId' in value) ||
    !('phrase' in value) ||
    typeof value.characterId !== 'string' ||
    typeof value.phrase !== 'string'
  )
    return
  return { kind: issue.kind, characterId: value.characterId, phrase: value.phrase }
}

const missingEvidence = {
  'no-character': '找不到这个角色',
  'no-request': '这一步没有该角色的模型请求',
  'panel-not-captured': '没有记录玩家面板',
  'no-resolution': '没有记录该行动的裁定',
  'no-offer-snapshot': '没有记录可选行动',
  'no-event-snapshot': '没有记录事件',
}
export function describeAssertion(
  check: Pick<TestAssertion, 'kind' | 'expected' | 'actual' | 'message' | 'missing'>,
  characters: readonly { id: string; name: string }[],
) {
  const target = assertionTarget(check)
  let expected = check.message
  if (target) {
    const name = characters.find(a => a.id === target.characterId)?.name ?? target.characterId
    const channel = target.kind === 'knows' || target.kind === 'doesNotKnow' ? '感知记录' : '模型输入'
    const contains = target.kind === 'knows' || target.kind === 'contextContains'
    expected = name + '的' + channel + (contains ? '应含有' : '不应含有') + '「' + target.phrase + '」'
  }
  if (check.missing) return expected + ' · 证据不足，' + missingEvidence[check.missing]
  if (target && typeof check.actual === 'boolean') return expected + (check.actual ? ' · 实际已出现' : ' · 实际未出现')
  return expected + ' · 实际 ' + (JSON.stringify(check.actual) ?? '无值')
}

export function validationLabel(status: {
  conflicts: number
  running: boolean
  stale: boolean
  single: boolean
  report: Pick<TestReport, 'built' | 'summary'> | undefined
}) {
  if (status.running) return '校验中'
  if (status.conflicts) return '开局冲突 ' + status.conflicts
  if (status.stale) return '校验已过期'
  if (!status.report) return '尚未校验'
  const { built, summary } = status.report
  if (!built) return '构建失败'
  const scope = status.single ? '当前用例' : '用例'
  if (summary.failed) return scope + '失败 ' + summary.failed
  if (summary.insufficient || summary['not-run'] || summary.cancelled) return scope + '未验证完'
  if (!summary.passed) return '静态校验通过'
  return scope + '通过 ' + summary.passed
}

// Only copy editable fields. Controller, identity, scene membership and plugin data belong to the source.
export function copyBasicFields(source: WorldRecord): Values {
  const { kind, values } = source
  if (kind !== 'character' && kind !== 'item') throw Error('只能复制角色或物品的基本资料')
  const result = initialValues(kind)
  for (const { key } of fields[kind]) {
    const value = values[key]
    if (value !== undefined) result[key] = Array.isArray(value) ? [...value] : value
  }
  result[kind === 'character' ? 'displayName' : 'name'] = source.name + ' 副本'
  return result
}

export function linkedRecords(records: WorldRecord[], current: WorldRecord['kind'], values: Values) {
  return fields[current].flatMap(field => {
    if (!field.reference) return []
    const value = values[field.key]
    const ids = Array.isArray(value) ? value : [value]
    return records
      .filter(r => r.kind === field.reference && ids.includes(r.id))
      .map(record => ({ record, label: field.label }))
  })
}

type RecordEdit = NonNullable<ReturnType<typeof saveRecord>['undo']>
export type RecordStep = { direction: 'undo' | 'redo'; edit: RecordEdit }

// Keep inverse patches only for this workspace. A new edit invalidates redo for its own object.
export function recordHistory(steps: RecordStep[], inverse: RecordEdit | undefined, used?: RecordStep): RecordStep[] {
  const next = used ? steps.filter(s => s !== used) : steps
  if (!inverse || !Object.keys(inverse.values).length) return next
  const kept = used
    ? next
    : next.filter(s => s.direction !== 'redo' || s.edit.kind !== inverse.kind || s.edit.id !== inverse.id)
  const direction = used?.direction === 'undo' ? 'redo' : 'undo'
  return [...kept.slice(-31), { direction, edit: inverse }]
}
