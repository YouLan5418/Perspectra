<script setup lang="ts">
import { computed } from 'vue'
import type { WorldVariableDefinition, WorldRecord } from '@perspectra/world-pack/editor-fields'

const variable = defineModel<WorldVariableDefinition>({ required: true })
const props = defineProps<{ locations: WorldRecord[] }>()
const selected = computed(() => variable.value.locations ?? [])
const missing = computed(() => selected.value.filter(id => !props.locations.some(l => l.id === id)))
function toggleLocation(id: string, checked: boolean) {
  const ids = checked ? [...selected.value, id] : selected.value.filter(key => key !== id)
  if (ids.length) variable.value.locations = ids
  else delete variable.value.locations
}
</script>

<template>
  <label
    >角色何时知道当前值<select
      :value="variable.alwaysKnown === false ? 'revealed' : 'known'"
      @change="variable.alwaysKnown = ($event.target as HTMLSelectElement).value === 'known'"
    >
      <option value="known">所有角色始终知道</option>
      <option value="revealed">由规则单独告知</option>
    </select></label
  >
  <details class="places" :open="!!missing.length">
    <summary>角色可见地点 · {{ selected.length ? '已选 ' + selected.length + ' 处' : '所有地点' }}</summary>
    <small>未勾选时不限地点。选定后，角色只有身处这些地点才看得到已知值。活动自动开始与裁定仍按真值判断。</small>
    <label v-for="place in locations" :key="place.id" class="option">
      <input
        type="checkbox"
        :checked="selected.includes(place.id)"
        @change="toggleLocation(place.id, ($event.target as HTMLInputElement).checked)"
      />
      {{ place.name }} · {{ place.id }}
    </label>
    <label v-for="id in missing" :key="id" class="option">
      <input type="checkbox" checked @change="toggleLocation(id, false)" />
      无效地点 · {{ id }}，请取消勾选并重新选择
    </label>
  </details>
  <label class="option"><input type="checkbox" v-model="variable.bar" />在玩家状态栏固定已知值</label>
  <label class="option"><input type="checkbox" v-model="variable.playerTruth" />向玩家前端提供真值</label>
  <small>开启真值后，即使玩家角色尚不知情或位于其他地点，玩家前端也能读取真实值。角色认知不会因此改变。</small>
</template>

<style scoped>
.places {
  margin: 12px 0;
}
.places summary {
  cursor: pointer;
  margin-bottom: 6px;
}
.option {
  grid-template-columns: auto 1fr;
  align-items: center;
  overflow-wrap: anywhere;
}
</style>
