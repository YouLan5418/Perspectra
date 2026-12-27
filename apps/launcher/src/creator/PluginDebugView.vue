<script setup lang="ts">
import { computed } from 'vue'
import type { PluginDebugView } from '../../../host/src/plugin-views.ts'
import type { CreatorInspectionSnapshot } from '../../../host/src/runtime/creator-inspection.ts'
import { inlineJson } from './format.ts'

const props = defineProps<{
  view: PluginDebugView
  truth: CreatorInspectionSnapshot['statusTruth']
  label: (id: string) => string
}>()

// State ownership was bound by the host. Never interpret keys as paths or call plugin code.
const rows = computed(() => {
  const truth = props.truth
  if (!truth) return []
  return props.view.fields.flatMap(field => {
    const holders = field.owner === 'public' ? [['', truth.public] as const] : Object.entries(truth.characters)
    return holders.flatMap(([actor, values]) =>
      Object.hasOwn(values, field.key) ? [{ field, actor, value: values[field.key] }] : [],
    )
  })
})
</script>

<template>
  <section v-if="rows.length" class="cr-section" :aria-label="view.title">
    <h2>{{ view.title }}</h2>
    <p class="cr-muted">{{ view.pluginId }} · 只读调试视图</p>
    <div class="cr-grid">
      <div v-for="(row, index) in rows" :key="index" class="cr-field-card">
        <small>{{ row.actor ? label(row.actor) : '公共' }} · {{ row.field.label }}</small>
        <meter
          v-if="row.field.display === 'meter' && typeof row.value === 'number'"
          min="0"
          :max="row.field.max"
          :value="row.value"
          :aria-label="row.field.label"
        />
        <span :class="{ badge: row.field.display === 'badge' }">{{ inlineJson(row.value) }}</span>
      </div>
    </div>
  </section>
</template>
<style scoped>
.cr-field-card {
  cursor: default;
  overflow-wrap: anywhere;
}
.badge {
  width: fit-content;
  border: 1px solid var(--cr-line);
  padding: 0.15rem 0.6rem;
  border-radius: 1rem;
  font-weight: 600;
}
meter {
  width: 100%;
}
</style>
