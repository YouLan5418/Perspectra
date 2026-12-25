<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ArrowLeftRight,
  BookMarked,
  ChevronRight,
  Cpu,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Layers,
  LayoutList,
  Menu,
  NotebookPen,
  PanelsTopLeft,
  Play,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Square,
} from '@lucide/vue'
import { useLauncherStore, type SessionSection } from '../stores/launcher.ts'
import { saveTurn } from '../save-display.ts'

const emit = defineEmits<{ settings: [section?: SessionSection | 'connections']; load: [] }>()
const store = useLauncherStore()
const pack = computed(() => store.selectedPackage)
const instance = computed(() => store.currentInstance)
const summary = computed(() => store.stageSummary)
const about = ref(false)
watch(
  () => store.selectedPackageId,
  () => {
    about.value = false
  },
)
const frontendLabel = computed(
  () =>
    ({ sandbox: '沙箱', trusted: '已信任前端', default: '官方模板', unknown: '检查前端中' })[summary.value.frontend],
)
const guide = computed(() => {
  if (store.running) return
  if (pack.value?.validation.status === 'blocked')
    return { text: '编辑世界包', icon: NotebookPen, action: () => store.openEditor(pack.value?.id) }
  if (!instance.value) return { text: '创建实例', icon: Layers, action: () => emit('settings', 'instances') }
  if (!store.chatConnections.length)
    return { text: '配置模型连接', icon: Settings2, action: () => emit('settings', 'connections') }
  if (!store.currentModels || store.currentRealInstance?.brokenConnection)
    return { text: '选择游玩模型', icon: Cpu, action: () => emit('settings', 'model') }
})
const playLabel = computed(() =>
  store.busy
    ? '正在启动…'
    : instance.value?.lastPlayedAt || store.currentRealInstance?.nodes?.length
      ? '继续游戏'
      : '开始游戏',
)
</script>
<template>
  <main class="home-stage" :class="pack?.artwork">
    <img v-if="pack?.cover" :key="pack.id" class="stage-art" :src="pack.cover" alt="" />
    <div v-else class="stage-art stage-fallback" aria-hidden="true"></div>
    <div class="stage-shade" aria-hidden="true"></div>
    <div v-if="pack && store.initialized" class="stage-content">
      <section class="stage-info" :aria-label="guide ? '首次游玩' : '当前游戏'">
        <h1 class="stage-title">{{ pack.title }}</h1>
        <p v-if="pack.subtitle" class="stage-subtitle">{{ pack.subtitle }}</p>
        <div class="session-card">
          <header>
            <button :aria-pressed="!about" @click="about = false">游玩进度</button>
            <button :aria-pressed="about" @click="about = true">世界简介</button>
            <span>v{{ pack.version }}</span>
          </header>
          <div v-if="about" class="description">
            <p v-if="pack.genre">{{ pack.genre }}</p>
            <p>{{ pack.description || pack.subtitle || '作者暂未填写世界简介。' }}</p>
          </div>
          <template v-else-if="instance">
            <button class="info-row" title="游玩实例" @click="emit('settings', 'instances')">
              <Layers :size="17" /><strong>{{ instance.name }}</strong>
              <span>{{ store.gameInstances.length }} 个实例</span><ArrowLeftRight :size="15" />
            </button>
            <button class="info-row" title="故事线与存档" @click="emit('settings', 'story')">
              <GitBranch :size="17" /><strong>{{ summary.storyline }}</strong
              ><span>{{ instance.storylines.length }} 条故事线</span><ChevronRight :size="16" />
            </button>
            <button class="last-node" @click="emit('settings', 'story')">
              <BookMarked :size="14" />
              <span v-if="instance.storyError">存档读取异常，查看详情</span>
              <template v-else-if="store.currentNode">
                <span>最近保存</span><strong>{{ store.currentNode.title }}</strong
                ><span>{{ saveTurn(store.currentNode.turn, store.real) }}</span>
              </template>
              <span v-else>暂无保存点，可在游戏内保存进度</span>
            </button>
          </template>
          <div v-else class="description">
            <p>这个世界还没有实例。</p>
            <button @click="emit('settings', 'instances')">新建实例或从备份恢复 <ChevronRight :size="16" /></button>
          </div>
        </div>
      </section>
      <section class="launch-controls" aria-label="游戏操作">
        <ul v-if="pack.validation.issues.length" class="stage-issues">
          <li v-for="issue in pack.validation.issues" :key="issue">{{ issue }}</li>
        </ul>
        <p
          v-if="
            !store.running &&
            (summary.blockedReason || !store.chatConnections.length) &&
            instance &&
            !pack.validation.issues.length
          "
          class="stage-issues"
        >
          {{ !store.chatConnections.length ? '连接模型后即可游玩，离线创作可直接开始。' : summary.blockedReason }}
        </p>
        <div v-if="store.running" class="live-actions">
          <span role="status"><span class="pulse-light"></span>游戏运行中</span>
          <button :disabled="store.busy" @click="store.openCreator()"><LayoutList :size="16" />打开创作者页面</button>
        </div>
        <button
          v-else-if="pack.validation.status !== 'blocked'"
          class="edit-pack"
          :disabled="store.busy"
          @click="store.openEditor(pack.id)"
        >
          <NotebookPen :size="16" />编辑世界包
        </button>
        <div class="stage-actions">
          <button class="stage-more" aria-label="本局设置" title="本局设置" @click="emit('settings', 'instances')">
            <Menu :size="23" />
          </button>
          <template v-if="store.running">
            <button v-if="store.real" class="stage-play" :disabled="store.busy" @click="store.reopenGame()">
              <ExternalLink :size="19" />回到游戏页面
            </button>
            <button
              class="stage-play stop"
              :class="{ compact: store.real }"
              :disabled="store.busy"
              @click="store.stopGame()"
            >
              <Square :size="14" fill="currentColor" />结束游戏
            </button>
          </template>
          <button v-else-if="guide" class="stage-play" :disabled="store.busy" @click="guide.action()">
            <component :is="guide.icon" :size="20" />{{ guide.text }}
          </button>
          <button
            v-else
            class="stage-play"
            :disabled="store.busy || !!summary.blockedReason"
            @click="store.startGame()"
          >
            <Play :size="20" fill="currentColor" />{{ playLabel }}
          </button>
        </div>
        <div v-if="instance" class="quick">
          <button title="模型设置" @click="emit('settings', 'model')">
            <Cpu :size="15" /><span>{{ store.chatConnections.length ? summary.model : '未连接模型' }}</span>
          </button>
          <button
            title="前端权限"
            :class="{ warn: summary.frontend === 'sandbox' }"
            @click="emit('settings', 'frontend')"
          >
            <ShieldCheck
              v-if="summary.frontend === 'trusted' || summary.frontend === 'default'"
              :size="15"
            /><ShieldAlert v-else :size="15" />{{ frontendLabel }}
          </button>
        </div>
      </section>
    </div>
    <section v-else class="welcome">
      <template v-if="store.initialized">
        <h1 class="stage-title">开始你的故事</h1>
        <p>导入世界包开始游玩，或在创作工作台里写下自己的故事。</p>
        <div class="stage-actions">
          <button class="stage-play" :disabled="store.busy" @click="emit('load')">
            <FolderOpen :size="20" />导入世界包
          </button>
          <button class="stage-ghost" :disabled="store.busy" @click="store.openEditor()">
            <PanelsTopLeft :size="18" />新建或打开作品
          </button>
          <button class="edit-pack" :disabled="store.busy" @click="emit('settings', 'connections')">
            <Cpu :size="16" />{{ store.chatConnections.length ? '管理模型连接' : '配置模型连接' }}
          </button>
        </div>
      </template>
      <template v-else>
        <h1 class="stage-title">{{ store.busy ? '正在读取本机实例…' : '本机初始化未完成' }}</h1>
        <p v-if="store.canResetConfig">重置会清空启动器列表和偏好。原配置将备份，存档文件保留。</p>
        <div class="stage-actions">
          <button
            v-if="store.canResetConfig"
            class="stage-ghost"
            :disabled="store.busy"
            @click="store.resetCorruptConfig()"
          >
            备份损坏配置并重置
          </button>
          <button v-if="store.real" class="stage-play" :disabled="store.busy" @click="store.initialize()">
            重试初始化
          </button>
        </div>
      </template>
    </section>
  </main>
