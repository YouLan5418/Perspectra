<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ConfigObject, ConfigRecords } from '@perspectra/world-pack/editor-config'
import { formLabel } from './config-form.ts'
import { cognitionKeys, renameCognitionKey } from './cognition-keys.ts'

const props = defineProps<{ config: ConfigObject; records: ConfigRecords }>()
const emit = defineEmits<{ change: [value: ConfigObject] }>()
const keys = computed(() => cognitionKeys(props.config))
const from = ref(''),
  to = ref(''),
  error = ref('')
function rename() {
  try {
    emit('change', renameCognitionKey(props.config, props.records, from.value, to.value))
    from.value = to.value
    to.value = ''
    error.value = ''
  } catch (e) {
    error.value = (e as Error).message
  }
}
</script>
<template>
  <details v-if="keys.length">
    <summary>重命名认知键并更新引用</summary>
    <p>同步修改该角色的依据、父目标、目标指向、阻碍、情绪指向与起因中的键。保存初始认知后生效。</p>
    <label
      >原认知键
      <select v-model="from">
        <option disabled value="">选择已有记录</option>
        <option v-for="(item, i) in keys" :key="i" :value="item.key">
          {{ formLabel('cognition', item.kind) }} · {{ item.key }}
        </option>
      </select>
    </label>
    <label>新认知键<input v-model="to" /></label>
    <button type="button" :disabled="!keys.some(k => k.key === from) || !to.trim() || from === to" @click="rename">
      更新认知键和引用
    </button>
    <p v-if="error" role="alert">{{ error }}</p>
  </details>
</template>
<style scoped>
label {
  display: inline-grid;
  gap: 0.3rem;
  margin: 0 0.6rem 0.4rem 0;
}
input,
select,
button {
  padding: 0.4rem;
}
</style>
