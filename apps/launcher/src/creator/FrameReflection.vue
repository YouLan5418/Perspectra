<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { CaseReply, RunPrepared } from '@perspectra/sdk/debug'
import type { WorldJsonValue } from '@perspectra/sdk/contracts'
import type { TestBook } from './scenario-model.ts'
import { pretty } from './frame-model.ts'
const props = defineProps<{ request: RunPrepared; c: TestBook['candidates']; initial?: CaseReply | undefined }>()
const emit = defineEmits<{ apply: [reply: CaseReply]; edit: [] }>()
const original = props.initial && 'habit' in props.initial ? props.initial.habit : undefined
const trigger = original?.trigger
const habitId = ref(original?.habitId ?? 'patrol')
const version = computed(() =>
  habitId.value === original?.habitId
    ? original.version
    : (props.request.habitVersions?.find(row => row.habitId === habitId.value)?.version ?? 0) + 1,
)
const summary = ref(original?.summary ?? '')
const destination = ref(original?.destination ?? '')
const location = ref(typeof trigger?.locationId === 'string' ? trigger.locationId : '')
function place(id: string) {
  const row = props.c.locations.find(l => l.id === id)
  return !row ? id : props.c.locations.some(l => l.id !== id && l.name === row.name) ? row.name + ' · ' + id : row.name
}
const cycle = ref(typeof trigger?.period === 'number' ? trigger.period : 24)
const from = ref(typeof trigger?.from === 'number' ? trigger.from : 0)
const until = ref(typeof trigger?.until === 'number' ? trigger.until : 24)
const limit = ref<number | ''>(typeof trigger?.maxPerCycle === 'number' ? trigger.maxPerCycle : '')
const evidence = ref(original?.evidenceContains ?? '')
watch([habitId, summary, destination, location, cycle, from, until, limit, evidence], () => emit('edit'))
const excerpt = computed(() =>
  evidence.value.trim() ? (props.request.observations?.filter(t => t.includes(evidence.value)).length ?? 0) : 0,
)
const representable =
  !trigger ||
  (typeof trigger.period === 'number' &&
    typeof trigger.from === 'number' &&
    typeof trigger.until === 'number' &&
    (trigger.locationId === undefined || typeof trigger.locationId === 'string') &&
    (trigger.maxPerCycle === undefined || typeof trigger.maxPerCycle === 'number'))
