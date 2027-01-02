<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import {
  eventVariables,
  parseWorldVariable,
  type WorldVariableDefinition as EditorVariable,
  type WorldRecord,
} from '@perspectra/world-pack/editor-fields'
import StateReferenceList from './StateReferenceList.vue'
import { editorRequest } from './editor-api.ts'
import EventConditions from './EventConditions.vue'
import { eventSaveHint } from './event-save-hint.ts'
import EventGrants from './EventGrants.vue'
import PacingSettings from './PacingSettings.vue'
import type { eventOptions } from '../../../host/src/editor/event-options.ts'
import BooleanValue from './BooleanValue.vue'
import VariableFields from './VariableFields.vue'
import VariableVisibility from './VariableVisibility.vue'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import type { RuleRow, PaceRow } from '../../../host/src/editor/rule-source.ts'
import type { StateReferenceReport } from '../../../host/src/editor/state-references.ts'
import type { ruleReferences } from '../../../host/src/editor/rules.ts'
import type { playRules } from '../../../host/src/editor/export.ts'
const props = defineProps<{
  records: WorldRecord[]
  initialEvent?: string | undefined
  initialVariable?: string | undefined
  initialTab?: 'event' | 'tempo' | undefined
  initialGrant?: string | undefined
}>()
const emit = defineEmits<{
  activity: [key: string, choice: string, field: string, reference: string]
  autoStart: []
  personal: []
  knowledge: [id: string]
  reflection: [id: string]
  test: [id: string, position: number]
  interaction: [id: string, tab: 'interactions' | 'travelLocks', field: string]
  autonomy: [id: string, field: string]
  tables: [id: string, field: string]
}>()
type RefRow =
  | ReturnType<typeof ruleReferences>[number]
  | StateReferenceReport['references'][number]
  | { section: 'reflection'; id: string; label: string; field?: undefined; choice?: undefined }
const stateReport = ref<StateReferenceReport>()
type Kind = 'variable' | 'event' | 'pacing'
const labels = { variable: '世界变量', event: '世界事件', pacing: '事件节奏表' } as const
const data = ref<EditorProject['rules']>({ variables: [], events: [], pacing: [] }),
  tab = ref<Kind>('variable')
const variable = ref<EditorVariable>({ key: '', label: '', type: 'boolean', initial: false })
const event = ref<RuleRow>({
  id: '',
  type: '',
  observation: '',
  location: '',
  round: 1,
  set: { key: '', value: false },
})
const pace = ref<PaceRow>({ id: '', intensity: 'medium' })
const tempo = ref<InstanceType<typeof PacingSettings>>()
const base = ref<EditorVariable | RuleRow | PaceRow | null>(null),
  baseline = ref(''),
  active = ref(false),
  readOnly = ref(false)
type RuleValue = EditorVariable | RuleRow | PaceRow
const conflict = ref<{ base: RuleValue | null; current: RuleValue; proposed: RuleValue }>()
// The rule's target and value form one instruction. Never silently point
// a changed value at a different key, even when edited after a 409.
const assignmentConflict = computed(() => {
  const details = conflict.value
  if (tab.value !== 'event' || !details?.base || !('set' in details.base) || !('set' in details.current)) return
  const original = details.base.set,
    saved = details.current.set,
    mine = event.value.set
  const same = (a: RuleRow['set'], b: RuleRow['set']) => a.key === b.key && a.value === b.value
  if (same(mine, original) || same(saved, original) || same(mine, saved)) return
  return { mine, saved }
})
const newFlag = ref<EditorVariable>()
const busy = ref(false),
  error = ref(''),
  notice = ref(''),
  search = ref(''),
  eventSearch = ref('')
const alert = ref<HTMLElement>()
const detailPane = ref<HTMLFieldSetElement>()
const refs = ref<RefRow[]>([]),
  rounds = ref(1),
  trial = ref<Awaited<ReturnType<typeof playRules>>>()
