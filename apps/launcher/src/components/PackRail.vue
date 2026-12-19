<script setup lang="ts">
import { Plus, PanelsTopLeft, GalleryVerticalEnd } from '@lucide/vue'
import { useLauncherStore } from '../stores/launcher.ts'

/** 左侧细图标栏：每个世界包一个小方图标，最下方载入新包；运行中整体变灰。 */
defineEmits<{ load: [] }>()
const store = useLauncherStore()
</script>

<template>
  <nav class="pack-rail" :class="{ locked: store.running }" aria-label="世界包">
    <div class="brand" data-tauri-drag-region><GalleryVerticalEnd aria-hidden="true" :size="26" /></div>
    <div class="library">
      <button
        v-for="game in store.packages"
        :key="game.id"
        class="rail-pack"
        :class="[game.artwork, { selected: game.id === store.selectedPackageId }]"
        :aria-pressed="game.id === store.selectedPackageId"
        :aria-label="game.title"
        :title="store.running ? game.title + '（游戏运行中，结束后再切换）' : game.title"
        :disabled="store.busy || store.running"
        @click="store.selectPackage(game.id)"
      >
        <img v-if="game.cover" :src="game.cover" alt="" />
        <span v-else aria-hidden="true">{{ game.title.slice(0, 1) }}</span>
      </button>
      <button
        class="rail-pack rail-add"
        aria-label="导入其他世界包"
        title="导入世界包"
        :disabled="store.busy || !store.initialized || store.running"
        @click="$emit('load')"
      >
        <Plus :size="18" />
      </button>
    </div>
    <button
      class="rail-pack rail-add rail-studio"
      title="创作工作台 · 新建或打开作品"
      aria-label="创作工作台"
      :disabled="store.busy || !store.initialized || store.running"
      @click="store.openEditor()"
    >
      <PanelsTopLeft :size="18" />
    </button>
  </nav>
</template>

<style scoped>
.pack-rail,
.library {
  display: flex;
  flex-direction: column;
  align-items: center;
}
.pack-rail {
  position: absolute;
  inset: 0 auto 0 0;
  width: var(--rail-width);
  z-index: 20;
  background: #12151d;
  color: var(--stage-text);
  gap: 16px;
  padding-bottom: 22px;
}
.brand {
  height: 70px;
  display: grid;
  place-items: center;
  border-bottom: 1px solid #ffffff1c;
  flex: none;
  width: 64%;
  color: var(--stage-text);
}
.brand svg {
  pointer-events: none;
}
.library {
  width: 100%;
  overflow-y: auto;
  scrollbar-width: none;
  gap: 17px;
  padding: 6px 0;
  min-height: 0;
}
.pack-rail .library {
  scrollbar-width: none;
}
.rail-pack {
  flex: none;
  width: min(50px, 66%);
  aspect-ratio: 1;
  border-radius: 10px;
  padding: 0;
  overflow: hidden;
  cursor: pointer;
  display: grid;
  place-items: center;
  border: 0;
  background: var(--tone, rgba(255, 255, 255, 0.12));
  color: var(--stage-text);
  font-family: var(--font-display);
  font-size: 16px;
  font-weight: 700;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.12);
  transition:
    transform 0.15s,
    box-shadow 0.15s,
    opacity 0.15s;
}
.rail-pack img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: 65% center;
}
.rail-pack:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.4);
}
.rail-pack.selected {
  box-shadow:
    0 0 0 2px #12151d,
    0 0 0 4px var(--lamp);
}
.rail-add {
  background: transparent;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.35);
  border-radius: 10px;
}
.rail-studio {
  margin-top: auto;
  border-radius: 50%;
  background: #ffffff0e;
  box-shadow: none;
}
.rail-add:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
}
.pack-rail.locked .rail-pack:not(.selected) {
  opacity: 0.4;
  filter: grayscale(0.7);
}
.rail-pack:disabled {
  cursor: not-allowed;
}
</style>
