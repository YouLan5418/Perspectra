<script setup lang="ts">
import { computed, watch } from 'vue'
import type { CaseExpectedFailure, CasePoint } from '@perspectra/sdk/debug'
import { textValue } from './frame-model.ts'
const props = defineProps<{
  value: CaseExpectedFailure | undefined
  at?: CasePoint
  calls?: number
  failures?: Record<string, string[]> | undefined
}>()
const emit = defineEmits<{ change: [value?: CaseExpectedFailure] }>()
type Layer = CaseExpectedFailure['layer']
type Effect = CaseExpectedFailure['effect']
const layers: Record<CaseExpectedFailure['layer'], string> = {
  selection: '候选匹配',
  proposal: '参数与提议',
  'tool-protocol': '工具协议',
  adjudication: '规则裁定',
  settlement: '操作结算',
  plugin: '插件',
  budget: '预算',
  checkpoint: '快照',
}
const effects: Record<CaseExpectedFailure['effect'], string> = {
  'no-frame': '不产生新帧',
  'no-business-change': '无业务变化',
  'recorded-rejection': '有正式拒绝记录',
  'prefix-only': '只保留已执行前缀',
}

const choices = computed(() => (props.failures ?? {}) as Partial<Record<Layer, Effect[]>>)
const available = computed(() =>
  (Object.keys(choices.value) as Layer[]).filter(k => choices.value[k]?.length && Object.hasOwn(layers, k)),
)
// Format validation rejects the complete proposal before any member runs.
function whole(layer: Layer) {
  return layer === 'tool-protocol' && (props.calls ?? 0) > 1
}
function attribution(layer: Layer, call = 1) {
  if (!props.at) return {}
  return { subject: whole(layer) ? { at: props.at } : { at: props.at, call } }
}
function select(layer: Layer) {
  const [effect] = choices.value[layer]!
  emit('change', {
    kind: 'failure',
    code: props.value?.code ?? '',
    layer,
    effect: effect!,
    ...attribution(layer, props.value?.subject?.call),
  })
}
function chooseCall(call: number) {
  if (props.value && props.at) emit('change', { ...props.value, ...attribution(props.value.layer, call) })
}
watch(
  () => props.calls,
  count => {
    if (!props.value || !props.at) return
    if (!count) emit('change')
    else chooseCall(Math.min(count, props.value.subject?.call ?? 1))
  },
)
</script>
<template>
  <label
    ><input
      type="checkbox"
      :checked="!!value"
      :disabled="!available.length || (!!at && !calls)"
      @change="value ? emit('change') : select(available[0]!)"
    />
    预期失败</label
  >
  <small v-if="!available.length">当前服务未提供可核验的反例组合。</small>
  <div v-if="value">
    <small v-if="at && whole(value.layer)"
      >格式检查针对整次回复，拒绝后不会执行其中任一项。需要验证某一项时，请单独提交该调用。</small
    >
    <label v-else-if="at"
      >本次回复中的调用<select
        aria-label="验证第几个调用"
        :value="value.subject?.call"
        @change="chooseCall(Number(textValue($event)))"
      >
        <option v-for="i in calls" :key="i" :value="i">第 {{ i }} 项</option>
      </select></label
    >
    <label
      >失败环节<select aria-label="失败环节" :value="value.layer" @change="select(textValue($event) as Layer)">
        <option v-for="key in available" :key="key" :value="key">{{ layers[key] }}</option>
      </select></label
    >
    <label
      >错误码<input
        aria-label="错误码"
        :value="value.code"
        :placeholder="value.layer === 'tool-protocol' ? 'INVALID_OUTPUT' : '按正式裁定填写'"
        @input="emit('change', { ...value, code: textValue($event) })"
    /></label>
    <label
      >允许的结果<select
        aria-label="允许的结果"
        :value="value.effect"
        @change="emit('change', { ...value, effect: textValue($event) as Effect })"
      >
        <option v-for="key in choices[value.layer]" :key="key" :value="key">{{ effects[key] }}</option>
      </select></label
    >
    <small>只列出本次可核验的结果。预算中断、快照损坏、插件异常或仅保留前缀不会判为通过。</small>
  </div>
</template>
