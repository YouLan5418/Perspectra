<script setup lang="ts">
import { FocusScope } from 'reka-ui'
import { computed, nextTick, onMounted, provide, ref, watch } from 'vue'
import { version } from '../../package.json'
import {
  X,
  Layers,
  GitBranch,
  Cpu,
  Users,
  ShieldCheck,
  SlidersHorizontal,
  Cable,
  ScanSearch,
  Palette,
  BookOpen,
  Blocks,
  FolderOpen,
  Info,
  ChevronLeft,
} from '@lucide/vue'
import { useLauncherStore, type SessionSection } from '../stores/launcher.ts'
import { chooseDataDirectory, dataLocation, type DataLocation } from '../services/desktop.ts'
import { Button } from './ui/button/index.ts'
import ConfirmAction from './ConfirmAction.vue'
import ModelSettingsDialog from './ModelSettingsDialog.vue'
import EmbeddingSettings from './EmbeddingSettings.vue'
import PluginSettingsPage from './PluginSettingsPage.vue'
import SessionSettings from './SessionSettings.vue'

const props = defineProps<{ initial?: SessionSection | 'connections' | 'latest' }>()
const emit = defineEmits<{ close: [] }>()
provide('launcher-embedded', true)
const store = useLauncherStore()
const confirmation = ref<InstanceType<typeof ConfirmAction>>()
const session = ref<InstanceType<typeof SessionSettings>>()
const pane = ref<HTMLElement>()
const themes = [
  { id: 'system', label: '跟随系统' },
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' },
] as const
const categories = [
  { id: 'connections', label: '模型接口', icon: Cable },
  { id: 'embeddings', label: '嵌入模型', icon: ScanSearch },
  { id: 'appearance', label: '外观', icon: Palette },
  { id: 'reading', label: '阅读、声音与记忆', icon: BookOpen },
  { id: 'plugins', label: '插件', icon: Blocks },
  { id: 'data', label: '数据位置', icon: FolderOpen },
  { id: 'about', label: '关于', icon: Info },
] as const
type Category = (typeof categories)[number]['id'] | SessionSection
const icons = {
  instances: Layers,
  story: GitBranch,
  model: Cpu,
  preset: Users,
  frontend: ShieldCheck,
  play: SlidersHorizontal,
}
const localRows = computed(() => [
  {
    id: 'instances' as const,
    label: '游玩档案',
    disabled: false,
    summary: '切换档案、新建档案、备份与恢复',
    group: '游玩进度',
  },
  ...store.drawerRows.map(row => ({
    ...row,
    label: row.id === 'story' ? '进度与存档' : row.label,
    disabled: !store.currentInstance && ['story', 'model', 'preset', 'frontend'].includes(row.id),
  })),
])
const showLatest = ref(props.initial === 'latest')
const category = ref<Category>(props.initial === 'latest' ? 'story' : (props.initial ?? 'connections'))
const sessionPage = ref<SessionSection>()
const globalPage = computed(() => categories.find(item => item.id === category.value))
const returnToModel = computed(() => category.value === 'connections' && sessionPage.value === 'model')
const draftName = computed(() => localRows.value.find(item => item.id === sessionPage.value)?.label ?? '设置')
const scrollTop = () => pane.value?.scrollTo(0, 0)
watch(
  category,
  async id => {
    if (id !== 'story') showLatest.value = false
    if (id in icons) sessionPage.value = id as SessionSection
    await nextTick()
    scrollTop()
    pane.value
      ?.closest('.settings-window')
      ?.querySelector('.settings-nav [aria-current]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  },
  { immediate: true },
)
watch(
  () => [store.selectedPackageId, store.selectedInstanceId] as const,
  ([pack, id], [oldPack, oldId]) => {
    if (pack === oldPack && id === oldId) return
    // 实例相关的草稿绝不能带到另一个实例。
    sessionPage.value = undefined
    if (!globalPage.value) category.value = store.selectedPackage ? 'instances' : 'connections'
    if (category.value === 'instances') sessionPage.value = 'instances'
  },
)
async function navigate(id: Category) {
  if (store.busy || saving.value) return
  if (id === category.value) {
    if (!globalPage.value) session.value?.back()
    return
  }
  if (
    id in icons &&
    id !== sessionPage.value &&
    session.value?.dirty &&
    !(await confirmation.value?.ask(draftName.value + '有未保存的修改。切换页面后这些内容会丢失。'))
  )
    return
  category.value = id
}

const connectionEditor = ref<InstanceType<typeof ModelSettingsDialog>>()
const location = ref<DataLocation | null>(null)
const error = ref(''),
  saving = ref(false)
onMounted(async () => {
  store.resetPreferencesDraft()
  if (store.real) {
    try {
      location.value = await dataLocation()
    } catch (e) {
      error.value = typeof e === 'string' ? e : '读取数据位置失败。'
    }
  }
})
async function chooseDirectory() {
  try {
    const path = await chooseDataDirectory()
    if (!path) return
    saving.value = true
    error.value = ''
    location.value = await dataLocation('data-location-save', { directory: path })
  } catch (e) {
    error.value = typeof e === 'string' ? e : '更改数据位置失败。'
  } finally {
    saving.value = false
  }
}
async function openFolder(folder: 'root' | 'instances') {
  try {
    await dataLocation('data-folder-open', { folder })
    error.value = ''
  } catch (e) {
    error.value = typeof e === 'string' ? e : '打开文件夹失败。'
  }
}
async function apply(close: boolean) {
  if (close && connectionEditor.value?.dirty) {
    category.value = 'connections'
    return
  }
  error.value = ''
  try {
    if ((await store.applyPreferences()) && close) emit('close')
  } catch (e) {
    error.value = e instanceof Error ? e.message : '设置无效。'
  }
}
async function cancel() {
  if (saving.value || store.busy) return
  const message = [
    connectionEditor.value?.dirty && '模型连接',
    store.preferencesDirty && '偏好设置',
    session.value?.dirty && draftName.value,
  ]
    .filter(Boolean)
    .join('和')
  if (message && !(await confirmation.value?.ask(message + '有未保存的修改。关闭设置后这些内容会丢失。'))) return
  store.resetPreferencesDraft()
  emit('close')
}
function onEscape(e: KeyboardEvent) {
  if (e.isComposing || e.defaultPrevented || store.busy || store.bundlePrompt) return
  e.preventDefault()
  if (category.value === 'connections' && connectionEditor.value?.editing) connectionEditor.value.cancelEdit()
  else if (returnToModel.value) void navigate('model')
  else if (!globalPage.value && session.value?.transfer) session.value.back()
  else void cancel()
}
</script>
<template>
  <FocusScope as-child loop :trapped="!store.bundlePrompt">
    <div class="settings-scrim" @click.self="cancel" @keydown.esc.stop="onEscape">
      <ConfirmAction ref="confirmation" />
      <section class="settings-window" role="dialog" aria-modal="true" aria-label="设置">
        <button class="settings-close" aria-label="关闭设置" :disabled="store.busy || saving" @click="cancel">
          <X :size="20" />
        </button>
        <nav class="settings-nav" aria-label="设置分类">
          <h1>设置</h1>
          <div v-if="store.selectedPackage" class="scopes" role="group" aria-label="设置范围">
            <button :aria-pressed="!globalPage" @click="navigate(sessionPage ?? 'instances')">
              当前作品<span v-if="session?.dirty && globalPage" class="draft-dot" aria-label="未保存"></span>
            </button>
            <button :aria-pressed="!!globalPage" @click="navigate(globalPage?.id ?? 'connections')">
              全局设置<span
                v-if="!globalPage && (connectionEditor?.dirty || store.preferencesDirty)"
                class="draft-dot"
                aria-label="未保存"
              ></span>
            </button>
          </div>
          <div v-if="!globalPage && store.selectedPackage" class="settings-menu">
            <div class="nav-context">
              <img v-if="store.selectedPackage.cover" :src="store.selectedPackage.cover" alt="" />
              <span v-else class="nav-context-badge">{{ store.selectedPackage.title.slice(0, 1) }}</span>
              <div class="nav-context-copy">
                <strong>{{ store.selectedPackage.title }}</strong>
                <small>{{
                  category === 'play'
                    ? '全部档案 · 作品级'
                    : store.currentInstance
                      ? '当前档案 · ' + store.currentInstance.name
                      : '尚未新建档案'
                }}</small>
              </div>
            </div>
            <template v-for="(item, index) in localRows" :key="item.id">
              <h3 v-if="item.group !== localRows[index - 1]?.group">{{ item.group }}</h3>
              <button
                :aria-current="category === item.id ? 'page' : undefined"
                :disabled="item.disabled"
                :title="item.disabled && !store.currentInstance ? '请先新建档案' : item.summary"
                @click="navigate(item.id)"
              >
                <component :is="icons[item.id]" :size="17" />{{ item.label }}
                <span
                  v-if="item.id === 'model' && store.currentRealInstance?.brokenConnection"
                  class="nav-pill warn"
                  aria-label="连接失效"
                  >需修复</span
                >
                <span
                  v-else-if="item.id === sessionPage && session?.dirty"
                  class="draft-dot"
                  aria-label="未保存"
                ></span>
              </button>
            </template>
          </div>
          <div v-else class="settings-menu">
            <h3>适用于所有作品</h3>
            <button
              v-for="item in categories"
              :key="item.id"
              :aria-current="category === item.id ? 'page' : undefined"
              @click="navigate(item.id)"
            >
              <component :is="item.icon" :size="17" />{{ item.label }}
              <span
                v-if="item.id === 'connections' && connectionEditor?.dirty"
                aria-label="未保存"
                class="draft-dot"
              ></span>
              <span v-else-if="item.id === 'connections' && store.connections.length" class="nav-pill">{{
                store.connections.length
              }}</span>
            </button>
          </div>
        </nav>
        <div class="settings-main">
          <div ref="pane" class="settings-pane">
            <SessionSettings
              v-if="sessionPage && store.selectedPackage"
              v-show="!globalPage"
              ref="session"
              :key="store.selectedInstanceId"
              :section="sessionPage"
              :show-latest="showLatest"
              @navigate="navigate"
              @scroll-top="scrollTop"
              @return-home="cancel"
            />
            <template v-if="globalPage && !['connections', 'embeddings', 'plugins'].includes(category)">
              <h2>{{ globalPage.label }}</h2>
            </template>
            <p
              v-if="store.running && ['connections', 'embeddings', 'reading', 'plugins'].includes(category)"
              class="settings-running"
              role="status"
            >
              游戏运行中，这里的修改将在下次启动游戏时生效。
            </p>
            <div v-show="category === 'connections'" class="connections">
              <button
                v-if="returnToModel && !connectionEditor?.editing"
                class="return-model"
                @click="navigate('model')"
              >
                <ChevronLeft :size="15" />返回档案模型配置
              </button>
              <ModelSettingsDialog ref="connectionEditor" :open="true" @close="cancel" />
            </div>
            <template v-if="category === 'embeddings'">
              <EmbeddingSettings @connections="navigate('connections')" />
            </template>
            <template v-else-if="category === 'appearance'">
              <section class="settings-block">
                <h4>主题</h4>
                <div class="themes" role="radiogroup" aria-label="主题">
                  <label v-for="item in themes" :key="item.id">
                    <span class="sample" :class="item.id" aria-hidden="true"><i></i></span>
                    <span
                      ><input
                        type="radio"
                        name="launcher-theme"
                        v-model="store.preferencesDraft.theme"
                        :value="item.id"
                      />{{ item.label }}</span
                    >
                  </label>
                </div>
              </section>
              <section class="settings-block">
                <h4>启动器文字</h4>
                <label class="checkbox-row"
                  ><input v-model="store.preferencesDraft.largeText" type="checkbox" />使用较大文字</label
                >
                <p class="muted">应用后立即生效。游戏对话的字号和行距可在「阅读、声音与记忆」中单独调整。</p>
              </section>
            </template>
            <template v-else-if="category === 'reading'">
              <section class="settings-block">
                <h4>角色记忆</h4>
                <label class="checkbox-row"
                  ><input
                    v-model="store.preferencesDraft.memoryNone"
                    type="checkbox"
                  />不使用长期记忆（轻量模式）</label
                >
                <p class="muted">
                  下次启动时对全部档案生效。开启后角色仅使用近期经历，已有长期记忆数据保留；正常对话仍需配置模型。
                </p>
              </section>
              <section class="settings-block">
                <h4>默认前端阅读偏好</h4>
                <p class="muted">作用于下次启动的官方游戏前端。社区前端可自行选择是否采用。</p>
                <div class="settings-grid">
                  <div class="form-field">
                    <label for="reading-font">对话字号（14–28）</label
                    ><input
                      id="reading-font"
                      v-model.number="store.preferencesDraft.reading.fontSize"
                      type="number"
                      min="14"
                      max="28"
                      step="1"
                    />
                  </div>
                  <div class="form-field">
                    <label for="reading-line-height">对话行距（1.4–2.4）</label
                    ><input
                      id="reading-line-height"
                      v-model.number="store.preferencesDraft.reading.lineHeight"
                      type="number"
                      min="1.4"
                      max="2.4"
                      step="0.1"
                    />
                  </div>
                </div>
                <label class="checkbox-row"
                  ><input
                    v-model="store.preferencesDraft.reading.autoFollow"
                    type="checkbox"
                  />靠近底部时自动跟随最新对话</label
                >
              </section>
              <section class="settings-block">
                <h4>声音偏好</h4>
                <p class="muted">
                  下次启动游戏时生效。官方舞台安装对应插件后支持角色语音与背景音乐，首次点击页面后开始播放。
                </p>
                <div class="form-field">
                  <label for="audio-volume">音量（0–100）</label
                  ><input
                    id="audio-volume"
                    v-model.number="store.preferencesDraft.audio.volume"
                    type="number"
                    min="0"
                    max="100"
                    step="1"
                  />
                </div>
                <label class="checkbox-row"
                  ><input v-model="store.preferencesDraft.audio.muted" type="checkbox" />静音</label
                >
                <label class="checkbox-row"
                  ><input v-model="store.preferencesDraft.audio.voiceEnabled" type="checkbox" />启用语音朗读</label
                >
              </section>
            </template>
            <template v-else-if="category === 'plugins'">
              <PluginSettingsPage />
            </template>
            <template v-else-if="category === 'data'">
              <div class="settings-section">
                <div class="form-field">
                  <label for="data-directory">当前数据根目录</label
                  ><input id="data-directory" :value="store.dataDirectory || '浏览器预览不保存实际档案数据'" readonly />
                </div>
                <div class="settings-folder-actions">
                  <Button variant="outline" :disabled="!store.real" @click="openFolder('root')">打开文件夹</Button
                  ><Button
                    variant="outline"
                    :disabled="
                      !store.real ||
                      !location ||
                      location.locked ||
                      store.busy ||
                      saving ||
                      store.core.state === 'running'
                    "
                    @click="chooseDirectory"
                    >更改数据目录</Button
                  >
                </div>
                <p v-if="location && location.next !== location.current" class="inline-info" role="status">
                  重启后切换到：{{ location.next
                  }}<br />目录选择已保存；旧目录保留，不自动迁移存档。当前游戏仍使用上方目录。重新选择当前目录可取消切换。
                </p>
                <p v-if="location?.locked" class="muted">
                  数据目录由 PERSPECTRA_LAUNCHER_DATA_DIR 指定，请修改环境变量后重启。
                </p>
                <p class="muted">
                  选择空目录将建立新的游戏库；选择已有 Perspectra
                  数据目录可继续使用其中的档案。切换需重启，旧目录中的档案、时间线与记忆不会自动搬迁。
                </p>
              </div>
              <div class="settings-section">
                <div class="form-field">
                  <label for="instance-directory">游玩档案、存档与角色记忆（instances）</label
                  ><input
                    id="instance-directory"
                    :value="store.dataDirectory ? store.dataDirectory + '/instances' : '桌面运行时可用'"
                    readonly
                  />
                </div>
                <Button variant="outline" :disabled="!store.real" @click="openFolder('instances')"
                  >打开档案文件夹</Button
                >
                <p class="muted">
                  启动器配置：根目录中的 launcher.json。预设：preset-settings.json 与
                  preset-library.json。目录包保留在原位置，ZIP 解压副本保存在 imported-packs 中。
                </p>
              </div>
            </template>
            <template v-else-if="category === 'about'">
              <h3 class="settings-title">Perspectra {{ version }}</h3>
              <p class="muted">
                以 AI 角色为核心的半开放式游戏运行平台原型。{{ store.real ? '本机 · 独立档案' : '浏览器预览' }}
              </p>
            </template>
            <p v-if="error && globalPage" role="alert">{{ error }}</p>
          </div>
          <footer
            class="settings-foot"
            v-if="
              (globalPage && !(category === 'connections' && connectionEditor?.editing)) ||
              (!globalPage && (connectionEditor?.dirty || store.preferencesDirty))
            "
          >
            <span class="muted">{{
              store.preferencesDirty ? '偏好设置尚未应用' : connectionEditor?.dirty ? '模型连接尚未保存' : ''
            }}</span>
            <Button v-if="connectionEditor?.dirty" variant="outline" @click="navigate('connections')"
              >返回编辑连接</Button
            >
            <template v-if="store.preferencesDirty">
              <Button variant="outline" @click="cancel">取消</Button>
              <Button variant="outline" :disabled="store.busy" @click="apply(false)">应用</Button>
              <Button v-if="!connectionEditor?.dirty && !session?.dirty" :disabled="store.busy" @click="apply(true)"
                >保存并关闭</Button
              >
            </template>
            <Button
              v-else-if="!connectionEditor?.dirty && !session?.dirty"
              :disabled="store.busy || saving"
              @click="cancel"
              >完成</Button
            >
          </footer>
        </div>
      </section>
    </div>
  </FocusScope>
</template>
<style scoped>
.settings-scrim {
  position: absolute;
  inset: 0;
  z-index: 40;
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  place-items: center;
  background: rgb(5 8 17 / 60%);
  padding: clamp(18px, 5vh, 60px) clamp(18px, 5vw, 85px);
}
.settings-window {
  position: relative;
  display: grid;
  grid-template-columns: clamp(190px, 19vw, 232px) minmax(0, 1fr);
  width: min(1072px, 100%);
  height: min(724px, 100%);
  grid-template-rows: minmax(0, 1fr);
  overflow: hidden;
  background: var(--background);
  color: var(--foreground);
  border-radius: 22px;
  box-shadow: var(--shadow);
  animation: settings-in 0.2s cubic-bezier(0.16, 1, 0.3, 1);
}
@keyframes settings-in {
  from {
    opacity: 0.55;
    transform: translateY(9px) scale(0.99);
  }
}
.settings-close {
  position: absolute;
  right: 14px;
  top: 14px;
  z-index: 3;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--background);
  color: var(--muted-foreground);
  display: grid;
  place-items: center;
}
.settings-close:hover {
  background: var(--secondary);
  color: var(--foreground);
}
.settings-nav {
  display: flex;
  flex-direction: column;
  background: var(--sidebar);
  padding: 24px 0 14px;
}
.settings-nav h1 {
  font-weight: 700;
  font-size: 23px;
  margin: 0 30px 10px;
}
.settings-menu {
  overflow: auto;
  padding: 0 14px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.settings-nav h3 {
  font-size: 12px;
  color: var(--muted-foreground);
  font-weight: 500;
  margin: 10px 14px 5px;
}
.settings-nav button {
  display: flex;
  align-items: center;
  min-height: clamp(34px, 4.8vh, 40px);
  padding: 6px 13px;
  gap: 12px;
  flex: none;
  white-space: nowrap;
  text-align: left;
  border-radius: 8px;
  color: var(--muted-foreground);
  font-size: var(--font-body);
}
.settings-nav button:hover:enabled {
  color: var(--foreground);
  background: var(--secondary);
}
.settings-nav button[aria-current] {
  color: var(--foreground);
  background: var(--secondary);
  font-weight: 650;
}
.settings-nav button[aria-current] svg {
  color: var(--primary);
}
.settings-nav button svg {
  flex-shrink: 0;
}
.draft-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--primary);
  margin-left: auto;
}
.nav-context {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 4px 2px 6px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--card-bg);
  border: 1px solid var(--border);
  min-width: 0;
}
.nav-context img,
.nav-context-badge {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  object-fit: cover;
  flex: none;
  background: var(--secondary);
  color: var(--primary);
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 13px;
}
.nav-context-copy {
  display: grid;
  min-width: 0;
  gap: 1px;
}
.nav-context-copy strong,
.nav-context-copy small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nav-context-copy strong {
  font-size: 12px;
  font-weight: 650;
  color: var(--foreground);
}
.nav-context-copy small {
  font-size: 11px;
  color: var(--muted-foreground);
}
.nav-pill {
  margin-left: auto;
  flex: none;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  padding: 1px 7px;
  border-radius: 9999px;
  background: var(--card-bg);
  color: var(--muted-foreground);
}
.nav-pill.warn {
  background: var(--danger-bg);
  color: var(--danger);
  font-weight: 600;
}
.scopes {
  display: flex;
  margin: 0 14px 6px;
  padding: 3px;
  background: var(--secondary);
  border-radius: 10px;
}
.settings-nav .scopes button {
  flex: 1;
  justify-content: center;
  font-size: calc(var(--font-body) - 1px);
  padding: 6px 2px;
  min-height: 32px;
  gap: 4px;
}
.scopes .draft-dot {
  margin: 0;
}
.settings-nav .scopes button[aria-pressed='true'] {
  background: var(--background);
  color: var(--primary);
  font-weight: 650;
}
.settings-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.settings-pane {
  flex: 1;
  min-height: 0;
  overflow: auto;
  container: pane / inline-size;
  --pane-bottom: 25px;
  padding: clamp(24px, 4.5vh, 44px) clamp(28px, 4.2vw, 60px) var(--pane-bottom);
  scroll-padding-bottom: 84px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 20px;
  overflow-wrap: anywhere;
}
.settings-pane :deep(h2) {
  font-size: calc(var(--font-body) + 6px);
  font-family: var(--font-ui);
  font-weight: 650;
  margin: 0;
  line-height: 1.45;
}
.settings-pane :deep([role='alert']) {
  color: var(--danger);
}
.settings-pane :deep(.session-settings .drawer-panel > .dialog-actions:last-child) {
  position: sticky;
  bottom: calc(-1 * var(--pane-bottom));
  z-index: 2;
  background: var(--background);
  padding-block: 12px;
}
.settings-pane :deep(.drawer-panel-head) {
  padding-right: 26px;
  display: grid;
  gap: 8px;
}
.settings-pane :deep(.muted),
.settings-pane :deep(.drawer-panel-head p) {
  font-size: calc(var(--font-body) - 1px);
}
.settings-pane :deep(.form-field input),
.settings-pane :deep(.form-field select) {
  background-color: var(--card-bg);
  min-width: 0;
}
.settings-pane :deep([data-slot='button']) {
  font-size: calc(var(--font-body) - 1px);
  border-radius: 20px;
}
.settings-pane :deep(.border[data-slot='button']) {
  border-color: var(--border-strong);
  box-shadow: none;
  background-color: var(--card-bg);
}
.settings-pane :deep(.border[data-slot='button']:hover:enabled) {
  background: var(--secondary);
}
.settings-pane :deep(.find-save) {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted-foreground);
  background: var(--card-bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 13px;
  padding: 6px 10px;
}
.settings-pane :deep(.find-save:focus-within) {
  border-color: var(--primary);
}
.settings-pane :deep(.find-save input) {
  min-width: 0;
  flex: 1;
  outline: none;
  color: var(--foreground);
}
.settings-pane :deep(.find-save input::placeholder) {
  color: var(--muted-foreground);
}
.settings-pane :deep(.plugin-page-head h3) {
  font-size: calc(var(--font-body) + 6px);
  font-weight: 650;
}
.themes {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.themes label {
  display: grid;
  gap: 12px;
  cursor: pointer;
}
.themes span:last-child {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: center;
}
.sample {
  height: 110px;
  border-radius: 12px;
  background: linear-gradient(90deg, #e8ebf0 26%, #f5f6f9 26%);
  display: block;
  border: 1px solid var(--border-strong);
  position: relative;
  overflow: hidden;
}
.sample.dark,
.sample.system::before {
  background: linear-gradient(90deg, #16171e 26%, #252630 26%);
}
.sample.system::before {
  position: absolute;
  content: '';
  inset: 0;
  clip-path: polygon(75% 0, 100% 0, 100% 100%, 25% 100%);
}
.sample::after,
.sample i {
  content: '';
  position: absolute;
  inset: 24% 12% auto 36%;
  height: 11%;
  background: #858da04d;
  border-radius: 3px;
  box-shadow: 0 20px #858da04d;
}
.sample i {
  inset: auto 12% 16% 63%;
  background: #007e87;
  box-shadow: none;
  border-radius: 12px;
}
.sample:not(.light) i {
  background: #60e3db;
}
.themes label:has(:checked) .sample {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
@container pane (max-width:460px) {
  .themes {
    gap: 8px;
    font-size: 12px;
  }
  .sample {
    height: 82px;
  }
  .themes span:last-child {
    gap: 4px;
  }
}
.settings-block {
  display: grid;
  gap: 14px;
  border-top: 1px solid var(--border);
  padding-top: 20px;
}
.settings-block h4,
.settings-title {
  font-size: calc(var(--font-body) + 2px);
  font-weight: 600;
}
.return-model {
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--primary);
  margin-bottom: 18px;
}
.settings-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
  padding: 12px 28px;
  border-top: 1px solid var(--border);
}
.settings-foot .muted {
  margin-right: auto;
}
.settings-foot button {
  border-radius: 20px;
  min-width: 78px;
}
.settings-running {
  color: var(--foreground);
  background: var(--warning-bg);
  border-radius: 8px;
  padding: 10px 12px;
  font-size: 13px;
  margin-right: 16px;
}
@media (max-height: 740px), (max-width: 960px) {
  .settings-scrim {
    padding: 14px;
  }
  .settings-window {
    grid-template-columns: 184px minmax(0, 1fr);
    border-radius: 16px;
  }
  .settings-nav {
    padding: 16px 0 8px;
  }
  .scopes {
    margin: 0 9px 4px;
  }
  .settings-nav h1 {
    font-size: 21px;
    margin: 0 22px 4px;
  }
  .settings-menu {
    padding: 0 10px;
    gap: 1px;
  }
  .settings-nav button {
    min-height: 33px;
    padding: 6px 10px;
    gap: 9px;
    font-size: calc(var(--font-body) - 1px);
  }
  .settings-nav h3 {
    margin: 9px 10px 4px;
  }
  .settings-pane {
    --pane-bottom: 20px;
    padding: var(--pane-bottom) 24px;
    gap: 14px;
  }
  .settings-close {
    right: 10px;
    top: 10px;
  }
}
@media (max-width: 710px) {
  .settings-scrim {
    padding: 6px;
  }
  .settings-window {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }
  .settings-nav {
    padding: 8px 0 6px;
  }
  .settings-menu {
    flex-direction: row;
    overflow-x: auto;
    padding: 0 8px 3px;
  }
  .settings-nav h1 {
    font-size: 17px;
    margin: 4px 16px 8px;
  }
  .scopes {
    width: min(240px, 88%);
  }
  .settings-nav h3 {
    display: none;
  }
  .settings-close {
    top: 6px;
    background: var(--sidebar);
  }
  .settings-pane {
    --pane-bottom: 16px;
    padding: var(--pane-bottom);
  }
  .settings-foot {
    padding: 8px 12px;
  }
}
</style>
