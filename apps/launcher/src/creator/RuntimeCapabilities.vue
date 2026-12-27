<script setup lang="ts">
import { computed, ref } from 'vue'
import type { RuntimeCapability } from '../../../host/src/runtime/creator-capabilities.ts'

const props = defineProps<{ entries: RuntimeCapability[] }>()
const labels = {
  service: '宿主服务',
  tool: '决策工具',
  external: '外部能力',
  plugin: '玩法插件',
  module: '状态模块',
  method: '玩法方法',
  restriction: '行为限制',
  hook: '玩法回调',
  debug: '调试视图',
  event: '世界事件',
  pacing: '节奏规则',
  state: '状态',
  activity: '活动',
  operation: '操作',
} satisfies Record<RuntimeCapability['kind'], string>
const kind = ref('')
const search = ref('')
const filtered = computed(() => {
  const query = search.value.trim().toLowerCase()
  return props.entries.filter(
    entry =>
      (!kind.value || kind.value === entry.kind) &&
      [entry.title, entry.id, ...(entry.providers ?? []).map(p => p.id)].some(s => s.toLowerCase().includes(query)),
  )
})
function detail(entry: RuntimeCapability) {
  if (entry.kind === 'activity') return entry.running ? '进行中' : '未进行'
  if (entry.kind === 'operation') return entry.offeredToPlayer ? '玩家候选' : '未列入候选'
  if (entry.owner) return entry.owner === 'character' ? '角色状态' : '公共状态'
  if (entry.providers?.length) return entry.providers.map(p => p.id + ' · ' + p.version).join('、')
  if (entry.version) return '版本 ' + entry.version
  return '已注册'
}
</script>
<template>
  <details>
    <summary>运行能力（{{ entries.length }}）</summary>
    <p class="cr-muted">只读查看本次装配的能力和最近一次玩家候选。实际调用权限由角色和当前规则决定。</p>
    <div class="filters">
      <select v-model="kind" class="cr-input" aria-label="按运行能力类别筛选">
        <option value="">全部类别</option>
        <option v-for="(label, id) of labels" :key="id" :value="id">{{ label }}</option>
      </select>
      <input
        v-model="search"
        class="cr-input"
        type="search"
        aria-label="搜索运行能力"
        placeholder="搜索名称、标识或提供方"
      />
    </div>
    <table v-if="filtered.length">
      <thead>
        <tr>
          <th>类别</th>
          <th>能力</th>
          <th>装配与当前状态</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="entry of filtered" :key="entry.id">
          <td>{{ labels[entry.kind] }}</td>
          <td>
            {{ entry.title }}<small class="cr-mono cr-muted">{{ entry.id }}</small>
          </td>
          <td>{{ detail(entry) }}</td>
        </tr>
      </tbody>
    </table>
    <p v-else class="cr-muted">没有匹配的运行能力。</p>
  </details>
</template>
<style scoped>
summary {
  cursor: pointer;
  font-weight: 600;
}
.filters {
  display: flex;
  gap: 8px;
  margin: 8px 0;
}
select {
  max-width: 9em;
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
}
td,
th {
  padding: 4px 8px;
  border-bottom: 1px solid var(--cr-line);
  overflow-wrap: anywhere;
}
small {
  display: block;
}
</style>
