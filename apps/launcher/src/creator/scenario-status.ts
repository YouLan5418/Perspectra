import type { StatusDefinition, WorldJsonValue } from '@perspectra/sdk/contracts'
import type { LensStart } from '../../../host/src/simulation/simulation.ts'

export function readStatusValue(type: StatusDefinition['type'] | 'json', input: string): WorldJsonValue {
  if (type === 'string') return input
  if (
    type === 'number' &&
    (!/^-?(0|[1-9]\d*)$/.test(input) || !Number.isSafeInteger(Number(input)) || Object.is(Number(input), -0))
  )
    throw new TypeError('请输入安全范围内的整数')
  let value: WorldJsonValue
  try {
    value = JSON.parse(input)
  } catch {
    throw new TypeError('请填写有效的 JSON 值')
  }
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
  if (type !== 'json' && actual !== type) throw new TypeError('值与状态类型不符，应为 ' + type)
  return value
}
export function editStartStatus(start: LensStart = {}, actor: string, key: string, value?: WorldJsonValue): LensStart {
  const status = { ...start.status }
  const values = { ...(actor ? status.characters?.[actor] : status.public) }
  if (value === undefined) delete values[key]
  else values[key] = value
  if (actor) {
    const characters = { ...status.characters }
    if (Object.keys(values).length) characters[actor] = values
    else delete characters[actor]
    if (Object.keys(characters).length) status.characters = characters
    else delete status.characters
  } else if (Object.keys(values).length) status.public = values
  else delete status.public
  const next = { ...start }
  if (Object.keys(status).length) next.status = status
  else delete next.status
  return next
}
export function editExpectedStatus(
  current: Record<string, unknown> = {},
  actor: string,
  key: string,
  value?: WorldJsonValue,
) {
  const flat = actor ? actor + '.' + key : key
  const next = { ...current }
  if (value === undefined) delete next[flat]
  else next[flat] = value
  return Object.keys(next).length ? next : undefined
}
export function toggleSkip(start: LensStart = {}, key: string, skip: boolean): LensStart {
  const next = { ...start },
    previous = start.skipAutoStart ?? []
  const keys = skip ? (previous.includes(key) ? previous : [...previous, key]) : previous.filter(k => k !== key)
  if (keys.length) next.skipAutoStart = keys
  else delete next.skipAutoStart
  return next
}
