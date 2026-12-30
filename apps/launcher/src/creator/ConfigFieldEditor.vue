<script setup lang="ts">
import type { PluginEditorField } from '../../../host/src/plugin-views.ts'
import { computed, ref, watch, useId } from 'vue'
import {
  configObject,
  configAt,
  configCandidates,
  type ConfigField,
  type ConfigValue,
  type ConfigObject,
  type ConfigRecords,
  type FormKind,
} from '@perspectra/world-pack/editor-config'
import {
  autonomyTriggerLabel,
  formLabel,
  branchLabel,
  branchOf,
  newField,
  freeSchema,
  freeTypes,
  fieldHint,
  fieldTitle,
  fieldRequired,
  fieldHelp,
  issueFor,
  configPointer,
  dependencyKeys,
  withRequiredDefaults,
} from './config-form.ts'
import ConfigReferenceSet from './ConfigReferenceSet.vue'
const props = defineProps<{
  schema: ConfigField
  value: ConfigValue | undefined
  label: string
  path: string[]
  initialPath?: string[] | undefined
  mode: FormKind
  config: ConfigObject
  records: ConfigRecords
  uniqueItems?: boolean | undefined
  control?: PluginEditorField['control']
}>()
const controlId = useId()
const issue = computed(() => issueFor(props.records, props.path))
const linked = computed(
  () => props.records.stateInputs?.find(input => input.path === configPointer(props.path))?.reference,
)
// Hints reflect the selected descriptor, including the current oneOf alternative.
const validation = computed(() => {
  const declared = field.value
  const hint = [declared.description, props.mode === 'plugin' ? fieldHelp(declared) : undefined]
    .filter(Boolean)
    .join(' · ')
  return {
    ...(issue.value ? { 'aria-invalid': 'true' as const, 'aria-describedby': controlId + '-issue' } : {}),
    ...(hint ? { 'data-help': hint, 'data-help-label': props.label } : {}),
  }
})
const manual = ref(false)
const emit = defineEmits<{ change: [value: ConfigValue] }>()
function fieldLabel(key: string) {
  const choices = fieldHint(props.records, props.path)?.choices
  return choices && Object.hasOwn(choices, key) ? choices[key]! : formLabel(props.mode, key)
}
const childTitle = (key: string) =>
  fieldTitle(props.mode, props.records, [...props.path, key], field.value.properties?.[key])
const required = (key: string) => fieldRequired(field.value, object.value, key)
const flags = [
  { label: '不填写', value: undefined },
  { label: '是', value: true },
  { label: '否', value: false },
]
function optionalFlag(key: string, schema: ConfigField) {
  return (
    schema.type === 'boolean' &&
    !required(key) &&
    schema.default === undefined &&
    schema.const === undefined &&
    !schema.enum &&
    !schema.oneOf &&
    (!Object.hasOwn(object.value, key) || typeof object.value[key] === 'boolean') &&
    !issueFor(props.records, [...props.path, key]) &&
    !dependencyKeys(field.value, key).length
  )
}
const free = computed(() => Object.keys(props.schema).length === 0)
const variant = computed(() => branchOf(props.schema, props.value)),
  field = computed(() => (free.value ? freeSchema(props.value) : (props.schema.oneOf?.[variant.value] ?? props.schema)))
const object = computed(() => configObject(props.value)),
  array = computed(() => (Array.isArray(props.value) ? props.value : []))
const options = computed(() => {
  if (props.mode === 'plugin' && field.value.type !== 'string') return
  const values = field.value.enum
  if (props.mode === 'plugin' && values && !values.every(v => typeof v === 'string')) return
  return configCandidates(
    props.mode,
    props.config,
    props.records,
    props.path,
    false,
    props.uniqueItems,
    values?.map(v => ({ id: String(v), name: fieldLabel(String(v)) })),
  )
})
const manualAllowed = computed(
  () => props.mode === 'plugin' && !!options.value && !field.value.enum && field.value.const === undefined,
)
const keys = computed(() => configCandidates(props.mode, props.config, props.records, props.path, true))
// An autonomy grant is a set. Show the complete domain before the per-row sibling filter.
const referenceSet = (schema: ConfigField) =>
  props.mode === 'autonomy' && schema.uniqueItems && schema.items?.type === 'string'
