<script setup lang="ts">
import { computed, ref } from 'vue'
import type { RuntimeCapability } from '../../../host/src/runtime/creator-capabilities.ts'

const props = defineProps<{ entries: RuntimeCapability[] }>()
const labels = {
  service: '宿主服务',
  tool: '协议工具与查询',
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
function stateReference(entry: RuntimeCapability) {
  const ref = entry.stateRef
  return ref ? ref.id + '@' + ref.version : ''
}
const filtered = computed(() => {
  const query = search.value.trim().toLowerCase()
  return props.entries.filter(
    entry =>
      (!kind.value || kind.value === entry.kind) &&
      [entry.title, entry.id, stateReference(entry), ...(entry.providers ?? []).map(p => p.id)].some(s =>
        s.toLowerCase().includes(query),
      ),
  )
})
function detail(entry: RuntimeCapability) {
  if (entry.kind === 'activity') return entry.running ? '进行中' : '未进行'
  if (entry.kind === 'operation') {
    if (!entry.operationVersions) return entry.offeredToPlayer ? '玩家候选' : '未列入候选'
    const available = entry.offeredVersions?.length ? '玩家候选 v' + entry.offeredVersions.join('、v') : '未列入候选'
    return '装配 v' + entry.operationVersions.join('、v') + ' · ' + available
  }
  if (entry.owner) return entry.owner === 'character' ? '角色状态' : '公共状态'
  if (entry.providers?.length) return entry.providers.map(p => p.id + ' · ' + p.version).join('、')
  if (entry.version) return '版本 ' + entry.version
  return '已注册'
}
</script>
<template>
  <details>
    <summary>运行能力（{{ entries.length }}）</summary>
    <p class="cr-muted">
      这里列出本次装配的能力和最近一次玩家候选。要核对发给模型的工具，请选择角色并打开「授权观察」中的「操作与模型工具」。
    </p>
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
          <td>
            {{ detail(entry) }}
            <small v-if="entry.stateRef" class="cr-mono" title="状态引用">{{ stateReference(entry) }}</small>
          </td>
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
