<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ArrowLeft, ChevronLeft, ChevronRight, Plus, Search } from '@lucide/vue'
import { saveDate } from '../save-display.ts'
import { useLauncherStore } from '../stores/launcher.ts'

const emit = defineEmits<{ close: []; load: [] }>()
const store = useLauncherStore()
const search = ref<HTMLInputElement>()
const strip = ref<HTMLElement>()
const query = ref('')
const order = ref<'recent' | 'title'>('recent')
// 浏览封面不切换正在玩的局。只有「查看作品」和左侧快捷入口会改变首页。
const previewId = ref(store.selectedPackageId)
const matches = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  const results = store.library.filter(({ pack }) => pack.title.toLowerCase().includes(keyword))
  return order.value === 'recent' ? results : results.sort((a, b) => a.pack.title.localeCompare(b.pack.title, 'zh-CN'))
})
const preview = computed(() => matches.value.find(({ pack }) => pack.id === previewId.value) ?? matches.value[0])
const pack = computed(() => preview.value?.pack)
const locked = computed(() => store.running && pack.value?.id !== store.selectedPackageId)

function view() {
  if (!pack.value || store.busy || locked.value) return
  if (!store.running) store.selectPackage(pack.value.id)
  emit('close')
}
function reveal() {
  strip.value?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
onMounted(() => {
  search.value?.focus()
  reveal()
})
watch([query, order, () => pack.value?.id], reveal, { flush: 'post' })
function step(delta: number, focus = false) {
  const index = matches.value.findIndex(item => item.pack.id === pack.value?.id) + delta
  const next = matches.value[index]
  if (!next) return
  previewId.value = next.pack.id
  if (focus) strip.value?.querySelectorAll('button')[index]?.focus()
}
</script>

<template>
  <main class="game-library" aria-label="游戏库" @keydown.esc.stop="!$event.isComposing && emit('close')">
    <div v-if="pack" :key="pack.id" class="art" :class="pack.artwork">
      <img v-if="pack.cover" :src="pack.cover" alt="" />
    </div>
    <header>
      <button aria-label="返回首页" @click="emit('close')"><ArrowLeft :size="20" /></button>
      <h1>游戏库</h1>
      <label class="search"
        ><Search :size="17" /><input
          ref="search"
          v-model="query"
          type="search"
          placeholder="搜索作品名称"
          aria-label="搜索作品"
          @keydown.enter="!$event.isComposing && matches.length === 1 && view()"
      /></label>
      <select v-model="order" aria-label="作品排序">
        <option value="recent">按最近游玩</option>
        <option value="title">按作品名称</option>
      </select>
    </header>
    <section v-if="pack" class="preview" aria-label="作品预览">
      <h2>{{ pack.title }}</h2>
      <span
        >v{{ pack.version }} ·
        {{ preview?.lastPlayedAt ? '最近游玩 ' + saveDate(preview.lastPlayedAt) : '尚未游玩' }}</span
      >
      <p>{{ pack.description || pack.subtitle || '作者暂未填写作品简介。' }}</p>
      <div class="actions">
        <button class="view" :disabled="locked || store.busy" @click="view">
          进入作品主页<ChevronRight :size="17" />
        </button>
        <span v-if="locked">请先结束当前游戏再切换作品。</span>
      </div>
    </section>
    <section v-else class="preview">
      <h2>{{ store.library.length ? '未找到匹配的作品' : '游戏库暂无作品' }}</h2>
      <button v-if="store.library.length" class="view" @click="query = ''">清空搜索</button>
      <p v-else>从本机导入世界包（目录或 ZIP）后，作品将显示于此。</p>
    </section>
    <section class="collection" aria-label="作品列表">
      <div class="bar">
        <span role="status">{{ matches.length }} 部作品</span>
        <button :disabled="store.busy || store.running" @click="emit('load')"><Plus :size="17" />导入世界包</button>
        <template v-if="matches.length > 1">
          <button aria-label="上一部" :disabled="preview === matches[0]" @click="step(-1)">
            <ChevronLeft :size="20" />
          </button>
          <button aria-label="下一部" :disabled="preview === matches.at(-1)" @click="step(1)">
            <ChevronRight :size="20" />
          </button>
        </template>
      </div>
      <div
        v-if="pack"
        ref="strip"
        class="strip"
        @keydown.left.prevent="step(-1, true)"
        @keydown.right.prevent="step(1, true)"
      >
        <button
          v-for="item in matches"
          :key="item.pack.id"
          :class="item.pack.artwork"
          :title="item.pack.title"
          :aria-pressed="pack.id === item.pack.id"
          :tabindex="pack.id === item.pack.id ? 0 : -1"
          @click="previewId = item.pack.id"
        >
          <img v-if="item.pack.cover" :src="item.pack.cover" alt="" />
          <span>{{ item.pack.title }}</span>
        </button>
      </div>
    </section>
  </main>
</template>

<style scoped>
.game-library {
  position: absolute;
  inset: 0 0 0 var(--rail-width);
  isolation: isolate;
  display: grid;
  grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr);
  padding: 70px clamp(24px, 3.3vw, 58px) clamp(12px, 3vh, 32px);
  gap: clamp(12px, 2.4vh, 24px);
  color: var(--stage-text);
  color-scheme: dark;
  background: var(--stage);
}
.art,
.game-library::before,
.strip button::before,
img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: 62% center;
  z-index: -1;
}
.art,
.strip button::after {
  background: #20202f url('../assets/platform-dusk.svg') 62% center / cover no-repeat;
}
.art {
  z-index: -2;
  animation: reveal-art 0.22s ease-out;
}
@keyframes reveal-art {
  from {
    opacity: 0.58;
  }
}
@media (prefers-reduced-motion: reduce) {
  .art {
    animation: none;
  }
}
.inn:not(:has(img)) {
  --filter: sepia(0.45) saturate(1.4);
}
.sea:not(:has(img)) {
  --filter: hue-rotate(-54deg);
}
.art,
.strip button::after {
  filter: var(--filter);
}
.strip button:not(:has(img))::after {
  position: absolute;
  content: '';
  inset: 0;
  z-index: -1;
}
.game-library::before,
.strip button::before {
  content: '';
  background:
    linear-gradient(0deg, #090d1af5, #090d1a80 46%, transparent 88%), linear-gradient(90deg, #060b1db5, transparent 76%);
}
header,
.bar,
.actions,
.search,
button,
.strip {
  display: flex;
  align-items: center;
  gap: 10px;
}
button {
  justify-content: center;
  border-radius: 50%;
  min-height: 36px;
  min-width: 36px;
}
button:enabled:hover {
  color: var(--lamp);
}
header h1 {
  font-size: 20px;
  font-weight: 650;
  text-shadow: 0 1px 6px #050817;
}
.search,
select,
header button,
.bar button {
  background: #131824d9;
  border-radius: 24px;
  padding: 8px 14px;
}
header button,
.bar button[aria-label] {
  padding: 8px;
}
.search {
  margin-left: auto;
}
.search input {
  width: clamp(120px, 16vw, 250px);
  outline: none;
}
.search input::placeholder {
  color: var(--stage-muted);
}
.search:focus-within {
  outline: 2px solid var(--lamp);
}
.preview {
  align-self: end;
  max-height: 100%;
  overflow: auto;
  overflow-wrap: anywhere;
  text-shadow: 0 2px 8px #04081a;
}
.preview h2 {
  font: 600 clamp(30px, 4.3vw, 64px) / 1.25 var(--font-display);
  margin-bottom: 10px;
}
.preview span,
.bar span {
  color: var(--stage-muted);
  font-variant-numeric: tabular-nums;
}
.preview p {
  margin: 14px 0 18px;
  max-width: min(39em, 80%);
  line-height: 1.8;
  max-height: 5.4em;
  overflow: auto;
}
.view {
  border-radius: 30px;
  background: var(--lamp);
  color: var(--lamp-ink);
  font-weight: 650;
  padding: 11px 20px;
}
.view:enabled:hover {
  color: var(--lamp-ink);
  filter: brightness(1.1);
}
.bar {
  margin-bottom: 10px;
}
.bar span {
  margin-right: auto;
}
.strip {
  gap: clamp(12px, 1.6vw, 22px);
  overflow-x: auto;
  padding: 5px;
  margin: 0 -5px;
  scroll-padding: 5px;
}
.strip button {
  position: relative;
  isolation: isolate;
  flex: none;
  width: clamp(184px, 21vw, 290px);
  aspect-ratio: 16 / 9;
  border-radius: 12px;
  overflow: hidden;
  justify-content: flex-start;
  align-items: flex-end;
  text-align: left;
  padding: 14px 16px;
  font-size: calc(var(--font-body) + 2px);
  font-weight: 650;
  box-shadow: inset 0 0 0 1px #ffffff3b;
}
.strip button::before {
  z-index: 0;
  background: linear-gradient(0deg, #050814eb, transparent 74%);
}
.strip span {
  z-index: 1;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  line-height: 1.35;
}
.strip button[aria-pressed='true'] {
  box-shadow:
    0 0 0 2px var(--stage),
    0 0 0 4px var(--lamp);
}
.strip button:focus-visible {
  outline-offset: -5px;
}
@media (max-height: 625px) {
  .game-library {
    padding-top: 66px;
    gap: 10px;
  }
  .strip button {
    width: clamp(156px, 30vh, 190px);
  }
  .preview p {
    margin: 8px 0;
    max-height: 3.6em;
  }
}
</style>