const domain = computed(() =>
  referenceSet(field.value) ? configCandidates(props.mode, {}, props.records, [...props.path, '*']) : undefined,
)
function suffix(key: string, child: ConfigField) {
  if (!required(key)) return ''
  if (referenceSet(child)) return child.minItems ? ' · 至少选择 ' + child.minItems + ' 项' : ' · 可留空'
  return ' · 必填'
}
const choicesForArray = computed(() => {
  if (props.mode !== 'plugin' || field.value.items?.type !== 'string') return
  return configCandidates('plugin', props.config, props.records, [...props.path, '*'])
})
const listHelp = computed(() => {
  if (props.mode !== 'plugin') return ''
  const { minItems, maxItems, uniqueItems } = field.value
  const reference = fieldHint(props.records, [...props.path, '*'])?.reference
  return [
    minItems && '至少 ' + minItems + ' 项',
    maxItems !== undefined && '最多 ' + maxItems + ' 项',
    reference === 'npc' && '仅限非玩家角色',
    uniqueItems && '不可重复',
  ]
    .filter(Boolean)
    .join('，')
})
const hintsExhausted = computed(
  () =>
    !!(
      field.value.uniqueItems &&
      !field.value.items?.enum &&
      choicesForArray.value?.length &&
      choicesForArray.value.every(c => array.value.includes(c.id))
    ),
)
const full = computed(() => {
  if (array.value.length >= (field.value.maxItems ?? Infinity)) return true
  const permitted = field.value.items?.enum
  return !!(field.value.uniqueItems && permitted && permitted.every(v => array.value.includes(v)))
})
const fixedKey = (key: string) => Object.hasOwn(field.value.properties ?? {}, key)
const available = computed(() => keys.value?.filter(r => !Object.hasOwn(object.value, r.id) && !fixedKey(r.id)))
function initialRow() {
  const target = props.initialPath
  if (!target || !props.path.every((key, i) => key === target[i])) return 0
  const index = Number(target[props.path.length])
  return Number.isInteger(index) && index >= 0 && index < array.value.length ? index : 0
}
const row = ref(initialRow()),
  dictKey = ref(props.initialPath?.[props.path.length] ?? ''),
  newKey = ref('')
