<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronRight, Search } from '@lucide/vue'
import { asRecord, durationLabel, requestStatus, text, timeLabel, turnStatus } from './format.ts'
import { useCreatorStore } from './store.ts'

const store = useCreatorStore()
const search = ref('')
const location = ref('')
function clearFilters() {
  search.value = ''
  location.value = ''
}
const places = computed(
  () =>
    new Map(
      store.characters.flatMap(c => (c.locationId ? [[c.locationId, c.locationName ?? c.locationId] as const] : [])),
    ),
)
const rows = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  return store.characters
    .filter(
      c =>
        (!location.value || c.locationId === location.value) &&
        [c.name, c.id, c.locationName].some(s => s?.toLocaleLowerCase().includes(query)),
    )
    .map(c => {
      const last = asRecord(c.processing.lastActivation)
      return {
        c,
        transport: requestStatus(c.processing.transport),
        last: last.status ? turnStatus(text(last.status)) : null,
        calls: text(last.calls),
      }
    })
})
const recent = computed(() => {
  const shown = new Set(rows.value.map(r => r.c.id))
  return store.trace
    .filter(n => n.kind === 'turn' && n.characterId && shown.has(n.characterId))
    .slice(-20)
    .reverse()
})
</script>

<template>
  <div class="cr-scroll cr-characters">
    <div class="cr-people-tools">
      <label class="cr-search">
        <Search :size="14" />
        <input
          class="cr-input"
          v-model="search"
          type="search"
          aria-label="搜索角色"
          placeholder="搜索角色、地点或 ID"
        />
      </label>
      <select v-model="location" class="cr-select" aria-label="所在地点">
        <option value="">全部地点</option>
        <option v-for="[id, name] in places" :key="id" :value="id">{{ name }}</option>
      </select>
      <span class="cr-muted">{{ rows.length }} / {{ store.characters.length }} 人</span>
    </div>
    <div class="cr-list-head cr-person">
      <span>角色</span><span>位置</span><span>最近一次反应</span><span>最近请求</span><span>上次移动</span
      ><span>检查</span>
    </div>
    <div
      v-for="{ c, transport, last, calls } in rows"
      :key="c.id"
      class="cr-list-row cr-person"
      :class="{ selected: store.detailOpen && store.selection?.kind === 'character' && store.selection.id === c.id }"
    >
      <button class="cr-person-open" :title="'查看' + c.name + '的档案'" @click="store.selectCharacter(c.id)">
        <strong>{{ c.name }}</strong>
        <span class="cr-muted" :title="c.sceneIds.join('、')">{{ c.locationName ?? '位置未知' }}</span>
        <span v-if="last"
          ><span class="cr-tag" :class="last[1]">{{ last[0] }}</span>
          <span v-if="calls" class="cr-muted"> · {{ calls }} 次调用</span>
        </span>
        <span v-else class="cr-muted">尚无记录</span>
        <span
          ><span class="cr-tag" :class="transport[1]">{{ transport[0] }}</span></span
        >
        <span class="cr-muted">{{ c.lastMovementSeq === null ? '—' : '#' + c.lastMovementSeq }}</span>
      </button>
      <button
        class="cr-button tiny"
        :aria-label="'检查' + c.name + '的观察'"
        @click="store.selectCharacter(c.id, '授权观察')"
      >
        观察
      </button>
    </div>
    <p v-if="!rows.length" class="cr-empty">
      {{ store.characters.length ? '没有匹配的角色。' : '当前还没有角色。' }}
      <button v-if="search || location" class="cr-button tiny" @click="clearFilters">清除筛选</button>
    </p>
    <section v-else class="cr-reactions">
      <h2>最近反应记录</h2>
      <p class="cr-muted">
        {{
          store.server.characterId || store.server.search || store.server.entityId ? '下方记录受运行记录筛选影响。' : ''
        }}
        {{
          recent.length
            ? '按已载入的轮次查看处理结果。一次反应可以有多次模型调用。'
            : store.captureEnabled
              ? '当前范围还没有采集到轮次。'
              : '前往「模型请求」启用采集后，可查看新产生的轮次。'
        }}
      </p>
      <button
        v-for="item in recent"
        :key="item.key"
        class="cr-reaction"
        :class="{ selected: store.detailOpen && store.selectedKey === item.key }"
        @click="store.selectNode(item)"
      >
        <time class="cr-muted">{{ timeLabel(item.record?.capturedAt) }}</time>
        <strong>{{ store.label(item.characterId) }}</strong>
        <span class="cr-tag" :class="item.tone">{{ item.statusLabel }}</span>
        <span class="cr-muted" :title="item.detail">{{ item.detail }}</span>
        <span class="cr-muted">{{ durationLabel(item.durationMs) }}</span>
        <ChevronRight :size="14" />
      </button>
    </section>
  </div>
