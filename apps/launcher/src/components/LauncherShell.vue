<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted } from 'vue'
import { X } from '@lucide/vue'
import { PLUGIN_SKIP_REASON, useLauncherStore, type SessionSection } from '../stores/launcher.ts'
import TitleBar from './TitleBar.vue'
import PackRail from './PackRail.vue'
import GameLibrary from './GameLibrary.vue'
import HomeStage from './HomeStage.vue'
import ModelSettingsDialog from './ModelSettingsDialog.vue'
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
  poll = setInterval(pollLauncher, 2500)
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
const libraryOpen = ref(false)
const clean = ref(false)
function loadPackage() {
  libraryOpen.value = false
  panel.value = 'package'
}
const panel = ref<'settings' | 'package' | 'playModel' | null>(null)
watch([panel, () => store.selectedInstanceId], ([current]) => {
  if (current === 'settings') void store.refresh('details')
})
const initial = ref<SessionSection | 'connections' | 'latest'>('connections')
function settings(section?: SessionSection | 'connections' | 'latest') {
  if (!store.noticeError) store.notice = ''
  initial.value = section ?? 'connections'
  panel.value = 'settings'
}
function preparePlay() {
  panel.value = null
  if (!store.currentInstance || store.running) return
  // 已有配置的修复保留分角色与记忆配置，只给尚未选模型的局打开快速选择。
  if (store.currentRealInstance?.brokenConnection) settings('model')
  else if (!store.currentModels) panel.value = 'playModel'
}
async function pollLauncher() {
  const packageId = await store.refresh(panel.value === 'settings' ? 'details' : 'idle')
  if (!packageId) return
  // Preserve unsaved settings and modal input. A declined request must not start later on its own.
  const blocked = !!panel.value || store.bundlePrompt || !!document.querySelector('dialog[open], [role="dialog"]')
  if (!blocked) libraryOpen.value = false
  const next = await store.startFromEditor(packageId, blocked)
  if (next === 'model') preparePlay()
  else if (next === 'story') settings('story')
}
</script>

<template>
  <div class="launcher" :class="{ 'large-text': store.largeText, clean }">
    <GameLibrary v-if="libraryOpen" @close="libraryOpen = false" @load="loadPackage" />
    <HomeStage v-else @prepare="preparePlay" @settings="settings" @load="loadPackage" />
    <PackRail v-model:library="libraryOpen" v-model:clean="clean" @load="loadPackage" />
    <TitleBar @open-settings="settings()" />
    <Transition name="notice-fade">
      <div
        v-if="store.notice && (panel !== 'playModel' || store.noticeError)"
        class="notice"
        :role="store.noticeError ? 'alert' : 'status'"
      >
        <span>{{ store.notice }}</span>
        <button class="icon-button" aria-label="关闭提示" @click="store.notice = ''"><X :size="15" /></button>
      </div>
    </Transition>
    <div
      v-if="!store.notice && !store.launchIssue && store.core.state === 'error' && dismissedCore !== store.core.message"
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

    <ImportDialog :open="panel === 'package'" mode="package" @close="panel = null" @imported="preparePlay" />
    <ModelSettingsDialog v-if="panel === 'playModel' && !store.bundlePrompt" open play @close="panel = null" />
    <BundlePresetDialog />
    <SettingsWindow v-if="panel === 'settings'" :initial="initial" @close="panel = null" />
  </div>
</template>
