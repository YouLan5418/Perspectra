<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { Users, Box, LockKeyhole, MapPin, Plus } from '@lucide/vue'
import StudioSplitter from './StudioSplitter.vue'
import type { worldRecords } from '../../../host/src/editor/world-records.ts'
import type { interactionsDraft } from '../../../host/src/editor/interaction-script.ts'
import ArrivalScene from './ArrivalScene.vue'
import { openScenesByLocation, type WorldRecord } from '@perspectra/world-pack/editor-fields'
import { namedOptions, openingCast } from './workbench-model.ts'
import { editorRequest } from './editor-api.ts'
import CanvasViewport from './CanvasViewport.vue'
import LocationItems from './LocationItems.vue'
import StageEditor from './StageEditor.vue'
import { curve, coordinate, type Point } from './activity-flow-model.ts'
type Book = ReturnType<typeof worldRecords>
const props = defineProps<{ book: Book; initial: string; refresh: () => Promise<void> }>()
const emit = defineEmits<{
  update: [book: Book]
  status: [text: string, failed: boolean]
  open: [kind: 'scene' | 'location' | 'item' | 'interactions' | 'character', id?: string]
  autoStart: []
  createActor: [locationId: string]
  createScene: [locationId: string]
}>()
const locations = computed(() => props.book.records.filter(r => r.kind === 'location'))
const cast = computed(() => openingCast(props.book.records))
const actors = computed(() => props.book.records.filter(r => r.kind === 'character'))
const people = (id: string) => actors.value.filter(r => r.values.initialLocationId === id)
const items = (id: string) =>
  props.book.records.filter(
    r => r.kind === 'item' && r.values.locationId === id && !r.values.holderId && !r.values.containerId,
  )
const rooms = computed(() => openScenesByLocation(props.book.records))
const active = (id: string) => rooms.value.get(id)?.some(s => s.values.lifecycle === 'active') ?? false
const managed = computed(() => props.book.sceneMode === 'managed')
const viewport = ref<InstanceType<typeof CanvasViewport>>()
const art = ref<InstanceType<typeof StageEditor>>(),
  inventory = ref<InstanceType<typeof LocationItems>>()
const selected = ref<WorldRecord>(),
  name = ref(''),
  actor = ref(''),
  busy = ref(false),
  conflict = ref(false)
const backgroundId = ref('')
const adding = ref(false),
  newName = ref(''),
  newInput = ref<HTMLInputElement>()
