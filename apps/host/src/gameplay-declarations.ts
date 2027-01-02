import type { ContentGameplay } from '@perspectra/sdk'

export interface GameplayDeclaration {
  kind: 'method' | 'restriction' | 'hook'
  key: string
  title: string
  version: string
}

const hookTitles = {
  initializeState: '初始化状态',
  projectState: '投影状态',
  validateState: '校验状态',
  combineChanges: '合并状态变更',
  validateConfig: '校验玩法配置',
  playerView: '玩家视图',
  afterAction: '行动后处理',
  onCycleEnd: '周期结束处理',
  onTimeElapsed: '到期领域结算',
} satisfies Partial<Record<keyof ContentGameplay, string>>

/** Only declaration identities leave a gameplay definition. No offers, decisions or projections are evaluated. */
export function gameplayDeclarations(definition: ContentGameplay): GameplayDeclaration[] {
  const rows: GameplayDeclaration[] = []
  const add = (kind: GameplayDeclaration['kind'], name: string, title: string) => {
    rows.push({ kind, key: definition.id + '/' + name, title, version: definition.version })
  }
  for (const method of definition.methods ?? []) add('method', method.id, method.ui?.label ?? method.id)
  for (const rule of definition.restrictions ?? []) add('restriction', rule.id, rule.id)
  for (const name of Object.keys(hookTitles) as (keyof typeof hookTitles)[])
    if (typeof definition[name] === 'function') add('hook', name, hookTitles[name])
  if (definition.statusPolicy) add('hook', 'statusPolicy', '状态操作准入')
  for (const source of definition.wakeupSources ?? []) add('hook', 'wakeup/' + source.id, '唤醒来源 · ' + source.id)

  // Several handlers at one named activity point share a subscription identity. Never key by handler order.
  const subscriptions = new Set<string>()
  for (const { activityKey, point } of definition.activityHooks ?? []) {
    const key = 'activity/' + activityKey + '/' + point
    if (subscriptions.has(key)) continue
    subscriptions.add(key)
    add('hook', key, '活动订阅 · ' + activityKey + ' · ' + point)
  }
  return rows
}
