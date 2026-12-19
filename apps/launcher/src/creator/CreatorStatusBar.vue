<script setup lang="ts">
import { nextTick } from 'vue'
import { AlertTriangle, Clock3, ScrollText } from '@lucide/vue'
import { timeLabel } from './format.ts'
import { useCreatorStore } from './store.ts'

const store = useCreatorStore()
async function showLimits() {
  store.view = 'world'
  await nextTick()
  document.getElementById('cr-read-limits')?.scrollIntoView({ block: 'start' })
}
</script>
<template>
  <footer class="cr-status">
    <span :class="{ danger: store.pollError || store.error }">
      <Clock3 :size="12" />{{
        store.updatedAt ? '更新 ' + timeLabel(store.updatedAt) : store.busy ? '读取中…' : '等待连接'
      }}
    </span>
    <span
      :title="store.truncated ? '从序号 ' + (store.historyFloor + 1) + ' 开始，前往轨迹可载入更早内容' : '已载入的事件'"
    >
      事件 {{ store.history.length }}<b v-if="store.truncated"> · 自 #{{ store.historyFloor + 1 }}</b>
    </span>
    <span v-if="store.server.entityId" title="按保管关系和结构化物品目标筛选">仅物品事件</span>
    <span v-else>记录 {{ store.records.length }}/{{ store.recordTotal }}</span>
    <span v-if="store.incomplete" class="warn">缺少 {{ store.incomplete }} 条正文</span>
    <button v-if="store.failureCount" class="danger" @click="store.showFailures()" title="查看已载入记录中的失败及拒绝">
      <AlertTriangle :size="13" />失败或被拒绝 {{ store.failureCount }}
    </button>
    <span v-if="store.hiddenProcessCount && (store.view === 'conversation' || store.view === 'trace')" class="cr-extra"
      >收起处理过程 {{ store.hiddenProcessCount }}</span
    >
    <span class="cr-spacer" />
    <span v-if="!store.follow && store.added" class="warn">新增 {{ store.added }} 条</span>
    <button v-if="store.limitations.length" class="cr-extra" :title="store.limitations.join('\n')" @click="showLimits">
      <ScrollText :size="13" />读取限制 {{ store.limitations.length }}
    </button>
  </footer>
</template>
