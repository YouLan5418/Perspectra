<script setup lang="ts">
import { computed } from 'vue'
import {
  configObject,
  type ConfigField,
  type ConfigObject,
  type ConfigRecords,
  type ConfigValue,
} from '@perspectra/world-pack/editor-config'
import type { PluginEditorView } from '../../../host/src/plugin-views.ts'
import { fieldTitle, newField, fieldRequired } from './config-form.ts'
import ConfigFieldEditor from './ConfigFieldEditor.vue'

const props = defineProps<{
  view: PluginEditorView
  schema: unknown
  config: unknown
  records: ConfigRecords
}>()
const emit = defineEmits<{ change: [config: ConfigObject] }>()
const spec = computed(() => props.schema as ConfigField)
const root = computed(() => configObject(props.config))
const groups = computed(() =>
  props.view.groups.map(group => ({
    title: group.title,
    fields: group.fields.map(field => {
      const schema = spec.value.properties![field.key]!
      return {
        ...field,
        schema,
        label: fieldTitle('plugin', props.records, [field.key], schema),
        required: fieldRequired(spec.value, root.value, field.key),
      }
    }),
  })),
)
const more = computed(() => {
  const shown = new Set(props.view.groups.flatMap(g => g.fields.map(f => f.key)))
  return Object.keys(spec.value.properties ?? {}).filter(k => !shown.has(k)).length
})
function update(key: string, value: ConfigValue | undefined) {
  // Always retain extension fields outside this layout.
  const next = { ...root.value }
  if (value === undefined) delete next[key]
  else next[key] = value
  emit('change', next)
}
</script>

<template>
  <section class="plugin-panel" :aria-label="view.title">
    <h3>{{ view.title }}</h3>
    <p v-if="more">另有 {{ more }} 个配置字段，可切换到「字段表单」查看。</p>
    <fieldset v-for="(group, index) in groups" :key="index">
      <legend>{{ group.title }}</legend>
      <section v-for="field in group.fields" :key="field.key" class="panel-field">
        <strong v-if="field.required">{{ field.label }} · 必填</strong>
        <label v-else>
          <input
            type="checkbox"
            :checked="Object.hasOwn(root, field.key)"
            @change="
              update(field.key, ($event.target as HTMLInputElement).checked ? newField(field.schema) : undefined)
            "
          />
          设置{{ field.label }}
        </label>
        <small v-if="field.help">{{ field.help }}</small>
        <ConfigFieldEditor
          v-if="field.required || Object.hasOwn(root, field.key)"
          :control="field.control"
          :schema="field.schema"
          :path="[field.key]"
          :value="root[field.key]"
          :config="root"
          mode="plugin"
          :label="field.label"
          :records="records"
          @change="v => update(field.key, v)"
        />
      </section>
    </fieldset>
  </section>
</template>
<style scoped>
.plugin-panel,
fieldset,
.panel-field {
  display: grid;
  min-width: 0;
  gap: 0.55rem;
}
fieldset {
  border: 1px solid var(--work-line);
  border-radius: 0.4rem;
  padding: 0.8rem 1rem 1rem;
  margin: 0;
  gap: 1rem;
}
legend {
  font-weight: 600;
  padding: 0 0.3rem;
}
small {
  line-height: 1.5;
}
</style>
