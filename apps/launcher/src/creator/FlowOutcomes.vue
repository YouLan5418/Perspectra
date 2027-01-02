<script setup lang="ts">
import { computed } from 'vue'
import type { EditorGraphV2 } from '../../../host/src/editor/activity-graph.ts'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import type { FlowOutcomes } from '../../../host/src/editor/activity-outcomes.ts'
import FlowReferenceSelect from './FlowReferenceSelect.vue'
const props = defineProps<{
  graph: EditorGraphV2
  project: EditorProject
  node: FlowOutcomes
  field: keyof FlowOutcomes
  bound: boolean
}>()
const party = computed(() =>
  props.project.characters.filter(c => c.id === props.project.playerId || props.graph.npcIds?.includes(c.id)),
)
const statuses = computed(() => props.project.rules.variables.map(v => ({ id: v.key, name: v.label })))
type Item = NonNullable<FlowOutcomes['items']>[number]
function destination(item: Item, value: string) {
  if (value === 'holder') item.to = { holderId: '' }
  else if (value === 'location') item.to = { locationId: '' }
  else delete item.to
}
function appearance(item: Item, value: string) {
  if (value) item.kind = value
  else delete item.kind
}
</script>
<template>
  <details v-if="field === 'reveals'">
    <summary>显式告知状态 · {{ node.reveals?.length ?? 0 }}</summary>
    <small
      >告知对象须为玩家或当前同场角色，可以是旁观者。宿主按本次结算后的真值告知，地点限制仍有效。异地告知会阻止整次提交。</small
    >
    <div v-for="(r, i) in node.reveals" :key="i">
      <FlowReferenceSelect
        :data-result="'reveals/' + i + '/key'"
        v-model="r.key"
        label="告知的公共状态"
        :rows="statuses"
      />
      <FlowReferenceSelect
        :data-result="'reveals/' + i + '/observerId'"
        v-model="r.observerId"
        label="告知对象"
        :rows="project.characters"
      />
      <button @click="node.reveals?.splice(i, 1)">移除告知</button>
    </div>
    <button
      :disabled="bound || !statuses.length || (node.reveals?.length ?? 0) >= 64"
      @click="(node.reveals ??= []).push({ observerId: '', key: '' })"
    >
      添加状态告知
    </button>
    <small v-if="!statuses.length">请先在「规则 → 世界变量」声明公共变量。</small>
  </details>
  <details v-if="field === 'privateNotes'">
    <summary>个人记录 · {{ node.privateNotes?.length ?? 0 }}</summary>
    <small
      >只有指定参与者收到这段文字。同一次结算中，每人收到的记录含段间换行最多 2000
      字。状态是否已知由状态告知单独决定。</small
    >
    <div v-for="(r, i) in node.privateNotes" :key="i">
      <FlowReferenceSelect
        :data-result="'privateNotes/' + i + '/characterId'"
        v-model="r.characterId"
        label="接收记录的参与者"
        :rows="party"
      />
      <label>个人记录正文<textarea v-model="r.text" maxlength="2000" /></label>
      <button @click="node.privateNotes?.splice(i, 1)">移除个人记录</button>
    </div>
    <button
      :disabled="bound || (node.privateNotes?.length ?? 0) >= Math.min(8, party.length)"
      @click="(node.privateNotes ??= []).push({ characterId: '', text: '' })"
    >
      添加个人记录
    </button>
  </details>
  <details v-if="field === 'items'">
    <summary>物品变化 · {{ node.items?.length ?? 0 }}</summary>
    <small>活动规则可把已有物品移交包内角色或放到指定地点，无须当前可触及。也可只改外观。</small>
    <div v-for="(r, i) in node.items" :key="i">
      <FlowReferenceSelect
        :data-result="'items/' + i + '/entityId'"
        v-model="r.entityId"
        label="要改变的物品"
        :rows="project.items"
      />
      <label
        >物品去向<select
          :value="!r.to ? 'keep' : 'holderId' in r.to ? 'holder' : 'location'"
          @change="destination(r, ($event.target as HTMLSelectElement).value)"
        >
          <option value="keep">留在原处</option>
          <option value="holder">交给角色</option>
          <option value="location">放到地点</option>
        </select></label
      >
      <FlowReferenceSelect
        v-if="r.to && 'holderId' in r.to"
        :data-result="'items/' + i + '/holderId'"
        v-model="r.to.holderId"
        label="物品接收者"
        :rows="project.characters"
      />
      <FlowReferenceSelect
        v-else-if="r.to"
        :data-result="'items/' + i + '/locationId'"
        v-model="r.to.locationId"
        label="放置地点"
        :rows="project.locations"
      />
      <label
        >物品新外观<input
          :value="r.kind ?? ''"
          maxlength="500"
          placeholder="留空保持原样"
          @input="appearance(r, ($event.target as HTMLInputElement).value)"
      /></label>
      <button @click="node.items?.splice(i, 1)">移除物品变化</button>
    </div>
    <button
      :disabled="bound || !project.items.length || (node.items?.length ?? 0) >= 16"
      @click="(node.items ??= []).push({ entityId: '' })"
    >
      添加物品变化
    </button>
  </details>
  <details v-if="field === 'moves'">
    <summary>参与者移动 · {{ node.moves?.length ?? 0 }}</summary>
    <div v-for="(r, i) in node.moves" :key="i">
      <FlowReferenceSelect
        :data-result="'moves/' + i + '/characterId'"
        v-model="r.characterId"
        label="移动的参与者"
        :rows="party"
      />
      <FlowReferenceSelect
        :data-result="'moves/' + i + '/locationId'"
        v-model="r.locationId"
        label="移动目的地"
        :rows="project.locations"
      />
      <button @click="node.moves?.splice(i, 1)">移除移动</button>
    </div>
    <button
      :disabled="bound || (node.moves?.length ?? 0) >= Math.min(8, party.length)"
      @click="(node.moves ??= []).push({ characterId: '', locationId: '' })"
    >
      添加参与者移动
    </button>
  </details>
</template>
