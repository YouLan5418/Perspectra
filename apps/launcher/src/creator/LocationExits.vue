<script setup lang="ts">
import { computed } from 'vue'
import type { Values, WorldRecord } from '@perspectra/world-pack/editor-fields'
import { namedOptions } from './workbench-model.ts'

const props = defineProps<{ id: string | undefined; records: WorldRecord[] }>()
const values = defineModel<Values>({ required: true })
const places = computed(() => namedOptions(props.records.filter(r => r.kind === 'location' && r.id !== props.id)))
const limited = computed({
  get: () => Array.isArray(values.value.exits),
  set: (checked: boolean) => {
    values.value.exits = checked ? [] : ''
  },
})
const inbound = computed(() =>
  props.records.filter(
    r => r.kind === 'location' && Array.isArray(r.values.exits) && r.values.exits.includes(props.id ?? ''),
  ),
)
</script>

<template>
  <details class="location-exits">
    <summary>地点出口 · {{ limited ? '指定 ' + values.exits?.length + ' 处' : '不限制' }}</summary>
    <label><input id="field-exits" v-model="limited" type="checkbox" />限制从此地前往的地点</label>
    <div v-if="limited" role="group" aria-label="允许前往的地点">
      <label v-for="place in places" :key="place.id" :title="place.id">
        <input v-model="values.exits" type="checkbox" :value="place.id" />{{ place.label }}
      </label>
      <strong v-if="!values.exits?.length">未选出口，角色将无法通过普通移动离开这里。</strong>
    </div>
    <p>出口只限制出发方向。要允许返回，请核对对方地点的出口。其他通行规则仍然生效。</p>
    <p v-if="inbound.length">明确通往此处的地点 · {{ inbound.map(r => r.name).join('、') }}</p>
  </details>
</template>

<style scoped>
.location-exits {
  border-bottom: 1px solid var(--work-line);
  padding-block: 10px;
  overflow-wrap: anywhere;
}
summary {
  font-weight: 600;
  cursor: pointer;
}
label {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 7px;
}
input {
  width: auto;
}
div {
  padding-left: 16px;
  max-height: 240px;
  overflow-y: auto;
}
strong {
  color: #ffc37a;
  font-weight: 500;
}
p {
  margin: 6px 0;
  color: var(--work-muted);
}
</style>
