<script setup lang="ts">
import { computed, ref } from 'vue'
import type { LensScenarioExpect } from '../../../host/src/simulation/scenario.ts'
import type { TestBook } from './scenario-model.ts'
const props = defineProps<{ expect: LensScenarioExpect; candidates: TestBook['candidates'] }>()
const emit = defineEmits<{ set: [key: keyof LensScenarioExpect, value: unknown] }>()
const statusKey = ref(''),
  statusValue = ref(''),
  problem = ref('')
const keys = computed(() => [
  ...props.candidates.publicKeys,
  ...props.candidates.characters.flatMap(c => props.candidates.characterKeys.map(k => c.id + '.' + k)),
])
function addStatus() {
  if (!statusKey.value.trim() || !statusValue.value.trim()) return
  try {
    const value: unknown = JSON.parse(statusValue.value)
    emit('set', 'status', { ...props.expect.status, [statusKey.value.trim()]: value })
    statusValue.value = ''
    problem.value = ''
  } catch {
    problem.value = '请输入 JSON 值，文本需带双引号'
  }
}
function dropStatus(key: string) {
  const next = { ...props.expect.status }
  delete next[key]
  emit('set', 'status', Object.keys(next).length ? next : undefined)
}
function editStatus(key: string, value: unknown) {
  statusKey.value = key
  statusValue.value = JSON.stringify(value)
}
const input = (e: Event) => (e.target as HTMLInputElement).value
function resolution(field: string, value: string) {
  const next: Record<string, string> = { ...props.expect.resolution, [field]: value }
  if (!value) delete next[field]
  emit('set', 'resolution', field === 'status' && !value ? undefined : next)
}
type Offer = NonNullable<LensScenarioExpect['offers']>[number]
function offer(index: number, patch?: Partial<Offer>) {
  const next = [...(props.expect.offers ?? [])]
  if (!patch) next.splice(index, 1)
  else {
    const row = { ...next[index]!, ...patch }
    if (!row.target) delete row.target
    next[index] = row
  }
  emit('set', 'offers', next.length ? next : undefined)
}
</script>
<template>
  <details open>
    <summary>正式裁定</summary>
    <label
      >预期<select :value="expect.resolution?.status ?? ''" @change="resolution('status', input($event))">
        <option value="">不检查</option>
        <option value="accepted">接受</option>
        <option value="rejected">拒绝</option>
      </select></label
    >
    <template v-if="expect.resolution">
      <label
        >操作<input
          list="scenario-operations"
          placeholder="可选"
          :value="expect.resolution.operation"
          @input="resolution('operation', input($event))"
      /></label>
      <label
        >拒绝码<input placeholder="可选" :value="expect.resolution.code" @input="resolution('code', input($event))"
      /></label>
    </template>
  </details>
  <details :open="!!expect.offers">
    <summary>玩家候选 · {{ expect.offers?.length ?? 0 }}</summary>
    <template v-for="(o, i) in expect.offers" :key="i">
      <div class="line">
        <select
          aria-label="检查时间"
          :value="o.at"
          @change="offer(i, { at: input($event) === 'before' ? 'before' : 'after' })"
        >
          <option value="before">行动前</option>
          <option value="after">行动后</option>
        </select>
        <select
          aria-label="候选可见性"
          :value="String(o.present)"
          @change="offer(i, { present: input($event) === 'true' })"
        >
          <option value="true">出现</option>
          <option value="false">隐藏</option>
        </select>
        <button @click="offer(i)">移除</button>
      </div>
      <label
        >操作<input list="scenario-operations" :value="o.operation" @input="offer(i, { operation: input($event) })"
      /></label>
      <label
        >目标<input
          list="scenario-targets"
          placeholder="可选"
          :value="o.target"
          @input="offer(i, { target: input($event) })"
      /></label>
    </template>
    <button @click="emit('set', 'offers', [...(expect.offers ?? []), { at: 'after', operation: '', present: true }])">
      添加候选
    </button>
  </details>
  <details :open="!!expect.status">
    <summary>状态值 · {{ Object.keys(expect.status ?? {}).length }}</summary>
    <div class="line" v-for="(value, key) in expect.status" :key="key">
      <button @click="editStatus(String(key), value)">{{ key }} = {{ JSON.stringify(value) }}</button>
      <button @click="dropStatus(String(key))">移除</button>
    </div>
    <datalist id="scenario-keys"><option v-for="k in keys" :key="k" :value="k" /></datalist>
    <label>变量键<input v-model="statusKey" list="scenario-keys" /></label>
    <label>期望值<input v-model="statusValue" placeholder='0、true 或 "文字"' /></label>
    <button :disabled="!statusKey.trim() || !statusValue.trim()" @click="addStatus">写入断言</button>
    <p v-if="problem" role="alert">{{ problem }}</p>
  </details>
  <details :open="!!(expect.started || expect.notStarted)">
    <summary>活动启动</summary>
    <label v-for="key in ['started', 'notStarted'] as const" :key="key"
      >{{ key === 'started' ? '启动' : '未启动'
      }}<input list="scenario-activities" :value="expect[key]" @input="emit('set', key, input($event) || undefined)"
    /></label>
  </details>
  <p v-if="expect.error || expect.fault">故障断言已保留，可在原始 JSON 中编辑。</p>
</template>
