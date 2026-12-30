<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { packagePath } from '../import-path.ts'
import { FolderOpen, FileArchive } from '@lucide/vue'
import { useLauncherStore } from '../stores/launcher.ts'
import { choosePackageZip, choosePackageDirectory, chooseStoryFile } from '../services/desktop.ts'
import { Button } from './ui/button/index.ts'
import DialogFrame from './DialogFrame.vue'
const props = defineProps<{ open: boolean; mode: 'package' | 'story' }>()
const emit = defineEmits<{ close: []; imported: [] }>()
const store = useLauncherStore()
const path = ref(''),
  error = ref(''),
  name = ref('导入的档案')
const source = computed(() => (props.mode === 'story' ? path.value : packagePath(path.value)))
const importing = ref(false)
const loadedId = ref('')
const wrongFile = computed(() => props.mode === 'package' && /\.perspectra-story["']?$/i.test(path.value.trim()))
const invalid = computed(() => props.mode === 'package' && !!path.value.trim() && !source.value)
watch(path, () => {
  error.value = ''
})
watch(
  () => props.open,
  open => {
    if (open) {
      loadedId.value = ''
      path.value = ''
      error.value = ''
      name.value = '导入的档案'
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
  if (
    !source.value ||
    wrongFile.value ||
    !store.real ||
    store.busy ||
    importing.value ||
    (props.mode === 'story' && !name.value.trim())
  )
    return
  importing.value = true
  error.value = ''
  try {
    if (props.mode === 'story') {
      if (await store.importStory(source.value, name.value.trim())) return emit('close')
    } else {
      const retry = !!loadedId.value
      if (!retry && (await store.loadRealPackage(source.value))) loadedId.value = store.selectedPackageId
      if (loadedId.value && (await store.ensureFirstGame(loadedId.value, retry))) return emit('imported')
    }
    if (store.noticeError) {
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
    :title="
      mode === 'story' ? '导入存档' : loadedId ? (importing ? '正在准备初始档案' : '未能创建初始档案') : '导入世界包'
    "
    :description="
      mode === 'story'
        ? '从保存点文件创建独立的游玩档案，已有进度不受影响。'
        : loadedId
          ? importing
            ? '世界包已导入，正在创建初始档案「第一次游玩」…'
            : '世界包已导入，但未能创建初始档案「第一次游玩」。可直接重试，无需重新导入文件。'
          : '从本机选择目录或 ZIP 文件，也可以直接粘贴完整路径。'
    "
    @close="!importing && emit('close')"
  >
    <div v-if="!loadedId" class="sources">
      <Button variant="outline" class="file-picker" :disabled="!store.real || store.busy" @click="choose()"
        ><FolderOpen :size="18" />{{ mode === 'story' ? '选择保存点文件' : '选择世界包目录' }}</Button
      >
      <Button v-if="mode === 'package'" variant="outline" :disabled="!store.real || store.busy" @click="choose(true)"
        ><FileArchive :size="18" />选择 ZIP 文件</Button
      >
    </div>
    <div class="form-field" v-if="mode === 'package' && !loadedId">
      <label for="package-path">世界包路径</label>
      <input
        id="package-path"
        v-model="path"
        placeholder="粘贴目录或 ZIP 文件的完整路径"
        :disabled="!store.real || importing"
        :aria-invalid="invalid || wrongFile || undefined"
        autocomplete="off"
        spellcheck="false"
        @keydown.enter.prevent="load"
      />
      <small v-if="wrongFile" class="validation-issue"
        >该文件为保存点存档，不能作为世界包导入。请先导入对应作品，再前往该作品的「游玩档案 → 导入存档」中导入。</small
      >
      <small v-else-if="invalid" class="validation-issue">请使用完整路径，例如 D:\Worlds\demo。</small>
    </div>
    <p v-else-if="path && !loadedId" class="muted">{{ path }}</p>
    <div v-if="mode === 'story'" class="form-field">
      <label for="import-story-name">档案名称</label><input id="import-story-name" v-model="name" maxlength="80" />
      <p class="muted">
        对应作品：{{
          store.selectedPackage?.title
        }}。须使用内容完全一致的世界包；首次启动时将直接恢复该保存点当时的角色记忆，不额外调用模型整理。若保存点不含长期记忆数据，将依据已记录的可见经历继续。
      </p>
    </div>
    <p v-if="error" class="validation-issue" role="alert">{{ error }}</p>
    <p v-if="!loadedId" class="inline-info">
      {{
        !store.real
          ? '浏览器仅作界面预览；请启动桌面版操作真实文件。'
          : mode === 'story'
            ? '保存点文件不携带世界包与模型配置，你将使用本机模型配置继续游玩。'
            : '目录形式将保留在原路径，ZIP 压缩包会解压至启动器数据目录；包内须包含 worldpack.source.json。重复导入同一作品会更新其指向路径，若已有存档依赖旧版本，请提前保留原文件。'
      }}
    </p>
    <div class="dialog-actions">
      <Button variant="outline" :disabled="importing" @click="emit('close')">取消</Button
      ><Button
        :disabled="
          !source ||
          wrongFile ||
          !store.real ||
          store.busy ||
          importing ||
          (mode === 'story' && (!name.trim() || store.core.state === 'running'))
        "
        @click="load"
        >{{
          importing
            ? loadedId
              ? '正在创建…'
              : '正在校验…'
            : mode === 'story'
              ? '导入为新档案'
              : loadedId
                ? '重试创建'
                : '校验并导入'
        }}</Button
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
