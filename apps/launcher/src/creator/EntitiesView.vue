<script setup lang="ts">
import { computed } from 'vue'
import { asRecord, inlineJson, readable } from './format.ts'
import { useCreatorStore } from './store.ts'
import { entityChangeSummary, itemCustodyLabel } from './model.ts'
import type { CreatorHistoryItem } from '../../../host/src/runtime/creator-history.ts'

const store = useCreatorStore()
interface Change {
  seq: number
  summary: string
  followsHolder: boolean
}
/** 物品流转使用纵向时间线：先看当前保管，再看最近的保管／地点变化。 */
const changes = computed(() => {
  const table: Record<string, Change[]> = {}
  const seen = new Set<string>()
  const push = (entityId: string, item: CreatorHistoryItem) => {
    if (!entityId || !item.entityChange || seen.has(`${entityId}:${item.event.seq}`)) return
    seen.add(`${entityId}:${item.event.seq}`)
    const list = table[entityId] ?? []
    list.push({
      seq: item.event.seq,
      summary: entityChangeSummary(item, store.names),
      followsHolder: item.entityChange.followsHolder,
    })
    table[entityId] = list
  }
  // 随携带者移动的事件本身没有 entityId，由实体查询结果归到被查询的物品。
  const attribute = (item: CreatorHistoryItem) => {
    const data = asRecord(item.event.data)
    return String(
      data.entityId ??
        data.id ??
        asRecord(item.entityChange?.after).entityId ??
        asRecord(item.entityChange?.before).entityId ??
        '',
    )
  }
  for (const item of store.history) push(attribute(item), item)
  for (const [entityId, items] of Object.entries(store.entityHistory)) for (const item of items) push(entityId, item)
  for (const list of Object.values(table)) list.sort((a, b) => a.seq - b.seq)
  return table
})
</script>

<template>
  <div class="cr-scroll">
    <div class="cr-list-head" data-layout="items">
      <span>物品</span><span>保管者与容器</span><span>有效地点</span><span>最近变更</span>
    </div>
    <div
      v-for="entity in store.entities"
      :key="entity.id"
      class="cr-list-row"
      data-layout="items"
      :class="{ selected: store.selection?.id === entity.id }"
      role="button"
      tabindex="0"
      @keydown.enter="store.selectEntity(entity.id, entity.name)"
      @keydown.space.prevent="store.selectEntity(entity.id, entity.name)"
      @click="store.selectEntity(entity.id, entity.name)"
    >
      <span class="cr-strong">{{ entity.name }}</span>
      <span class="cr-muted">{{ itemCustodyLabel(entity.state, store.names) || '无人保管' }}</span>
      <span class="cr-muted"
        >{{ store.label(entity.effectiveLocationId, 'locations') || '未知' }} ·
        {{
          entity.locationBasis === 'holder'
            ? '随保管者'
            : entity.locationBasis === 'container'
              ? '随容器'
              : entity.locationBasis === 'entity'
                ? '物品自身'
                : '未知'
        }}</span
      >
      <span class="cr-muted">#{{ entity.lastChangeSeq }}</span>
    </div>
    <p v-if="!store.entities.length" class="cr-muted" style="padding: 12px">没有事件日志重建出的受追踪物品。</p>

    <section v-for="entity in store.entities" :key="entity.id" class="cr-section">
      <h2>{{ entity.name }} · 流转时间线</h2>
      <div class="cr-timeline">
        <div
          v-for="change in (changes[entity.id] ?? []).slice().reverse()"
          :key="change.seq"
          class="cr-timeline-item"
          :class="change.followsHolder ? 'warn' : 'ok'"
        >
          <div class="cr-tl-main">{{ change.summary }} · #{{ change.seq }}</div>
          <button class="cr-button tiny" @click="store.revealEntity('trace', entity.id, change.seq)">
            在轨迹中查看
          </button>
        </div>
        <p v-if="!(changes[entity.id] ?? []).length" class="cr-muted">
          当前列表没有相关变更。
          <button class="cr-button tiny" @click="store.selectEntity(entity.id, entity.name)">查看物品详情</button>
        </p>
      </div>
      <div class="cr-kv" style="margin-top: 8px">
        <dt>当前状态</dt>
        <dd class="cr-mono">{{ inlineJson(entity.state, 200) }}</dd>
        <dt>保管含义</dt>
        <dd>{{ entity.holderMeaning === 'custody' ? '保管或携带，未单独追踪法律所有权' : entity.holderMeaning }}</dd>
        <dt>物品观察</dt>
        <dd>{{ readable(asRecord(entity.state).name) || entity.name }} 只按结构化实体目标建立关联。</dd>
      </div>
    </section>
  </div>
</template>
