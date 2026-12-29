<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WorldJsonValue } from '@perspectra/sdk/contracts'
import type { LensStart } from '../../../host/src/simulation/simulation.ts'
import type { TestBook } from './scenario-model.ts'
import { namedOptions } from './workbench-model.ts'
import { readStatusValue } from './scenario-status.ts'

const props = defineProps<{
  mode: '起点' | '断言'
  candidates: TestBook['candidates']
  start?: LensStart | undefined
  expected?: Record<string, unknown> | undefined
}>()
const emit = defineEmits<{ write: [actor: string, key: string, value?: WorldJsonValue] }>()
const owners = computed(() => namedOptions(props.candidates.characters))
const rows = computed(() => {
  const fields = (actor: string, entries?: Record<string, unknown>) =>
    Object.entries(entries ?? {}).map(([key, value]) => ({ actor, key, value }))
  if (props.mode === '起点') {
    const status = props.start?.status
    return [
      ...fields('', status?.public),
      ...Object.entries(status?.characters ?? {}).flatMap(([actor, values]) => fields(actor, values)),
    ]
  }
  return Object.entries(props.expected ?? {}).map(([name, value]) => {
    const dot = name.startsWith('character:') ? name.indexOf('.') : -1
    return { actor: dot < 0 ? '' : name.slice(0, dot), key: name.slice(dot + 1), value }
  })
})
const actor = ref(''),
  key = ref(''),
  input = ref(''),
  error = ref('')
const unavailable = computed(() =>
  props.mode === '起点' ? props.candidates.statuses.filter(s => s.opening === false) : [],
)
const fields = computed(() =>
  props.candidates.statuses.filter(
    f => f.owner === (actor.value ? 'character' : 'public') && !unavailable.value.includes(f),
  ),
)
const field = computed(() => fields.value.find(f => f.key === key.value))
const kind = computed(() => field.value?.type ?? 'json')
const labels = {
  boolean: '开关',
  number: '整数',
  string: '文字',
  array: '数组',
  object: '对象',
  null: '空值',
  json: 'JSON',
}
function select(owner: string, name: string) {
  actor.value = owner
  key.value = name
  error.value = ''
  const value = rows.value.find(r => r.key === name && r.actor === owner)?.value
  input.value =
    value === undefined
      ? (field.value?.options?.[0] ??
        { boolean: 'false', number: '0', string: '', array: '[]', object: '{}', null: 'null', json: '' }[kind.value])
      : kind.value === 'string' && typeof value === 'string'
        ? value
        : JSON.stringify(value)
}
watch(
  () => props.candidates,
  () => select('', ''),
  { immediate: true },
)
function write() {
  if (unavailable.value.some(f => f.key === key.value)) {
    error.value = '该状态由玩法初始化，不支持起点改写'
    return
  }
  try {
    const value = readStatusValue(kind.value, input.value)
    if (field.value?.options && !field.value.options.includes(input.value)) throw new TypeError('请选择有效选项')
    error.value = ''
    emit('write', actor.value, key.value, value)
  } catch (e) {
    error.value = (e as Error).message
  }
}
const get = (e: Event) => (e.target as HTMLSelectElement).value
</script>
<template>
  <div class="status-fields">
    <small v-if="unavailable.length"
      >由玩法初始化，不支持起点改写，可在操作后断言。{{ unavailable.map(f => f.label).join('、') }}</small
    >
    <div class="saved-value" v-for="row in rows" :key="JSON.stringify([row.actor, row.key])">
      <button @click="select(row.actor, row.key)" :title="JSON.stringify(row.value)">
        {{ owners.find(o => o.id === row.actor)?.label ?? (row.actor || '公共') }} · {{ row.key }} =
        {{ JSON.stringify(row.value) }}
      </button>
      <button @click="emit('write', row.actor, row.key)">移除</button>
    </div>
    <label
      >归属<select :aria-label="mode + '状态归属'" :value="actor" @change="select(get($event), '')">
        <option value="">公共状态</option>
        <option v-if="actor && !owners.some(o => o.id === actor)" :value="actor">{{ actor }}</option>
        <option v-for="o in owners" :key="o.id" :value="o.id">{{ o.label }}</option>
      </select></label
    >
    <label
      >状态<select :aria-label="mode + '状态键'" :value="key" @change="select(actor, get($event))">
        <option value="">{{ fields.length ? '请选择状态' : '暂无已声明状态' }}</option>
        <option v-if="key && !field" :value="key">{{ key }} · 已有值</option>
        <option v-for="f in fields" :key="f.key" :value="f.key">{{ f.label }} · {{ f.key }}</option>
      </select></label
    >
    <template v-if="key">
      <label
        >{{ labels[kind] }}
        <select v-if="field?.options?.length" :aria-label="mode + '状态值'" v-model="input">
          <option v-for="option in field.options" :key="option" :value="option">{{ option }}</option>
        </select>
        <select v-else-if="kind === 'boolean'" :aria-label="mode + '状态值'" v-model="input">
          <option value="true">真 · true</option>
          <option value="false">假 · false</option>
        </select>
        <input
          v-else-if="kind === 'number'"
          :aria-label="mode + '状态值'"
          type="text"
          inputmode="numeric"
          v-model="input"
        />
        <input v-else-if="kind === 'null'" readonly value="null" />
        <textarea
          v-else
          :aria-label="mode + '状态值'"
          v-model="input"
          :placeholder="kind === 'string' ? '直接输入文字' : 'JSON 值'"
        />
      </label>
      <button :disabled="unavailable.some(f => f.key === key)" @click="write">写入{{ mode }}</button>
    </template>
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>
<style scoped>
.status-fields label {
  display: grid;
  grid-template-columns: 30% minmax(0, 1fr);
  align-items: center;
  gap: 6px;
  margin: 6px 0;
}
.status-fields :is(select, input, textarea) {
  min-width: 0;
  width: 100%;
}
.saved-value {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 4px;
  margin: 4px 0;
}
.saved-value button:first-child {
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: left;
}
</style>
