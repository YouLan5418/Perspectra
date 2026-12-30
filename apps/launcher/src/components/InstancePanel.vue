<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { Check, ChevronRight, Plus, Search, Trash2, ArchiveRestore, FileInput, HardDrive } from '@lucide/vue'
import { useLauncherStore } from '../stores/launcher.ts'
import { saveDate } from '../save-display.ts'
import ConfirmAction from './ConfirmAction.vue'
import NameDialog from './NameDialog.vue'
import { Button } from './ui/button/index.ts'

const emit = defineEmits<{ story: []; import: []; restore: []; backup: [] }>()
const store = useLauncherStore()
const confirmation = ref<InstanceType<typeof ConfirmAction>>()
const creation = ref<InstanceType<typeof NameDialog>>()
const search = ref('')
const locked = computed(() => store.running || store.busy)
const entries = computed(() =>
  store.gameInstances.map(instance => {
    const line = instance.storylines.find(l => l.id === instance.currentStorylineId)
    const node = instance.nodes.find(n => n.id === line?.currentNodeId)
    return { instance, line, node }
  }),
)
const visible = computed(() =>
  entries.value.filter(({ instance, line, node }) =>
    [instance.name, line?.name, node?.title].some(value =>
      value?.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()),
    ),
  ),
)
const list = ref<HTMLElement>()
const selectedVisible = computed(() => visible.value.some(row => row.instance.id === store.selectedInstanceId))
onMounted(() => list.value?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' }))
function create() {
  const names = new Set(store.gameInstances.map(i => i.name))
  let n = store.gameInstances.length + 1
  while (names.has('第 ' + n + ' 次游玩')) n++
  creation.value?.open(names.size ? '第 ' + n + ' 次游玩' : '第一次游玩')
}
async function removeCurrent() {
  const instance = store.currentInstance
  if (!instance || locked.value) return
  const granted = await confirmation.value?.ask(
    '「' +
      instance.name +
      '」的 ' +
      instance.storylines.length +
      ' 条时间线、' +
      instance.nodes.length +
      ' 个保存点与角色记忆均将被永久删除，无法恢复。其他档案与世界包不受影响。',
    '删除档案',
  )
  if (granted && store.currentInstance?.id === instance.id && !locked.value) await store.removeInstance(instance.id)
}
</script>

<template>
  <section class="instances" aria-label="游玩档案">
    <ConfirmAction ref="confirmation" />
    <NameDialog ref="creation" title="新建档案" label="档案名称" action="创建并选用" @submit="store.newInstance">
      从「{{ store.selectedPackage?.title }}」的开端开始，进度、时间线与角色记忆与其他档案彼此独立。
    </NameDialog>
    <header class="instance-tools">
      <h2>
        游玩档案 <span>{{ entries.length }}</span>
      </h2>
      <Button :disabled="locked" @click="create"><Plus />新建档案</Button>
    </header>
    <p v-if="store.running" class="muted" role="status">
      游戏运行中。可查看或备份存档，结束游戏后可切换或管理其他档案。
    </p>
    <p v-else class="muted">
      每份游玩档案的进度、时间线与角色记忆彼此独立。如需从历史保存点尝试不同选择，请前往「进度与存档」。
    </p>
    <label v-if="entries.length > 5" class="find-save"
      ><Search :size="16" /><input
        v-model="search"
        type="search"
        aria-label="搜索档案名称"
        placeholder="搜索档案名称、时间线或最近保存点"
    /></label>
    <div v-if="entries.length" ref="list" class="instance-list">
      <div
        v-for="{ instance, line, node } in visible"
        :key="instance.id"
        class="instance-row"
        :class="{ selected: instance.id === store.selectedInstanceId }"
      >
        <button
          class="pick"
          :aria-pressed="instance.id === store.selectedInstanceId"
          :disabled="locked"
          @click="store.selectInstance(instance.id)"
        >
          <span class="check"
            ><Check v-if="instance.id === store.selectedInstanceId" :size="14" :stroke-width="3"
          /></span>
          <span class="instance-caption">
            <strong
              >{{ instance.name
              }}<small v-if="instance.id === store.selectedInstanceId" class="state">{{
                store.running ? '运行中' : '当前'
              }}</small></strong
            >
            <small v-if="instance.storyError" class="damaged">存档读取异常</small>
            <small v-else>{{ line?.name }} · {{ node?.title || '尚无保存点' }}</small>
          </span>
          <span class="instance-date">
            <span>{{ instance.storylines.length }} 条时间线 · {{ instance.nodes.length }} 个保存点</span>
            <small>{{
              instance.lastPlayedAt
                ? '上次游玩 ' + saveDate(instance.lastPlayedAt)
                : node?.createdAt
                  ? '保存于 ' + saveDate(node.createdAt)
                  : '尚未开始'
            }}</small>
          </span>
        </button>
        <button
          class="use manage"
          v-if="instance.id === store.selectedInstanceId"
          :disabled="store.busy"
          @click="emit('story')"
        >
          进度与存档<ChevronRight :size="15" />
        </button>
        <button
          v-else
          class="use"
          :disabled="locked"
          :aria-label="'切换到「' + instance.name + '」'"
          @click="store.selectInstance(instance.id)"
        >
          切换
        </button>
      </div>
      <p v-if="!visible.length" class="muted">
        未找到匹配的档案。<button class="text-button" @click="search = ''">清空搜索</button>
      </p>
    </div>
    <div v-else class="empty-instances">
      <HardDrive :size="30" />
      <strong>这部作品暂无游玩档案</strong>
      <p class="muted">新建档案，或从文件导入存档与恢复备份。</p>
    </div>

    <section class="transfer">
      <h3>备份与导入</h3>
      <p class="muted">
        恢复备份将还原全部时间线与保存点；导入存档仅还原单个保存点。两种操作均会创建独立档案，不影响原有进度。
      </p>
      <div class="instance-tools">
        <Button
          v-if="store.currentInstance && selectedVisible"
          variant="outline"
          :disabled="store.busy || !!store.currentInstance.storyError || !store.currentInstance.nodes.length"
          @click="emit('backup')"
          ><HardDrive />备份此档案</Button
        >
        <Button variant="outline" :disabled="locked" @click="emit('restore')"><ArchiveRestore />恢复备份</Button>
        <Button variant="outline" :disabled="locked || !store.real" @click="emit('import')"
          ><FileInput />导入存档</Button
        >
      </div>
    </section>
    <button v-if="store.currentInstance && selectedVisible" class="remove" :disabled="locked" @click="removeCurrent">
      <Trash2 :size="15" />删除此档案「{{ store.currentInstance.name }}」
    </button>
  </section>
</template>
<style scoped>
.instances {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}
.instance-tools,
.remove,
.instance-row,
.pick,
.check,
.empty-instances {
  display: flex;
  align-items: center;
}
.instance-tools {
  gap: 10px;
  flex-wrap: wrap;
}
header.instance-tools {
  justify-content: space-between;
}
h2 span {
  font-size: 14px;
  color: var(--muted-foreground);
  font-weight: 500;
  margin-left: 4px;
}
.instance-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  margin-top: 6px;
}
.instance-row {
  background: var(--card-bg);
  border: 1px solid transparent;
  border-radius: 10px;
  padding-right: 14px;
  gap: 8px;
}
.instance-row:not(.selected):has(button:enabled:hover) {
  background: var(--secondary);
}
.selected {
  background: var(--selected);
  border-color: var(--selected-border);
}
.pick {
  min-width: 0;
  flex: 1;
  text-align: left;
  padding: 16px;
  gap: 14px;
}
.pick:disabled {
  opacity: 1;
}
.check {
  width: 19px;
  height: 19px;
  flex: none;
  border: 1px solid var(--border-strong);
  border-radius: 50%;
  justify-content: center;
}
.selected .check {
  background: var(--primary);
  border-color: transparent;
  color: var(--primary-foreground);
}
.instance-caption,
.instance-date {
  display: grid;
  min-width: 0;
  gap: 4px;
}
.instance-caption {
  flex: 1;
  overflow-wrap: anywhere;
}
strong {
  font-size: calc(var(--font-body) + 1px);
  font-weight: 620;
  color: var(--foreground);
}
.instance-date {
  font-variant-numeric: tabular-nums;
  text-align: right;
  font-size: 13px;
}
small {
  color: var(--muted-foreground);
  font-size: 12.5px;
}
.use {
  flex: none;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 3px;
  min-width: 90px;
  font-size: 13px;
  padding: 7px 9px;
  border-radius: 18px;
  background: var(--secondary);
}
.manage {
  background: var(--card-bg);
  font-weight: 600;
}
.use:enabled:hover {
  background: var(--border-strong);
}
.state {
  color: var(--primary);
  font-weight: 600;
  margin-inline-start: 10px;
  white-space: nowrap;
}
h3 {
  font-weight: 600;
  font-size: calc(var(--font-body) + 1px);
}
.instance-list {
  max-height: clamp(215px, 34vh, 352px);
  overflow: auto;
  overscroll-behavior: contain;
}
.instance-list button:focus-visible {
  outline-offset: -3px;
}
.transfer {
  margin-top: 10px;
  border-top: 1px solid var(--border);
  padding: 20px 0 12px;
  display: grid;
  gap: 10px;
}
.remove {
  overflow-wrap: anywhere;
  text-align: left;
  gap: 6px;
  font-size: 13px;
  justify-self: start;
  padding: 6px 0;
}
.remove,
.damaged {
  color: var(--danger);
}
.remove:hover:enabled {
  text-decoration: underline;
}
.empty-instances {
  flex-direction: column;
  padding: 32px 14px;
  gap: 9px;
  text-align: center;
  background: var(--card-bg);
  border-radius: 10px;
  color: var(--muted-foreground);
}
@container pane (max-width:570px) {
  .pick {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 6px 10px;
    padding: 12px;
  }
  .check {
    grid-row: span 2;
  }
  .instance-date {
    text-align: left;
    display: flex;
    flex-wrap: wrap;
    gap: 2px 10px;
    color: var(--muted-foreground);
    font-size: 12px;
  }
  .instance-row {
    padding-right: 6px;
    gap: 0;
  }
  .use {
    min-width: 72px;
    padding-inline: 6px;
  }
  .use svg {
    display: none;
  }
}
</style>
