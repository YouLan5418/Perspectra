import { fields, initialValues, type WorldRecord, type Values } from '@perspectra/world-pack/editor-fields'
import type { saveRecord } from '../../../host/src/editor/world-records.ts'
import type { TestReport } from './scenario-model.ts'

/** Distinguish namesakes before filtering so a search cannot change a visible option's identity. */
export function namedOptions(rows: readonly { id: string; name: string }[]) {
  const counts = new Map<string, number>()
  for (const { name } of rows) counts.set(name, (counts.get(name) ?? 0) + 1)
  return rows.map(({ id, name }) => ({ id, name, label: counts.get(name) === 1 ? name : name + ' · ' + id }))
}

/** Character-scoped setup requires a real ID even when opened directly from a directory entry. */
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