</template>
<style scoped>
.home-stage {
  --edge: clamp(24px, 3.3vw, 58px);
  --play-height: clamp(50px, 7vh, 64px);
  position: absolute;
  inset: 0 0 0 var(--rail-width);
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
.stage-shade {
  background:
    linear-gradient(0deg, #070b17eb 0%, #09102096 18%, transparent 48%),
    linear-gradient(90deg, #070c1c52, transparent 52%);
}
.stage-content,
.welcome {
  position: absolute;
  inset: 64px 0 0;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  padding: 0 var(--edge) clamp(24px, 5vh, 60px);
  overflow: auto;
}
.stage-info {
  width: clamp(308px, 30vw, 405px);
  flex-shrink: 0;
  text-shadow: 0 2px 12px #06091eab;
}
.stage-title {
  font-family: var(--font-display);
  font-weight: 700;
  font-size: clamp(34px, 4vw, 64px);
  line-height: 1.23;
  letter-spacing: 0.06em;
  overflow: auto;
  max-height: 3.75em;
  overflow-wrap: anywhere;
  text-wrap: balance;
  text-shadow: 0 3px 16px #000a;
}
.stage-subtitle {
  font-size: var(--font-body);
  color: var(--stage-text);
  margin-top: 7px;
  overflow: auto;
  max-height: 4.5em;
  overflow-wrap: anywhere;
}
.session-card {
  margin-top: 22px;
  padding: 0 19px 13px;
  background: rgb(19 24 38 / 82%);
  border-radius: 16px;
  backdrop-filter: blur(20px);
  text-shadow: none;
  box-shadow: 0 10px 30px #0308162b;
}
.session-card header,
.info-row,
.last-node,
.stage-actions,
.quick,
.quick button,
.stage-play,
.stage-ghost,
.edit-pack,
.live-actions,
.live-actions button,
.live-actions > span,
.description button {
  display: flex;
  align-items: center;
  gap: 9px;
}
.session-card header {
  border-bottom: 1px solid #ffffff26;
  gap: 22px;
  margin-bottom: 8px;
}
.session-card header button {
  height: 48px;
  border-bottom: 2px solid transparent;
  font-size: calc(var(--font-body) + 1px);
  color: var(--stage-muted);
}
.session-card header button[aria-pressed='true'] {
  font-weight: 650;
  color: white;
  border-color: var(--lamp);
}
.session-card header span {
  font-size: 12px;
  margin-left: auto;
  color: var(--stage-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.info-row,
.last-node {
  width: 100%;
  text-align: left;
  height: 40px;
}
.info-row strong,
.last-node strong,
.quick button span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.info-row strong {
  font-size: calc(var(--font-body) + 1px);
  font-weight: 600;
  flex: 1;
}
.info-row span,
.last-node {
  font-size: calc(var(--font-body) - 1px);
  color: var(--stage-muted);
}
.info-row svg,
.last-node svg,
.quick svg {
  flex: none;
}
.info-row svg:first-child,
.last-node svg {
  color: #b7d1de;
}
.last-node {
  font-variant-numeric: tabular-nums;
  height: 36px;
  gap: 7px;
}
.last-node strong {
  font-weight: 500;
  color: var(--stage-text);
  flex: 1;
}
.info-row:hover strong,
.last-node:hover strong,
.quick button:hover,
.session-card header button:hover,
.live-actions button:hover,
.description button:hover,
.edit-pack:hover {
  color: var(--lamp);
}
.description {
  height: 116px;
  overflow: auto;
  line-height: 1.8;
  overflow-wrap: anywhere;
}
.description p:first-child:not(:only-child) {
  font-size: 13px;
  color: #b7d1de;
  margin-bottom: 6px;
}
.launch-controls {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 10px;
  min-width: 0;
  text-shadow: 0 1px 6px #020718;
}
.stage-actions {
  gap: 12px;
  justify-content: flex-end;
  max-width: 100%;
}
.stage-more,
.stage-play,
.stage-ghost {
  height: var(--play-height);
  border-radius: 40px;
  transition:
    filter 0.16s,
    background-color 0.16s,
    transform 0.16s;
}
.stage-more,
.stage-ghost,
.stage-play.stop {
  background: rgb(20 24 37 / 84%);
  color: var(--stage-text);
}
.stage-more {
  display: grid;
  place-items: center;
  width: var(--play-height);
  flex: none;
}
.stage-play,
.stage-ghost {
  font-size: clamp(18px, 1.7vw, 23px);
  font-weight: 700;
  justify-content: center;
  padding-inline: 22px;
  white-space: nowrap;
}
.stage-play {
  width: clamp(228px, 21vw, 336px);
  background: linear-gradient(114deg, #10c5d0, #67e8df 58%, #29d8cb);
  color: var(--lamp-ink);
}
.stage-play.stop.compact {
  width: auto;
  font-size: 14px;
  padding-inline: 17px;
}
.stage-ghost {
  font-size: 15px;
}
.stage-more:hover,
.stage-play.stop:enabled:hover,
.stage-ghost:enabled:hover {
  background: #373f51;
}
.stage-play:hover:enabled {
  transform: translateY(-1px);
  filter: brightness(1.1);
}
.stage-issues {
  max-width: 360px;
  font-size: 13px;
  text-align: right;
  max-height: 18vh;
  overflow: auto;
  overflow-wrap: anywhere;
  color: #ffe0b0;
  line-height: 1.6;
}
.edit-pack,
.quick,
.live-actions {
  font-size: var(--font-body);
}
.edit-pack {
  padding: 5px 7px;
  text-shadow: inherit;
}
.quick {
  color: var(--stage-muted);
  gap: 0;
  max-width: 100%;
  font-size: calc(var(--font-body) - 1px);
}
.quick button {
  padding: 4px 9px;
  min-width: 0;
  text-shadow: inherit;
}
.quick button:last-child {
  flex: none;
}
.quick button + button:before {
  content: '';
  height: 13px;
  width: 1px;
  background: #ffffff52;
  margin-right: 9px;
}
.warn {
  color: #ffce92;
}
.live-actions {
  gap: 16px;
  padding: 4px 6px;
}
.live-actions button {
  text-shadow: inherit;
}
.live-actions > span {
  color: #b9f0cf;
}
.welcome {
  flex-direction: column;
  justify-content: flex-end;
  align-items: flex-start;
  padding-bottom: 9vh;
  gap: 16px;
  text-shadow: 0 2px 12px #0c0e1a;
}
.welcome .stage-actions {
  margin-top: 12px;
  flex-wrap: wrap;
  justify-content: flex-start;
}
@media (max-width: 1000px) {
  .stage-info {
    width: 292px;
  }
  .stage-play {
    width: 208px;
  }
  .stage-actions {
    gap: 8px;
  }
  .stage-play.stop.compact {
    position: absolute;
    right: var(--edge);
    top: 12px;
    height: 40px;
  }
  .large-text .session-card {
    padding-inline: 12px;
  }
}
@media (max-width: 750px), (max-height: 515px) {
  .stage-content,
  .welcome {
    flex-direction: column;
    align-items: stretch;
    justify-content: safe flex-end;
    padding: 16px;
    gap: 14px;
  }
  .stage-info {
    width: min(360px, 100%);
  }
  .launch-controls {
    align-items: flex-start;
  }
  .stage-issues {
    text-align: left;
  }
  .session-card {
    margin-top: 12px;
  }
  .stage-actions {
    flex-wrap: wrap;
    justify-content: flex-start;
  }
  .stage-play.stop.compact {
    position: static;
  }
  .stage-play {
    width: auto;
    min-width: 172px;
  }
  .stage-title {
    font-size: 30px;
  }
  .quick button {
    padding: 4px;
  }
  .stage-ghost {
    font-size: 14px;
  }
}
</style>
