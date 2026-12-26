<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted } from 'vue'
import { X } from '@lucide/vue'
import { PLUGIN_SKIP_REASON, useLauncherStore, type SessionSection } from '../stores/launcher.ts'
import TitleBar from './TitleBar.vue'
import PackRail from './PackRail.vue'
import HomeStage from './HomeStage.vue'
import ImportDialog from './ImportDialog.vue'
import BundlePresetDialog from './BundlePresetDialog.vue'
import SettingsWindow from './SettingsWindow.vue'

const store = useLauncherStore()
watch(
  () => store.theme,
  theme => {
    document.documentElement.dataset.theme = theme
  },
  { immediate: true },
)

let poll: ReturnType<typeof setInterval> | undefined
onMounted(async () => {
  await store.initialize()
  poll = setInterval(() => {
    void store.refresh(panel.value === 'settings' ? 'details' : 'idle')
  }, 2500)
})
onUnmounted(() => {
  clearInterval(poll)
})
/** A running game with skipped plugins stays playable; the notice stays until dismissed or the list changes. */
const skippedNotice = computed(() => {
  if (store.core.state !== 'running') return ''
  const skipped = store.skippedPlugins.length
    ? `以下宿主插件加载失败，本次已跳过：${store.skippedPlugins
        .map(plugin => `${plugin.id}（${PLUGIN_SKIP_REASON[plugin.reason]}）`)
        .join('、')}。游戏照常运行，依赖它们的功能不可用；可在设置中修复或停用。`
    : ''
  const optional = store.optionalPluginNote
    ? `这个世界包可以使用但没有生效的插件：${store.optionalPluginNote}。游戏照常运行。`
    : ''
  return [skipped, optional].filter(Boolean).join(' ')
})
const dismissedCore = ref('')
watch(
  () => store.core.state,
  () => {
    dismissedCore.value = ''
  },
)
const dismissedSkipped = ref('')
const panel = ref<'settings' | 'package' | null>(null)
watch([panel, () => store.selectedInstanceId], ([current]) => {
  if (current === 'settings') void store.refresh('details')
})
const initial = ref<SessionSection | 'connections'>('connections')
function settings(section?: SessionSection | 'connections') {
  initial.value = section ?? (store.selectedPackage ? 'instances' : 'connections')
  panel.value = 'settings'
}
</script>

<template>
  <div class="launcher" :class="{ 'large-text': store.largeText }">
    <HomeStage @settings="settings" @load="panel = 'package'" />
    <PackRail @load="panel = 'package'" />
    <TitleBar @open-settings="settings()" />
    <Transition name="notice-fade">
      <div v-if="store.notice" class="notice" :role="store.noticeError ? 'alert' : 'status'">
        <span>{{ store.notice }}</span>
        <button class="icon-button" aria-label="关闭提示" @click="store.notice = ''"><X :size="15" /></button>
      </div>
    </Transition>
    <div
      v-if="!store.notice && store.core.state === 'error' && dismissedCore !== store.core.message"
      class="notice"
      role="alert"
    >
      {{ store.core.message
      }}<button class="icon-button" aria-label="关闭错误" @click="dismissedCore = store.core.message ?? ''">
        <X :size="15" />
      </button>
    </div>
    <!-- Hidden under open settings, which mark the skipped plugins themselves and would otherwise be covered. -->
    <div
      v-else-if="!store.notice && skippedNotice && skippedNotice !== dismissedSkipped && !panel"
      class="notice"
      role="status"
    >
      <span>{{ skippedNotice }}</span>
      <button class="icon-button" aria-label="关闭插件提示" @click="dismissedSkipped = skippedNotice">
        <X :size="15" />
      </button>
    </div>

    <ImportDialog :open="panel === 'package'" mode="package" @close="panel = null" />
    <BundlePresetDialog />
    <SettingsWindow v-if="panel === 'settings'" :initial="initial" @close="panel = null" />
  </div>
</template>
