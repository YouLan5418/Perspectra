<script setup lang="ts">
import { computed, ref } from 'vue'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import type { ConfigField, ConfigValue, ConfigRecords } from '@perspectra/world-pack/editor-config'
import { configObject } from '@perspectra/world-pack/editor-config'
import FrameJson from './FrameJson.vue'
import ConfigFieldEditor from './ConfigFieldEditor.vue'
import { pluginFormProblem } from './config-form.ts'
import type { TestBook } from './scenario-model.ts'
import { pretty } from './frame-model.ts'
const props = defineProps<{
  label: string
  schema: WorldJsonObject
  values: WorldJsonObject
  c: TestBook['candidates']
  operation?: string | undefined
  people?: Array<{ id: string; name: string }> | undefined
}>()
const emit = defineEmits<{ change: [value: WorldJsonObject] }>()
const field = computed(() => props.schema as ConfigField)
const problem = computed(() => (empty.value ? undefined : pluginFormProblem(field.value, props.values)))
// Labels only. Allowed values and required fields belong to the live
// provider or operation schema, checked by Host on submission.
const replyHints: ConfigRecords['hints'] = [
  { path: ['segments'], title: '表达片段' },
  { path: ['segments', '*', 'type'], title: '表达方式', choices: { speech: '发言', narration: '叙述' } },
  { path: ['segments', '*', 'text'], title: '内容' },
  {
    path: ['scope'],
    title: '受众',
    choices: { scene_public: '同场公开', direct: '定向', private: '私密', self: '仅自己' },
  },
  { path: ['addresseeIds'], title: '接收者' },
  { path: ['addresseeIds', '*'], reference: 'character' },
  { path: ['endTurn'], title: '说完结束这次行动' },
  { path: ['keyword'], title: '关键词' },
  { path: ['withCharacterId'], title: '私信往来角色' },
  { path: ['fromCharacterId'], title: '涉及角色' },
  { path: ['limit'], title: '返回条数' },
]
const records = computed<ConfigRecords>(() => {
  const { characters, locations, items, playerId, statuses, interactions, interactionParameters } = props.c
  const hints = props.operation
    ? interactionParameters.find(op => op.id === props.operation)?.hints
    : props.people
      ? replyHints
      : undefined
  return {
    characters: props.people && !props.operation ? props.people : characters,
    locations,
    items,
    player: playerId ?? '',
    statusKeys: statuses.map(s => ({ id: s.key, name: s.label })),
    operations: interactions.map(id => ({ id, name: id })),
    ...(hints ? { hints } : {}),
  }
})
const source = ref<InstanceType<typeof FrameJson>>()
const empty = computed(
  () =>
    field.value.type === 'object' &&
    Object.keys(field.value).every(k =>
      [
        'type',
        'properties',
        'required',
        'additionalProperties',
        'title',
        'description',
        '$schema',
        '$comment',
        'default',
        'examples',
      ].includes(k),
    ) &&
    !field.value.required?.length &&
    !Object.keys(field.value.properties ?? {}).length &&
    field.value.additionalProperties === false &&
    !Object.keys(props.values).length,
)
function change(value: ConfigValue) {
  emit('change', configObject(value) as WorldJsonObject)
}
</script>
<template>
  <div class="arguments" :data-no-fields="empty">
    <fieldset v-if="!empty && !problem" :disabled="source?.dirty">
      <ConfigFieldEditor
        mode="plugin"
        :schema="field"
        :label="label"
        :path="[]"
        :value="configObject(values)"
        :config="configObject(values)"
        :records="records"
        @change="change"
      />
    </fieldset>
    <p v-if="problem" role="alert">{{ problem }}。请核对本次 Schema，手动应用参数。</p>
    <details :open="!!problem">
      <summary>{{ empty ? '无需填写参数 · 查看声明' : '参数原文与本次 Schema' }}</summary>
      <FrameJson ref="source" kind="arguments" :value="values" @apply="value => emit('change', value)" />
      <pre>{{ pretty(schema) }}</pre>
    </details>
  </div>
</template>
<style scoped>
.arguments {
  min-width: 0;
  margin: 5px 0;
}
.arguments :deep(.config-field textarea) {
  field-sizing: content;
  min-height: calc(4.5em + 12px);
  max-height: 14em;
}
.arguments :deep(legend) {
  color: #d5e3f2;
}
.arguments :deep(fieldset) {
  min-width: 0;
  border: 0;
  padding: 2px 0;
  margin: 0;
}
</style>
