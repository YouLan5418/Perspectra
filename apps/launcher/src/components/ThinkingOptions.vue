<script setup lang="ts">
import { ref, watch } from 'vue'
import type { ThinkingLevel } from '../core-types.ts'
import { fitThinkingLevel } from '../model-choices.ts'
import { thinkingLevels } from '../services/desktop.ts'
const props = defineProps<{
  modelValue: ThinkingLevel
  connectionId?: string | undefined
  model: string
  label: string
  inline?: boolean
  hint?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [ThinkingLevel] }>()
const options = [
  { value: 'off', label: '关闭' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
] as const
const all: ThinkingLevel[] = ['off', 'low', 'medium', 'high']
const offered = ref<ThinkingLevel[]>(all)
// The model's declaration decides which levels exist; an unreachable backend leaves all four open.
watch(
  () => [props.connectionId, props.model.trim()] as const,
  async ([connectionId, model]) => {
    let levels = all
    if (connectionId && model) {
      try {
        levels = await thinkingLevels(connectionId, model)
      } catch {
        levels = all
      }
    }
    if (connectionId !== props.connectionId || model !== props.model.trim()) return
    offered.value = levels
    const fitted = fitThinkingLevel(props.modelValue, levels)
    if (fitted !== props.modelValue) emit('update:modelValue', fitted)
  },
  { immediate: true },
)
</script>
<template>
  <div :class="inline ? 'thinking-inline' : 'form-field'">
    <div class="thinking-label">
      <span>{{ label }}</span>
      <span v-if="hint" class="hint-tip">
        <button type="button" class="hint-tip-btn" :aria-label="label + '说明'">?</button>
        <span class="hint-tip-bubble">{{ hint }}</span>
      </span>
    </div>
    <div class="seg-control accent thinking-seg" role="group" :aria-label="label">
      <button
        v-for="option in options"
        :key="option.value"
        type="button"
        :disabled="!offered.includes(option.value)"
        :aria-pressed="modelValue === option.value"
        @click="emit('update:modelValue', option.value)"
      >
        {{ option.label }}
      </button>
    </div>
  </div>
</template>
<style scoped>
.thinking-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.thinking-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
  color: var(--foreground);
}
.thinking-seg button {
  min-width: 48px;
}
</style>
