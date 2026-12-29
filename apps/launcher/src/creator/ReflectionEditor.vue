<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, type Ref } from 'vue'
import type { reflectionBook, ReflectionDraft, TriggerDraft } from '../../../host/src/editor/reflection.ts'
import type { ConfigField, ConfigRecords } from '@perspectra/world-pack/editor-config'
import { newField } from './config-form.ts'
import { editorRequest } from './editor-api.ts'
import ConfigFieldEditor from './ConfigFieldEditor.vue'

const props = defineProps<{ initialId?: string | undefined }>()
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
  if (!row.value) index.value = 0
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
const read = async () => load(await editorRequest<Book>('reflection'))
async function save() {
  if (!book.value || !dirty.value) return
  load(await editorRequest<Book>('reflection-save', { base: book.value.base, config: draft.value }))
  notice.value = '反思配置已保存'
}
function add() {
  index.value = draft.value.triggers.length
  draft.value.triggers.push({ kind: 'conversation' })
}
function remove() {
  draft.value.triggers.splice(index.value, 1)
  index.value = Math.max(0, index.value - 1)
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
onMounted(() =>
  run(async () => {
    index.value = Number(props.initialId ?? 0)
    await read()
  }),
)
</script>
<template>
  <section class="reflection">
    <h2>角色反思</h2>
    <p>触发器只提供反思机会。角色依据自己的新证据决定是否更新认知，名单不会授予额外信息或自动行动权限。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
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
      <div>
        <label v-if="draft.triggers.length"
          >反思触发器
          <select v-model.number="index" aria-label="反思触发器">
            <option v-for="(r, i) in draft.triggers" :key="i" :value="i">
              {{ i + 1 }} · {{ names[r.kind] }} {{ r.key }}
            </option>
          </select>
        </label>
        <button :disabled="draft.triggers.length >= 64" @click="add">添加触发器</button>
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
        <div v-if="Array.isArray(row.actors)">
          <label v-for="a in book.actors" :key="a.id">
            <input type="checkbox" v-model="row.actors" :value="a.id" />{{ a.name }} · {{ a.id }}
          </label>
        </div>
      </template>
      <div>
        <button :disabled="!dirty" @click="run(save)">保存反思配置</button>
        <button v-if="dirty" @click="run(read)">放弃修改并重新载入</button>
      </div>
    </fieldset>
  </section>
</template>
<style scoped>
.reflection {
  padding: 1rem;
  max-width: 48rem;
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
[role='alert'] {
  color: #93372b;
}
</style>
