<script setup lang="ts">
import ScenarioStatus from './ScenarioStatus.vue'
import { editExpectedStatus } from './scenario-status.ts'
import type { WorldJsonValue } from '@perspectra/sdk/contracts'
import type { LensScenarioExpect } from '../../../host/src/simulation/scenario.ts'
import type { TestBook } from './scenario-model.ts'
const props = defineProps<{ expect: LensScenarioExpect; candidates: TestBook['candidates'] }>()
const emit = defineEmits<{ set: [key: keyof LensScenarioExpect, value: unknown] }>()
function status(actor: string, key: string, value?: WorldJsonValue) {
  emit('set', 'status', editExpectedStatus(props.expect.status, actor, key, value))
}
function fault(patch: Partial<NonNullable<LensScenarioExpect['fault']>>) {
  emit('set', 'fault', { pluginId: '', operation: '', invalidResult: false, ...props.expect.fault, ...patch })
}
const checked = (e: Event) => (e.target as HTMLInputElement).checked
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
    <ScenarioStatus mode="断言" :expected="expect.status" :candidates="candidates" @write="status" />
  </details>
  <details :open="!!(expect.started || expect.notStarted)">
    <summary>活动启动</summary>
    <label v-for="key in ['started', 'notStarted'] as const" :key="key">
      {{ key === 'started' ? '启动' : '未启动' }}
      <select
        :aria-label="key === 'started' ? '预期启动活动' : '预期未启动活动'"
        :value="expect[key] ?? ''"
        @change="emit('set', key, input($event) || undefined)"
      >
        <option value="">不检查</option>
        <option v-if="expect[key] && !candidates.activities.some(a => a.key === expect[key])" :value="expect[key]">
          {{ expect[key] }} · 未找到活动
        </option>
        <option v-for="a in candidates.activities" :key="a.key" :value="a.key">{{ a.title }} · {{ a.key }}</option>
      </select>
    </label>
  </details>
  <details :open="!!(expect.error || expect.fault)">
    <summary>插件故障与错误消息</summary>
    <label
      >检查故障<input
        type="checkbox"
        :checked="!!expect.fault"
        @change="checked($event) ? fault({}) : emit('set', 'fault', undefined)"
    /></label>
    <template v-if="expect.fault">
      <datalist id="scenario-plugins">
        <option v-for="plugin in candidates.plugins" :key="plugin" :value="plugin" />
      </datalist>
      <label
        >插件 ID<input
          list="scenario-plugins"
          :value="expect.fault.pluginId"
          @input="fault({ pluginId: input($event) })"
      /></label>
      <label>故障操作<input :value="expect.fault.operation" @input="fault({ operation: input($event) })" /></label>
      <label
        >无效返回值<select
          :value="String(expect.fault.invalidResult)"
          @change="fault({ invalidResult: input($event) === 'true' })"
        >
          <option value="false">否</option>
          <option value="true">是</option>
        </select></label
      >
    </template>
    <label
      >错误包含<textarea
        :value="expect.error ?? ''"
        placeholder="留空不检查"
        @input="emit('set', 'error', input($event) || undefined)"
      />
    </label>
  </details>
</template>