const dirty = computed(
  () =>
    !!(
      newName.value.trim() ||
      inventory.value?.dirty ||
      art.value?.dirty ||
      (selected.value && name.value !== selected.value.values.name)
    ),
)
async function newPlace() {
  adding.value = true
  await nextTick()
  newInput.value?.focus()
}
function cancelPlace() {
  adding.value = false
  newName.value = ''
}
function createPlace() {
  if (!newName.value.trim() || conflict.value) return
  void run(async () => {
    await save()
    const result = await editorRequest<{ saved: WorldRecord }>('record-save', {
      kind: 'location',
      base: null,
      values: { name: newName.value.trim() },
    })
    cancelPlace()
    await props.refresh()
    await nextTick()
    pick(result.saved.id)
    viewport.value?.fit()
    emit('status', '已创建地点 · ' + result.saved.name, false)
  })
}
const storageKey = 'perspectra:world-map:' + props.book.packId
const positions = ref<Record<string, Point>>({})
const locks = ref<ReturnType<typeof interactionsDraft>['draft']['travelLocks']>([])
const bounds = computed(() => {
  const columns = Math.max(2, Math.ceil(Math.sqrt(locations.value.length)))
  const heights = Array.from({ length: columns }, () => 50)
  return locations.value.map((r, i) => {
    const col = i % columns,
      height =
        76 + 28 * (people(r.id).length + items(r.id).length + locks.value.filter(l => l.toLocationId === r.id).length)
    const p = positions.value[r.id]
    const coords = p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : { x: 40 + col * 350, y: heights[col]! }
    heights[col] = heights[col]! + height + 76
    return { id: r.id, x: coords.x, y: coords.y, width: 224, height }
  })
})
const at = (id: string) => bounds.value.find(r => r.id === id)!
const wires = computed(() =>
  locks.value.flatMap((l, i) => {
    const to = at(l.toLocationId)
    if (!to) return []
    const from = l.fromLocationId ? at(l.fromLocationId) : undefined
    const start = from ? { x: from.x + 224, y: from.y + 18 } : { x: to.x - 98, y: to.y + 18 }
    const end = { x: to.x, y: to.y + 18 }
    const previous = locks.value
      .slice(0, i)
      .filter(o => o.fromLocationId === l.fromLocationId && o.toLocationId === l.toLocationId).length
    return [
      {
        ...l,
        path: curve(start, end),
        x: (start.x + end.x) / 2,
        y: (start.x < end.x ? (start.y + end.y) / 2 : Math.min(start.y, end.y) - 76) - 6 - previous * 17,
      },
    ]
  }),
)
function pick(id: string) {
  if (selected.value?.id !== id) backgroundId.value = ''
  selected.value = locations.value.find(r => r.id === id)
  name.value = String(selected.value?.values.name ?? '')
  actor.value = ''
}
function persist() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(positions.value))
  } catch (e) {
    emit('status', '无法保存本机地图布局 · ' + (e as Error).message, true)
  }
}
function drag(e: PointerEvent, id: string) {
  const view = viewport.value!,
    start = view.point(e),
    origin = at(id)
  view.capture(
    e,
    event => {
      const p = view.point(event)
      positions.value[id] = { x: coordinate(origin.x + p.x - start.x), y: coordinate(origin.y + p.y - start.y) }
    },
    persist,
  )
}
async function flush(explicitSave = false) {
  if (busy.value) throw Error('地图操作尚未结束')
  if (conflict.value) throw Error('请先重新加载开局地图')
  if (newName.value.trim()) throw Error('请先创建地点或取消新建')
  try {
    await save(explicitSave)
  } catch (e) {
    if ((e as { status?: number }).status === 409) conflict.value = true
    throw e
  }
}
async function save(explicitSave = false) {
  const place = selected.value
  if (!place) return
  await inventory.value?.flush()
  await art.value?.flush(explicitSave)
  if (name.value !== place.values.name) {
    await editorRequest('record-save', {
      kind: 'location',
      id: place.id,
      base: place.values,
      values: { name: name.value },
    })
    await props.refresh()
    await nextTick()
    pick(place.id)
  }
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  try {
    await fn()
  } catch (e) {
    if ((e as { status?: number }).status === 409) conflict.value = true
    emit('status', (e as Error).message, true)
  } finally {
    busy.value = false
  }
}
async function select(id: string, center = false) {
  if (selected.value?.id !== id) {
    await save()
    pick(id)
  }
  if (center && at(id)) viewport.value?.reveal(at(id))
}
function update(locationId: string, characterId?: string) {
  if (!managed.value || conflict.value) return
  const base = props.book.sceneBase
  const params = characterId ? { characterId } : { active: !active(locationId) }
  void run(async () => {
    await save()
    const book = await editorRequest<Book>(characterId ? 'place-character' : 'location-opening-active', {
      locationId,
      base,
      ...params,
    })
    emit('update', book)
    await nextTick()
    pick(locationId || selected.value?.id || '')
    emit('status', characterId ? '已更新角色开局地点与场景' : '已更新开局激活状态', false)
  })
}
function drop(event: DragEvent, id: string) {
  const key = event.dataTransfer?.getData('application/x-perspectra-character')
  if (key && actors.value.some(c => c.id === key)) update(id, key)
}
function reload() {
  void run(async () => {
    await props.refresh()
    await nextTick()
    pick(selected.value?.id ?? '')
    conflict.value = false
  })
}
onMounted(async () => {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) positions.value = stored
  } catch (e) {
    emit('status', '无法读取本机地图布局 · ' + (e as Error).message, true)
  }
  pick(props.initial || locations.value[0]?.id || '')
  try {
    const data = await editorRequest<ReturnType<typeof interactionsDraft>>('interactions-draft')
    if (data.mode === 'managed') locks.value = data.draft.travelLocks
  } catch (e) {
    emit('status', '通行锁读取失败 · ' + (e as Error).message, true)
  }
  await nextTick()
  viewport.value?.fit()
  if (props.initial) void run(() => select(props.initial, true))
})
defineExpose({ flush, dirty, newPlace, selected, focus: (id: string) => select(id, true) })
</script>
<template>
  <div class="canvas-layout" :inert="busy">
    <section class="canvas-column">
      <div v-if="!managed" class="strip warning">
        自定义场景 · 自动托管暂停，请检查场景绑定和参与角色。<button @click="emit('open', 'scene')">
          打开场景列表
        </button>
      </div>
      <div class="strip">
        <select
          aria-label="定位地点"
          :value="selected?.id"
          @change="run(() => select(($event.target as HTMLSelectElement).value, true))"
        >
          <option v-for="p in namedOptions(locations)" :key="p.id" :value="p.id" :title="p.id">{{ p.label }}</option>
        </select>
        <button :disabled="conflict" @click="newPlace"><Plus />新建地点</button>
        <button @click="emit('open', 'location', selected?.id)"><MapPin />地点管理</button>
        <button @click="emit('open', 'interactions')"><LockKeyhole />通行锁 · {{ locks.length }}</button>
        <button
          @click="
            () => {
              positions = {}
              persist()
              nextTick(() => viewport?.fit())
            }
          "
        >
          重排地图
        </button>
        <button v-if="conflict" @click="reload">放弃修改并刷新</button>
      </div>
      <form v-if="adding" class="strip new-place" @submit.prevent="createPlace" @keydown.esc.prevent="cancelPlace">
        <input ref="newInput" v-model="newName" placeholder="地点名称" aria-label="新地点名称" required />
        <button type="submit" class="primary" :disabled="!newName.trim() || conflict">创建地点</button>
        <button type="button" @click="cancelPlace">取消</button>
      </form>
      <CanvasViewport ref="viewport" :bounds="bounds">
        <svg class="wires map-wires">
          <g v-for="l in wires" :key="l.id">
            <path :d="l.path" />
            <text :x="l.x" :y="l.y" text-anchor="middle">{{ l.fromLocationId ? '' : '任意地点 ' }}{{ l.id }} →</text>
          </g>
        </svg>
        <article
          v-for="p in locations"
          :key="p.id"
          class="canvas-node place"
          :class="{ picked: selected?.id === p.id }"
          :data-kind="active(p.id) ? 'stage' : 'effect'"
          :style="{ left: at(p.id).x + 'px', top: at(p.id).y + 'px' }"
          @pointerdown.stop="selected?.id !== p.id && run(() => select(p.id))"
          @dragover.prevent
          @drop.prevent="drop($event, p.id)"
        >
          <header @pointerdown="drag($event, p.id)">
            <MapPin /><b>{{ p.name }}</b
            ><small>{{ active(p.id) ? '开局激活' : '未激活' }}</small>
          </header>
          <div
            v-for="c in people(p.id)"
            :key="c.id"
            :draggable="managed"
            @dragstart="$event.dataTransfer?.setData('application/x-perspectra-character', c.id)"
            class="person"
          >
            <Users /><span>{{ c.name }}</span>
            <small v-if="!cast.present.has(c.id)">未入场</small>
          </div>
          <div v-for="item in items(p.id)" :key="item.id"><Box />{{ item.name }}</div>
          <div v-for="l in locks.filter(l => l.toLocationId === p.id)" :key="l.id" :title="l.rejectMessage">
            <LockKeyhole />{{ l.id }}
          </div>
          <small>角色 {{ people(p.id).length }}　直接放置 {{ items(p.id).length }}</small>
        </article>
      </CanvasViewport>
    </section>
    <StudioSplitter v-if="selected" panel="inspector" label="调整地点检查器宽度" />
    <aside v-if="selected" class="studio-inspector" :key="selected.id">
      <h3>
        地点检查器 <small :title="selected.id">{{ selected.name }}</small>
      </h3>
      <details open>
        <summary>开局地点</summary>
        <label>名称<input v-model="name" /></label>
        <label
          >开局激活<input
            type="checkbox"
            :checked="active(selected.id)"
            :disabled="!managed || conflict || (!active(selected.id) && !people(selected.id).length)"
            @click.prevent="update(selected.id)"
        /></label>
        <p v-if="managed && !active(selected.id)" class="presence-note">
          {{
            people(selected.id).length
              ? '激活后，此地 ' +
                people(selected.id).length +
                ' 人将加入开局场景。仅设置初始地点时，玩家抵达后可能看不到他们。'
              : '空地点可以保留。开局激活需要有人在此登场。'
          }}
        </p>
        <button
          @click="
            run(async () => {
              await save()
              emit('status', '地点已保存', false)
            })
          "
        >
          保存地点
        </button>
      </details>
      <ArrivalScene
        :scenes="rooms.get(selected.id) ?? []"
        @open="id => emit('open', 'scene', id)"
        @create="emit('createScene', selected.id)"
      />
      <button type="button" @click="emit('open', 'location', selected.id)">
        地点出口 ·
        {{ Array.isArray(selected.values.exits) ? '指定 ' + selected.values.exits.length + ' 处' : '不限制' }}
      </button>
      <p>拖动地点只改变布局。出口按方向设置，「日常交互」可另设通行条件，实际移动仍以当次裁定为准。</p>
      <p>
        首访剧情可在活动中选「位于{{
          selected.name
        }}」，再勾选「仅自动触发一次」。这会检查玩家当前位置，不判断到访历史。
      </p>
      <button @click="emit('autoStart')">打开活动画布 · 自动开始</button>
      <details open v-if="managed">
        <summary>开局角色 · 可拖动到另一地点</summary>
        <div class="line">
          <select v-model="actor" aria-label="移动角色">
            <option value="">选择角色</option>
            <option
              v-for="c in actors.filter(c => c.values.initialLocationId !== selected?.id)"
              :key="c.id"
              :value="c.id"
            >
              {{ c.name }}
            </option>
          </select>
          <button :disabled="!actor || conflict" @click="update(selected.id, actor)">移至此地</button>
        </div>
        <div v-for="c in people(selected.id)" :key="c.id" class="line">
          <button class="open-actor" @click="emit('open', 'character', c.id)"><Users />{{ c.name }}</button>
          <button
            v-if="active(selected.id) && !cast.present.has(c.id)"
            :disabled="conflict"
            :aria-label="'让' + c.name + '加入开局场景'"
            @click="update(selected.id, c.id)"
          >
            加入场景
          </button>
          <button :disabled="conflict" @click="update('', c.id)">移出</button>
        </div>
        <button :disabled="conflict" @click="emit('createActor', selected.id)"><Plus />在此新建角色</button>
      </details>
      <details open>
        <summary>物品</summary>
        <LocationItems
          ref="inventory"
          :location-id="selected.id"
          :records="book.records"
          :refresh="refresh"
          @open="id => emit('open', 'item', id)"
        />
      </details>
      <details @toggle="($event.target as HTMLDetailsElement).open && (backgroundId = selected.id)">
        <summary>地点背景</summary>
        <StageEditor v-if="backgroundId === selected.id" ref="art" :asset="{ kind: 'background', id: selected.id }" />
      </details>
    </aside>
  </div>
</template>
<style scoped>
.new-place input {
  flex: 1;
  min-width: 120px;
}
.workbook .studio-inspector .line > button.open-actor {
  flex: 1;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.place {
  width: 224px;
}
.place > div,
.place > small {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-top: 1px solid #404040;
  overflow: hidden;
  white-space: nowrap;
}
.person[draggable='true'] {
  cursor: grab;
}
.person span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.person small {
  margin-left: auto;
  color: var(--work-muted);
  flex-shrink: 0;
}
.presence-note {
  font-size: 12px;
  line-height: 1.6;
  color: var(--work-muted);
}
.map-wires text {
  fill: #e3bd7a;
  font-size: 11px;
  stroke: #1f1f1f;
  stroke-width: 4px;
  paint-order: stroke;
}
</style>
