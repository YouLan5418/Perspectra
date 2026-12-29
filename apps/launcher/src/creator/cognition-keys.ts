import {
  configObject,
  type ConfigObject,
  type ConfigRecords,
  type ConfigValue,
} from '@perspectra/world-pack/editor-config'

function entries(config: ConfigObject) {
  return Object.entries(config).flatMap(([kind, value]) =>
    Array.isArray(value) ? value.map(row => ({ kind, row: configObject(row) })) : [],
  )
}

export function cognitionKeys(config: ConfigObject) {
  return entries(config).flatMap(({ kind, row }) =>
    typeof row.key === 'string' && row.key ? [{ kind, key: row.key }] : [],
  )
}

// Mirror the compiler's key lookups. Other strings in observations, objectives and causes are authored content.
export function renameCognitionKey(
  config: ConfigObject,
  records: ConfigRecords,
  from: string,
  to: string,
): ConfigObject {
  const keys = cognitionKeys(config)
  if (!from || keys.filter(r => r.key === from).length !== 1) throw new TypeError('请选择唯一的原认知键')
  if (!to || to.trim() !== to) throw new TypeError('新认知键不能为空或含首尾空格')
  const reserved = [...records.characters, ...records.locations, ...records.items, ...(records.portrayalTerms ?? [])]
  if (keys.some(r => r.key === to) || reserved.some(r => r.id === to)) throw new TypeError('新认知键与已有记录冲突')
  const result: ConfigObject = JSON.parse(JSON.stringify(config))
  function replace(row: ConfigObject, field: string) {
    const value = row[field]
    const rewrite = (key: ConfigValue) => (key === from ? to : key)
    if (Array.isArray(value)) row[field] = value.map(rewrite)
    else if (value === from) row[field] = to
  }
  for (const { kind, row } of entries(result)) {
    if (row.key === from) row.key = to
    replace(row, 'basisKeys')
    if (kind === 'goals') {
      replace(row, 'parentGoalKey')
      replace(row, 'targetKeys')
      replace(row, 'blockerKeys')
    }
    if (kind === 'affects') {
      replace(row, 'targetKey')
      const cause = configObject(row.cause)
      if (cause.key === to) throw new TypeError('新认知键会改变已有情绪起因的含义')
      if (cause.key === from) cause.key = to
    }
    if (kind === 'innerTensions' && Array.isArray(row.poles))
      for (const pole of row.poles) replace(configObject(pole), 'basisKeys')
  }
  return result
}
