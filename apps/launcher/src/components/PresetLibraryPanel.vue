<script setup lang="ts">
import { computed, ref } from 'vue'
import { Plus, Upload, Download, Search } from '@lucide/vue'
import type { RolePreset } from '@perspectra/providers/chat/preset'
import { namedPreset, importPresets, exportPresets, type NamedPreset } from '@perspectra/providers/chat/preset-library'
import { useLauncherStore } from '../stores/launcher.ts'
import { savePresetFile } from '../services/desktop.ts'
import { Button } from './ui/button/index.ts'

const props = defineProps<{ preset: RolePreset; canApply: boolean }>()
const emit = defineEmits<{ apply: [RolePreset] }>()
const store = useLauncherStore()

const search = ref('')
const creating = ref(false)
const newName = ref('')
const renamingId = ref('')
const renameValue = ref('')
const previewId = ref('')
const removingId = ref('')
const message = ref('')
const error = ref('')
const pending = ref<NamedPreset[]>([])
const importText = ref('')
const importName = ref('')
const fileInput = ref<HTMLInputElement>()
const fileBusy = ref(false)

const library = computed(() => store.presets.library ?? [])
const entries = computed(() => {
  const q = search.value.trim().toLocaleLowerCase()
  return q ? library.value.filter(e => e.name.toLocaleLowerCase().includes(q)) : library.value
})

async function action(operation: string, data: Record<string, unknown>) {
  error.value = ''
  message.value = ''
  if (!(await store.libraryAction(operation, data))) {
    error.value = store.notice
    return false
  }
  return true
}

