<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { ArrowDownToLine } from '@lucide/vue'
import { useCreatorStore } from './store.ts'

/** 对话和轨迹共享向前翻页、跟随与定位，确保翻到旧记录时不被新内容带走。 */
const props = defineProps<{ lastKey?: string | undefined }>()
const store = useCreatorStore()
const scroller = ref<HTMLElement>()
let previousTop = 0
function onScroll() {
  const el = scroller.value
  if (!el) return
  if (el.scrollTop < previousTop && el.scrollHeight - el.clientHeight - el.scrollTop > 36) store.follow = false
  previousTop = el.scrollTop
}

function followEnd() {
  const el = scroller.value
  if (el && store.follow) el.scrollTop = el.scrollHeight
}
function locate() {
  if (store.view !== 'trace' || !store.focusKey) return
  scroller.value?.querySelector(`[data-key="${CSS.escape(store.focusKey)}"]`)?.scrollIntoView({ block: 'center' })
}
onMounted(() => (store.follow ? followEnd() : locate()))
watch([() => props.lastKey, () => store.follow], followEnd, { flush: 'post' })
watch(() => store.focusKey, locate, { flush: 'post' })

async function earlier(kind: 'history' | 'records') {
  const el = scroller.value
  if (!el) return
  store.follow = false
  // 模型记录可能归入刚加载的发言，优先记住第一条已提交事件的位置。
  const first = el.querySelector<HTMLElement>('[data-seq]') ?? el.querySelector<HTMLElement>('[data-key]')
  const offset = first?.getBoundingClientRect().top
  if (kind === 'history') await store.loadOlderHistory()
  else await store.loadOlderRecords()
  await nextTick()
  if (first && offset !== undefined && el.contains(first) && !store.follow) {
    el.scrollTop += first.getBoundingClientRect().top - offset
  }
}
</script>
<template>
  <div ref="scroller" class="cr-scroll" @scroll="onScroll">
    <div v-if="store.truncated || store.recordFloor > 0" class="cr-banner">
      <span v-if="store.truncated">已载入序号 #{{ store.historyFloor + 1 }} 起的事件</span>
      <button
        v-if="store.truncated"
        class="cr-button tiny"
        :disabled="store.busy || store.loading"
        @click="earlier('history')"
      >
        载入更早事件
      </button>
      <button
        v-if="store.recordFloor > 0"
        class="cr-button tiny"
        :disabled="store.busy || store.loading"
        @click="earlier('records')"
      >
        载入更早记录
      </button>
    </div>
    <slot />
  </div>
  <Transition name="notice-fade">
    <button v-if="!store.follow && store.added > 0" class="cr-button primary cr-new" @click="store.follow = true">
      <ArrowDownToLine :size="13" />新增 {{ store.added }} 条
    </button>
  </Transition>
</template>
