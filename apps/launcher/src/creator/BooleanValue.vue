<script setup lang="ts">
import type { Scalar } from '@perspectra/world-pack/editor-fields'
defineProps<{ modelValue: Scalar; label: string }>()
defineEmits<{ 'update:modelValue': [value: boolean] }>()
</script>
<template>
  <span class="bool-value">
    <input
      type="checkbox"
      :aria-label="label"
      :checked="modelValue === true"
      :indeterminate="typeof modelValue !== 'boolean'"
      @change="$emit('update:modelValue', ($event.target as HTMLInputElement).checked)"
    />
    {{ typeof modelValue === 'boolean' ? (modelValue ? '是' : '否') : '未设置' }}
  </span>
</template>
<style scoped>
.bool-value {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-height: 2rem;
}
.bool-value input[type='checkbox'] {
  width: 1.2rem;
  height: 1.2rem;
  cursor: pointer;
}
</style>
