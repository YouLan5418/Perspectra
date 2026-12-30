<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  DropdownMenuRoot,
  DropdownMenuTrigger,
  DropdownMenuPortal,
  DropdownMenuContent,
  DropdownMenuItem,
} from 'reka-ui'
import {
  ArrowLeftRight,
  BookMarked,
  BookOpen,
  ChevronRight,
  Cpu,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Menu,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Square,
} from '@lucide/vue'
import { useLauncherStore, type SessionSection } from '../stores/launcher.ts'
import DialogFrame from './DialogFrame.vue'
import { Button } from './ui/button/index.ts'

const emit = defineEmits<{ settings: [section: SessionSection | 'connections' | 'latest']; load: []; prepare: [] }>()
const store = useLauncherStore()
const pack = computed(() => store.selectedPackage)
const instance = computed(() => store.currentInstance)
const summary = computed(() => store.stageSummary)
const info = ref<'help' | 'about'>()
watch(
  () => store.selectedPackageId,
  () => {
    info.value = undefined
  },
)
const frontendLabel = computed(
  () =>
    ({
      sandbox: '自定义前端 · 沙箱',
      trusted: '自定义前端 · 已信任',
      default: '官方默认前端',
      unknown: '正在检查前端',
    })[summary.value.frontend],
)
const played = computed(() => !!(instance.value?.lastPlayedAt || store.currentRealInstance?.nodes?.length))
const needsModel = computed(() => !store.currentModels || store.currentRealInstance?.brokenConnection)
const guide = computed(() => {
  if (store.running) return
  if (pack.value?.validation.status === 'blocked')
    return { text: '重新导入作品', icon: FolderOpen, action: () => emit('load') }
  if (instance.value?.storyError) return { text: '检查存档', icon: BookMarked, action: () => emit('settings', 'story') }
  if (!instance.value) return { text: '新建档案', icon: Plus, action: begin }
  if (needsModel.value)
    return {
      text: store.chatConnections.length ? '选择游玩模型' : '配置游玩模型',
      icon: Cpu,
      action: () => emit('prepare'),
    }
})
async function begin() {
  if (await store.ensureFirstGame(store.selectedPackageId, true)) emit('prepare')
}
function openPlaySettings() {
  info.value = undefined
  emit('settings', 'play')
}
function importFromHelp() {
  info.value = undefined
  emit('load')
}
const hint = computed(() => {
  if (store.running) return '关闭游戏标签页后，可从这里重新打开。'
  if (store.launching) return '正在准备当前时间线与角色记忆。'
  if (pack.value?.validation.status === 'blocked')
    return '作品文件不可用或未通过校验，请重新导入有效版本；已有存档不受影响。'
  if (instance.value?.storyError) return '可尝试重新读取存档，或切换至其他档案。'
  if (!instance.value) return '从故事开端开始，独立保存进度与角色记忆。'
  if (store.currentRealInstance?.brokenConnection) return '原模型连接已删除，请重新选择。'
  if (needsModel.value) return '配置角色对话模型后即可开始游玩。'
  return played.value ? '将在系统浏览器中打开。' : '将在系统浏览器中打开；使用付费模型服务可能产生费用。'
})
</script>
<template>
  <main class="home-stage" :class="pack?.artwork">
    <img v-if="pack?.cover" :key="pack.id" class="stage-art" :src="pack.cover" alt="" />
    <div v-else class="stage-art stage-fallback" aria-hidden="true"></div>
    <div class="stage-shade" aria-hidden="true"></div>
    <div v-if="pack && store.initialized" class="stage-content">
      <div class="stage-main">
        <section class="stage-info" aria-label="当前游戏">
          <div class="heading">
            <h1 class="stage-title">{{ pack.title }}</h1>
            <button @click="info = 'about'">作品简介 <ChevronRight :size="15" /></button>
          </div>
          <p v-if="pack.subtitle" class="stage-subtitle">{{ pack.subtitle }}</p>
          <div v-if="instance" class="progress-row">
            <GitBranch :size="19" />
            <button :title="instance.name + ' · 切换或新建档案'" @click="emit('settings', 'instances')">
              <span>{{ instance.name }}</span
              ><ArrowLeftRight :size="14" />
            </button>
            <span aria-hidden="true">/</span>
            <button :title="summary.storyline" @click="emit('settings', 'story')">
              <span>{{ summary.storyline }}</span>
            </button>
          </div>
          <button v-else @click="emit('settings', 'instances')">导入存档或恢复备份 <ChevronRight :size="16" /></button>
          <footer class="shortcuts">
            <button class="saves" @click="emit('settings', instance ? 'story' : 'instances')">
              <BookOpen :size="18" />进度与存档
            </button>
            <button
              v-if="
                store.currentNode && !instance?.storyError && (!store.real || store.currentRealInstance?.nodes?.length)
              "
              class="latest"
              :title="'查看保存点「' + store.currentNode.title + '」'"
              @click="emit('settings', 'latest')"
            >
              <BookMarked :size="16" /><span>最近保存点 · {{ store.currentNode.title }}</span>
            </button>
            <div v-if="instance" class="quick">
              <button
                :title="'档案模型 · ' + summary.model"
                @click="needsModel && !store.running ? emit('prepare') : emit('settings', 'model')"
              >
                <Cpu :size="16" /><span>{{ store.chatConnections.length ? summary.model : '未连接模型' }}</span>
              </button>
              <button title="前端权限" @click="emit('settings', 'frontend')">
                <ShieldCheck :size="16" />{{ frontendLabel }}
              </button>
            </div>
          </footer>
        </section>
        <section class="launch-controls" aria-label="游戏操作">
          <p v-if="store.launchIssue" class="stage-issues" role="alert">{{ store.launchIssue.message }}</p>
          <p
            v-else-if="!store.running && (pack.validation.issues.length || instance?.storyError)"
            class="stage-issues"
            role="alert"
          >
            {{ pack.validation.issues.join(' ') || instance?.storyError }}
          </p>
          <div v-if="store.running" class="live-actions">
            <span role="status"><span class="pulse-light"></span>游戏运行中</span>
            <button :disabled="store.busy" @click="store.stopGame()">
              <Square :size="12" fill="currentColor" />结束游戏
            </button>
          </div>
          <div class="play-row">
            <DropdownMenuRoot>
              <DropdownMenuTrigger class="game-menu" aria-label="作品菜单" title="作品菜单"
                ><Menu :size="21"
              /></DropdownMenuTrigger>
              <DropdownMenuPortal>
                <DropdownMenuContent
                  class="launcher-game-options"
                  side="top"
                  align="center"
                  :side-offset="12"
                  :collision-padding="12"
                >
                  <DropdownMenuItem @select="info = 'about'"><BookOpen />作品简介</DropdownMenuItem>
                  <DropdownMenuItem @select="emit('settings', 'instances')"
                    ><ArrowLeftRight />游玩档案</DropdownMenuItem
                  >
                  <DropdownMenuItem v-if="instance" @select="emit('settings', 'story')"
                    ><GitBranch />进度与存档</DropdownMenuItem
                  >
                  <DropdownMenuItem v-if="instance" @select="emit('settings', 'model')"
                    ><Cpu />档案模型</DropdownMenuItem
                  >
                  <DropdownMenuItem @select="emit('settings', 'play')"><SlidersHorizontal />运行参数</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenuPortal>
            </DropdownMenuRoot>
            <button
              v-if="store.running && store.real"
              class="stage-play"
              :disabled="store.busy"
              @click="store.reopenGame()"
            >
              <ExternalLink :size="19" />{{ store.launchIssue?.kind === 'open' ? '重新打开游戏页面' : '回到游戏页面' }}
            </button>
            <button v-else-if="guide" class="stage-play" :disabled="store.busy" @click="guide.action()">
              <component :is="guide.icon" :size="20" />{{ guide.text }}
            </button>
            <button
              v-else-if="!store.running"
              class="stage-play"
              :disabled="store.busy || store.launching || !!summary.blockedReason"
              @click="store.startGame()"
            >
              <RefreshCw v-if="store.launchIssue" :size="20" /><Play v-else :size="19" fill="currentColor" />
              {{
                store.launching ? '正在启动…' : store.launchIssue ? '重试启动' : played ? '继续上次进度' : '开始游戏'
              }}
            </button>
          </div>
          <p class="hint">{{ hint }}</p>
        </section>
      </div>
    </div>
    <section v-else class="welcome">
      <template v-if="store.initialized">
        <h1 class="stage-title">开始你的故事</h1>
        <p>导入世界包（目录或 ZIP）并配置对话模型服务后，即可开始游玩。</p>
        <div class="welcome-actions">
          <button class="stage-play" :disabled="store.busy" @click="emit('load')">
            <FolderOpen :size="20" />导入世界包
          </button>
          <button @click="info = 'help'">如何获取作品 <ChevronRight :size="15" /></button>
        </div>
        <footer class="shortcuts">
          <button :disabled="store.busy" @click="emit('settings', 'connections')">
            <Cpu :size="16" />{{ store.chatConnections.length ? '管理模型连接' : '配置模型连接' }}
          </button>
        </footer>
      </template>
      <template v-else>
        <h1 class="stage-title">{{ store.busy ? '正在读取游戏库…' : '未能读取游戏库' }}</h1>
        <p v-if="store.canResetConfig">
          重置将清空已添加的作品索引、模型连接与启动器偏好；原配置会自动备份，已有存档文件不受影响。
        </p>
        <div v-if="!store.busy" class="welcome-actions">
          <button class="stage-play" @click="store.initialize()">重试初始化</button>
          <button v-if="store.canResetConfig" @click="store.resetCorruptConfig()">备份损坏配置并重置</button>
        </div>
      </template>
    </section>
    <DialogFrame
      v-if="info === 'help'"
      open
      title="如何获取作品"
      description="Perspectra 中的作品通过世界包加载。"
      @close="info = undefined"
    >
      <p>
        请获取作者发布的世界包 ZIP，或选择解压后包含 worldpack.source.json
        的目录。若需导入他人分享的存档，须先导入内容完全一致的原作品。
      </p>
      <p>若本地包含引擎源码，可导入 examples/public-world 目录体验示例作品《门廊便笺》。</p>
      <div class="dialog-actions">
        <Button @click="importFromHelp">导入世界包</Button>
      </div>
    </DialogFrame>
    <DialogFrame
      v-if="info === 'about' && pack"
      open
      :title="pack.title"
      :description="'作品简介 · v' + pack.version"
      @close="info = undefined"
    >
      <p v-if="pack.genre">{{ pack.genre }}</p>
      <p class="description">{{ pack.description || pack.subtitle || '作者暂未填写作品简介。' }}</p>
      <details v-if="pack.path" class="pack-location">
        <summary>作品位置</summary>
        <p>{{ pack.path }}</p>
      </details>
      <div class="dialog-actions">
        <Button variant="outline" :disabled="store.busy" @click="openPlaySettings"
          ><SlidersHorizontal />运行参数</Button
        >
        <Button @click="info = undefined">返回</Button>
      </div>
    </DialogFrame>
  </main>
