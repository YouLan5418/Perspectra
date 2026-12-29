<script setup lang="ts">
import { computed, ref, watch } from 'vue'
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
  variables: (EditorVariable & { kind: 'world' | 'local' | 'character' })[]
  context: Parameters<typeof conditionChoices>[2]
}>()
const model = defineModel<ChoiceCondition>({ required: true })
const choices = computed(() =>
  conditionChoices(props.project, props.variables, props.context, 'conditions' in model.value),
)
const query = ref('')
const canSearch = computed(() => choices.value.length >= 10)
const filtered = computed(() => {
  const text = query.value.toLowerCase().trim()
  return text && canSearch.value
    ? choices.value.filter(opt => (opt.label + ' ' + opt.key).toLowerCase().includes(text))
    : choices.value
})
const single = computed(() =>
  canSearch.value && query.value.trim() && filtered.value.length === 1 ? filtered.value[0] : undefined,
)
const menu = (c: ConditionLeaf) => {
  const current = lookup(c)
  return current && !filtered.value.includes(current) ? [current, ...filtered.value] : filtered.value
}
watch(model, () => {
  query.value = ''
})
const lookup = (c: ConditionLeaf) => choices.value.find(x => x.value === key(c))
function change(i: number, next: string) {
  const leaf = choices.value.find(x => x.value === next)?.leaf
  if (!leaf) return
  query.value = ''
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
    <input
      v-if="canSearch"
      type="search"
      v-model="query"
      aria-label="筛选条件"
      placeholder="按角色、地点、变量等名称筛选条件"
    />
    <small v-if="canSearch && query.trim()">找到 {{ filtered.length }} 项，已选条件仍保留。</small>
    <label v-if="'conditions' in model"
      >匹配<select v-model="model.kind">
        <option v-for="(group, id) in conditionGroups" :key="id" :value="id">{{ group.title }}</option>
      </select></label
    >
    <template v-for="(c, i) in conditionLeaves(model)" :key="i">
      <button
        v-if="single && single.value !== key(c)"
        type="button"
        class="apply-match"
        @click="change(i, single.value)"
      >
        {{ 'conditions' in model ? '第 ' + (i + 1) + ' 项' : '' }}改用「{{ single.label }}」
      </button>
      <div class="line" :data-condition="i">
        <select aria-label="条件" :value="key(c)" @change="change(i, ($event.target as HTMLSelectElement).value)">
          <option v-if="!lookup(c)" :value="key(c)">失效 · {{ key(c) }}</option>
          <option v-for="opt in menu(c)" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
        </select>
        <label
          v-if="'value' in c && lookup(c)?.definition"
          class="comparison"
          :class="{ compact: lookup(c)!.definition!.type === 'boolean' }"
        >
          <span>等于</span>
          <ScalarField toggle-label="条件等于" v-model="c.value" :definition="lookup(c)!.definition!" />
        </label>
        <button v-if="'conditions' in model" @click="remove(i)">移除</button>
      </div>
    </template>
    <button v-if="model.kind !== 'always'" @click="add">添加条件</button>
    <small v-else
      >选定一条具体条件后，可点「添加条件」，再选择{{
        Object.values(conditionGroups)
          .map(g => g.title)
          .join('或')
      }}。</small
    >
  </div>
</template>
<style scoped>
.line > label.comparison {
  display: flex;
  white-space: nowrap;
  gap: 5px;
  flex: 1 1 0;
  min-width: 0;
  margin: 0;
}
.line > label.compact {
  flex: none;
}
.comparison > :is(input, select) {
  min-width: 0;
}
.apply-match {
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}
</style>
