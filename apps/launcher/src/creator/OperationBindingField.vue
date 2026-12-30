<script setup lang="ts">
import { computed } from 'vue'
import type { EditorGraph, EditorGraphV2, StagePort } from '../../../host/src/editor/activity-graph.ts'
import { bindingOptions, setBinding, bindingLabels as modes, settlementNotice } from './operation-model.ts'
import { useOperations } from './operation-catalogue.ts'
const props = defineProps<{ graph: EditorGraph | EditorGraphV2; port: StagePort }>()
const { catalogue, reload } = useOperations()
const choices = computed(() => bindingOptions(catalogue.value.operations, props.graph, props.port))
const current = computed(() =>
  choices.value.find(op => op.id === props.port.operation?.id && op.version === props.port.operation.version),
)
function key(op: { id: string; version: number }) {
  return op.id + '@' + op.version
}
function change(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  const next = choices.value.find(op => key(op) === value)
  if (next || !value) setBinding(props.port, next)
}
</script>
<template>
  <div class="operation-binding">
    <label
      >绑定操作
      <select
        aria-label="绑定操作"
        data-help="让当前阶段的选项复用已声明操作。同一阶段不可重复绑定，清除后恢复本地选项。"
        :value="port.operation ? key(port.operation) : ''"
        @change="change"
      >
        <option value="">活动本地选项</option>
        <option v-if="port.operation && !current" :value="key(port.operation)" disabled>
          未解析 · {{ key(port.operation) }}
        </option>
        <option v-for="item in choices" :key="key(item)" :value="key(item)" :disabled="item.used">
          {{ item.label }} · {{ key(item) }}{{ item.used ? ' · 已绑定' : '' }}
        </option>
      </select>
    </label>
    <small>同一阶段只能绑定一次。其他阶段可用不同别名引用同一版本的操作。</small>
    <p v-if="catalogue.error" role="alert" class="invalid">
      {{ catalogue.error }} <button type="button" @click="reload">重试</button>
    </p>
    <template v-if="port.operation">
      <label v-if="current"
        >绑定模式
        <select
          v-model="port.operation.mode"
          aria-label="绑定模式"
          :data-help="
            port.operation.mode === 'allow'
              ? '仅放行原操作，不追加结算，须回到当前阶段。'
              : port.operation.mode === 'grant'
                ? '活动授予该操作，成功后追加局部赋值和阶段结算。'
                : '操作成功后，在同一提交中追加局部赋值和阶段结算。'
          "
        >
          <option v-if="!current.modes.includes(port.operation.mode)" disabled :value="port.operation.mode">
            不可用 · {{ modes[port.operation.mode] }}
          </option>
          <option v-for="mode in current.modes" :key="mode" :value="mode">{{ modes[mode] }}</option>
        </select>
      </label>
      <small v-if="!current || current.used || !current.modes.includes(port.operation.mode)" class="invalid"
        >请重新选择有效的操作和模式，或清除绑定。</small
      >
      <small
        >绑定后请留空玩家发言。{{
          port.operation.mode === 'allow'
            ? 'nodes' in graph
              ? '仅放行的端口须直接连回当前阶段。'
              : '仅放行须停留在原阶段，不填结果、效果和裁定。'
            : '仅可追加活动局部赋值和个人说明，可进入下一阶段或结束，不可接力或追加裁定。物品、移动、状态告知和个人记录请放在独立活动选项中。'
        }}</small
      >
      <small v-if="port.operation.mode !== 'allow'">{{ settlementNotice }}</small>
      <button type="button" data-help="解除此选项与操作的关联，操作定义本身保留。" @click="setBinding(port, undefined)">
        清除绑定
      </button>
    </template>
  </div>
</template>
<style scoped>
.operation-binding {
  display: grid;
  gap: 5px;
  min-width: 0;
}
.operation-binding select {
  max-width: 100%;
  min-width: 0;
}
.operation-binding small {
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.operation-binding button {
  justify-self: start;
}
</style>