</template>
<style scoped>
.home-stage {
  --edge: clamp(24px, 3.3vw, 58px);
  --play-height: clamp(50px, 7vh, 64px);
  position: absolute;
  inset: 0;
  background: var(--stage);
  color: var(--stage-text);
}
.stage-art,
.stage-shade {
  position: absolute;
  inset: 0;
  pointer-events: none;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: 60% center;
}
.stage-fallback {
  background: #20202f url('../assets/platform-dusk.svg') 62% center / cover no-repeat;
}
.inn .stage-fallback {
  filter: sepia(0.45) saturate(1.4);
}
.sea .stage-fallback {
  filter: hue-rotate(-54deg);
}
.stage-shade {
  background: linear-gradient(0deg, #090e20 0%, #090e20db 15%, #090e2070 38%, transparent 67%);
}
.stage-content,
.welcome {
  position: absolute;
  inset: 64px 0 0 var(--rail-width);
  display: flex;
  flex-direction: column;
  justify-content: safe flex-end;
  padding: 0 var(--edge) clamp(20px, 4vh, 50px);
  overflow: auto;
  text-shadow: 0 2px 10px #020718;
}
.stage-main,
.heading,
.welcome-actions,
.shortcuts,
.quick,
.progress-row,
.live-actions,
.live-actions > span,
.home-stage button {
  display: flex;
  align-items: center;
  gap: 8px;
}
.stage-main {
  justify-content: space-between;
  align-items: flex-end;
  gap: 24px;
}
.stage-info,
.quick,
.home-stage button {
  min-width: 0;
}
.home-stage button {
  min-height: 36px;
  justify-content: center;
  white-space: nowrap;
}
.home-stage button:not(.stage-play):enabled:hover {
  color: var(--lamp);
}
.home-stage button:focus-visible {
  outline-color: var(--lamp);
}
.home-stage button span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.home-stage svg {
  flex: none;
}
.heading,
.welcome-actions {
  flex-wrap: wrap;
  column-gap: 24px;
}
.heading button,
.hint,
.shortcuts,
.progress-row > span {
  color: var(--stage-muted);
  font-size: var(--font-body);
}
.stage-title {
  font: 600 clamp(36px, 4.5vw, 68px) / 1.25 var(--font-display);
  overflow-wrap: anywhere;
  text-wrap: balance;
  text-shadow: 0 3px 16px #000a;
}
.pack-location summary {
  cursor: pointer;
}
.pack-location p {
  user-select: text;
  color: var(--muted-foreground);
}
.pack-location,
.stage-subtitle,
.description {
  overflow-wrap: anywhere;
  white-space: pre-line;
  line-height: 1.8;
}
.progress-row {
  margin-top: 9px;
  font-size: calc(var(--font-body) + 2px);
  gap: 14px;
}
.progress-row > svg {
  color: var(--lamp);
}
.progress-row button {
  max-width: 55%;
}
.launch-controls {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 10px;
  width: max(282px, 28vw);
  flex: none;
}
.live-actions {
  gap: 24px;
}
.play-row {
  display: flex;
  gap: 12px;
  align-items: center;
}
.game-menu {
  width: var(--play-height);
  height: var(--play-height);
  border-radius: 50%;
  background: #0c1020cc;
  border: 1px solid #ffffff36;
}
.game-menu[data-state='open'] {
  color: var(--lamp);
}
.stage-play {
  width: clamp(210px, 20.5vw, 300px);
  height: var(--play-height);
  color: var(--lamp-ink);
  background: var(--lamp);
  text-shadow: none;
  font-size: calc(var(--font-body) + 5px);
  font-weight: 700;
  border-radius: 40px;
  transition: filter 0.16s;
}
.stage-play:enabled:hover {
  filter: brightness(1.1);
}
.stage-issues,
.hint {
  text-align: right;
  font-size: calc(var(--font-body) - 1px);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.stage-issues {
  color: #ffddca;
  background: #111627de;
  padding: 10px 14px;
  border-radius: 10px;
  max-height: 25vh;
  overflow: auto;
}
.shortcuts {
  border-top: 1px solid #ffffff4a;
  margin-top: clamp(16px, 2.5vh, 32px);
  padding-top: clamp(12px, 2vh, 22px);
  gap: clamp(14px, 1.6vw, 24px);
  flex-wrap: wrap;
  row-gap: 0;
}
.saves {
  font-weight: 650;
  color: var(--stage-text);
}
.latest {
  max-width: 38%;
}
.quick {
  gap: inherit;
}
.quick button:first-child {
  max-width: 16vw;
}
.quick button:last-child {
  flex: none;
}
.welcome > p {
  margin: 12px 0 22px;
  line-height: 1.8;
  font-size: calc(var(--font-body) + 1px);
}
.clean .shortcuts,
.clean .stage-subtitle,
.clean .heading button {
  display: none;
}
.clean .stage-title {
  font-size: clamp(28px, 3.3vw, 48px);
}
.clean .progress-row {
  margin-top: 2px;
}
@media (max-width: 990px) {
  .latest {
    max-width: 56%;
  }
  .quick button:first-child {
    max-width: 19vw;
  }
  .progress-row {
    gap: 8px;
  }
}
@media (max-width: 730px) {
  .stage-main {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }
  .launch-controls {
    align-items: flex-start;
    width: auto;
  }
  .hint,
  .stage-issues {
    text-align: left;
  }
  .latest,
  .quick button:first-child {
    max-width: 50vw;
  }
}
</style>