</template>
<style scoped>
.cr-people-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 9px 12px;
  align-items: center;
  border-bottom: 1px solid var(--cr-line);
}
.cr-people-tools select {
  max-width: 180px;
}
.cr-people-tools span {
  margin-left: auto;
}
.cr-person {
  grid-template-columns: minmax(82px, 1.15fr) minmax(76px, 1fr) minmax(151px, 1.5fr) minmax(75px, 1fr) 80px 52px;
  gap: 8px;
}
.cr-characters .cr-list-row {
  padding: 0 12px;
  height: auto;
}
.cr-person-open {
  grid-column: 1/-2;
  display: grid;
  grid-template-columns: subgrid;
  align-items: center;
  min-width: 0;
  min-height: 43px;
  background: none;
  border: 0;
  padding: 0;
  text-align: left;
  color: inherit;
}
.cr-person-open > *,
.cr-reaction > * {
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.cr-reactions {
  padding: 18px 12px 24px;
}
.cr-reactions h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.cr-reactions p {
  margin: 4px 0 12px;
  font-size: 12px;
}
.cr-reaction {
  display: grid;
  align-items: center;
  grid-template-columns: 72px minmax(74px, 1fr) 100px minmax(90px, 2fr) 60px 16px;
  gap: 8px;
  border: 0;
  border-bottom: 1px solid var(--cr-line);
  background: none;
  text-align: left;
  width: 100%;
  min-height: 37px;
  color: inherit;
  font-size: 12.5px;
}
.cr-reaction .cr-tag {
  justify-self: start;
}
.cr-reaction:hover {
  background: var(--cr-panel-2);
}
.cr-reaction.selected {
  background: var(--cr-blue-soft);
}
@container viewport (max-width:645px) {
  .cr-person {
    grid-template-columns: minmax(72px, 1fr) minmax(60px, 1fr) minmax(119px, 1.45fr) 50px;
  }
  .cr-list-head span:is(:nth-child(4), :nth-child(5)),
  .cr-person-open > :nth-child(n + 4),
  .cr-reaction > :nth-child(4) {
    display: none;
  }
  .cr-reaction {
    grid-template-columns: 62px minmax(60px, 1fr) 90px 58px 16px;
  }
}
@container viewport (max-width:390px) {
  .cr-person {
    grid-template-columns: minmax(0, 1fr) minmax(94px, 1.35fr) 46px;
  }
  .cr-list-head span:nth-child(2),
  .cr-reaction > :nth-child(5) {
    display: none;
  }
  .cr-person-open {
    padding: 6px 0;
    gap: 0 4px;
  }
  .cr-person-open > :nth-child(2) {
    grid-area: 2/1;
  }
  .cr-person-open > :nth-child(3) {
    grid-area: 1/2/3;
  }
  .cr-person-open > span .cr-muted {
    display: block;
  }
  .cr-reaction {
    grid-template-columns: 62px minmax(58px, 1fr) 90px 16px;
  }
}
</style>
