<script setup lang="ts">
import { computed } from 'vue'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  configObject,
  type ConfigField,
  type ConfigRecords,
  type ConfigValue,
} from '@perspectra/world-pack/editor-config'
import type { LensScenarioStep } from '../../../host/src/simulation/scenario.ts'
import type { TestBook } from './scenario-model.ts'
import { fieldRequired, fieldTitle, newField, pluginFormProblem } from './config-form.ts'
import ConfigFieldEditor from './ConfigFieldEditor.vue'

const props = defineProps<{
  action: Extract<LensScenarioStep, { interact: string } | { activity: string }>
  candidates: TestBook['candidates']
}>()
const emit = defineEmits<{ change: [value: WorldJsonObject | undefined]; raw: [] }>()
const operation = computed<(Pick<ConfigRecords, 'hints'> & { label?: string; schema: unknown }) | undefined>(() => {
  const { action, candidates } = props
  if ('interact' in action) return candidates.interactionParameters.find(op => op.id === action.interact)
  return candidates.activities.find(a => a.key === action.activity)?.parameters?.find(op => op.id === action.operation)
})
const records = computed<ConfigRecords>(() => {
  const { characters, locations, items, playerId, statuses, interactions } = props.candidates
  return {
    ...(operation.value?.hints ? { hints: operation.value.hints } : {}),
    characters,
    locations,
    items,
    player: playerId ?? '',
    statusKeys: statuses.map(s => ({ id: s.key, name: s.label })),
    operations: interactions.map(id => ({ id, name: id })),
  }
})
const schema = computed(() => operation.value?.schema as ConfigField | undefined)
const supplied = computed(() => ('interact' in props.action ? props.action.arguments : props.action.parameters))
const values = computed(() => configObject(supplied.value))
const problem = computed(() => pluginFormProblem(schema.value, values.value))
const fields = computed(() => {
  const spec = schema.value
  if (!spec || problem.value) return []
  return Object.entries(spec.properties ?? {}).map(([key, field]) => {
    const label = fieldTitle('plugin', records.value, [key], field)
    return {
      key,
      field,
      label,
      name: label === key ? key : label + '（' + key + '）',
      required: fieldRequired(spec, values.value, key),
      selected: Object.hasOwn(values.value, key),
    }
  })
})
const empty = computed(
  () =>
    schema.value?.type === 'object' &&
    schema.value.additionalProperties === false &&
    !Object.hasOwn(schema.value, 'patternProperties') &&
    !Object.keys(schema.value.properties ?? {}).length &&
    !Object.keys(values.value).length,
)
const extra = computed(() =>
  Object.keys(values.value).filter(key => !Object.hasOwn(schema.value?.properties ?? {}, key)),
)
// The runtime offer can supply even required arguments. Only explicit overrides belong in the test.
function write(key: string, value?: ConfigValue) {
  const next = { ...values.value }
  if (value === undefined) delete next[key]
  else next[key] = value
  emit('change', Object.keys(next).length ? next : undefined)
}
const pretty = (value: unknown) => JSON.stringify(value, null, 2)
</script>
<template>
  <details class="parameters" open>
    <summary v-if="'interact' in action">交互参数 · {{ operation?.label ?? action.interact }}</summary>
    <summary v-else>活动参数 · {{ action.operation }}</summary>
    <template v-if="fields.length">
      <p>
        {{
          'interact' in action ? '只填写要覆盖的参数，其余沿用运行时提供的值。' : '只提交勾选的参数。'
        }}必填项由宿主在执行时核验。
      </p>
      <p v-if="records.hints?.length">可选对象来自工程，实际可见性和权限由宿主在运行时检查。</p>
      <fieldset v-for="f in fields" :key="f.key">
        <legend>{{ f.name }} · {{ f.required ? '必填' : '选填' }}</legend>
        <label>
          <input
            type="checkbox"
            :aria-label="'设置参数 ' + f.label"
            :checked="f.selected"
            @change="write(f.key, ($event.target as HTMLInputElement).checked ? newField(f.field) : undefined)"
          />
          设置参数
        </label>
        <ConfigFieldEditor
          v-if="f.selected"
          mode="plugin"
          :schema="f.field"
          :label="f.label"
          :path="[f.key]"
          :value="values[f.key]"
          :config="values"
          :records="records"
          @change="write(f.key, $event)"
        />
      </fieldset>
      <p v-if="extra.length">未在表单中列出的参数会原样保留，请在原始 JSON 核对：{{ extra.join('、') }}</p>
    </template>
    <p v-else-if="empty">此操作没有需要填写的参数。</p>
    <p v-else>
      {{
        schema ? problem + '。参数结构或当前值无法用表单完整表示。' : '当前操作没有可用的参数声明。'
      }}原稿已保留，请在原始 JSON 中编辑 <code>{{ 'interact' in action ? 'arguments' : 'parameters' }}</code
      >。
    </p>
    <pre v-if="supplied">当前参数 {{ pretty(supplied) }}</pre>
    <details v-if="schema">
      <summary>查看完整参数声明</summary>
      <pre>{{ pretty(schema) }}</pre>
    </details>
    <button type="button" @click="emit('raw')">打开原始 JSON</button>
  </details>
</template>
<style scoped>
.parameters {
  min-width: 0;
  padding: 6px;
  overflow-wrap: anywhere;
}
.parameters fieldset {
  min-width: 0;
  border: 0;
  padding: 5px 0;
  margin: 0;
}
.parameters :deep(legend) {
  color: inherit;
}
.parameters label {
  display: flex;
  gap: 4px;
  align-items: center;
}
.parameters pre {
  max-height: 14rem;
  overflow: auto;
  white-space: pre-wrap;
  font-family: var(--work-mono);
}
</style>