async function create() {
  if (!newName.value.trim()) return
  try {
    if (await action('preset-library-add', { entry: namedPreset({ name: newName.value, preset: props.preset }) })) {
      newName.value = ''
      creating.value = false
      message.value = '已将当前草稿保存到预设库。'
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '保存失败。'
  }
}

function startRename(id: string, currentName: string) {
  renamingId.value = id
  renameValue.value = currentName
  removingId.value = ''
}

async function commitRename(id: string, preset: RolePreset) {
  if (!renameValue.value.trim()) return
  try {
    if (
      await action('preset-library-update', {
        id,
        entry: namedPreset({ name: renameValue.value, preset }),
      })
    ) {
      renamingId.value = ''
      message.value = '已重命名预设。'
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '重命名失败。'
  }
}

async function overwrite(id: string, currentName: string) {
  try {
    if (
      await action('preset-library-update', {
        id,
        entry: namedPreset({ name: currentName, preset: props.preset }),
      })
    )
      message.value = `已用当前草稿覆盖「${currentName}」。`
  } catch (e) {
    error.value = e instanceof Error ? e.message : '更新失败。'
  }
}

async function remove(id: string) {
  if (await action('preset-library-remove', { id })) {
    removingId.value = ''
    if (previewId.value === id) previewId.value = ''
    message.value = '已删除库中预设，已应用的副本继续保留。'
  }
}

function apply(preset: RolePreset) {
  emit('apply', JSON.parse(JSON.stringify(preset)) as RolePreset)
}

async function readFile(event: Event) {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0]
  input.value = ''
  if (!file) return
  fileBusy.value = true
  pending.value = []
  error.value = ''
  message.value = ''
  try {
    if (file.size > 4_000_000) throw new Error('预设文件过大，请控制在 4 MB 以内。')
    importName.value = file.name.replace(/\.json$/i, '').slice(0, 80) || '导入预设'
    importText.value = await file.text()
    pending.value = importPresets(importText.value, importName.value)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '无法读取文件。'
  } finally {
    fileBusy.value = false
  }
}

async function commitImport() {
  if (await action('preset-library-import', { text: importText.value, name: importName.value })) {
    pending.value = []
    importText.value = ''
    message.value = '导入完成；同名预设已另存。'
  }
}

function cancelImport() {
  pending.value = []
  importText.value = ''
}

async function download(target: { all?: boolean; current?: boolean; item?: (typeof library.value)[number] }) {
  error.value = ''
  message.value = ''
  try {
    const values = target.current
      ? [namedPreset({ name: newName.value || '当前预设', preset: props.preset })]
      : target.all
        ? library.value
        : target.item
          ? [target.item]
          : []
    if (!values.length) return
    const filename = (target.all ? '预设库' : (values[0]?.name ?? '预设')).replace(/[<>:"/\\|?*]/g, '_') + '.json'
    if (await savePresetFile(exportPresets(values, !target.all), filename)) message.value = '已导出原生预设 JSON。'
  } catch (e) {
    error.value = e instanceof Error ? e.message : '导出失败。'
  }
}
</script>

<template>
  <section class="library-panel" aria-label="命名预设库">
    <!-- 顶部搜索与导入导出工具条 -->
    <div class="lib-toolbar">
      <label class="lib-search">
        <Search :size="15" />
        <input v-model="search" aria-label="搜索预设库" placeholder="搜索预设名称…" />
      </label>
      <div class="lib-actions">
        <Button size="sm" :disabled="store.busy" @click="creating = !creating">
          <Plus :size="14" />当前草稿存入库
        </Button>
        <input ref="fileInput" hidden type="file" accept=".json,application/json" @change="readFile" />
        <Button variant="outline" size="sm" :disabled="store.busy || fileBusy" @click="fileInput?.click()">
          <Upload :size="14" />导入
        </Button>
        <Button
          variant="outline"
          size="sm"
          :disabled="store.busy"
          title="将当前正在编辑的草稿导出为原生预设 JSON"
          @click="download({ current: true })"
        >
          <Download :size="14" />导出当前
        </Button>
        <Button
          v-if="library.length"
          variant="outline"
          size="sm"
          :disabled="store.busy"
          title="导出整个命名预设库（format + schemaVersion: 1）"
          @click="download({ all: true })"
        >
          导出整库
        </Button>
      </div>
    </div>

    <!-- 另存当前草稿为新预设的内联条 -->
    <form v-if="creating" class="lib-create-card" @submit.prevent="create">
      <input
        v-model="newName"
        maxlength="80"
        placeholder="输入新预设名称，例如：自然克制对白"
        aria-label="新预设名称"
        required
      />
      <Button type="button" variant="outline" size="sm" @click="creating = false">取消</Button>
      <Button type="submit" size="sm" :disabled="store.busy || !newName.trim()">保存到库</Button>
    </form>

    <!-- 待导入预览卡片 -->
    <div v-if="pending.length" class="lib-import-card">
      <div class="import-head">
        <strong>待导入 {{ pending.length }} 个预设</strong>
        <span class="muted">同名项将自动另存，不覆盖现有预设</span>
      </div>
      <div class="import-items">
        <div v-for="(item, index) in pending" :key="index" class="import-row">
          <span>{{ item.name }}</span>
          <span class="muted"
            >{{ item.preset.nodes?.length ?? 0 }} 节点 · {{ item.preset.textRules?.length ?? 0 }} 规则</span
          >
        </div>
      </div>
      <div class="import-ops">
        <Button variant="outline" size="sm" @click="cancelImport">取消</Button>
        <Button size="sm" :disabled="store.busy" @click="commitImport">确认加入预设库</Button>
      </div>
    </div>

    <p v-if="message" class="lib-msg ok" role="status">{{ message }}</p>
    <p v-if="error" class="lib-msg err" role="alert">{{ error }}</p>

    <!-- 预设卡片列表 -->
    <div v-if="!entries.length" class="lib-empty">
      {{
        library.length
          ? '没有匹配的预设，换个关键词试试。'
          : '预设库还是空的。可将当前编辑的预设存入库中，或导入原生预设 JSON。'
      }}
    </div>

    <div v-else class="lib-list">
      <article v-for="item in entries" :key="item.id" class="lib-card">
        <div class="lib-card-main">
          <div class="lib-copy">
            <form v-if="renamingId === item.id" class="rename-row" @submit.prevent="commitRename(item.id, item.preset)">
              <input v-model="renameValue" maxlength="80" aria-label="预设名称" required />
              <Button type="submit" size="sm" :disabled="store.busy || !renameValue.trim()">确定</Button>
              <Button type="button" variant="outline" size="sm" @click="renamingId = ''">取消</Button>
            </form>
            <div v-else class="lib-title-row">
              <strong>{{ item.name }}</strong>
              <span class="lib-pill">
                {{ item.preset.nodes?.length ?? 0 }} 节点 · {{ item.preset.textRules?.length ?? 0 }} 规则
                <template v-if="item.preset.temperature !== undefined"> · T={{ item.preset.temperature }}</template>
              </span>
            </div>
            <p v-if="item.preset.prompt" class="lib-excerpt">{{ item.preset.prompt }}</p>
          </div>
          <div class="lib-card-ops">
            <Button size="sm" :disabled="store.busy || !canApply" @click="apply(item.preset)">应用到当前</Button>
            <Button variant="outline" size="sm" @click="previewId = previewId === item.id ? '' : item.id">
              {{ previewId === item.id ? '收起' : '查看' }}
            </Button>
            <Button
              variant="outline"
              size="sm"
              :disabled="store.busy"
              title="用当前正在编辑的草稿覆盖此预设"
              @click="overwrite(item.id, item.name)"
            >
              覆盖
            </Button>
            <Button variant="outline" size="sm" :disabled="store.busy" @click="startRename(item.id, item.name)">
              重命名
            </Button>
            <Button variant="outline" size="sm" :disabled="store.busy" @click="download({ item })">导出</Button>
            <Button
              variant="outline"
              size="sm"
              :disabled="store.busy"
              @click="removingId = removingId === item.id ? '' : item.id"
            >
              删除
            </Button>
          </div>
        </div>

        <div v-if="removingId === item.id" class="lib-confirm">
          <span>确认删除「{{ item.name }}」？已应用到档案的副本将继续保留。</span>
          <div class="confirm-ops">
            <Button variant="outline" size="sm" @click="removingId = ''">取消</Button>
            <Button size="sm" :disabled="store.busy" @click="remove(item.id)">确认删除</Button>
          </div>
        </div>

        <pre v-if="previewId === item.id" class="lib-json">{{ JSON.stringify(item.preset, null, 2) }}</pre>
      </article>
    </div>
  </section>
</template>

<style scoped>
.library-panel {
  display: grid;
  gap: 12px;
}
.lib-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
}
.lib-search {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 180px;
  min-width: 0;
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--card-bg);
  color: var(--muted-foreground);
}
.lib-search:focus-within {
  border-color: var(--primary);
}
.lib-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--foreground);
  font-size: 13px;
}
.lib-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.lib-create-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid var(--selected-border);
  background: var(--card-bg);
}
.lib-create-card input,
.rename-row input {
  flex: 1 1 180px;
  min-width: 0;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--background);
  color: var(--foreground);
  font-size: 13px;
}
.lib-import-card {
  display: grid;
  gap: 10px;
  padding: 14px;
  border-radius: 12px;
  border: 1px solid var(--selected-border);
  background: var(--card-bg);
}
.import-head,
.import-row,
.import-ops,
.lib-confirm,
.confirm-ops,
.rename-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.import-items {
  display: grid;
  gap: 4px;
  font-size: 13px;
}
.import-ops,
.confirm-ops {
  justify-content: flex-end;
}
.lib-msg {
  margin: 0;
  font-size: 12px;
}
.lib-msg.ok {
  color: var(--success);
}
.lib-msg.err {
  color: var(--danger);
}
.lib-empty {
  padding: 22px 16px;
  border-radius: 14px;
  border: 1px dashed var(--border-strong);
  background: var(--card-bg);
  text-align: center;
  font-size: 13px;
  color: var(--muted-foreground);
}
.lib-list {
  display: grid;
  gap: 10px;
}
.lib-card {
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--card-bg);
  overflow: hidden;
}
.lib-card-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  padding: 13px 15px;
}
.lib-copy {
  display: grid;
  gap: 4px;
  min-width: 0;
  flex: 1 1 200px;
}
.lib-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}
.lib-title-row strong {
  font-size: 14px;
  font-weight: 600;
}
.lib-pill {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--secondary);
  color: var(--muted-foreground);
}
.lib-excerpt {
  margin: 0;
  font-size: 12px;
  color: var(--muted-foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lib-card-ops {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.lib-confirm {
  padding: 10px 15px;
  border-top: 1px solid var(--border);
  background: var(--danger-bg);
  font-size: 12px;
  color: var(--danger);
}
.lib-json {
  margin: 0;
  padding: 12px 15px;
  border-top: 1px solid var(--border);
  background: var(--muted);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 240px;
  overflow: auto;
}
</style>
