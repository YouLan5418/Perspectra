<script setup lang="ts" generic="T extends ConfigValue">
import { computed, ref } from 'vue'
import type { ConfigOption, ConfigValue } from '@perspectra/world-pack/editor-config'

const props = defineProps<{
  choices: ConfigOption[]
  label: string
  values: (T | string)[]
  min?: number | undefined
  max?: number | undefined
}>()
const emit = defineEmits<{ change: [value: (T | string)[]] }>()
const query = ref('')
const names = computed(() => new Map(props.choices.map(option => [option.id, option.name])))
const ambiguous = computed(() => {
  const seen = new Set<string>(),
    duplicate = new Set<string>()
  for (const { name } of props.choices) {
    if (seen.has(name)) duplicate.add(name)
    seen.add(name)
  }
  return duplicate
})
const search = computed(() => (props.choices.length > 10 ? query.value.trim().toLowerCase() : ''))
const filtered = computed(() =>
  props.choices.filter(({ name, id }) => [name, id].some(s => s.toLowerCase().includes(search.value))),
)
const count = computed(
  () => new Set(props.values.filter((s): s is string => typeof s === 'string' && names.value.has(s))).size,
)
const hiddenCount = computed(() => count.value - filtered.value.filter(({ id }) => props.values.includes(id)).length)
const empty = computed(() => props.values.findIndex(s => s === ''))
const full = computed(() => empty.value < 0 && props.values.length >= (props.max ?? Infinity))
const invalid = computed(() =>
  props.values.flatMap((v, i) => {
    // The minimum-count hint already explains a required empty slot.
    // Avoid shifting the remaining choices when that slot is filled.
    if (v === '' && i === empty.value && props.values.length <= (props.min ?? 0) && props.choices.length) return []
    const display = typeof v === 'string' ? names.value.get(v) : undefined
    if (display === undefined) return [{ i, issue: v === '' ? '未选择' : '失效引用 ' + JSON.stringify(v) }]
    return props.values.indexOf(v) === i ? [] : [{ i, issue: '重复 · ' + display }]
  }),
)
function remove(index: number) {
  emit(
    'change',
    props.values.filter((_, i) => i !== index),
  )
}
function toggle(id: string, checked: boolean) {
  if (!checked) {
    emit(
      'change',
      props.values.filter(s => s !== id),
    )
    return
  }
  if (full.value || props.values.includes(id)) return
  const next = [...props.values]
  if (empty.value < 0) next.push(id)
  else next[empty.value] = id
  emit('change', next)
}
</script>
<template>
  <div class="reference-set" role="group" :aria-label="label">
    <small v-if="!choices.length">暂无可选{{ label }}。</small>
    <small v-else
      >已选 {{ count }} / {{ choices.length }} 项<span v-if="min && count < min" role="alert"
        >，还需选择 {{ min - count }} 项</span
      ></small
    >
    <input
      v-if="choices.length > 10"
      type="search"
      v-model="query"
      :aria-label="'筛选' + label"
      placeholder="输入名称或标识筛选"
    />
    <div v-if="search">
      <span role="status">
        <template v-if="!filtered.length">没有匹配的{{ label }}。</template>
        <template v-if="hiddenCount > 0">另有 {{ hiddenCount }} 项已选，未在筛选结果中显示。</template>
      </span>
      <button type="button" @click="query = ''">清空筛选</button>
    </div>
    <div v-if="filtered.length" class="options">
      <label v-for="{ id, name } of filtered" :key="id" :title="id">
        <input
          type="checkbox"
          :checked="values.includes(id)"
          :disabled="full && !values.includes(id)"
          @change="toggle(id, ($event.target as HTMLInputElement).checked)"
        />
        {{ name }}<small v-if="ambiguous.has(name)"> · {{ id }}</small>
      </label>
    </div>
    <div v-for="row in invalid" :key="row.i">
      <span :role="row.i !== empty ? 'alert' : undefined">第 {{ row.i + 1 }} 项 · {{ row.issue }}</span>
      <button type="button" v-if="row.i !== empty || values.length > (min ?? 0)" @click="remove(row.i)">
        移除第 {{ row.i + 1 }} 项
      </button>
    </div>
  </div>
</template>
<style scoped>
.reference-set {
  display: grid;
  gap: 0.35rem;
  overflow-wrap: anywhere;
}
.options {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 0.7rem;
  max-height: 14rem;
  overflow: auto;
  padding: 0.15rem;
}
.options label {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  gap: 0.3rem;
  min-height: 1.85rem;
}
[role='alert'] {
  color: var(--work-error, #a13c16);
}
</style>
