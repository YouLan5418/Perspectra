<script setup lang="ts">
import { computed, watch } from 'vue'
import { RefreshCw } from '@lucide/vue'
import { useLauncherStore } from '../stores/launcher.ts'
import type { ModelTarget } from '../core-types.ts'
/** Picks a model from a connection's list; free typing stays available for gateways without /models. */
const props = defineProps<{ modelValue: ModelTarget | undefined; label: string; idPrefix: string }>()
const emit = defineEmits<{ 'update:modelValue': [ModelTarget] }>()
const store = useLauncherStore()
const connections = computed(() => store.chatConnections)
const connectionId = computed(() => props.modelValue?.connectionId ?? connections.value[0]?.id ?? '')
const missing = computed(() => !!connectionId.value && !connections.value.some(c => c.id === connectionId.value))
const list = computed(() => store.modelLists[connectionId.value])
watch(
  connectionId,
  id => {
    if (id && !missing.value && !store.modelLists[id]) void store.refreshModels(id)
  },
  { immediate: true },
)
function update(next: Partial<ModelTarget>) {
  emit('update:modelValue', { connectionId: connectionId.value, model: props.modelValue?.model ?? '', ...next })
}
</script>
<template>
  <div class="model-picker">
    <div class="model-picker-grid">
      <div class="form-field">
        <label :for="idPrefix + '-connection'">服务连接</label>
        <select
          :id="idPrefix + '-connection'"
          :aria-label="label + ' · 连接'"
          :class="{ 'is-missing': missing }"
          :value="connectionId"
          @change="update({ connectionId: ($event.target as HTMLSelectElement).value, model: '' })"
        >
          <option v-if="missing" disabled :value="connectionId">连接已移除，请重新选择</option>
          <option v-for="connection in connections" :key="connection.id" :value="connection.id">
            {{ connection.name }}
          </option>
        </select>
      </div>
      <div class="form-field">
        <label :for="idPrefix + '-model'">模型标识</label>
        <div class="model-input-row">
          <input
            :id="idPrefix + '-model'"
            :aria-label="label + ' · 模型'"
            :value="modelValue?.model ?? ''"
            :list="idPrefix + '-models'"
            autocomplete="off"
            spellcheck="false"
            :placeholder="list?.models.length ? `选择或输入（共 ${list.models.length} 个可用）` : '输入模型标识'"
            @input="update({ model: ($event.target as HTMLInputElement).value })"
          />
          <button
            type="button"
            class="icon-button"
            :disabled="!connectionId || missing || list?.loading"
            aria-label="刷新模型列表"
            :title="list?.models.length ? `刷新模型列表（当前 ${list.models.length} 个）` : '刷新模型列表'"
            @click="store.refreshModels(connectionId)"
          >
            <RefreshCw :size="15" :class="{ spinning: list?.loading }" />
          </button>
        </div>
        <datalist :id="idPrefix + '-models'">
          <option v-for="model in list?.models ?? []" :key="model" :value="model" />
        </datalist>
      </div>
    </div>
    <small v-if="list?.loading" class="picker-status">正在获取模型列表…</small>
    <small v-else-if="list?.error" class="picker-status is-warn">{{ list.error }} 仍可直接输入模型标识。</small>
  </div>
</template>
<style scoped>
.model-picker {
  display: grid;
  gap: 6px;
}
.model-picker-grid {
  display: grid;
  grid-template-columns: minmax(0, 38%) minmax(0, 62%);
  gap: 10px;
  align-items: end;
}
.model-picker-grid .form-field {
  gap: 5px;
  min-width: 0;
}
.model-picker-grid label {
  font-size: 12px;
  font-weight: 500;
  color: var(--muted-foreground);
}
.model-picker-grid select.is-missing {
  border-color: var(--danger);
  color: var(--danger);
}
.model-input-row {
  display: flex;
  gap: 6px;
}
.model-input-row input {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 13px;
}
.icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  flex: none;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--card-bg);
  color: var(--muted-foreground);
  cursor: pointer;
  transition:
    border-color 0.14s ease,
    color 0.14s ease;
}
.icon-button:hover:enabled {
  border-color: var(--primary);
  color: var(--foreground);
}
.icon-button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.spinning {
  animation: picker-spin 0.9s linear infinite;
}
@keyframes picker-spin {
  to {
    transform: rotate(360deg);
  }
}
.picker-status {
  font-size: 12px;
  color: var(--muted-foreground);
}
.picker-status.is-warn {
  color: var(--warning);
}
@container pane (max-width: 520px) {
  .model-picker-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