const returnPace = ref<PaceRow>()
const rows = computed(() =>
  (tab.value === 'variable'
    ? data.value.variables.map(v => ({ id: v.key, label: v.label }))
    : tab.value === 'event'
      ? data.value.events.map(e => ({ id: e.id, label: e.observation }))
      : data.value.pacing.map(p => ({
          id: p.id,
          label: data.value.events.find(e => e.id === p.id)?.observation ?? p.id,
        }))
  ).filter(r => (r.label + ' ' + r.id).toLowerCase().includes(search.value.toLowerCase())),
)
const row = computed(() =>
  tab.value === 'variable' ? variable.value : tab.value === 'event' ? event.value : pace.value,
)
const id = computed(() =>
  tab.value === 'variable' ? variable.value.key : tab.value === 'event' ? event.value.id : pace.value.id,
)
const dirty = computed(() => active.value && !readOnly.value && JSON.stringify(row.value) !== baseline.value)
const locs = computed(() => props.records.filter(r => r.kind === 'location'))
const options = ref<Awaited<ReturnType<typeof eventOptions>>>()
const subscriptions = ref<InstanceType<typeof EventGrants>>()
const flags = computed(() => eventVariables(data.value.variables))
const eligible = computed(() =>
  data.value.events.filter(
    e => e.id === pace.value.id || (e.observation + ' ' + e.id).toLowerCase().includes(eventSearch.value.toLowerCase()),
  ),
)
const name = (key: string) => props.records.find(r => r.id === key)?.name ?? key
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v))
function suggestEvent() {
  let n = 1
  while (
    data.value.events.some(e => e.id === 'story:event-' + n) ||
    options.value?.types.includes('story.event-' + n + '@1')
  )
    n++
  event.value.id ||= 'story:event-' + n
  event.value.type ||= 'story.event-' + n + '@1'
}
async function refresh() {
  data.value = (await editorRequest<EditorProject>('open')).rules
}
function showRow(kind: Kind, key?: string) {
  newFlag.value = undefined
  conflict.value = undefined
  tab.value = kind
  active.value = true
  readOnly.value = false
  base.value = null
  refs.value = []
  stateReport.value = undefined
  if (kind === 'variable') {
    const selected = data.value.variables.find(r => r.key === key)
    readOnly.value = !!selected && !selected.editable
    variable.value = selected
      ? copy(selected.editable ? parseWorldVariable(selected) : selected)
      : { key: '', label: '', type: 'boolean', initial: false }
    if (selected) base.value = copy(variable.value)
  } else if (kind === 'event') {
    const selected = data.value.events.find(r => r.id === key)
    event.value = selected
      ? copy(selected)
      : {
          id: '',
          type: '',
          trigger: 'hard',
          location: locs.value[0]?.id ?? '',
          round: 1,
          observation: '',
          set: { key: flags.value[0]?.key ?? '', value: false },
        }
    if (selected) base.value = copy(selected)
  } else {
    const selected = data.value.pacing.find(r => r.id === key)
    pace.value = selected ? copy(selected) : { id: '', intensity: 'medium' }
    if (selected) base.value = copy(selected)
  }
  baseline.value = JSON.stringify(row.value)
}
async function load(kind: Kind, key?: string) {
  // The Host may already have committed this record. Bind the key, row and
  // baseline together before waiting for any supplemental reads.
  showRow(kind, key)
  if (kind === 'event') options.value = await editorRequest('event-candidates')
  if (key && kind !== 'pacing') {
    if (kind === 'variable') {
      stateReport.value = await editorRequest<StateReferenceReport>('state-references', {
        kind: 'world',
        id: key,
      })
    } else {
      refs.value = await editorRequest('rule-references', { kind: 'event', id: key })
      refs.value.push(...(await editorRequest<RefRow[]>('reflection-references', { kind: 'event', id: key })))
    }
  }
}
// A save is still in flight while its refreshed references are loading. Navigation
// and export must wait for that same operation, without issuing a second write.
let pending: Promise<void> | undefined
// A quick click on New may land between writing the row and refreshing its
// references. Only an explicit rule save may collect that click. Never re-run
// the write or clear a draft after an error.
const followSave = ref<'available' | 'new'>()
function focusNew() {
  const key = detailPane.value?.querySelector<HTMLInputElement>(':scope > label > input:not(:disabled)')
  if (!key) return
  key.focus({ preventScroll: true })
  key.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
}
function run(fn: () => Promise<void>, addNext = false) {
  if (busy.value) return pending
  if (fn === save && dirty.value && !returnPace.value && tab.value !== 'pacing')
    followSave.value = addNext ? 'new' : 'available'
  pending = execute(fn)
  return pending
}
async function execute(fn: () => Promise<void>) {
  let focusKey = false
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await fn()
    if (followSave.value === 'new' && !dirty.value) {
      search.value = ''
      eventSearch.value = ''
      showRow(tab.value)
      focusKey = true
      notice.value = '上一条已保存，正在新建' + labels[tab.value]
    }
  } catch (e) {
    const detail = e as { status?: number; details?: typeof conflict.value }
    if (detail.status === 409 && detail.details?.current && detail.details?.proposed) conflict.value = detail.details
    error.value = (e as Error).message
    await nextTick()
    alert.value?.scrollIntoView({ block: 'nearest' })
  } finally {
    followSave.value = undefined
    pending = undefined
    busy.value = false
    if (focusKey) {
      await nextTick()
      focusNew()
    }
  }
}
async function save() {
  try {
    await subscriptions.value?.flush()
    await tempo.value?.flush()
  } catch (e) {
    throw new Error((e as Error).message)
  }
  if (newFlag.value) throw new Error('请先保存或取消新建的布尔变量')
  if (conflict.value) throw new Error('请先处理规则的并发修改')
  if (!active.value || readOnly.value || !dirty.value) return
  const key = id.value
  try {
    data.value = await editorRequest('rule-save', { kind: tab.value, base: base.value, row: row.value })
  } catch (e) {
    if (!base.value && tab.value === 'variable' && (e as { status?: number }).status === 409)
      throw new Error('变量键已被占用。已保留输入，请换一个键再保存，或取消新建后打开已有变量。')
    if (tab.value !== 'event') throw e
    if (!base.value && (e as { status?: number }).status === 409)
      throw new Error('事件键已被占用，请换一个键或取消新建后打开已有事件。')
    const reason = eventSaveHint((e as Error).message, event.value)
    if (!reason) throw e
    throw new Error(reason + (base.value ? '已保留本次输入。' : '已保留输入，也可点「取消新建」。'))
  }
  if (returnPace.value && tab.value === 'event') {
    // The write already returned the updated event list. Return to the waiting
    // pacing draft before any optional event-only reads can block that handoff.
    const prior = returnPace.value
    returnPace.value = undefined
    showRow('pacing')
    pace.value = { ...prior, id: key }
  } else {
    try {
      await load(tab.value, key)
    } catch (e) {
      throw new Error('规则已保存，刷新相关信息失败。请重新打开这条记录。' + (e as Error).message)
    }
  }
  notice.value = '已保存'
}
function resolveConflict(keep: boolean, assignment?: 'mine' | 'saved') {
  const details = conflict.value
  if (!details) return
  const overlap = keep && assignmentConflict.value
  if (overlap && !assignment) return
  const current = copy(details.current)
  const result = { ...current } as Record<string, unknown>
  if (keep) {
    const original = (details.base ?? {}) as Record<string, unknown>,
      proposed = copy(row.value) as unknown as Record<string, unknown>
    for (const k of new Set([...Object.keys(original), ...Object.keys(proposed)])) {
      if (JSON.stringify(original[k]) === JSON.stringify(proposed[k])) continue
      if (k in proposed) result[k] = proposed[k]
      else delete result[k]
    }
  }
  if (overlap && assignment) result.set = copy(overlap[assignment])
  base.value = copy(current)
  baseline.value = JSON.stringify(current)
  if (tab.value === 'variable') variable.value = result as unknown as EditorVariable
  else if (tab.value === 'event') event.value = result as unknown as RuleRow
  else pace.value = result as unknown as PaceRow
  conflict.value = undefined
  error.value = ''
  notice.value = keep ? '已带入修改，请核对后保存' : '已采用并发保存的版本'
}
async function addFlag() {
  await run(async () => {
    if (!newFlag.value) return
    const v = parseWorldVariable({ ...newFlag.value, type: 'boolean' })
    try {
      data.value = await editorRequest('rule-save', { kind: 'variable', base: null, row: v })
    } catch (e) {
      if ((e as { status?: number }).status === 409) throw new Error('该变量键已存在，请取消新建后从列表选用，或另取键')
      throw e
    }
    event.value.set.key = v.key
    newFlag.value = undefined
  })
}
async function select(kind: Kind, key?: string, first = false) {
  if (followSave.value && kind === tab.value && key === undefined && !first) {
    followSave.value = 'new'
    return pending
  }
  await run(async () => {
    await save()
    if (returnPace.value || dirty.value) throw new Error('请先完成或取消当前节奏配置')
    search.value = ''
    eventSearch.value = ''
    await refresh()
    tab.value = kind
    await load(kind, first ? rows.value[0]?.id : key)
  })
  if (!key && !first && !busy.value && !error.value && kind === tab.value && !base.value) {
    await nextTick()
    focusNew()
  }
}
async function createPaced() {
  await run(async () => {
    await tempo.value?.flush()
    returnPace.value = copy(pace.value)
    await load('event')
    event.value.trigger = 'paced'
    event.value.observation = eventSearch.value
  })
}
function reset() {
  return run(async () => {
    if (newFlag.value) throw new Error('请先保存或取消新建的布尔变量')
    if (subscriptions.value?.dirty) throw new Error('请先保存或放弃插件事件订阅授权的修改')
    const prior = returnPace.value
    returnPace.value = undefined
    if (prior) {
      await load('pacing')
      pace.value = prior
    } else if (base.value) {
      await refresh()
      await load(tab.value, id.value)
    } else {
      await refresh()
      active.value = false
      conflict.value = undefined
    }
  })
}
async function follow(r: RefRow) {
  if (r.section === 'activity') emit('activity', r.id, r.choice!, r.field, 'world/' + id.value)
  else if (r.section === 'knowledge') emit('knowledge', r.id)
  else if (r.section === 'reflection') emit('reflection', r.choice ?? r.id)
  else if (r.section === 'test') {
    const position = /^steps\/(\d+)\//.exec(r.field)
    emit('test', r.id.replace(/\.json$/, ''), position ? Number(position[1]) : 0)
  } else if (r.section === 'interaction' || r.section === 'travelLock')
    emit('interaction', r.id, r.section === 'interaction' ? 'interactions' : 'travelLocks', r.field)
  else if (r.section === 'autonomy') emit('autonomy', r.id, r.field)
  else if (r.section === 'pacing' && r.field === 'stagnation.progress') {
    await select('pacing', undefined, true)
    await nextTick()
    tempo.value?.reveal()
  } else if (r.section === 'tables') emit('tables', r.id, r.field)
  else if (r.section === 'grant' && r.choice) {
    const pair = r.choice
    await select('event', data.value.events.find(e => e.type === pair.split('/')[1])?.id)
    await nextTick()
    subscriptions.value?.reveal(pair)
  } else if (r.section === 'event' || r.section === 'pacing') await select(r.section, r.id)
}
async function play() {
  await run(async () => {
    await save()
    trial.value = await editorRequest('rule-play', { rounds: rounds.value })
  })
}
function wakes(ids: string[]) {
  if (ids.length) event.value.wakeCharacters = ids
  else delete event.value.wakeCharacters
}
defineExpose({
  tab,
  dirty: computed(
    () => !!(dirty.value || newFlag.value || returnPace.value || subscriptions.value?.dirty || tempo.value?.dirty),
  ),
  async flush() {
    if (pending) {
      await pending
      if (error.value) throw new Error(error.value)
    }
    if (busy.value) throw new Error('请等当前规则操作完成')
    await run(() => save())
    if (error.value) throw new Error(error.value)
    if (returnPace.value || dirty.value) throw new Error('请先完成或取消当前节奏配置')
  },
})
onMounted(() => {
  void run(async () => {
    await refresh()
    if (props.initialTab === 'tempo') {
      await load('pacing', props.initialEvent ?? data.value.pacing[0]?.id)
      await nextTick()
      tempo.value?.reveal()
    } else if (props.initialGrant) {
      const pair = props.initialGrant
      await load('event', data.value.events.find(e => e.type === pair.split('/')[1])?.id)
      await nextTick()
      subscriptions.value?.reveal(pair)
    } else if (props.initialEvent || props.initialTab === 'event')
      await load('event', props.initialEvent ?? data.value.events[0]?.id)
    else await load('variable', props.initialVariable ?? data.value.variables[0]?.key)
  })
})
</script>
<template>
  <div class="rule-desk">
    <header class="rule-nav">
      <h2>变量与世界事件</h2>
      <div role="group" aria-label="规则分类">
        <button
          v-for="(label, k) in labels"
          :key="k"
          :disabled="busy"
          :aria-pressed="tab === k"
          @click="select(k, undefined, true)"
        >
          {{ label }}
        </button>
        <button
          :disabled="busy"
          data-help="在日常交互中设置每位操作者跨回合保留的值。切换前会尝试保存当前规则。"
          @click="emit('personal')"
        >
          操作者个人状态 ↗
        </button>
      </div>
      <div class="rule-result">
        <p v-if="error" ref="alert" role="alert" class="feedback">{{ error }}</p>
        <p v-else class="feedback" role="status">
          {{
            followSave === 'new'
              ? '保存中，成功后自动打开新记录'
              : followSave
                ? '保存中，可以继续点新建'
                : dirty
                  ? '有未保存修改 · 切换时会尝试保存'
                  : notice
          }}
        </p>
      </div>
    </header>
    <aside v-if="conflict">
      <h3>这条规则已被其他编辑修改</h3>
      <details>
        <summary>查看已保存值和当前草稿</summary>
        <pre>{{ JSON.stringify(conflict.current, null, 2) }}</pre>
        <pre>{{ JSON.stringify(row, null, 2) }}</pre>
      </details>
      <template v-if="assignmentConflict">
        <p>双方都改了写入状态或值。请选择一组，其他改动会保留在草稿中。</p>
        <button
          v-for="choice in ['saved', 'mine'] as const"
          :key="choice"
          type="button"
          @click="resolveConflict(true, choice)"
        >
          {{ choice === 'saved' ? '保留已保存的写入' : '保留我的写入' }} · {{ assignmentConflict[choice].key }} =
          {{ assignmentConflict[choice].value ? '是' : '否' }}
        </button>
      </template>
      <button v-else @click="resolveConflict(true)">在最新记录上核对本次修改</button>
      <button @click="resolveConflict(false)">{{ assignmentConflict ? '放弃我的全部修改' : '采用已保存值' }}</button>
    </aside>
    <PacingSettings v-if="tab === 'pacing'" ref="tempo" :inert="busy" />
    <p v-if="tab === 'event'" class="arrival">
      发生地点决定现场观察范围。世界事件不判断玩家或 NPC
      首次到达。玩家的首访剧情可用活动的「位于…」和「仅自动触发一次」。
      <button :disabled="busy" @click="emit('autoStart')">打开活动画布 · 自动开始</button>
      <br />玩家首次进入 RPG 地图的描述可在「RPG 玩法 → 遭遇地图 → 初到描述」设置。
    </p>
    <div class="rule-grid">
      <section class="index">
        <label>查找记录<input type="search" v-model="search" :disabled="busy" placeholder="按名称或键查找" /></label
        ><button
          class="add"
          :disabled="busy && followSave !== 'available'"
          @click="select(tab)"
          :data-help="
            followSave === 'available' ? '保存成功后自动打开下一条空草稿。' : '先保存正在编辑的规则，再打开新草稿。'
          "
        >
          新建{{ labels[tab] }}
        </button>
        <div v-if="tab === 'event' && active" class="event-preview">
          <figure class="event-flow" aria-label="世界事件流程">
            <figcaption>{{ dirty || !base ? '草稿' : '当前规则' }} · 事件流程</figcaption>
            <div>
              {{ event.when ? '日历达到门槛' : event.trigger === 'paced' ? '节奏选中' : '固定回合' }} →
              {{ name(event.location) }} · {{ event.id || '待填写事件键' }}
            </div>
            <ul>
              <li>
                写入 {{ flags.find(v => v.key === event.set.key)?.label ?? event.set.key }} =
                {{ event.set.value ? '是' : '否' }}
              </li>
              <li>
                {{
                  event.audience === 'global'
                    ? '全世界'
                    : !event.audience || event.audience === 'scene'
                      ? '现场角色'
                      : '符合观察条件的角色'
                }}收到观察文字
              </li>
              <li v-if="event.wakeCharacters?.length">
                符合唤醒条件的观察者中，{{ event.wakeCharacters.map(name).join('、') }} 可获决策机会
              </li>
            </ul>
          </figure>
          <p v-if="!base" class="identity">
            事件键在包内唯一，保存后锁定，例如 <code>town:bell</code>。事件类型供插件订阅，带版本号，例如
            <code>town.bell@1</code>。
            <button
              type="button"
              data-help="只为还没有填写的事件键和类型生成建议值。保存前仍可修改。"
              :disabled="busy || (!!event.id && !!event.type)"
              @click="suggestEvent"
            >
              补全空白键和类型
            </button>
          </p>
        </div>
        <div class="rows">
          <button
            v-for="r in rows"
            class="entry"
            :key="r.id"
            :disabled="busy"
            :aria-pressed="active && !!base && r.id === id"
            @click="select(tab, r.id)"
          >
            <b>{{ r.label }}</b
            ><small>{{ r.id }}</small>
          </button>
        </div>
      </section>
      <fieldset ref="detailPane" class="detail" v-if="active" :disabled="busy">
        <header>
          <h3>{{ base ? '编辑' : '新建' }}{{ labels[tab] }}</h3>
          <button v-if="!base" type="button" @click="reset">取消新建{{ returnPace ? '并返回节奏表' : '' }}</button>
        </header>
        <template v-if="tab === 'variable'"
          ><template v-if="readOnly">
            <p>{{ variable.label }} · {{ variable.key }}　源脚本声明，定义见 scripts/status.js。</p>
            <p>角色可见地点 · {{ variable.locations?.map(name).join('、') ?? '所有地点' }}</p>
            <p v-if="variable.bar">玩家状态栏固定已知值</p>
            <p v-if="variable.playerTruth">玩家前端可读取真值</p>
          </template>
          <template v-else>
            <VariableFields v-model="variable" :locked="!!base" />
            <small v-if="variable.type !== 'boolean'">
              世界事件只能写入布尔变量。要用事件切换剧情阶段，可为每个阶段设置一个「是否已开始」标记。
            </small>
            <VariableVisibility v-model="variable" :locations="locs" />
          </template>
        </template>
        <template v-if="tab === 'event'">
          <EventGrants v-if="options" ref="subscriptions" :options="options" />
          <label>事件键（必填）<input v-model="event.id" :disabled="!!base" placeholder="town:bell" /></label>
          <label
            >事件类型（必填）<input v-model="event.type" list="known-event-types" placeholder="town.bell@1"
          /></label>
          <datalist id="known-event-types"><option v-for="t in options?.types" :key="t" :value="t" /></datalist>
          <label
            >发生地点（必填）<select
              data-help="事件发生时看角色实际所在地点。若只通知现场角色，已离开的角色可能错过提示。"
              v-model="event.location"
            >
              <option
                v-for="l in locs"
                :key="l.id"
                :disabled="event.sceneNotices?.some(n => n.locations.includes(l.id))"
                :value="l.id"
              >
                {{ l.name }}
              </option>
            </select></label
          >
          <small v-if="!event.audience || event.audience === 'scene'"
            >仅通知现场角色。开局后先离开此地的玩家可能错过提示，请在首回合移动后核对。</small
          >
          <EventConditions v-if="options" :row="event" :options="options" @change="v => (event = v)" />
          <label>观察文字（必填）<textarea v-model="event.observation" maxlength="512" /></label>
          <label
            >唤醒角色（可选，可多选）<select
              data-help="只给符合唤醒条件的观察者行动机会。收到事件、获得机会和实际行动需分别核对。"
              multiple
              :value="event.wakeCharacters ?? []"
              @change="wakes(Array.from(($event.target as HTMLSelectElement).selectedOptions, o => o.value))"
            >
              <option v-for="a in options?.actors" :value="a.id" :key="a.id">{{ a.name }}</option>
            </select></label
          >
          <label
            >写入状态（必填）<select v-model="event.set.key">
              <option v-if="!flags.length" value="">先在世界变量中创建布尔变量</option>
              <option v-for="v in flags" :key="v.key" :value="v.key">{{ v.label }} · {{ v.key }}</option>
            </select></label
          ><button :disabled="!!newFlag" @click="newFlag = { key: '', label: '', initial: false, type: 'boolean' }">
            新建布尔变量
          </button>
          <section v-if="newFlag">
            <label>新布尔变量的键<input v-model="newFlag.key" /></label
            ><label>新布尔变量的名称<input v-model="newFlag.label" /></label
            ><label>布尔初值<BooleanValue label="布尔初值" v-model="newFlag.initial" /></label
            ><button @click="addFlag">创建变量并选用</button><button @click="newFlag = undefined">取消新变量</button>
          </section>
          <label>写入值<BooleanValue label="写入值" v-model="event.set.value" /></label>
        </template>
        <template v-if="tab === 'pacing'"
          ><label>查找事件<input type="search" v-model="eventSearch" /></label
          ><label
            >事件（必填）<select v-model="pace.id" :disabled="!!base">
              <option value="">选择节奏事件</option>
              <option v-for="e in eligible" :key="e.id" :value="e.id" :disabled="e.trigger !== 'paced'">
                {{ e.observation }} · {{ e.id }}{{ e.trigger === 'paced' ? '' : ' · 固定触发，不适用于节奏表' }}
              </option>
            </select></label
          >
          <button v-if="!base" @click="createPaced">新建节奏事件</button>
          <label
            >强度<select v-model="pace.intensity">
              <option value="low">低</option>
              <option value="medium">中</option>
              <option value="high">高</option>
            </select></label
          ></template
        >
        <div>
          <button class="primary" :disabled="!dirty" @click="run(save)">保存规则</button
          ><button v-if="tab !== 'pacing' && !returnPace" :disabled="!dirty" @click="run(save, true)">
            保存并新建{{ labels[tab] }}</button
          ><button v-if="base && dirty" @click="reset">放弃本次输入</button>
        </div>
        <section v-if="base && tab !== 'pacing'">
          <h3>被哪些地方引用</h3>
          <small v-if="stateReport && dirty">引用按已保存的规则显示，保存后会重新检查。</small>
          <StateReferenceList
            v-if="stateReport"
            :report="stateReport"
            :query="{ kind: 'world', id }"
            @follow="follow"
          />
          <template v-else>
            <button v-for="r in refs" :key="[r.section, r.id, r.choice ?? '', r.field].join('/')" @click="follow(r)">
              {{ r.label }}
            </button>
            <p v-if="!refs.length">尚无表单引用</p>
          </template>
        </section>
      </fieldset>
    </div>
    <section class="trial">
      <h3>事件测试</h3>
      <label>从开局等待的回合数<input v-model.number="rounds" type="number" min="1" max="16" /></label
      ><button :disabled="busy" @click="play">运行事件测试</button>
      <template v-if="trial"
        ><p v-if="!trial.occurrences.length">这些回合内没有世界事件发生。</p>
        <p v-for="o in trial.occurrences" :key="o.seq + '-' + o.id">
          {{ o.id }} · 观察者 {{ o.witnesses.map(name).join('、') || '无' }} · 获得唤醒机会
          {{ o.wakeRecipients.map(name).join('、') || '无' }}
        </p>
        <div v-for="t in trial.timeline" :key="t.round">
          <p v-for="(l, i) in t.lines" :key="i">第 {{ t.round }} 回合 · {{ l.text }}</p>
        </div></template
      >
    </section>
  </div>
