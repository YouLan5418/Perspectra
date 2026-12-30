<script setup lang="ts">
import { ref } from 'vue'
import { ChevronDown, FileCog, FolderOpen, Layers, NotebookPen, ScanSearch } from '@lucide/vue'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from 'reka-ui'
import { useLauncherStore } from '../stores/launcher.ts'
import PackConfigEditor from './PackConfigEditor.vue'

const store = useLauncherStore()
const configuring = ref(false)
</script>

<template>
  <DropdownMenuRoot>
    <DropdownMenuTrigger class="studio-trigger" :disabled="!store.initialized || store.busy || store.launching">
      <Layers :size="17" />Perspectra Studio<ChevronDown :size="14" />
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        class="launcher-game-options studio-menu"
        align="end"
        :side-offset="6"
        :collision-padding="12"
      >
        <p v-if="store.selectedPackage" class="current" :title="store.selectedPackage.title">
          {{ store.selectedPackage.title }}
        </p>
        <template v-if="store.running">
          <DropdownMenuItem :disabled="store.busy" @select="store.openCreator()">
            <ScanSearch /><span>运行调试<small>含幕后信息，可能剧透</small></span>
          </DropdownMenuItem>
          <DropdownMenuSeparator class="divider" />
          <p class="hint">结束游戏后可新建或编辑作品。</p>
        </template>
        <template v-else>
          <template v-if="store.selectedPackage">
            <DropdownMenuItem :disabled="store.busy" @select="store.openEditor(store.selectedPackageId)">
              <NotebookPen /><span
                >编辑当前作品<small v-if="store.selectedPackage.validation.status === 'blocked'"
                  >校验失败，可打开查看原因</small
                ></span
              >
            </DropdownMenuItem>
            <DropdownMenuItem :disabled="store.busy" @select="configuring = true">
              <FileCog /><span>玩法配置<small>保存会修改世界包源文件</small></span>
            </DropdownMenuItem>
            <DropdownMenuSeparator class="divider" />
          </template>
          <DropdownMenuItem :disabled="store.busy" @select="store.openEditor()">
            <FolderOpen />新建或打开作品
          </DropdownMenuItem>
        </template>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
  <PackConfigEditor v-if="configuring" @close="configuring = false" />
</template>

<style scoped>
.studio-trigger {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 10px;
  border-radius: 8px;
  font-size: 14px;
  font-weight: 600;
  text-shadow: 0 1px 5px #020711ad;
}
.studio-trigger:hover,
.studio-trigger[data-state='open'] {
  background: #ffffff21;
}
.studio-menu small,
.current,
.hint {
  display: block;
  color: var(--stage-muted);
  font-size: 12px;
}
.current,
.hint {
  padding: 7px 14px;
}
.current {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.divider {
  margin: 5px 12px;
  height: 1px;
  background: #ffffff20;
}
</style>
