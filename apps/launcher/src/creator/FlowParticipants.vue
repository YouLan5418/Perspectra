<script setup lang="ts">
import { computed } from 'vue'
import type { EditorGraphV2 } from '../../../host/src/editor/activity-graph.ts'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import FlowReferenceSelect from './FlowReferenceSelect.vue'
import ScalarField from './ScalarField.vue'
const props = defineProps<{ graph: EditorGraphV2; project: EditorProject }>()
const selected = computed(() => props.graph.npcIds ?? [])
const available = computed(() => props.project.characters.filter(c => c.id !== props.project.playerId))
const missing = computed(() => selected.value.filter(id => !available.value.some(c => c.id === id)))
const party = computed(() =>
  props.project.characters.filter(c => c.id === props.project.playerId || selected.value.includes(c.id)),
)
const variables = computed(() => props.graph.variables?.filter(v => v.scope === 'private') ?? [])
const options = computed(() => variables.value.map(v => ({ id: v.key, name: v.label })))
const definition = (key: string) => variables.value.find(v => v.key === key)
function toggle(id: string, checked: boolean) {
  const ids = checked ? [...selected.value, id] : selected.value.filter(item => item !== id)
  if (ids.length) props.graph.npcIds = ids
  else delete props.graph.npcIds
}
function change(index: number, key: string) {
  const initial = props.graph.privateInitial?.[index],
    v = definition(key)
  if (initial && v) {
    initial.key = key
    initial.value = v.initial
  }
}
function add() {
  const pair = party.value
    .flatMap(c => variables.value.map(v => ({ characterId: c.id, key: v.key, value: v.initial })))
    .find(r => !props.graph.privateInitial?.some(old => old.characterId === r.characterId && old.key === r.key))
  if (pair) (props.graph.privateInitial ??= []).push(pair)
}
</script>
<template>
  <details>
    <summary data-help="为活动指定必须同场的角色。仅用在场条件不会把角色加入活动。">
      活动参与者 · 玩家与 {{ selected.length }} 名 NPC
    </summary>
    <small>固定参与者最多 8 名 NPC。开始时必须与玩家同场。仅检查“在场”不会把角色加入活动，参与也不保证发言。</small>
    <label class="member" v-for="c in available" :key="c.id" :data-result="'npcIds/' + selected.indexOf(c.id)">
      <input
        type="checkbox"
        :checked="selected.includes(c.id)"
        :disabled="selected.length >= 8 && !selected.includes(c.id)"
        @change="toggle(c.id, ($event.target as HTMLInputElement).checked)"
      />
      <span
        >{{ c.name }} <small>{{ c.id }}</small></span
      >
    </label>
    <label class="member" v-for="id in missing" :key="id" :data-result="'npcIds/' + selected.indexOf(id)">
      <input type="checkbox" checked @change="toggle(id, false)" />失效 · {{ id }}
    </label>
    <h4>参与者个人初值</h4>
    <small>每个人有独立的个人变量。未单独设置时，沿用「本活动变量」中的初值。</small>
    <div v-for="(r, i) in graph.privateInitial" :key="i">
      <FlowReferenceSelect
        :data-result="'privateInitial/' + i + '/characterId'"
        v-model="r.characterId"
        label="初值所属参与者"
        :rows="party"
      />
      <FlowReferenceSelect
        :data-result="'privateInitial/' + i + '/key'"
        :model-value="r.key"
        @update:model-value="change(i, $event)"
        label="个人变量"
        :rows="options"
      />
      <label v-if="definition(r.key)"
        >个人初值<ScalarField toggle-label="个人初值" v-model="r.value" :definition="definition(r.key)!"
      /></label>
      <button @click="graph.privateInitial?.splice(i, 1)">移除个人初值</button>
    </div>
    <button
      :disabled="!variables.length || (graph.privateInitial?.length ?? 0) >= party.length * variables.length"
      @click="add"
    >
      添加个人初值
    </button>
    <small v-if="!variables.length">先新建局部变量，范围选「个人」。</small>
  </details>
</template>
<style scoped>
details label.member {
  grid-template-columns: auto minmax(0, 1fr);
  gap: 9px;
}
.member small {
  display: block;
  overflow-wrap: anywhere;
}
</style>
