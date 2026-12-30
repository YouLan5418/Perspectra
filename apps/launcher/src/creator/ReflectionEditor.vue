<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, type Ref } from 'vue'
import type { reflectionBook, ReflectionDraft, TriggerDraft } from '../../../host/src/editor/reflection.ts'
import type { ConfigField, ConfigRecords } from '@perspectra/world-pack/editor-config'
import { triggerIndex } from './role-config.ts'
import { newField } from './config-form.ts'
import { editorRequest } from './editor-api.ts'
import ConfigFieldEditor from './ConfigFieldEditor.vue'
import ConfigReferenceSet from './ConfigReferenceSet.vue'
import { inOutlineOrder } from './workbench-model.ts'
const props = defineProps<{ initialId?: string | undefined; actorOrder?: string[] }>()
const emit = defineEmits<{ frames: []; jump: [target: 'actor-tree', id?: string] }>()
type Book = Awaited<ReturnType<typeof reflectionBook>>
const names = {
  beat: '剧情节拍',
  status: '状态变化',
  'world-event': '世界事件',
  'activity-end': '活动结束',
  conversation: '对话累计',
}
const limits = {
  beat: '仅在该剧情节拍成功提交后触发。',
  status: '只有已获知这次变化的角色才会入选。',
  'world-event': '只有收到该事件个人观察的角色才会入选。',
  'activity-end': '限正常结束时的参与者。暂停、逃离和放弃不会触发。',
  conversation: '统计最近 256 个事件位置中的本人有效观察。本周期还需有新观察，旁听到有人私聊不计入私信。',
}
const book = shallowRef<Book>()
// Keep nested edits reactive without recursively expanding the JSON type of a status target.
const draft: Ref<ReflectionDraft> = ref({ triggers: [] })
const index = ref(0)
const actorsInOrder = computed(() => inOutlineOrder(book.value?.actors ?? [], props.actorOrder))
const actor = computed(() => book.value?.actors.find(a => a.id === props.initialId))
function audience(r: TriggerDraft) {
  if (!Array.isArray(r.actors)) return r.actors === 'present' ? '在场角色' : '目击角色'
  return r.actors.map(id => book.value?.actors.find(a => a.id === id)?.name ?? id).join('、') || '待选角色'
}
const error = ref(''),
  notice = ref(''),
  busy = ref(false)
