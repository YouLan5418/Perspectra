<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Eye, EyeOff, Gamepad2, Plus } from '@lucide/vue'
import { useLauncherStore } from '../stores/launcher.ts'

defineEmits<{ load: [] }>()
const library = defineModel<boolean>('library', { required: true })
const clean = defineModel<boolean>('clean', { required: true })
const store = useLauncherStore()
const libraryButton = ref<HTMLButtonElement>()
// 缺少封面且首字相同，改用标题末尾的两个字，完整名称始终可在游戏库中查看。
const initials = computed(() => {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const game of store.packages) {
    if (game.cover) continue
    const first = Array.from(game.title)[0] ?? ''
    if (seen.has(first)) repeated.add(first)
    seen.add(first)
  }
  return repeated
})
function shortTitle(title: string) {
  const characters = Array.from(title)
  const first = characters[0] ?? ''
  return initials.value.has(first) ? characters.slice(-2).join('') : first
}
watch(
  library,
  open => {
    if (!open) libraryButton.value?.focus({ preventScroll: true })
  },
  { flush: 'post' },
)
function choose(id: string) {
  store.selectPackage(id)
  library.value = false
}
</script>

<template>
  <nav v-show="!clean" class="pack-rail" :class="{ locked: store.running }" aria-label="侧边导航">
    <div class="brand" data-tauri-drag-region aria-hidden="true">P</div>
    <div class="library">
      <button
        v-for="game in store.packages"
        :key="game.id"
        class="rail-pack"
        :class="[game.artwork, { selected: !library && game.id === store.selectedPackageId }]"
        :aria-pressed="!library && game.id === store.selectedPackageId"
        :aria-label="game.title"
        :title="store.running ? game.title + '（游戏运行中，结束后再切换）' : game.title"
        :disabled="store.busy || store.running"
        @click="choose(game.id)"
      >
        <img v-if="game.cover" :src="game.cover" alt="" />
        <span v-else aria-hidden="true">{{ shortTitle(game.title) }}</span>
      </button>
      <button
        class="rail-pack rail-add"
        aria-label="导入世界包"
        title="导入世界包"
        :disabled="store.busy || !store.initialized || store.running"
        @click="$emit('load')"
      >
        <Plus :size="18" />
      </button>
    </div>
    <button
      ref="libraryButton"
      class="library-button"
      :aria-pressed="library"
      :disabled="!store.initialized"
      @click="library = !library"
    >
      <Gamepad2 :size="20" />游戏库
    </button>
  </nav>
  <button
    v-if="store.selectedPackage"
    class="clean-button"
    :aria-label="clean ? '退出简洁视图' : '切换至简洁视图'"
    :title="clean ? '退出简洁视图' : '切换至简洁视图'"
    :aria-pressed="clean"
    :disabled="library"
    @click="clean = !clean"
  >
    <Eye v-if="clean" :size="19" /><EyeOff v-else :size="19" />
  </button>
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
  background: #0c101bf2;
  color: var(--stage-text);
  gap: 16px;
  padding-bottom: 80px;
}
.brand {
  height: 70px;
  display: grid;
  place-items: center;
  border-bottom: 1px solid #ffffff1c;
  flex: none;
  width: 100%;
  font:
    700 26px Georgia,
    var(--font-display);
  color: var(--stage-text);
}
.library {
  width: 100%;
  overflow-y: auto;
  scrollbar-width: none;
  gap: 17px;
  padding: 6px 0;
  min-height: 0;
}
.rail-pack {
  flex: none;
  width: min(44px, 64%);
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
  font-size: 14px;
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
    0 0 0 3px var(--lamp);
}
.rail-add {
  background: transparent;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.35);
  border-radius: 10px;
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

.library-button,
.clean-button {
  display: grid;
  place-items: center;
  color: var(--stage-muted);
  border-radius: 50%;
}
.library-button {
  margin-top: auto;
  align-content: center;
  font-size: 12px;
  gap: 3px;
  padding: 5px;
}
.library-button:hover,
.library-button[aria-pressed='true'],
.clean-button:enabled:hover {
  color: var(--lamp);
}
.clean-button {
  position: absolute;
  left: calc(var(--rail-width) / 2 - 19px);
  bottom: 22px;
  width: 38px;
  height: 38px;
  z-index: 21;
  background: #ffffff0e;
}
.clean-button[aria-pressed='true'] {
  background: #0d1120b8;
}
</style>
