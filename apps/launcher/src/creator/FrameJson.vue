<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { editorRequest } from './editor-api.ts'
import { pretty } from './frame-model.ts'
import { trackFrameEdit } from './frame-edit-state.ts'

const props = defineProps<{ kind: 'arguments' | 'evidence'; value: object }>()
const emit = defineEmits<{ apply: [value: WorldJsonObject] }>()
const label = props.kind === 'arguments' ? '参数' : '断言'
const saved = computed(() => pretty(props.value))
const input = ref(saved.value),
  issue = ref(''),
  busy = ref(false)
const box = ref<HTMLTextAreaElement>()
const dirty = computed(() => input.value !== saved.value)
trackFrameEdit(() => dirty.value, 'raw', label + '原文尚未应用，请先应用或还原。', box)
watch(saved, (value, old) => {
  if (input.value === old) input.value = value
})
function restore() {
  input.value = saved.value
  issue.value = ''
}
async function apply() {
  const source = input.value,
    before = saved.value
  busy.value = true
  issue.value = ''
  try {
    const { value } = await editorRequest<{ value: WorldJsonObject }>('debug-fragment', { kind: props.kind, source })
    if (before !== saved.value || source !== input.value) throw new Error('原文已变，请重新核对。')
    emit('apply', value)
    input.value = pretty(value)
  } catch (e) {
    issue.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
defineExpose({ dirty })
</script>
<template>
  <textarea
    ref="box"
    :aria-label="label + ' JSON'"
    v-model="input"
    spellcheck="false"
    rows="5"
    :disabled="busy"
    @input="issue = ''"
  ></textarea>
  <button type="button" @click="apply" :disabled="busy || !dirty">应用{{ label }}</button>
  <button v-if="dirty" type="button" @click="restore" :disabled="busy">还原{{ label }}</button>
  <span v-if="dirty"> 尚未应用</span>
  <p v-if="issue" role="alert">{{ issue }}</p>
</template>
