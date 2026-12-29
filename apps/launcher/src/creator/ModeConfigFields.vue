<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  configObject,
  type ConfigField,
  type ConfigValue,
  type ConfigObject,
  type ConfigRecords,
  type FormKind,
} from '@perspectra/world-pack/editor-config'
import ConfigFieldEditor from './ConfigFieldEditor.vue'
import { newField, fieldTitle, formNames, fieldRequired, fieldHelp, dependencyKeys } from './config-form.ts'
const props = defineProps<{
  mode: FormKind
  schema: unknown
  config: unknown
  records: ConfigRecords
  initial?: string
  initialPath?: string[] | undefined
}>()
const emit = defineEmits<{ change: [config: ConfigObject] }>()
const spec = computed(() => props.schema as ConfigField),
  root = computed(() => configObject(props.config))
const fieldLabel = (key: string) => fieldTitle(props.mode, props.records, [key], spec.value.properties?.[key])
const fields = computed(() =>
  Object.keys(spec.value?.properties ?? {}).filter(k => props.mode === 'plugin' || k !== 'plugin'),
)
const key = ref(props.initialPath?.[0] ?? props.initial ?? fields.value[0] ?? '')
watch(
  () => props.initial,
  k => {
    if (k && fields.value.includes(k)) key.value = k
  },
)
const field = computed(() => spec.value.properties?.[key.value]),
  required = computed(() => fieldRequired(spec.value, root.value, key.value))
const depends = computed(() => dependencyKeys(spec.value, key.value).map(fieldLabel))
const extra = computed(() =>
  props.mode === 'plugin' ? Object.keys(root.value).filter(k => !fields.value.includes(k)) : [],
)
const editor = ref<InstanceType<typeof ConfigFieldEditor>>()
const category = ref<HTMLSelectElement>()
function selectField(name: string) {
  if (!fields.value.includes(name)) return
  key.value = name
  category.value?.focus()
}
defineExpose({ selectField, selection: computed(() => ({ key: key.value, value: editor.value?.selected })) })
function update(v: ConfigValue) {
  emit('change', { ...root.value, [key.value]: v })
}
function unset() {
  const next = { ...root.value }
  delete next[key.value]
  emit('change', next)
}
</script>
<template>
  <section class="mode-fields" :aria-label="formNames[mode] + '字段表单'">
    <label
      >字段分类<select ref="category" v-model="key" aria-label="字段分类">
        <option v-for="k in fields" :key="k" :value="k">{{ fieldLabel(k) }}</option>
      </select></label
    >
    <small v-if="extra.length">完整 JSON 中另有 {{ extra.join('、') }}。表单会保留这些字段。</small>
    <template v-if="field"
      ><h3>{{ fieldLabel(key) }} · {{ required ? '必填' : '选填' }}</h3>
      <small v-if="depends.length">设置{{ depends.join('、') }}时，此字段必填。</small>
      <small v-if="mode === 'plugin' && !required && !Object.hasOwn(root, key)">{{ fieldHelp(field) }}</small>
      <label v-if="!required"
        ><input
          type="checkbox"
          :checked="Object.hasOwn(root, key)"
          @change="($event.target as HTMLInputElement).checked ? update(newField(field!)) : unset()"
        />设置{{ fieldLabel(key) }}</label
      >
      <ConfigFieldEditor
        ref="editor"
        v-if="required || Object.hasOwn(root, key)"
        :key="key"
        :schema="field"
        :path="[key]"
        :initial-path="initialPath"
        :value="root[key]"
        :config="root"
        :mode="mode"
        :label="fieldLabel(key)"
        :records="records"
        @change="update"
      />
    </template>
  </section>
</template>
<style scoped>
.mode-fields {
  max-width: 48rem;
  display: grid;
  gap: 0.5rem;
}
.mode-fields h3 {
  margin: 0.5rem 0;
}
select {
  margin-left: 0.6rem;
}
</style>