const dirty = computed(() => !!book.value && JSON.stringify(book.value.config) !== JSON.stringify(draft.value))
const row = computed(() => draft.value.triggers[index.value])
const options = computed(() =>
  row.value && row.value.kind !== 'conversation' ? (book.value?.options[row.value.kind] ?? []) : [],
)
const status = computed(() => book.value?.options.status.find(v => v.id === row.value?.key))
const records: ConfigRecords = { characters: [], locations: [], items: [], player: '' }
const targetSchema = computed<ConfigField>(() => {
  const field = status.value
  if (!field) return {}
  if (field.choices?.length) return { enum: field.choices }
  if (field.type === 'object' || field.type === 'array') return {}
  return { type: field.type === 'number' ? 'integer' : field.type }
})
function load(data: Book) {
  book.value = data
  draft.value = JSON.parse(JSON.stringify(data.config))
  if (!row.value) index.value = actor.value ? -1 : 0
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = notice.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function read() {
  load(await editorRequest<Book>('reflection'))
  index.value = triggerIndex(draft.value.triggers, props.initialId)
}
async function save() {
  if (!book.value || !dirty.value) return
  load(await editorRequest<Book>('reflection-save', { base: book.value.base, config: draft.value }))
  notice.value = '反思配置已保存'
}
function add() {
  index.value = draft.value.triggers.length
  draft.value.triggers.push({ kind: 'conversation', ...(actor.value ? { actors: [actor.value.id] } : {}) })
}
function remove() {
  draft.value.triggers.splice(index.value, 1)
  index.value = actor.value ? -1 : Math.max(0, index.value - 1)
}
function changeKind(kind: TriggerDraft['kind']) {
  const actors = row.value?.actors
  draft.value.triggers[index.value] = {
    kind,
    ...(actors ? { actors } : {}),
    ...(kind === 'conversation' ? {} : { key: '' }),
  }
}
function changeTarget(key: string) {
  row.value!.key = key
  delete row.value!.to
}
function toggleTarget(enabled: boolean) {
  if (!enabled) delete row.value!.to
  else
    row.value!.to =
      status.value?.type === 'object' ? {} : status.value?.type === 'array' ? [] : newField(targetSchema.value)
}
function channel(key: Book['channels'][number], checked: boolean) {
  const current = row.value!.channels ?? ['speech']
  row.value!.channels = checked ? [...current, key] : current.filter(v => v !== key)
}
defineExpose({
  dirty,
  async flush() {
    if (busy.value) throw new Error('请等反思配置处理完成')
    await save()
  },
})
onMounted(() => run(read))
</script>
<template>
  <section class="reflection">
    <h2>反思与习惯</h2>
    <p>触发器决定角色何时有机会反思。角色只能依据自己收到的新观察学习习惯。选进名单不会额外透露信息或授权行动。</p>
    <details>
      <summary>如何测试角色学会习惯并自动移动？</summary>
      <ol>
        <li>例如添加「对话累计」，指定角色，把最少观察条数设为 2。</li>
        <li>
          打开世界帧调试器，先在「新录制的反思与习惯」选「开启反思 · 允许习惯移动」，再新建录制。授权只对这次测试有效。
        </li>
        <li>让角色听到两次不同的现场对白。出现反思窗口后选本人观察，填写摘要和可达目的地，提交习惯提议。</li>
        <li>
          让玩家移到另一地点，给角色留出空闲回合。启用状态脚本且没有进行中的活动时，也可选「静观一回合」。被叫住的角色会优先回应。
        </li>
        <li>回看世界帧，分别检查「已学会自动习惯」和「习惯已执行」。可从实测生成用例，加入这两条断言再回放。</li>
      </ol>
      <p>要预先安排醒来后优先尝试的动作，请使用行为树。强流程活动的阶段与结算在活动画布配置。</p>
      <button
        :disabled="busy"
        data-help="预先安排醒来后优先尝试的动作，与反思后学习的习惯分开配置。"
        @click="emit('jump', 'actor-tree', actor?.id)"
      >
        配置角色行为树
      </button>
    </details>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else class="save-state" role="status">
      {{ dirty ? '当前反思配置有未保存修改' : notice || '先配置触发和对象，再在新录制中开启反思。' }}
    </p>
    <p v-if="book?.warning">{{ book.warning }}</p>
    <p v-if="book?.unlisted" role="alert">发现未登记的 cognition-reflection.json，请先核对源清单。</p>
    <fieldset v-if="book" :disabled="busy || book.unlisted">
      <p v-if="book.legacy">已载入节拍名单。改用其他触发方式或指定预算时，保存会将原有名单一并转成触发列表。</p>
      <div>
        <label
          >每周期最多反思次数
          <input
            type="number"
            min="1"
            max="12"
            :value="draft.maxCallsPerCycle ?? 4"
            @input="draft.maxCallsPerCycle = ($event.target as HTMLInputElement).valueAsNumber"
        /></label>
        <button v-if="draft.maxCallsPerCycle !== undefined" @click="delete draft.maxCallsPerCycle">
          恢复默认 4 次
        </button>
      </div>
      <p v-if="actor">
        当前角色为{{ actor.name }} · {{ actor.id }}。新增触发器会预选此角色，已有的目击和在场规则仍可能适用。
      </p>
      <div>
        <label v-if="draft.triggers.length" class="trigger-picker"
          >反思触发器
          <select
            v-model.number="index"
            aria-label="反思触发器"
            :title="row ? audience(row) : undefined"
            data-help="选择允许角色从经历中学习的时机，触发反思不会直接执行习惯。"
          >
            <option v-if="index === -1" disabled :value="-1">选择已有触发器</option>
            <option v-for="(r, i) in draft.triggers" :key="i" :value="i">
              {{ i + 1 }} · {{ names[r.kind] }} {{ r.key }} · {{ audience(r) }}
            </option>
          </select>
        </label>
        <button :disabled="draft.triggers.length >= 64" @click="add">
          {{ actor ? '为' + actor.name + '添加触发器' : '添加触发器' }}
        </button>
        <button v-if="row" @click="remove">移除当前触发器</button>
      </div>
      <template v-if="row">
        <label
          >触发方式
          <select
            :value="row.kind"
            aria-label="触发方式"
            @change="changeKind(($event.target as HTMLSelectElement).value as TriggerDraft['kind'])"
          >
            <option v-for="k in book.kinds" :key="k" :value="k">{{ names[k] }}</option>
          </select>
        </label>
        <small>{{ limits[row.kind] }}</small>
        <template v-if="row.kind === 'conversation'">
          <label
            >最少观察条数
            <input
              type="number"
              min="2"
              max="30"
              :value="row.minimumObservations ?? 6"
              @input="row.minimumObservations = ($event.target as HTMLInputElement).valueAsNumber"
            />
          </label>
          <div>
            计入渠道
            <label v-for="c in book.channels" :key="c">
              <input
                type="checkbox"
                :checked="(row.channels ?? ['speech']).includes(c)"
                :disabled="(row.channels ?? ['speech']).length === 1 && (row.channels ?? ['speech']).includes(c)"
                @change="channel(c, ($event.target as HTMLInputElement).checked)"
              />
              {{ c === 'speech' ? '现场对白' : '私信' }}
            </label>
          </div>
        </template>
        <template v-else>
          <label
            >触发目标
            <select
              aria-label="触发目标"
              :value="row.key"
              @change="changeTarget(($event.target as HTMLSelectElement).value)"
            >
              <option value="" disabled>{{ options.length ? '选择已有记录' : '暂无候选，请先建立对应记录' }}</option>
              <option v-if="row.key && !options.some(v => v.id === row?.key)" :value="row.key" disabled>
                {{ row.key }} · 待核对
              </option>
              <option v-for="o in options" :key="o.id" :value="o.id">
                {{ o.name === o.id ? o.id : o.name + ' · ' + o.id }}
              </option>
            </select>
          </label>
          <template v-if="row.kind === 'status' && row.key">
            <label
              ><input
                type="checkbox"
                :checked="row.to !== undefined"
                @change="toggleTarget(($event.target as HTMLInputElement).checked)"
              />限定变化后的值</label
            >
            <ConfigFieldEditor
              v-if="row.to !== undefined"
              :key="index + '|' + row.key"
              mode="components"
              :records="records"
              :config="{}"
              :schema="targetSchema"
              :value="row.to"
              :path="['to']"
              label="目标值"
              @change="v => (row!.to = v)"
            />
          </template>
        </template>
        <label
          >反思对象
          <select
            :value="Array.isArray(row.actors) ? 'list' : (row.actors ?? 'witnesses')"
            aria-label="反思对象"
            @change="
              row.actors =
                ($event.target as HTMLSelectElement).value === 'list'
                  ? []
                  : (($event.target as HTMLSelectElement).value as 'witnesses' | 'present')
            "
          >
            <option value="witnesses">目击角色</option>
            <option value="present">触发时在场的角色</option>
            <option value="list">指定 NPC 名单</option>
          </select>
        </label>
        <ConfigReferenceSet
          v-if="Array.isArray(row.actors)"
          :key="index"
          label="指定 NPC 名单"
          :choices="actorsInOrder"
          :values="row.actors"
          :min="1"
          @change="ids => (row!.actors = ids)"
        />
      </template>
      <div>
        <button :disabled="!dirty" @click="run(save)">保存反思配置</button>
        <button v-if="dirty" @click="run(read)">放弃修改并重新载入</button>
        <button
          v-if="draft.triggers.length"
          data-help="在新录制里授权反思，分别检查习惯学习和执行结果。"
          @click="emit('frames')"
        >
          {{ dirty ? '保存并打开世界帧调试器' : '打开世界帧调试器' }}
        </button>
      </div>
    </fieldset>
  </section>
</template>
<style scoped>
.reflection {
  padding: 1rem;
  max-width: 48rem;
  display: grid;
  gap: 0.65rem;
}
summary {
  cursor: pointer;
  color: var(--accent);
}
ol {
  list-style: decimal;
  padding-left: 1.5rem;
}
details > :not(summary) {
  margin-top: 0.45rem;
}
fieldset {
  display: grid;
  gap: 0.8rem;
  min-width: 0;
  padding: 0;
  border: 0;
}
fieldset > div,
label {
  max-width: 100%;
  display: flex;
  align-items: center;
  gap: 0.55rem;
  flex-wrap: wrap;
}
input,
select,
button {
  padding: 0.4rem;
  max-width: 100%;
}
.trigger-picker {
  min-width: 0;
  max-width: 100%;
}
.trigger-picker select {
  flex: 1;
  min-width: min(14rem, 100%);
  width: min(18rem, 100%);
  max-width: 100%;
}
.reflection .save-state {
  margin: 0;
  min-height: 1.55em;
  color: var(--work-muted);
}
[role='alert'] {
  color: #ffab9a;
}
</style>
