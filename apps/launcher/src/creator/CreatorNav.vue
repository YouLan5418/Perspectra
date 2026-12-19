<script setup lang="ts">
import { ref } from 'vue'
import {
  Activity,
  Boxes,
  Braces,
  ChartGantt,
  Timer,
  Globe,
  Image,
  ListTree,
  MessagesSquare,
  Send,
  PanelLeftClose,
  PanelLeftOpen,
  Users,
  Filter,
  PanelsTopLeft,
  UserRound,
} from '@lucide/vue'
import { useCreatorStore } from './store.ts'
import { VIEW_LABEL } from './format.ts'
import type { ConsoleView } from './types.ts'

const store = useCreatorStore()
const props = defineProps<{ compact: boolean }>()
const toggle = ref<HTMLButtonElement>()
defineExpose({ focusToggle: () => toggle.value?.focus() })
const groups = [
  {
    label: '运行记录',
    items: [
      ['conversation', MessagesSquare],
      ['trace', ListTree],
      ['timeline', ChartGantt],
      ['requests', Send],
    ],
  },
  {
    label: '世界状态',
    items: [
      ['world', Globe],
      ['characters', Users],
      ['entities', Boxes],
      ['statuses', Braces],
      ['activities', Activity],
      ['world-events', Timer],
      ['stage', Image],
    ],
  },
] as const
function open(view: ConsoleView) {
  store.view = view
  if (props.compact) store.navCollapsed = true
}
function filter(id: string) {
  if (!['conversation', 'trace', 'timeline'].includes(store.view)) open('conversation')
  if (props.compact) store.navCollapsed = true
  void store.focusCharacter(id)
}
</script>

<template>
  <nav class="cr-nav" :class="{ collapsed: store.navCollapsed }" aria-label="创作者导航">
    <div class="cr-brand">
      <span v-if="!store.navCollapsed" class="cr-brand-text">
        <PanelsTopLeft :size="17" /><strong>创作者检查器</strong>
      </span>
      <button
        ref="toggle"
        class="cr-icon-button"
        :aria-expanded="!store.navCollapsed"
        :aria-label="store.navCollapsed ? '展开导航' : '折叠导航'"
        @click="store.navCollapsed = !store.navCollapsed"
      >
        <PanelLeftOpen v-if="store.navCollapsed" :size="16" /><PanelLeftClose v-else :size="16" />
      </button>
    </div>
    <div class="cr-nav-scroll">
      <section v-for="group in groups" :key="group.label" :aria-label="group.label">
        <h2 class="cr-nav-group">{{ group.label }}</h2>
        <button
          v-for="[id, icon] in group.items"
          :key="id"
          class="cr-nav-item"
          :class="{ active: store.view === id }"
          :aria-current="store.view === id ? 'page' : undefined"
          :title="VIEW_LABEL[id]"
          :aria-label="VIEW_LABEL[id]"
          @click="open(id)"
        >
          <component :is="icon" :size="15" />
          <span class="cr-nav-label">{{ VIEW_LABEL[id] }}</span>
          <span v-if="id === 'trace' && store.failureCount" class="cr-nav-badge danger" title="失败或被拒绝">{{
            store.failureCount
          }}</span>
          <span v-else-if="id === 'characters'" class="cr-nav-badge">{{ store.characters.length }}</span>
          <span v-else-if="id === 'entities'" class="cr-nav-badge">{{ store.entities.length }}</span>
        </button>
      </section>
      <section aria-label="检查角色" class="cr-roster">
        <h2 class="cr-nav-group">检查角色</h2>
        <div
          v-for="c in store.characters"
          :key="c.id"
          class="cr-roster-row"
          :class="{ active: store.detailOpen && store.selection?.kind === 'character' && store.selection.id === c.id }"
        >
          <button
            class="cr-nav-item"
            :title="`查看${c.name}的授权观察 · ${c.locationName ?? '位置未知'}`"
            :aria-label="`查看${c.name}的授权观察`"
            @click="store.selectCharacter(c.id, '授权观察')"
          >
            <span v-if="store.navCollapsed" class="cr-initial">{{ c.name.slice(0, 1) }}</span>
            <UserRound v-else :size="14" :class="{ danger: c.processing.transport === 'failed' }" />
            <span class="cr-nav-label">{{ c.name }}</span>
            <span class="cr-nav-badge">{{ c.locationName ?? '—' }}</span>
          </button>
          <button
            v-if="!store.navCollapsed"
            class="cr-icon-button"
            :aria-pressed="store.server.characterId === c.id"
            :aria-label="store.server.characterId === c.id ? '清除角色筛选' : '筛选' + c.name + '的记录'"
            :title="store.server.characterId === c.id ? '清除角色筛选' : '只载入' + c.name + '相关的记录'"
            @click="filter(c.id)"
          >
            <Filter :size="13" />
          </button>
        </div>
        <p v-if="!store.characters.length && !store.navCollapsed" class="cr-nav-note">
          {{ store.busy ? '正在读取角色…' : '暂无角色' }}
        </p>
      </section>
    </div>
  </nav>
</template>
