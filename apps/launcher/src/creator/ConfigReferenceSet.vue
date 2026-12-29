<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ConfigOption, ConfigValue } from '@perspectra/world-pack/editor-config'

const props = defineProps<{
  choices: ConfigOption[]
  label: string
  values: ConfigValue[]
  min?: number | undefined
  max?: number | undefined
}>()
const emit = defineEmits<{ change: [value: ConfigValue[]] }>()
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
const filtered = computed(() =>
  props.choices.filter(({ name, id }) =>
    [name, id].some(s => s.toLowerCase().includes(query.value.trim().toLowerCase())),
  ),
)
const count = computed(
  () => new Set(props.values.filter((s): s is string => typeof s === 'string' && names.value.has(s))).size,
)
const empty = computed(() => props.values.findIndex(s => s === ''))
const full = computed(() => empty.value < 0 && props.values.length >= (props.max ?? Infinity))
const invalid = computed(() =>
  props.values.flatMap((v, i) => {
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
    <div v-for="row in invalid" :key="row.i">
      <span :role="row.i !== empty ? 'alert' : undefined">第 {{ row.i + 1 }} 项 · {{ row.issue }}</span>
      <button type="button" v-if="row.i !== empty || values.length > (min ?? 0)" @click="remove(row.i)">
        移除第 {{ row.i + 1 }} 项
      </button>
    </div>
    <input
      v-if="choices.length > 10"
      type="search"
      v-model="query"
      :aria-label="'筛选' + label"
      placeholder="输入名称或标识筛选"
    />
    <small v-if="query && !filtered.length">没有匹配的{{ label }}，清空筛选后可查看全部。</small>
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
