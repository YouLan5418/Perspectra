<script setup lang="ts">
import { computed } from 'vue'
import type { EditorGraphV2 } from '../../../host/src/editor/activity-graph.ts'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import ConditionBuilder from './ConditionBuilder.vue'

const props = defineProps<{ graph: EditorGraphV2; project: EditorProject }>()
const emit = defineEmits<{ automatic: [] }>()
const independent = computed({
  get: () => !!props.graph.canStart,
  set(enabled: boolean) {
    if (!enabled) delete props.graph.canStart
    else if (!props.graph.handoffOnly) props.graph.canStart ??= { kind: 'always' }
  },
})
function message(field: 'notice' | 'sceneNotice') {
  return computed({
    get: () => props.graph.autoStart?.[field] ?? '',
    set(text: string) {
      const start = props.graph.autoStart
      if (!start) return
      if (text.trim()) start[field] = text
      else delete start[field]
    },
  })
}
const notice = message('notice')
const sceneNotice = message('sceneNotice')
</script>
<template>
  <details data-eligibility data-can-start>
    <summary data-help="分开设置手动启动资格与自动提示。自动开始还要满足自动条件和次数限制。">
      启动资格与自动提示
    </summary>
    <label
      >独立启动资格（canStart）<input
        type="checkbox"
        v-model="independent"
        :data-help="
          graph.handoffOnly
            ? '仅由接力开始时不可用，请先取消该限制。'
            : '开启后单独判断手动启动资格。关闭后手动启动也要满足已设置的自动条件。'
        "
        :disabled="!!graph.handoffOnly && !independent"
    /></label>
    <small v-if="graph.handoffOnly">请先取消「仅由接力开始」，再设置独立资格。</small>
    <template v-if="!graph.handoffOnly">
      <small>独立启动资格只看玩家所在地点、在场角色和持有物，不能读取世界变量。</small>
      <small
        >要按世界变量限制选择，请设置阶段选项的条件。要让手动进入沿用自动条件，请关闭独立资格并启用自动开始。</small
      >
      <button type="button" data-help="在原画布定位触发时机、玩家位置与次数限制。" @click="emit('automatic')">
        查看自动开始条件
      </button>
    </template>
    <template v-if="graph.canStart">
      <ConditionBuilder v-model="graph.canStart" :project="project" :variables="[]" context="canStart" />
      <small>满足资格时可手动开始。自动开始还需满足自动条件和次数限制。</small>
    </template>
    <small v-else-if="graph.autoStart">未设独立资格时，手动开始也受自动条件和次数限制。</small>
    <template v-if="graph.autoStart">
      <label>自动开始时给玩家的提示<textarea rows="2" maxlength="500" v-model="notice" /></label>
      <label>自动开始时给同场角色的提示<textarea rows="2" maxlength="500" v-model="sceneNotice" /></label>
      <small>每条最多 500 字。玩家提示留空时优先使用开场文案，没有开场文案时可显示同场提示。</small>
    </template>
    <small v-else>启用自动开始后，可为玩家和同场角色分别填写提示。</small>
  </details>
</template>
