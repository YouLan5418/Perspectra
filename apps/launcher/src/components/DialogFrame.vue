<script setup lang="ts">
import { inject } from 'vue'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog/index.ts'
defineProps<{ open: boolean; title: string; description: string; wide?: boolean }>()
defineEmits<{ close: []; escapeKeyDown: [event: KeyboardEvent] }>()
/** 嵌入设置窗口时只渲染标题与内容，不再弹出叠加的对话框。 */
const embedded = inject('launcher-embedded', false)
</script>
<template>
  <section v-if="embedded && open" class="drawer-panel" :aria-label="title">
    <header v-if="title || description" class="drawer-panel-head">
      <h2 v-if="title">{{ title }}</h2>
      <p v-if="description">{{ description }}</p>
    </header>
    <slot />
  </section>
  <Dialog v-else-if="!embedded" :open="open" @update:open="!$event && $emit('close')"
    ><DialogContent
      :class="['launcher-dialog', { 'launcher-dialog-wide': wide }]"
      @escape-key-down="$emit('escapeKeyDown', $event)"
      ><DialogHeader
        ><DialogTitle>{{ title }}</DialogTitle
        ><DialogDescription v-if="description">{{ description }}</DialogDescription></DialogHeader
      ><slot /></DialogContent
  ></Dialog>
</template>
