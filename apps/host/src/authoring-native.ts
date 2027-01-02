import type { GameplayControl, GameplayEffect, GameplayPanel } from '@perspectra/sdk'
import { COGNITION_PROJECTION_KINDS, INTERACTION_LIFECYCLE_PHASES } from '@perspectra/sdk/contracts'

// Keep native outcomes distinct from the smaller set of effects editable on a workflow node.
export const nativeDefinitions = {
  nativeEffect: {
    status: '变更状态与披露',
    activity: '更新活动状态',
    event: '写入世界事件',
    'status-result': '提交状态模块结果',
    'activity-result': '提交活动模块结果',
    component: '变更对象或地点组件',
    object: '变更实体或容器状态',
  } satisfies Record<GameplayEffect['kind'], string>,
  panel: {
    'property-table': '属性表',
    'entry-list': '条目列表',
  } satisfies Record<GameplayPanel['kind'], string>,
  control: {
    boolean: '开关',
    select: '选项选择',
  } satisfies Record<GameplayControl['kind'], string>,
  cognition: {
    'subjective-claim': '主观认识',
    'character-goal': '角色目标',
    'relationship-attitude': '关系态度',
    'affect-episode': '情绪经历',
    'inner-tension': '内心矛盾',
    commitment: '承诺',
    'open-loop': '待办与悬念',
  } satisfies Record<(typeof COGNITION_PROJECTION_KINDS)[number], string>,
  lifecycle: {
    spatial: '空间交互',
    'relation-end': '关系结束',
    observation: '观察',
  } satisfies Record<(typeof INTERACTION_LIFECYCLE_PHASES)[number], string>,
} as const
