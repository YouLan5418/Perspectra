<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import StudioSplitter from './StudioSplitter.vue'
import CreatorNav from './CreatorNav.vue'
import CreatorStatusBar from './CreatorStatusBar.vue'
import CreatorTopBar from './CreatorTopBar.vue'
import DetailPanel from './DetailPanel.vue'
import ActivitiesView from './ActivitiesView.vue'
import CharactersView from './CharactersView.vue'
import ConversationView from './ConversationView.vue'
import EntitiesView from './EntitiesView.vue'
import RequestsView from './RequestsView.vue'
import TraceView from './TraceView.vue'
import TimelineView from './TimelineView.vue'
import StatusView from './StatusView.vue'
import StageView from './StageView.vue'
import WorldView from './WorldView.vue'
import WorldEventsView from './WorldEventsView.vue'
import { useCreatorStore, POLL_MS } from './store.ts'
import './creator.css'
import './timeline.css'

/** 独立页面入口：token 来自 main.ts，页面标题与故事线来自 /api/creator-meta。 */
const props = defineProps<{ token: string }>()
const store = useCreatorStore()
const gameTitle = computed(() => store.meta.title || '未命名世界')
const storyline = computed(() => store.meta.storyline || '主故事线')
watch(
  gameTitle,
  title => {
    document.title = title + ' · 运行调试 · Perspectra Studio'
  },
  { immediate: true },
)

const views = {
  conversation: ConversationView,
  trace: TraceView,
  timeline: TimelineView,
  requests: RequestsView,
  world: WorldView,
  'world-events': WorldEventsView,
  characters: CharactersView,
  entities: EntitiesView,
  statuses: StatusView,
  activities: ActivitiesView,
  stage: StageView,
}
const center = computed(() => views[store.view])
const scroller = ref<{ scrollToEnd?: () => void } | null>(null)
const compact = useMediaQuery('(max-width: 1000px)')
const drawer = computed(() => compact.value && store.detailOpen)
const navOpen = computed(() => compact.value && !store.navCollapsed)
const detail = ref<InstanceType<typeof DetailPanel>>()
const nav = ref<InstanceType<typeof CreatorNav>>()
const top = ref<InstanceType<typeof CreatorTopBar>>()
let returnTo: HTMLElement | null = null
watch(
  compact,
  value => {
    store.navCollapsed = value
  },
  { immediate: true },
)
watch(drawer, async open => {
  if (open) {
    store.navCollapsed = true
    returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null
    await nextTick()
    detail.value?.focusClose()
  } else {
    await nextTick()
    if (returnTo?.isConnected) returnTo.focus({ preventScroll: true })
    returnTo = null
  }
})
watch(
  () => store.view,
  () => {
    if (compact.value) {
      store.navCollapsed = true
      store.closeDetail()
    }
  },
)

watch(
  () => store.focusKey,
  key => {
    if (key && drawer.value) store.closeDetail()
  },
)

let timer: ReturnType<typeof setInterval> | undefined
function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return
  if (event.key === 'Escape') {
    if (navOpen.value) {
      store.navCollapsed = true
      nav.value?.focusToggle()
    } else if (store.detailOpen) store.closeDetail()
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !drawer.value && !navOpen.value)
    top.value?.focusSearch(event)
}
onMounted(() => {
  store.attach(props.token)
  void store.loadMeta()
  void store.load()
  timer = setInterval(() => {
    if (!document.hidden) void store.poll()
  }, POLL_MS)
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('keydown', onKeydown)
})
function onVisible() {
  if (!document.hidden) void store.poll()
}
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
  window.removeEventListener('keydown', onKeydown)
})
watch(
  () => store.follow,
  following => {
    if (following) scroller.value?.scrollToEnd?.()
  },
)
</script>

<template>
  <div class="cr-root">
    <div class="cr-body">
      <CreatorNav ref="nav" :inert="drawer" :compact="compact" />
      <button v-if="navOpen" class="cr-scrim" aria-label="收起导航" @click="store.navCollapsed = true" />
      <div class="cr-main" :inert="navOpen">
        <CreatorTopBar ref="top" :game-title="gameTitle" :storyline="storyline" :inert="drawer" />
        <p v-if="store.preview" class="cr-banner warn">
          样例预览 · 要查看当前游戏，请在游戏运行时从启动器选择「Perspectra Studio → 运行调试」。
        </p>
        <p v-if="store.error || store.pollError" class="cr-banner danger" role="alert">
          {{ store.error || store.pollError }}
          <button class="cr-button tiny" :disabled="store.loading || store.busy" @click="store.poll()">重试</button>
        </p>
        <div class="cr-content">
          <div class="cr-viewport" :inert="drawer">
            <component
              :is="center"
              :key="store.view === 'requests' ? (store.world?.worldVersion ?? store.view) : store.view"
              ref="scroller"
            />
          </div>
          <StudioSplitter v-if="store.detailOpen && !compact" panel="detail" label="调整详情宽度" />
          <button v-if="drawer" class="cr-scrim" aria-label="收起检查器" @click="store.closeDetail()" />
          <DetailPanel v-if="store.detailOpen" ref="detail" />
        </div>
        <CreatorStatusBar :inert="drawer" />
      </div>
    </div>
  </div>
</template>