const propertyKeys = computed(() => Object.keys(object.value))
const dict = computed(() => propertyKeys.value.filter(k => !fixedKey(k)))
const canAddKey = computed(() => {
  const key = newKey.value.trim()
  return (
    !!key &&
    !['__proto__', 'prototype', 'constructor'].includes(key) &&
    !fixedKey(key) &&
    !Object.hasOwn(object.value, key) &&
    propertyKeys.value.length < (field.value.maxProperties ?? Infinity) &&
    (!available.value || available.value.some(r => r.id === key))
  )
})
const selectedKey = computed(() => (dict.value.includes(dictKey.value) ? dictKey.value : (dict.value[0] ?? '')))
const index = computed(() => Math.min(row.value, Math.max(0, array.value.length - 1)))
defineExpose({ selected: computed(() => array.value[index.value]) })
watch(
  () => JSON.stringify(props.path),
  () => {
    row.value = 0
    manual.value = false
    dictKey.value = ''
    newKey.value = ''
  },
)
function objectField(k: string, v: ConfigValue) {
  if (props.mode === 'stage' && props.path[2] === 'expressions' && k === 'sheet' && v !== object.value.sheet) {
    const sheet = configObject(configAt(props.config, ['characters', props.path[1]!, 'sheets', String(v)]))
    const count = Number(sheet.columns ?? 4) * Number(sheet.rows ?? 4)
    const cell = Number(object.value.cell)
    emit('change', { ...object.value, sheet: v, cell: Number.isInteger(cell) && cell >= 0 && cell < count ? cell : 0 })
    return
  }
  if (
    ((props.mode === 'autonomy' && k === 'activityKey') ||
      (props.mode === 'stage' && props.path[0] === 'autoplay' && k === 'activity')) &&
    v !== object.value[k]
  ) {
    const options = props.records.activityMenus?.find(a => a.id === v)?.operations ?? []
    const operation =
      options.find(o => o.id === object.value.operation)?.id ?? (options.length === 1 ? options[0]!.id : '')
    emit('change', { ...object.value, [k]: v, operation })
    return
  }
  const next = { ...object.value, [k]: v }
  emit('change', k === 'triggers' ? withRequiredDefaults(field.value, next) : next)
}
function remove(k: string) {
  const out = { ...object.value }
  delete out[k]
  emit('change', out)
}
function addKey() {
  const k = newKey.value.trim(),
    schema = field.value.additionalProperties
  if (!canAddKey.value || !schema || typeof schema !== 'object') return
  objectField(k, newField(schema))
  dictKey.value = k
  newKey.value = ''
}
function addRow() {
  if (!field.value.items) return
  row.value = array.value.length
  const item = field.value.items
  let value = newField(item)
  if (field.value.uniqueItems && item.enum && array.value.includes(value))
    value = item.enum.find(v => !array.value.includes(v)) ?? value
  emit('change', [...array.value, value])
}
function replaceRow(i: number, v: ConfigValue) {
  const out = [...array.value]
  out[i] = v
  emit('change', out)
}
function moveRow(offset: -1 | 1) {
  const i = index.value,
    next = i + offset,
    rows = [...array.value]
  if (next < 0 || next >= rows.length) return
  rows.splice(next, 0, rows.splice(i, 1)[0]!)
  row.value = next
  emit('change', rows)
}
function removeRow() {
  const i = index.value
  emit(
    'change',
    array.value.filter((_, j) => j !== i),
  )
  row.value = Math.max(0, i - 1)
}
// Summarize a plugin row from its own hints. Child lists describe other rows, not this one.
function pluginRowLabel(index: number) {
  if (props.mode !== 'plugin') return
  const prefix = [...props.path, String(index)]
  const parts: string[] = []
  for (const hint of props.records.hints ?? []) {
    if (!hint.reference && !hint.choices) continue
    if (!prefix.every((key, i) => hint.path[i] === '*' || hint.path[i] === key)) continue
    const suffix = hint.path.slice(prefix.length)
    if (!suffix.length || suffix.includes('*')) continue
    const path = [...prefix, ...suffix]
    const value = configAt(props.config, path)
    if (typeof value !== 'string' || !value) continue
    const name =
      hint.choices && Object.hasOwn(hint.choices, value)
        ? hint.choices[value]
        : configCandidates('plugin', props.config, props.records, path)?.find(o => o.id === value)?.name
    if (name) parts.push(hint.title ? hint.title + ' ' + name : name)
  }
  return parts.length ? parts.join(' / ') : undefined
}
function arrayLabel(value: ConfigValue, i: number) {
  const o = configObject(value)
  const actor =
    props.mode !== 'plugin' && typeof o.characterId === 'string'
      ? props.records.characters.find(c => c.id === o.characterId)?.name
      : undefined
  const reference = choicesForArray.value?.find(c => c.id === value)
  const v =
    (props.mode === 'autonomy' && props.path.at(-1) === 'triggers'
      ? autonomyTriggerLabel(props.records, props.config, props.path, o, i)
      : undefined) ??
    reference?.name ??
    o.label ??
    o.name ??
    o.title ??
    actor ??
    o.operation ??
    o.actionType ??
    o.id ??
    o.key ??
    o.factId ??
    o.kind ??
    pluginRowLabel(i)
  return (
    i +
    1 +
    ' · ' +
    (v !== undefined ? fieldLabel(String(v)) : typeof value === 'object' ? '记录' : String(value) || '新记录')
  )
}
const inputs = computed(() => ({
  mode: props.mode,
  records: props.records,
  config: props.config,
  initialPath: props.initialPath,
}))
</script>
<template>
  <div class="config-field">
    <small v-if="issue" role="alert" :id="controlId + '-issue'">{{ issue.path }} · {{ issue.message }}</small>
    <small v-if="mode === 'plugin'">{{ fieldHelp(field) }}</small>
    <small v-if="linked"
      >当前引用 {{ linked.scope }}.{{ linked.key }} · {{ linked.type }} ·
      {{ linked.access }}。候选按已保存的引用筛选。更换配置后请保存核验。</small
    >
    <small v-if="field.description">{{ field.description }}</small>
    <div
      v-if="mode === 'plugin' && (manualAllowed || value === undefined || field.default !== undefined)"
      class="actions"
    >
      <small v-if="manualAllowed && !options?.length">
        {{ value ? '暂无可选引用，原值待核对。' : '暂无可选引用。' }}请检查来源和权限，或手动填写已有标识。
      </small>
      <button type="button" v-if="manualAllowed && options?.length" @click="manual = !manual">
        {{ manual ? '使用候选' : '手动填写' }}
      </button>
      <button
        type="button"
        v-if="field.default !== undefined || value === undefined"
        @click="emit('change', newField(field))"
      >
        {{ field.default !== undefined ? '使用默认值' : '填写此项' }}
      </button>
    </div>
    <label v-if="free"
      >{{ label }}格式<select
        :aria-label="label + '格式'"
        :value="field.type"
        @change="emit('change', newField({ type: ($event.target as HTMLSelectElement).value }))"
      >
        <option v-for="(name, type) in freeTypes" :value="type" :key="type">{{ name }}</option>
      </select></label
    >
    <label v-if="schema.oneOf"
      >{{ label }}类型<select
        :aria-label="label + '类型'"
        :value="variant"
        @change="emit('change', newField(schema.oneOf![Number(($event.target as HTMLSelectElement).value)]!))"
      >
        <option v-for="(b, i) in schema.oneOf" :key="i" :value="i">{{ branchLabel(b, i) }}</option>
      </select></label
    >
    <template v-if="field.type === 'object'">
      <template v-for="(child, k, i) in field.properties" :key="k">
        <fieldset v-if="optionalFlag(String(k), child)">
          <legend>{{ childTitle(String(k)) }} · 选填</legend>
          <small v-if="child.description">{{ child.description }}</small>
          <div class="actions">
            <label v-for="choice of flags" :key="choice.label">
              <input
                type="radio"
                :name="controlId + '-flag-' + i"
                :aria-label="childTitle(String(k)) + ' · ' + choice.label"
                :checked="object[k] === choice.value"
                @change="choice.value === undefined ? remove(String(k)) : objectField(String(k), choice.value)"
              />
              {{ choice.label }}
            </label>
          </div>
        </fieldset>
        <div v-else-if="!required(String(k))" class="optional">
          <label
            ><input
              type="checkbox"
              :checked="Object.hasOwn(object, k)"
              @change="
                ($event.target as HTMLInputElement).checked
                  ? objectField(String(k), newField(child))
                  : remove(String(k))
              "
            />设置{{ childTitle(String(k)) }} · 选填</label
          >
        </div>
        <fieldset v-if="!optionalFlag(String(k), child) && (Object.hasOwn(object, k) || required(String(k)))">
          <legend>{{ childTitle(String(k)) }}{{ suffix(String(k), child) }}</legend>
          <small v-if="dependencyKeys(field, String(k)).length"
            >设置{{ dependencyKeys(field, String(k)).map(childTitle).join('、') }}时，此字段必填。</small
          >
          <ConfigFieldEditor
            v-bind="inputs"
            :schema="child"
            :value="object[k]"
            :label="childTitle(String(k))"
            :path="[...path, String(k)]"
            @change="v => objectField(String(k), v)"
          />
        </fieldset>
      </template>
      <template v-if="field.additionalProperties && typeof field.additionalProperties === 'object'">
        <label v-if="dict.length"
          >{{ label }}记录<select
            :aria-label="label + '记录'"
            :value="selectedKey"
            @change="dictKey = ($event.target as HTMLSelectElement).value"
          >
            <option v-for="k in dict" :key="k" :value="k">
              {{
                keys?.find(r => r.id === k)?.name ?? configObject(object[k]).label ?? configObject(object[k]).name ?? k
              }}
              · {{ k }}
            </option>
          </select></label
        >
        <div class="actions">
          <label
            >新增{{ label
            }}<select v-if="available" v-model="newKey" :aria-label="'新增' + label">
              <option value="">选择已有记录</option>
              <option v-for="r in available" :key="r.id" :value="r.id">{{ r.name }} · {{ r.id }}</option></select
            ><input v-else v-model="newKey" :aria-label="'新增' + label" placeholder="新记录的键" /></label
          ><button type="button" :disabled="!canAddKey" @click="addKey">添加{{ label }}记录</button>
        </div>
        <template v-if="selectedKey"
          ><ConfigFieldEditor
            v-bind="inputs"
            :key="selectedKey"
            :schema="field.additionalProperties"
            :value="object[selectedKey]"
            :label="
              field.additionalProperties.title ||
              fieldHint(records, [...path, selectedKey])?.title ||
              keys?.find(r => r.id === selectedKey)?.name ||
              selectedKey
            "
            :path="[...path, selectedKey]"
            @change="v => objectField(selectedKey, v)"
          /><button
            type="button"
            :disabled="propertyKeys.length <= (field.minProperties ?? 0)"
            @click="remove(selectedKey)"
          >
            移除当前{{ label }}记录
          </button></template
        >
      </template>
      <small v-if="field.anyOf"
        >至少填写一项：{{
          field.anyOf
            .flatMap(s => s.required ?? [])
            .map(fieldLabel)
            .join('、')
        }}</small
      >
    </template>
    <div v-else-if="field.prefixItems" class="actions">
      <label v-for="(child, i) in field.prefixItems" :key="i"
        >{{ child.title }}
        <ConfigFieldEditor
          v-bind="inputs"
          :schema="child"
          :value="array[i]"
          :path="[...path, String(i)]"
          :label="label + ' · ' + child.title"
          @change="v => replaceRow(i, v)"
        />
      </label>
    </div>
    <ConfigReferenceSet
      v-else-if="domain"
      :choices="domain"
      :values="array"
      :label="label"
      :min="field.minItems"
      :max="field.maxItems"
      @change="v => emit('change', v)"
    />
    <template v-else-if="field.type === 'array' && field.items">
      <small v-if="listHelp">{{ listHelp }}</small>
      <div class="actions">
        <label v-if="array.length"
          >{{ label }}记录<select :aria-label="label + '记录'" v-model.number="row">
            <option v-for="(v, i) in array" :key="i" :value="i">{{ arrayLabel(v, i) }}</option>
          </select></label
        ><button type="button" :disabled="hintsExhausted || full" @click="addRow">添加{{ label }}</button
        ><button type="button" v-if="hintsExhausted && !full" @click="addRow">手动添加{{ label }}</button>
        <button v-if="array.length > 1" type="button" :disabled="index === 0" @click="moveRow(-1)">
          上移{{ label }}</button
        ><button v-if="array.length > 1" type="button" :disabled="index === array.length - 1" @click="moveRow(1)">
          下移{{ label }}</button
        ><button v-if="array.length" type="button" :disabled="array.length <= (field.minItems ?? 0)" @click="removeRow">
          移除当前{{ label }}
        </button>
      </div>
      <ConfigFieldEditor
        v-if="array.length"
        v-bind="inputs"
        :key="index"
        :schema="field.items"
        :unique-items="field.uniqueItems"
        :value="array[index]"
        :label="field.items.title || fieldHint(records, [...path, String(index)])?.title || label"
        :path="[...path, String(index)]"
        @change="v => replaceRow(index, v)"
      />
    </template>
    <span v-else-if="field.type === 'null'">空值</span>
    <span v-else-if="field.const !== undefined">{{ fieldLabel(String(field.const)) }}</span>
    <div
      v-else-if="control === 'radio' && field.enum && !options"
      role="radiogroup"
      class="actions"
      v-bind="validation"
      :aria-label="label"
    >
      <label v-for="option in field.enum" :key="String(option)">
        <input
          type="radio"
          :name="controlId"
          :value="option"
          :checked="value === option"
          @change="emit('change', option)"
        />
        {{ fieldLabel(String(option)) }}
      </label>
    </div>
    <select
      v-else-if="field.enum && !((mode === 'plugin' || mode === 'autonomy') && options)"
      v-bind="validation"
      :aria-label="label"
      :value="value"
      @change="emit('change', field.enum!.find(v => String(v) === ($event.target as HTMLSelectElement).value)!)"
    >
      <option v-for="v in field.enum" :key="String(v)" :value="v">{{ fieldLabel(String(v)) }}</option>
    </select>
    <select
      v-else-if="options && !(manualAllowed && (manual || !options.length))"
      v-bind="validation"
      :aria-label="label"
      :value="value ?? ''"
      @change="
        emit(
          'change',
          field.type === 'integer'
            ? Number(($event.target as HTMLSelectElement).value)
            : ($event.target as HTMLSelectElement).value,
        )
      "
    >
      <option value="" disabled>{{ options.length ? '选择已有记录' : '暂无可引用记录' }}</option>
      <option v-if="value && !options.some(o => o.id === String(value))" :value="value" disabled>
        {{ value }} · 引用待核对
      </option>
      <option v-for="o in options" :key="o.id" :value="o.id">{{ o.name }} · {{ o.id }}</option>
    </select>
    <label v-else-if="field.type === 'boolean'"
      ><input
        v-bind="validation"
        :aria-label="label"
        type="checkbox"
        :checked="value === true"
        @change="emit('change', ($event.target as HTMLInputElement).checked)"
      />{{ label }}</label
    >
    <label v-else-if="control === 'slider' && field.type === 'integer'">
      <output>{{ value }}</output>
      <input
        type="range"
        :min="field.minimum"
        :max="field.maximum"
        step="1"
        :value="value"
        v-bind="validation"
        :aria-label="label"
        @input="emit('change', ($event.target as HTMLInputElement).valueAsNumber)"
      />
    </label>
    <input
      v-else-if="field.type === 'number' || field.type === 'integer'"
      v-bind="validation"
      :aria-label="label"
      type="number"
      :step="field.multipleOf ?? (field.type === 'integer' ? 1 : 'any')"
      :min="field.minimum"
      :max="field.maximum"
      :value="value"
      @input="
        emit(
          'change',
          ($event.target as HTMLInputElement).value === '' ? '' : ($event.target as HTMLInputElement).valueAsNumber,
        )
      "
    />
    <textarea
      v-else-if="
        mode === 'plugin' ||
        free ||
        control === 'multiline' ||
        [
          'truth',
          'opening',
          'description',
          'endings',
          'say',
          'first',
          'again',
          'summary',
          'speakingStyle',
          'text',
          'impulseText',
        ].includes(path.at(-1)!) ||
        path.includes('endings')
      "
      v-bind="validation"
      :aria-label="label"
      :maxlength="mode === 'plugin' ? undefined : field.maxLength"
      :value="String(value ?? '')"
      :rows="mode === 'plugin' && control !== 'multiline' && !String(value ?? '').includes('\n') ? 1 : 3"
      @input="emit('change', ($event.target as HTMLTextAreaElement).value)"
    />
    <input
      v-else
      v-bind="validation"
      :aria-label="label"
      :maxlength="field.maxLength"
      :pattern="field.pattern"
      :value="value"
      @input="emit('change', ($event.target as HTMLInputElement).value)"
    />
  </div>
</template>
<style scoped>
.config-field > [role='alert'] {
  color: var(--work-error, #a13c16);
  font-weight: 600;
}
.config-field {
  display: grid;
  gap: 0.45rem;
  min-width: 0;
}
fieldset {
  border: 0;
  border-left: 2px solid #d7d7d7;
  padding: 0.35rem 0.7rem;
  margin: 0.15rem 0;
  min-width: 0;
}
legend {
  font-size: 0.85rem;
  color: #555;
}
input:not([type='checkbox']):not([type='radio']),
select,
textarea {
  box-sizing: border-box;
  width: 100%;
  max-width: 42rem;
  padding: 0.35rem;
}
.actions {
  display: flex;
  gap: 0.5rem;
  align-items: end;
  flex-wrap: wrap;
}
.optional {
  margin-top: 0.4rem;
}
</style>
