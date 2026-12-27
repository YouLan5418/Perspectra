<script setup lang="ts">
import { computed } from 'vue'
import {
  conditionGroups,
  conditionChoices,
  conditionValueKey as key,
} from '@perspectra/host/editor/activity-references'
import {
  conditionLeaves,
  type ChoiceCondition,
  type ConditionLeaf,
  type EditorVariable,
} from '@perspectra/world-pack/editor-fields'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import ScalarField from './ScalarField.vue'
const props = defineProps<{
  project: EditorProject
  variables: (EditorVariable & { kind: 'world' | 'local' })[]
  context: Parameters<typeof conditionChoices>[2]
}>()
const model = defineModel<ChoiceCondition>({ required: true })
const choices = computed(() =>
  conditionChoices(props.project, props.variables, props.context, 'conditions' in model.value),
)
const lookup = (c: ConditionLeaf) => choices.value.find(x => x.value === key(c))
function change(i: number, e: Event) {
  const leaf = choices.value.find(x => x.value === (e.target as HTMLSelectElement).value)?.leaf
  if (!leaf) return
  if (!('conditions' in model.value)) model.value = { ...leaf }
  else if (leaf.kind !== 'always') model.value.conditions[i] = { ...leaf }
}
function add() {
  const c = model.value
  if ('conditions' in c) c.conditions.push({ kind: 'alone' })
  else if (c.kind !== 'always') model.value = { kind: 'all', conditions: [c, { kind: 'alone' }] }
}
function remove(i: number) {
  const c = model.value
  if (!('conditions' in c)) return
  c.conditions.splice(i, 1)
  if (c.conditions.length === 1) model.value = c.conditions[0]!
}
</script>
<template>
  <div class="conditions">
    <label v-if="'conditions' in model"
      >匹配<select v-model="model.kind">
        <option v-for="(group, id) in conditionGroups" :key="id" :value="id">{{ group.title }}</option>
      </select></label
    >
    <div v-for="(c, i) in conditionLeaves(model)" :key="i" class="line" :data-condition="i">
      <select aria-label="条件" :value="key(c)" @change="change(i, $event)">
        <option v-if="!lookup(c)" :value="key(c)">失效 · {{ key(c) }}</option>
        <option v-for="opt in choices" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
      </select>
      <ScalarField
        v-if="'value' in c && lookup(c)?.definition"
        v-model="c.value"
        :definition="lookup(c)!.definition!"
      />
      <button v-if="'conditions' in model" @click="remove(i)">移除</button>
    </div>
    <button v-if="model.kind !== 'always'" @click="add">添加条件</button>
  </div>
</template>
