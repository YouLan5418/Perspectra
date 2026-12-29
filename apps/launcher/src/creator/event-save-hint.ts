import type { RuleRow } from '../../../host/src/editor/rule-source.ts'

// The SDK may report the same ID failure for a rule, calendar keys or a write.
// Explain the rejected fields without reimplementing parseEventBook in the browser.
export function eventSaveHint(message: string, row: RuleRow) {
  switch (message) {
    case 'world-events: invalid ID':
      if (!row.id) return '请填写事件键，例如 town:bell。'
      if (row.when && (!row.when.crossesPackTime.dayKey || !row.when.crossesPackTime.slotKey))
        return '请为包内日历选择天数变量和时段变量。'
      if (!row.set.key) return '请选择写入状态，或在本页新建布尔变量。'
      return '请核对事件键（例如 town:bell）及引用的变量键。'
    case 'world-events: expected versioned event type':
      return '请填写带版本号的事件类型，例如 town.bell@1。'
    case 'world-events: invalid round, location or observation':
      return '请选择发生地点，并填写非空的观察文字。'
    case 'world-events: expected a positive round or when.crossesPackTime':
      return '发生回合或最早回合需要填写正整数。'
    case 'world-events: invalid calendar keys, slots or threshold':
      return '请检查日历变量、时段顺序、触发日和触发时段。'
    case 'world-events: empty notice locations':
      return '请为每组分地点通知选择地点，或移除空的通知组。'
  }
}
