<script setup lang="ts">
defineProps<{ label: string; rows: readonly { id: string; name: string }[] }>()
const value = defineModel<string>({ required: true })
</script>
<template>
  <label
    >{{ label }}
    <select v-model="value">
      <option value="" disabled>请选择</option>
      <option v-if="value && !rows.some(r => r.id === value)" :value="value" disabled>失效 · {{ value }}</option>
      <option v-for="row in rows" :key="row.id" :value="row.id">{{ row.name }} · {{ row.id }}</option>
    </select>
  </label>
</template>
