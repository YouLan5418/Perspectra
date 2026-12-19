<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { packagePath } from '../import-path.ts'
import { FolderOpen, FileArchive } from '@lucide/vue'
import { useLauncherStore } from '../stores/launcher.ts'
import { choosePackageZip, choosePackageDirectory, chooseStoryFile } from '../services/desktop.ts'
import { Button } from './ui/button/index.ts'
import DialogFrame from './DialogFrame.vue'
const props = defineProps<{ open: boolean; mode: 'package' | 'story' }>()
const emit = defineEmits<{ close: [] }>()
const store = useLauncherStore()
const path = ref(''),
  error = ref(''),
  name = ref('从朋友的故事继续')
const source = computed(() => (props.mode === 'story' ? path.value : packagePath(path.value)))
const importing = ref(false)
const invalid = computed(() => props.mode === 'package' && !!path.value.trim() && !source.value)
watch(path, () => {
  error.value = ''
})
watch(
  () => props.open,
  open => {
    if (open) {
      path.value = ''
      error.value = ''
      name.value = '从朋友的故事继续'
    }
  },
  { immediate: true },
)
async function choose(zip = false) {
  try {
    const chosen = await (props.mode === 'story'
      ? chooseStoryFile()
      : zip
        ? choosePackageZip()
        : choosePackageDirectory())
    if (chosen) {
      path.value = chosen
      error.value = ''
    }
  } catch {
    error.value = '文件选择失败，请重试。'
  }
}
async function load() {
  if (!source.value || !store.real || store.busy || importing.value || (props.mode === 'story' && !name.value.trim()))
    return
  importing.value = true
  error.value = ''
  try {
    const ok =
      props.mode === 'story'
        ? await store.importStory(source.value, name.value.trim())
        : await store.loadRealPackage(source.value)
    if (ok) emit('close')
    else if (store.noticeError) {
      error.value = store.notice
      store.notice = ''
    }
  } finally {
    importing.value = false
  }
}
</script>
<template>
  <DialogFrame
    :open="open"
    :title="mode === 'story' ? '导入存档' : '导入世界包'"
    :description="
      mode === 'story'
        ? '导入完整节点为新的独立实例；已有故事保持原样。'
        : '从本机选择目录或 ZIP 文件，也可以直接粘贴完整路径。'
    "
    @close="!importing && emit('close')"
  >
    <div class="sources">
      <Button variant="outline" class="file-picker" :disabled="!store.real || store.busy" @click="choose()"
        ><FolderOpen :size="18" />{{ mode === 'story' ? '选择故事节点文件' : '选择世界包目录' }}</Button
      >
      <Button v-if="mode === 'package'" variant="outline" :disabled="!store.real || store.busy" @click="choose(true)"
        ><FileArchive :size="18" />选择 ZIP 文件</Button
      >
    </div>
    <div class="form-field" v-if="mode === 'package'">
      <label for="package-path">世界包路径</label>
      <input
        id="package-path"
        v-model="path"
        placeholder="粘贴目录或 ZIP 文件的完整路径"
        :disabled="!store.real || importing"
        :aria-invalid="invalid || undefined"
        autocomplete="off"
        spellcheck="false"
        @keydown.enter.prevent="load"
      />
      <small v-if="invalid" class="validation-issue">请使用完整路径，例如 D:\Worlds\demo。</small>
    </div>
    <p v-else-if="path" class="muted">{{ path }}</p>
    <div v-if="mode === 'story'" class="form-field">
      <label for="import-story-name">新实例名称</label><input id="import-story-name" v-model="name" maxlength="80" />
      <p class="muted">
        对应游戏：{{
          store.selectedPackage?.title
        }}。需要内容完全相同的游戏包；首次开始恢复节点当时的记忆，不额外调用模型整理。没有长期档案的节点使用授权原始经历。
      </p>
    </div>
    <p v-if="error" class="validation-issue" role="alert">{{ error }}</p>
    <p class="inline-info">
      {{
        !store.real
          ? '浏览器仅作 Mock 预览；请启动桌面版操作真实文件。'
          : mode === 'story'
            ? '分享文件不携带游戏包与模型设置。你将使用本机模型配置继续。'
            : '目录包会留在原处，ZIP 会解压到启动器数据目录。包内需包含 worldpack.source.json。'
      }}
    </p>
    <div class="dialog-actions">
      <Button variant="outline" :disabled="importing" @click="emit('close')">取消</Button
      ><Button
        :disabled="
          !source ||
          !store.real ||
          store.busy ||
          importing ||
          (mode === 'story' && (!name.trim() || store.core.state === 'running'))
        "
        @click="load"
        >{{ importing ? '正在校验…' : mode === 'story' ? '导入为新实例' : '校验并导入' }}</Button
      >
    </div>
  </DialogFrame>
</template>
<style scoped>
.sources {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}
.sources > button {
  flex: 1;
  min-height: 50px;
  justify-content: center;
}
.sources > button.file-picker {
  height: auto;
  border-style: solid;
}
.validation-issue {
  overflow-wrap: anywhere;
}
</style>
