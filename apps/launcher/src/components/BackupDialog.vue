<script setup lang="ts">
import { ref, watch } from 'vue'
import { useLauncherStore } from '../stores/launcher.ts'
import { chooseTreeBackup } from '../services/desktop.ts'
import { Button } from './ui/button/index.ts'
import DialogFrame from './DialogFrame.vue'
const props = defineProps<{ open: boolean; restore: boolean }>()
const emit = defineEmits<{ close: [] }>()
const store = useLauncherStore()
const name = ref('恢复的存档'),
  error = ref(''),
  choosing = ref(false)
watch(
  () => props.open,
  open => {
    if (open) {
      error.value = ''
      store.notice = ''
    }
  },
)
async function run() {
  if (store.busy || choosing.value) return
  choosing.value = true
  error.value = ''
  try {
    const path = await chooseTreeBackup(props.restore)
    if (!path) {
      error.value = '已取消文件选择，存档未改变。'
      return
    }
    const ok = props.restore ? await store.restoreTree(path, name.value.trim()) : await store.backupTree(path)
    if (ok) emit('close')
    else error.value = store.notice || '备份操作失败；原存档保留，请重试。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '文件选择或备份失败，请重试。'
  } finally {
    choosing.value = false
  }
}
</script>
<template>
  <DialogFrame
    :open="open"
    :title="restore ? '恢复备份' : '备份整个存档实例'"
    :description="
      restore
        ? '把备份里的全部故事线和保存点恢复为独立实例。已有的实例会保留。'
        : '打包当前实例的全部故事线和保存点。只分享一个保存点时，请用「导出所选节点」。'
    "
    @close="!choosing && !store.busy && emit('close')"
  >
    <p v-if="!restore">
      将备份「{{ store.currentInstance?.name }}」的 {{ store.currentInstance?.storylines.length }} 条故事线、{{
        store.currentInstance?.nodes.length
      }}
      个保存点。想带走最新进度，请先在游戏内点「保存进度」。
    </p>
    <p v-else>请选择内容完全相同的世界包。恢复时不会调用模型。尚未单独保存的故事线会从分开的那个保存点继续。</p>
    <p class="inline-info">备份包含私密剧情、玩家已知内容和各角色记忆，请妥善保管。未手动保存的进度不会写入备份。</p>
    <details>
      <summary>文件限制与恢复条件</summary>
      <p class="muted">
        恢复需要兼容的玩法和记忆格式。备份不包含游戏包、模型配置、凭证和诊断记录。最多 64 条故事线、256
        个保存点，单个对象 64 MiB，去重后 192 MiB，展开后共 512 MiB。备份时请选择新文件名。
      </p>
    </details>
    <div v-if="restore" class="form-field">
      <label for="backup-name">新实例名称</label
      ><input id="backup-name" v-model="name" maxlength="80" :disabled="choosing || store.busy" />
    </div>
    <p v-if="!store.real">浏览器仅作预览；真实文件选择需要桌面版。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="store.busy" role="status">
      正在校验和写入，请勿关闭启动器。若中断，未公布实例不会出现在列表；原实例保留，可重新恢复。
    </p>
    <div class="dialog-actions">
      <Button variant="outline" :disabled="choosing || store.busy" @click="emit('close')">取消</Button
      ><Button
        :disabled="!store.real || choosing || store.busy || (restore && (!name.trim() || store.running))"
        @click="run"
        >{{ store.busy ? '正在处理…' : restore ? '选择备份并恢复' : '选择路径并备份' }}</Button
      >
    </div>
  </DialogFrame>
</template>