</template>
<style scoped>
.rule-desk {
  container-type: inline-size;
  padding: 8px clamp(12px, 1.5vw, 26px) 22px;
  color: #243e35;
  min-width: 0;
}
.event-flow {
  margin: 0;
  padding: 0.72rem 0.88rem;
  color: var(--work-ink, #243e35);
  border-left: 3px solid var(--accent, #507161);
  background: var(--bar, #edf2eb);
  overflow-wrap: anywhere;
}
.event-flow ul {
  margin: 6px 0 0;
  padding-left: 22px;
}
.rule-desk header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 15px;
  flex-wrap: wrap;
}
.rule-desk h2 {
  margin: 0;
}
.rule-desk button {
  padding: 7px 12px;
  margin: 3px;
  border: 1px solid #acbcb0;
  border-radius: 4px;
  background: #fff;
  color: inherit;
  cursor: pointer;
}
.rule-desk button[aria-pressed='true'],
.rule-desk .primary {
  background: #285344;
  color: white;
}
.rule-desk button:disabled {
  opacity: 0.55;
  cursor: default;
}
.rule-grid {
  border: 0;
  border-top: 1px solid #cad3cc;
  padding: 0;
  display: grid;
  grid-template-columns: clamp(245px, 28%, 410px) minmax(0, 1fr);
  gap: 0.6rem;
  margin: 12px 0;
}
.index,
.detail {
  padding: 14px;
  min-width: 0;
}
.index {
  border-right: 1px solid #cad3cc;
  align-self: start;
}
.index .rows {
  overflow-y: auto;
  max-height: 42vh;
  scrollbar-gutter: stable;
}
.index .add {
  width: calc(100% - 6px);
  margin-block: 4px;
}
.rule-nav {
  padding-block: 6px;
  border-bottom: 1px solid var(--work-line);
}
.rule-nav .rule-result {
  flex: 1 1 12rem;
  text-align: right;
  min-width: 0;
}
.rule-nav .feedback {
  margin: 0;
  max-height: 4.5em;
  overflow: auto;
}
.rule-nav .feedback[role='status'] {
  color: var(--work-muted);
}
.rule-desk .detail > header {
  min-height: 38px;
}
.event-preview {
  margin: 0.6rem 0;
}
.event-flow figcaption {
  color: var(--accent);
  font-weight: 600;
  margin-bottom: 0.25rem;
}
.event-preview .event-flow > div,
.event-preview .event-flow li {
  background: transparent !important;
}
.event-flow li + li {
  margin-top: 0.26rem;
}
.rule-desk :deep(:is(input, button, textarea, select)) {
  scroll-margin-top: 5rem;
}
@media (min-height: 650px) {
  @container (min-width:850px) {
    .rule-desk > header.rule-nav {
      position: sticky;
      top: 0;
      z-index: 5;
      gap: 0.4rem 0.9rem;
      background: var(--panel);
    }
    .index {
      position: sticky;
      top: 4.75rem;
      max-height: calc(100vh - 16rem);
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }
    .index .rows {
      max-height: none;
      min-height: 6rem;
    }
    .index :is(.add, label, .event-preview) {
      flex-shrink: 0;
    }
  }
}
@container (max-width:849px) {
  .rule-nav .rule-result {
    text-align: left;
    flex-basis: 100%;
  }
  .rule-desk header.rule-nav {
    gap: 0.35rem;
  }
}
@container (max-width:680px) {
  .rule-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .index,
  .detail {
    padding-inline: 0;
  }
  .index {
    border-inline: none;
  }
  .index .rows {
    max-height: 24vh;
  }
}

.entry {
  display: block;
  width: 100%;
  text-align: left;
}
.entry small {
  display: block;
  overflow-wrap: anywhere;
}
.detail {
  border: 0;
  margin: 0;
  max-width: 680px;
}
.detail h3,
.trial h3 {
  margin: 6px 0 12px;
}
.rule-desk :deep(label) {
  display: grid;
  gap: 4px;
  margin: 9px 0;
  font-size: 14px;
}
.rule-desk :deep(input:not([type='checkbox'])),
.rule-desk :deep(select),
.rule-desk :deep(textarea) {
  box-sizing: border-box;
  width: 100%;
  border: 1px solid #a9b8af;
  border-radius: 4px;
  background: white;
  color: #203a30;
  font: inherit;
  padding: 7px;
}
.feedback {
  margin: 8px 0;
  min-height: 1.5em;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.arrival,
.identity {
  margin: 6px 0 12px;
  font-size: 14px;
  line-height: 1.55;
}
.rule-desk [role='alert'] {
  color: #ffab9a;
}
.trial {
  border-top: 1px solid #c3cec6;
  padding-top: 12px;
}
.trial input {
  max-width: 100px;
}
@media (max-width: 760px) {
  .rule-grid {
    grid-template-columns: 1fr;
  }
  .index {
    border-right: 0;
  }
}
</style>
