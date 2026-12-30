<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import type { pacingBook } from '../../../host/src/editor/pacing-settings.ts'
import type { PacingSettings } from '../../../host/src/editor/rule-source.ts'
import { editorRequest } from './editor-api.ts'

type Book = ReturnType<typeof pacingBook>
const levels = { low: '低', medium: '中', high: '高' } as const
const book = shallowRef<Book>()
const draft = ref<PacingSettings>()
const busy = ref(false),
  error = ref(''),
  notice = ref('')
const panel = ref<HTMLDetailsElement>()
const dirty = computed(() => !!draft.value && JSON.stringify(draft.value) !== JSON.stringify(book.value?.config))
function reset(next: Book) {
  book.value = next
  draft.value = next.config ? structuredClone(next.config) : undefined
}
async function load() {
  busy.value = true
  error.value = notice.value = ''
  try {
    reset(await editorRequest<Book>('pacing'))
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function flush() {
  if (!dirty.value) return
  if (busy.value) throw new Error('请等待节奏设置保存完成')
  busy.value = true
  error.value = notice.value = ''
  try {
    reset(await editorRequest<Book>('pacing-save', { base: book.value?.config, config: draft.value }))
    notice.value = '节奏设置已保存'
  } catch (e) {
    error.value = (e as Error).message
    reveal()
    throw new Error(error.value)
  } finally {
    busy.value = false
  }
}
function reveal() {
  if (panel.value) {
    panel.value.open = true
    panel.value.scrollIntoView({ block: 'nearest' })
  }
}
function toggleActivity(key: string) {
  const d = draft.value!
  d.activities ??= {}
  if (Object.hasOwn(d.activities, key)) {
    delete d.activities[key]
    if (!Object.keys(d.activities).length) delete d.activities
  } else d.activities[key] = { intensity: 'medium' }
}
function repeat(target: { repeatAfterRounds?: number }, e: Event) {
  const field = e.target as HTMLInputElement
  if (field.value === '') delete target.repeatAfterRounds
  else target.repeatAfterRounds = field.valueAsNumber
}
function toggleStagnation() {
  const d = draft.value!
  if (d.stagnation) delete d.stagnation
  else
    d.stagnation = { afterRounds: 4, maxChance: 1, maxTensionBoost: 0.25, progress: { statuses: [], activities: [] } }
}
defineExpose({ dirty, flush, reveal })
onMounted(load)
</script>
<template>
  <details ref="panel" class="tempo">
    <summary>全局节奏 · 候选概率、冷却与自动活动{{ dirty ? '（有修改）' : '' }}</summary>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="notice && !dirty" role="status">{{ notice }}</p>
    <p v-if="book && !book.editable">
      保留现有 scripts/pacing.js。已启用的手写节奏可在「规则脚本」中编辑。未启用或生成区已被改动的文件请在包内核对。
    </p>
    <fieldset v-if="draft && book" :disabled="busy">
      <p>
        保存后，导出和规则测试会启用
        official-pacing。只有加入节奏表的事件和选中的自动活动参加抽取。高强度的恢复期从其冷却结束后算起。
      </p>
      <div class="numbers">
        <label>周期回合数<input v-model.number="draft.cycleRounds" type="number" min="2" max="100000" /></label>
        <label
          >基础概率（0 至 1）<input v-model.number="draft.chance" type="number" min="0" max="1" step="any"
        /></label>
        <label v-for="(label, level) in levels" :key="level"
          >{{ label }}强度冷却回合数<input
            v-model.number="draft.cooldownRounds[level]"
            type="number"
            min="0"
            max="100000"
        /></label>
        <label
          >高强度恢复回合数<input v-model.number="draft.recoveryRounds" type="number" min="0" max="100000"
        /></label>
        <label
          >同项重复间隔<input
            :value="draft.repeatAfterRounds"
            placeholder="默认 0"
            type="number"
            min="0"
            max="100000"
            @input="repeat(draft, $event)"
        /></label>
      </div>
      <h4>参加抽取的活动图</h4>
      <p v-if="!book.activities.some(a => a.autoStart)">请先为活动图设置自动开始条件。</p>
      <div class="numbers" v-for="a in book.activities.filter(a => a.autoStart)" :key="a.id">
        <label
          ><input
            type="checkbox"
            :checked="Object.hasOwn(draft.activities ?? {}, a.id)"
            @change="toggleActivity(a.id)"
          />{{ a.name }} · {{ a.id }}</label
        >
        <template v-if="draft.activities && Object.hasOwn(draft.activities, a.id)">
          <label
            >活动强度<select v-model="draft.activities[a.id]!.intensity">
              <option v-for="(level, k) in levels" :key="k" :value="k">{{ level }}</option>
            </select></label
          >
          <label
            >活动重复间隔<input
              :value="draft.activities[a.id]!.repeatAfterRounds"
              placeholder="使用全局间隔"
              type="number"
              min="0"
              max="100000"
              @input="repeat(draft.activities[a.id]!, $event)"
          /></label>
        </template>
      </div>
      <label
        ><input
          type="checkbox"
          :checked="!!draft.stagnation"
          @change="toggleStagnation"
        />长时间没有进展时提高抽取概率和张力</label
      >
      <template v-if="draft.stagnation">
        <div class="numbers">
          <label
            >无进展回合数<input v-model.number="draft.stagnation.afterRounds" type="number" min="1" max="100000"
          /></label>
          <label
            >最高概率<input
              v-model.number="draft.stagnation.maxChance"
              type="number"
              :min="draft.chance"
              max="1"
              step="any"
          /></label>
          <label
            >张力最大增量<input
              v-model.number="draft.stagnation.maxTensionBoost"
              type="number"
              min="0"
              max="1"
              step="any"
          /></label>
        </div>
        <p>选中哪些变化算作进展。全部留空时，按从开局经过的回合数计算。</p>
        <label v-for="v in book.statuses" :key="'status/' + v.id"
          ><input type="checkbox" v-model="draft.stagnation.progress.statuses" :value="v.id" />变量 · {{ v.name }} ·
          {{ v.id }}</label
        >
        <label v-for="a in book.activities" :key="'activity/' + a.id"
          ><input type="checkbox" v-model="draft.stagnation.progress.activities" :value="a.id" />活动 · {{ a.name }} ·
          {{ a.id }}</label
        >
      </template>
      <button :disabled="!dirty" @click="flush().catch(() => {})">保存节奏设置</button>
      <button v-if="dirty" @click="load">放弃节奏修改并重读</button>
    </fieldset>
  </details>
</template>
<style scoped>
.tempo {
  border-top: 1px solid #cad3cc;
  padding: 12px 0;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
fieldset {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
label {
  display: block;
  margin: 8px 0;
  overflow-wrap: anywhere;
}
.tempo label:has(> input[type='checkbox']) {
  display: flex;
  align-items: center;
  gap: 6px;
}
.tempo input[type='checkbox'] {
  flex-shrink: 0;
  width: auto;
}
.numbers {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
  gap: 0 12px;
  align-items: center;
}
input:not([type='checkbox']),
select {
  box-sizing: border-box;
  display: block;
  width: 100%;
  padding: 6px;
  border: 1px solid #acbcb0;
  border-radius: 4px;
}
button {
  margin: 8px 8px 0 0;
  padding: 7px 12px;
}
[role='alert'] {
  color: #942b2b;
}
</style>
