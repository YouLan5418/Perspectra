<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useLauncherStore } from '../stores/launcher.ts'
import StudioMenu from './StudioMenu.vue'
import { Button } from './ui/button/index.ts'
import { Minus, Settings, X } from '@lucide/vue'

/** 自绘标题栏：整条可拖动，压在封面上；浏览器预览里窗口按钮不做事。 */
defineEmits<{ openSettings: [] }>()
const store = useLauncherStore()
const desktop = isTauri() ? getCurrentWindow() : undefined
const confirmation = ref<HTMLDialogElement>()
const pending = ref(false)
const error = ref('')
// 标题栏和系统关窗都经由 Tauri。空闲时沿用 onCloseRequested 的默认销毁流程。
let listener: Promise<() => void> | undefined
onMounted(() => {
  listener = desktop?.onCloseRequested(event => {
    if (!store.running && !store.launching) return
    event.preventDefault()
    if (confirmation.value?.open) return
    error.value = ''
    confirmation.value?.showModal()
  })
})
onBeforeUnmount(() => {
  void listener?.then(unlisten => unlisten())
})
watch(
  () => store.running || store.launching,
  active => {
    if (!active) confirmation.value?.close()
  },
)
async function confirm(action: 'minimize' | 'destroy') {
  if (!desktop || pending.value) return
  pending.value = true
  error.value = ''
  try {
    // destroy 不会再次请求关闭，应用退出时仍由原有的 Rust 清理流程结束游戏。
    await desktop[action]()
    confirmation.value?.close()
  } catch {
    error.value = action === 'minimize' ? '未能最小化，请重试。' : '未能退出，请先结束游戏再关闭启动器。'
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <header class="title-bar" data-tauri-drag-region>
    <span class="title-mark" data-tauri-drag-region>Perspectra</span>
    <div class="title-actions">
      <StudioMenu />
      <button class="title-button" aria-label="全局设置" title="全局设置" @click="$emit('openSettings')">
        <Settings :size="20" />
      </button>
      <span class="title-divider" aria-hidden="true"></span>
      <button class="title-button" aria-label="最小化" @click="desktop?.minimize()"><Minus :size="16" /></button>
      <button class="title-button close" aria-label="关闭" @click="desktop?.close()"><X :size="16" /></button>
    </div>
  </header>
  <dialog
    ref="confirmation"
    class="exit-dialog"
    aria-labelledby="exit-title"
    aria-describedby="exit-detail"
    @keydown.esc.stop
    @cancel.prevent="!pending && confirmation?.close()"
  >
    <h2 id="exit-title">退出启动器将同时结束游戏</h2>
    <p id="exit-detail">
      《{{ store.selectedPackage?.title }}》（{{ store.currentInstance?.name }}）{{
        store.running ? '正在运行' : '正在启动'
      }}。已提交的行动与进度将保留，未发送的输入与未完成的回应可能丢失。
    </p>
    <p class="muted">若仅需隐藏窗口，可最小化启动器；关闭浏览器标签页不会结束游戏，后续仍可从启动器重新打开。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <div class="dialog-actions">
      <Button variant="outline" :disabled="pending" @click="confirmation?.close()">取消</Button>
      <Button variant="outline" class="exit" :disabled="pending" @click="confirm('destroy')">结束并退出</Button>
      <Button autofocus :disabled="pending" @click="confirm('minimize')"><Minus />最小化</Button>
    </div>
  </dialog>
</template>

<style scoped>
.exit-dialog {
  width: min(460px, 92vw);
  margin: auto;
  padding: 24px;
  border-radius: 16px;
  border: 0;
  background: var(--background);
  color: var(--foreground);
  pointer-events: auto;
  overflow-wrap: anywhere;
}
.exit-dialog::backdrop {
  background: #060a14ad;
}
.exit-dialog h2 {
  font-size: 19px;
  font-weight: 650;
}
.exit-dialog p {
  line-height: 1.7;
  margin-top: 10px;
}
.exit-dialog .dialog-actions {
  margin-top: 22px;
}
.exit,
[role='alert'] {
  color: var(--danger);
}
.title-bar {
  position: absolute;
  inset: 0 0 auto var(--rail-width);
  height: 64px;
  z-index: 30;
  display: flex;
  align-items: center;
  padding: 0 14px 0 clamp(24px, 3.3vw, 58px);
  color: var(--stage-text);
  background: linear-gradient(180deg, rgba(6, 9, 19, 0.69), transparent);
  user-select: none;
}
.clean .title-bar {
  left: 0;
}
.title-mark {
  font-family: Georgia, var(--font-display);
  font-weight: 600;
  letter-spacing: 0.05em;
  font-size: 21px;
  text-shadow: 0 2px 9px #0207119e;
}
.title-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 2px;
}
.title-button {
  width: 42px;
  height: 36px;
  border: 0;
  border-radius: 6px;
  display: grid;
  place-items: center;
  background: transparent;
  color: inherit;
  opacity: 0.85;
  cursor: pointer;
}
.title-button:hover {
  background: rgba(255, 255, 255, 0.14);
  opacity: 1;
}
.title-button.close:hover {
  background: #c42b1c;
}
.title-divider {
  width: 1px;
  height: 16px;
  margin: 0 6px;
  background: rgba(255, 255, 255, 0.25);
}
@media (max-width: 540px) {
  .title-mark {
    display: none;
  }
  .title-bar {
    padding: 0 8px;
  }
  .title-button {
    width: 36px;
  }
}
</style>
