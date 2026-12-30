<script setup lang="ts">
import { computed } from 'vue'
import type { EditorGraphV2 } from '../../../host/src/editor/activity-graph.ts'
import { nodeDefinitions } from '@perspectra/host/editor/activity-references'
import { outputs, routeOutput, type FlowNode } from './activity-flow-model.ts'
const props = defineProps<{ graph: EditorGraphV2; node: FlowNode }>()
const emit = defineEmits<{ locate: [id: string] }>()
const rows = computed(() =>
  outputs(props.node).map(port => {
    const target = props.graph.edges.find(edge => edge.fromNode === props.node.id && edge.fromPort === port.id)?.toNode
    return { port, target, unknown: target && !props.graph.nodes.some(row => row.id === target) }
  }),
)
</script>
<template>
  <details v-if="rows.length" open data-destinations>
    <summary>出口与连线 · {{ rows.filter(r => r.target && !r.unknown).length }}/{{ rows.length }}</summary>
    <div class="destination" v-for="{ port, target, unknown } of rows" :key="port.id">
      <label
        ><span :title="port.id">{{ port.label || port.id }}</span>
        <select
          :aria-label="(port.label || port.id) + '的去向'"
          data-help="选择目标会更新这一条线。需要结算时，可先连到「提交」节点。"
          :value="target ?? ''"
          @change="routeOutput(graph, node.id, port.id, ($event.target as HTMLSelectElement).value)"
        >
          <option value="">{{ target ? '断开连线' : '未连接，选择去向' }}</option>
          <option v-if="unknown" :value="target" disabled>失效 · {{ target }}</option>
          <option v-for="n in graph.nodes" :key="n.id" :value="n.id">
            {{ n.title }} · {{ nodeDefinitions[n.kind].title }} · {{ n.id }}
          </option>
        </select>
      </label>
      <button
        type="button"
        v-if="target && !unknown"
        :aria-label="'定位「' + (port.label || port.id) + '」的去向'"
        data-help="选中并居中显示目标节点，编辑后续条件或结算。不会改线。"
        @click="emit('locate', target)"
      >
        定位
      </button>
    </div>
  </details>
</template>
<style scoped>
.destination {
  display: flex;
  align-items: center;
  gap: 5px;
}
.destination label {
  flex: 1;
  min-width: 0;
}
.destination button {
  flex-shrink: 0;
}
span {
  overflow-wrap: anywhere;
}
</style>
