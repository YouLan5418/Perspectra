<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronLeft } from '@lucide/vue'
import { useLauncherStore, type SessionSection } from '../stores/launcher.ts'
import StorylineDialog from './StorylineDialog.vue'
import InstancePanel from './InstancePanel.vue'
import ImportDialog from './ImportDialog.vue'
import ExcerptDialog from './ExcerptDialog.vue'
import ExportDialog from './ExportDialog.vue'
import BackupDialog from './BackupDialog.vue'
import ModelConfigDialog from './ModelConfigDialog.vue'
import PresetDialog from './PresetDialog.vue'
import FrontendAuthorizationDialog from './FrontendAuthorizationDialog.vue'
import PlaySettingsDialog from './PlaySettingsDialog.vue'

const props = defineProps<{ section: SessionSection; showLatest?: boolean }>()
const emit = defineEmits<{ navigate: [id: SessionSection | 'connections']; scrollTop: []; returnHome: [] }>()
const store = useLauncherStore()
const draftPage = ref<{ dirty: boolean }>()
const transfer = ref<'import' | 'export' | 'backup' | 'restore' | 'excerpt'>()
const exportNodeId = ref('')
function showExport(nodeId: string) {
  exportNodeId.value = nodeId
  transfer.value = 'export'
}
function back() {
  transfer.value = undefined
}
watch(transfer, () => emit('scrollTop'))
watch(() => props.section, back)
defineExpose({ dirty: computed(() => draftPage.value?.dirty), transfer, back })
</script>

<template>
  <section class="session-settings">
    <header class="world-heading">
      <img v-if="store.selectedPackage?.cover" :src="store.selectedPackage.cover" alt="" />
      <span v-else class="world-initial" :class="store.selectedPackage?.artwork">{{
        store.selectedPackage?.title.slice(0, 1)
      }}</span>
      <div>
        <strong>{{ store.selectedPackage?.title }}</strong>
        <small
          >v{{ store.selectedPackage?.version
          }}<template v-if="section === 'instances' && !transfer"> · 本作品的全部档案</template
          ><template v-else-if="section === 'play'"> · 作品设置 · 全部档案</template
          ><template v-else-if="store.currentInstance">
            · 档案「{{ store.currentInstance.name }}」<template v-if="section === 'story' && store.currentStoryline">
              · 当前时间线「{{ store.currentStoryline.name }}」</template
            ></template
          ></small
        >
      </div>
    </header>
    <button v-if="transfer" class="back" @click="back" :disabled="store.busy">
      <ChevronLeft :size="16" />返回{{ section === 'story' ? '进度与存档' : '游玩档案' }}
    </button>
    <p v-if="store.running && !transfer && ['model', 'preset', 'play'].includes(section)" class="inline-info">
      游戏运行中，修改将在下次启动时生效。
    </p>
    <InstancePanel
      v-if="section === 'instances'"
      v-show="!transfer"
      @story="emit('navigate', 'story')"
      @backup="transfer = 'backup'"
      @restore="transfer = 'restore'"
      @import="transfer = 'import'"
    />
    <StorylineDialog
      v-else-if="section === 'story'"
      :show-latest="showLatest"
      v-show="!transfer"
      @instances="emit('navigate', 'instances')"
      @return-home="emit('returnHome')"
      @export="showExport"
      @excerpt="transfer = 'excerpt'"
      @backup="transfer = 'backup'"
    />
    <ModelConfigDialog
      v-else-if="section === 'model'"
      ref="draftPage"
      open
      @connections="emit('navigate', 'connections')"
      @close="emit('navigate', 'instances')"
    />
    <PresetDialog v-else-if="section === 'preset'" ref="draftPage" open @close="emit('navigate', 'instances')" />
    <FrontendAuthorizationDialog v-else-if="section === 'frontend'" open @close="emit('navigate', 'instances')" />
    <PlaySettingsDialog v-else-if="section === 'play'" ref="draftPage" open @close="emit('navigate', 'instances')" />
    <BackupDialog
      :open="transfer === 'backup' || transfer === 'restore'"
      :restore="transfer === 'restore'"
      @close="back"
    />
    <ImportDialog :open="transfer === 'import'" mode="story" @close="back" />
    <ExcerptDialog v-if="transfer === 'excerpt'" @close="back" />
    <ExportDialog :open="transfer === 'export'" :initial-node-id="exportNodeId" @close="back" />
  </section>
</template>
<style scoped>
.session-settings {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
}
.world-heading {
  display: flex;
  gap: 14px;
  align-items: center;
  min-width: 0;
  padding: 0 32px 20px 0;
  border-bottom: 1px solid var(--border);
}
.world-heading img,
.world-initial {
  width: 54px;
  height: 54px;
  border-radius: 13px;
  object-fit: cover;
  flex: none;
  background: var(--tone);
  color: var(--stage-text);
  display: grid;
  place-items: center;
  font: 600 22px var(--font-display);
}
.world-heading div {
  display: grid;
  min-width: 0;
  gap: 4px;
}
.world-heading strong,
.world-heading small {
  overflow-wrap: anywhere;
}
.world-heading strong {
  font-size: calc(var(--font-body) + 5px);
  font-weight: 650;
}
.world-heading small {
  font-size: 13px;
  color: var(--muted-foreground);
}
.back {
  display: flex;
  align-items: center;
  justify-self: start;
  gap: 4px;
  color: var(--primary);
}
.back:hover {
  text-decoration: underline;
}
@media (max-height: 720px) {
  .session-settings {
    gap: 13px;
  }
  .world-heading {
    padding-bottom: 12px;
  }
  .world-heading img,
  .world-initial {
    width: 44px;
    height: 44px;
  }
}
</style>
