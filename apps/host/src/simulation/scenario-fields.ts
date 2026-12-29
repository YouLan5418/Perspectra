import type { LensScenarioExpect, LensScenarioStep } from './scenario.ts'

type StepKeys<T> = T extends unknown
  ? Exclude<keyof T, 'id' | 'expect' | 'target' | 'variant' | 'arguments' | 'operation' | 'parameters'>
  : never

// The scenario parser and authoring tools must agree on every supported step and assertion.
export const scenarioSteps = {
  say: '玩家发言',
  move: '移动到地点',
  interact: '执行交互',
  activity: '执行活动操作',
  wait: '等待一轮',
  action: '提交玩家动作',
} satisfies Record<StepKeys<LensScenarioStep>, string>

export const scenarioChecks = {
  started: '活动已启动',
  notStarted: '活动未启动',
  status: '状态值',
  knows: '角色知晓',
  doesNotKnow: '角色不知晓',
  resolution: '操作裁定结果',
  offers: '操作候选',
  fault: '插件故障',
  error: '错误信息',
  panelsContain: '玩家面板包含',
  panelsExclude: '玩家面板不含',
  contextContains: '角色上下文包含',
  contextExcludes: '角色上下文不含',
} satisfies Record<keyof LensScenarioExpect, string>
