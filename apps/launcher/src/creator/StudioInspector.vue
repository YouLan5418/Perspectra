<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { PanelRightClose, PanelRightOpen, Pin, PinOff } from '@lucide/vue'
import { choiceNames, fields, sections, type WorldRecord } from '@perspectra/world-pack/editor-fields'
import type { knowledgeReferences } from '../../../host/src/editor/knowledge.ts'
import { editorRequest } from './editor-api.ts'
import { linkedRecords } from './workbench-model.ts'
import { sectionLabels, type WorkSection } from './studio-navigation.ts'
import { filterStates, scopes, stateDescription, type Destination, type StateRow } from './state-hub.ts'
import StudioSplitter from './StudioSplitter.vue'

const props = defineProps<{
  record: WorldRecord | undefined
  records: WorldRecord[]
  section: WorkSection
  draftNew: boolean
}>()
const emit = defineEmits<{ open: Destination }>()
const narrow = window.matchMedia('(max-width: 900px)')
const expanded = ref(!narrow.matches)
const comparing = ref(false)
const search = ref('')
type RecordPin = {
  record: WorldRecord
  links: ReturnType<typeof linkedRecords>
  knowledge: ReturnType<typeof knowledgeReferences>
  error: string
}
const pinned = shallowRef<RecordPin | { states: StateRow[] }>()
const pin = computed(() => (pinned.value && 'record' in pinned.value ? pinned.value : undefined))
const states = computed(() =>
  pinned.value && 'states' in pinned.value ? filterStates(pinned.value.states, '', search.value) : [],
)
const aggregate = computed(() => props.section === 'states' || props.section === 'matrix')
const available = computed(() => !!(pinned.value || aggregate.value || props.record || props.draftNew))
const canPin = computed(() => props.record && ['character', 'location', 'item'].includes(props.record.kind))
const panel = ref<HTMLElement>()
function inspect(showPin = false) {
  comparing.value = showPin
  expanded.value = true
  if (panel.value) panel.value.scrollTop = 0
}
function compare(snapshot: NonNullable<typeof pinned.value>) {
  pinned.value = snapshot
  search.value = ''
  inspect(true)
}
function pinStates(rows: StateRow[]) {
  compare({ states: rows })
}
async function pinRecord() {
  const r = props.record
  if (!r) return
  const snapshot: RecordPin = {
    record: r,
    links: linkedRecords(props.records, r.kind, r.values),
    knowledge: [],
    error: '',
  }
  compare(snapshot)
  try {
    const knowledge = await editorRequest<RecordPin['knowledge']>('knowledge-references', { kind: r.kind, id: r.id })
    if (pinned.value === snapshot) pinned.value = { ...snapshot, knowledge }
  } catch (e) {
    if (pinned.value === snapshot) pinned.value = { ...snapshot, error: (e as Error).message }
  }
}
function unpin() {
  pinned.value = undefined
  comparing.value = false
}
function open(...target: Destination) {
  emit('open', ...target)
}
watch([() => props.section, () => props.record?.id], () => {
  if (narrow.matches) expanded.value = false
  if (aggregate.value) comparing.value = false
  else if (!props.record && !props.draftNew && pinned.value) comparing.value = true
  if (panel.value) panel.value.scrollTop = 0
})
function closeOverlay() {
  if (!narrow.matches || !available.value || !expanded.value) return false
  expanded.value = false
  return true
}
defineExpose({ inspect, pinStates, closeOverlay })
</script>
<template>
  <StudioSplitter v-if="available && expanded" panel="inspector" label="调整对象检查器宽度" />
  <aside ref="panel" v-show="available && expanded" class="studio-inspector object-context" aria-label="对象检查器">
    <div class="inspector-tabs">
      <button :aria-pressed="!comparing" @click="inspect()">当前因果</button>
      <button :aria-pressed="comparing" @click="inspect(true)"><Pin />钉住对照{{ pinned ? ' · 1' : '' }}</button>
      <button aria-label="收起检查器" @click="expanded = false"><PanelRightClose /></button>
    </div>
    <div v-show="!comparing">
      <div v-if="canPin" class="pin-action">
        <button @click="pinRecord"><Pin />{{ pinned ? '替换对照' : '钉住对照' }} · {{ record?.name }}</button>
      </div>
      <slot />
      <div id="studio-evidence"></div>
      <template v-if="!aggregate && !record && !draftNew">
        <h3>{{ sectionLabels[section] }}</h3>
        <p>在原编辑区查看当前对象，或切换到下列总览核对依赖。</p>
        <button @click="open('states')">状态与读写引用</button>
        <button @click="open('flow')">全包流程地图</button>
        <button @click="open('matrix')">认知隔离总览</button>
      </template>
    </div>
    <div v-if="comparing" class="comparison">
      <template v-if="pinned">
        <div class="line">
          <small>钉住时的已保存内容</small><button @click="unpin"><PinOff />取消钉住</button>
        </div>
        <template v-if="pin">
          <h3>{{ pin.record.name }}</h3>
          <p>{{ sections[pin.record.kind] }} · {{ pin.record.id }}</p>
          <button @click="open(pin.record.kind, pin.record.id)">打开原记录</button>
          <dl>
            <template v-for="field in fields[pin.record.kind]" :key="field.key">
              <template v-if="!field.reference && pin.record.values[field.key]">
                <dt>{{ field.label }}</dt>
                <dd>{{ choiceNames[String(pin.record.values[field.key])] ?? pin.record.values[field.key] }}</dd>
              </template>
            </template>
          </dl>
          <button
            v-for="{ record: related, label } in pin.links"
            :key="label + related.id"
            @click="open(related.kind, related.id)"
          >
            {{ label }} · {{ related.name }}
          </button>
          <p v-if="pin.error" role="alert">{{ pin.error }}</p>
          <h4 v-if="pin.knowledge.length">关联知识</h4>
          <button v-for="entry in pin.knowledge" :key="entry.id" @click="open('knowledge', entry.id)">
            {{ entry.label }}
          </button>
        </template>
        <template v-else>
          <h3>全作品状态</h3>
          <input type="search" aria-label="查找钉住的状态" v-model="search" placeholder="按名称、标识或来源筛选" />
          <button v-for="row in states" class="state-pin" :key="row.id" @click="open(...row.target)">
            <b>{{ row.label }}</b> · {{ scopes[row.scope] }}
            <small>{{ row.id }} · {{ row.source }}</small>
            <small>{{ stateDescription(row) }}</small>
          </button>
          <p v-if="!states.length">没有匹配的状态。</p>
        </template>
      </template>
      <template v-else>
        <p>可钉住角色、地点、物品或全作品状态，在其他编辑页继续对照。</p>
        <button v-if="canPin" @click="pinRecord">钉住{{ record?.name }}</button>
        <button v-if="section !== 'states'" @click="open('states')">打开统一状态中心</button>
      </template>
    </div>
  </aside>
  <button
    v-if="available && !expanded"
    class="expand-context"
    aria-label="展开检查器"
    :title="pinned ? '展开钉住对照' : '展开检查器'"
    @click="expanded = true"
  >
    <PanelRightOpen /><Pin v-if="pinned" />
  </button>
</template>
<style scoped>
.workbook .object-context .inspector-tabs {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 3px;
  background: var(--bar) !important;
  margin: 0 -10px 10px;
  padding: 3px 6px;
}
.inspector-tabs button:last-child {
  margin-left: auto !important;
}
.inspector-tabs button:not(.port) {
  white-space: nowrap;
  padding-inline: 6px !important;
}
.pin-action button,
.comparison button {
  white-space: normal;
  overflow-wrap: anywhere;
}
.comparison .line {
  justify-content: space-between;
}
.comparison dl {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 6px 12px;
}
.comparison dl dd {
  margin: 0;
  white-space: pre-wrap;
}
.comparison dl dt {
  color: var(--work-muted) !important;
}
.comparison .state-pin {
  width: 100%;
  text-align: left;
}
.state-pin small {
  display: block;
}
.workbook button.expand-context:not(.port) {
  flex: 0 0 30px;
  border-radius: 0 !important;
  padding: 10px 4px !important;
  display: flex;
  align-items: center;
  flex-direction: column;
  gap: 10px;
  background: var(--bar) !important;
}
</style>