const reason = computed(() => {
  if (!representable) return '此草案含非周期触发条件，请在原文编辑。保存其他内容不会改写它。'
  if (!props.request.observations?.length) return '本次没有可选的完整观察原文，可在实际请求中核对证据。'
  if (!evidence.value.trim()) return '请从角色本次收到的观察中选一句作依据。'
  if ([...evidence.value].length > 512) return '请缩短到 512 字以内，保留能唯一匹配的原句。'
  if (excerpt.value !== 1)
    return excerpt.value ? '有多条观察包含这段话，请保留更长的原句。' : '该角色这次没有收到这段话。'
  if (!habitId.value.trim() || !summary.value.trim() || !destination.value)
    return '请写下习惯名称和摘要，并指定目的地。'
  if (
    ![cycle.value, from.value, until.value].every(Number.isSafeInteger) ||
    cycle.value <= 0 ||
    from.value < 0 ||
    from.value >= until.value ||
    until.value > cycle.value
  )
    return '时间窗须位于一个周期内，起点小于终点。'
  if (limit.value !== '' && (!Number.isSafeInteger(limit.value) || limit.value < 1)) return '每周期上限应是正整数。'
  return ''
})
function apply() {
  if (reason.value) return
  const values: Record<string, WorldJsonValue> = {
    ...trigger,
    period: cycle.value,
    from: from.value,
    until: until.value,
  }
  if (location.value) values.locationId = location.value
  else delete values.locationId
  if (limit.value !== '') values.maxPerCycle = limit.value
  else delete values.maxPerCycle
  emit('apply', {
    protocol: 'reflection',
    habit: {
      habitId: habitId.value,
      version: version.value,
      summary: summary.value,
      destination: destination.value,
      trigger: values,
      evidenceContains: evidence.value,
    },
  })
}
</script>
<template>
  <section class="reflection">
    <h4>用本次观察提出移动习惯</h4>
    <p>
      {{
        request.habitMode === 'move-habits'
          ? '仅在本次测试中允许自动移动。角色被叫住时优先回应，空闲时才会尝试习惯。'
          : '本次只记录草案，角色不会自动移动。'
      }}提议仍需经过规则裁定。
    </p>
    <fieldset v-if="representable && request.observations?.length">
      <legend>选择一条本人实际收到的观察</legend>
      <button
        type="button"
        v-for="(row, i) in request.observations"
        class="observation"
        :key="i"
        @click="evidence = row"
      >
        {{ row }}
      </button>
      <label
        >观察原文中的唯一片段<input
          aria-label="观察原文中的唯一片段"
          v-model="evidence"
          placeholder="保留能唯一定位该条观察的短句"
      /></label>
      <label v-if="request.habitVersions?.length"
        >修订已有习惯<select v-model="habitId">
          <option v-for="prior in request.habitVersions" :key="prior.habitId" :value="prior.habitId">
            {{ prior.habitId }} · 第 {{ prior.version }} 版
          </option>
        </select></label
      >
      <label>习惯名称 · 第 {{ version }} 版<input aria-label="习惯名称" v-model="habitId" /></label>
      <label
        >习惯摘要<textarea aria-label="习惯摘要" v-model="summary" rows="2" placeholder="空闲时去后室巡查" />
      </label>
      <div class="numbers">
        <label
          >触发地点<select aria-label="触发地点" v-model="location">
            <option value="">不限地点</option>
            <option v-for="l in c.locations" :key="l.id" :value="l.id">{{ place(l.id) }}</option>
          </select></label
        >
        <label
          >习惯目的地<select aria-label="习惯目的地" v-model="destination">
            <option value="">选择目的地</option>
            <option v-for="l in c.locations" :key="l.id" :value="l.id">{{ place(l.id) }}</option>
          </select></label
        >
      </div>
      <small v-if="destination" role="status"
        >空闲时尝试从{{ location ? place(location) : '任意地点' }}前往{{
          place(destination)
        }}。摘要不会增加触发条件。</small
      >
      <div class="numbers">
        <label>周期长度<input type="number" min="1" v-model.number="cycle" /></label>
        <label
          >每周期上限<input type="number" min="1" placeholder="默认 1" aria-label="每周期上限" v-model.number="limit"
        /></label>
        <label>起点（含）<input type="number" min="0" v-model.number="from" /></label>
        <label>终点（不含）<input type="number" min="1" v-model.number="until" /></label>
      </div>
      <small>单位为游戏逻辑时间。覆盖整个周期时，起点填 0，终点等于周期长度。</small>
      <details v-if="trigger">
        <summary>原触发条件 · 其余字段原样保留</summary>
        <pre>{{ pretty(trigger) }}</pre>
      </details>
    </fieldset>
    <p v-if="reason">{{ reason }}</p>
    <button class="primary" :disabled="!!reason" @click="apply">
      {{ initial ? '应用习惯提议到用例' : '提交习惯提议' }}
    </button>
    <button @click="emit('apply', { protocol: 'reflection', abstain: true })">
      {{ initial ? '改为不更新' : '本次不更新' }}
    </button>
  </section>
</template>
<style scoped>
.reflection,
fieldset,
label {
  display: grid;
  gap: 6px;
  min-width: 0;
}
fieldset {
  padding: 8px;
  border: 1px solid var(--border, #81878955);
}
.numbers {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
input,
textarea,
select {
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
}
.observation {
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: left;
  height: auto;
  line-height: 1.4;
}
</style>
