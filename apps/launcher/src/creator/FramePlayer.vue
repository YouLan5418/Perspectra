<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import type { DebugSubmitInput, CaseWritableInput, CaseExpectedFailure, RunCandidate } from '@perspectra/sdk/debug'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { configObject, type ConfigField } from '@perspectra/world-pack/editor-config'
import { newField } from './config-form.ts'
import type { TestBook } from './scenario-model.ts'
import { newId } from './frame-model.ts'
import { useFramePending } from './frame-edit-state.ts'
import FrameFailure from './FrameFailure.vue'
import FrameArguments from './FrameArguments.vue'
const props = defineProps<{
  c: TestBook['candidates']
  candidates: RunCandidate[]
  canWait: boolean
  count: number
  failures?: Record<string, string[]> | undefined
  used?: string[] | undefined
}>()
const emit = defineEmits<{
  submit: [proposal: Extract<DebugSubmitInput, { kind: 'player' }>, advance?: boolean, playerOption?: string]
}>()
function nextId() {
  let i = props.count
  while (props.used?.includes(newId(i))) i++
  return newId(i)
}
const selection = ref(-1),
  line = ref(''),
  id = ref(nextId()),
  failure = ref<CaseExpectedFailure>()
const pending = useFramePending()
const candidate = computed(() => props.candidates[selection.value])
const args = shallowRef<WorldJsonObject>({})
watch(selection, () => {
  args.value = candidate.value
    ? (configObject(newField(candidate.value.argumentSchema as ConfigField)) as WorldJsonObject)
    : {}
})
const label = (c: RunCandidate) => {
  const op = c.selector
  const place = 'interact' in op ? op.select.activity?.phase : undefined
  return ('move' in op ? '移动' : 'activity' in op ? '活动' : place ? '活动 · ' + place : '世界') + ' / ' + c.label
}
function submit() {
  const selected = candidate.value?.selector
  const input: CaseWritableInput = !selected
    ? selection.value === -1
      ? { say: line.value }
      : { wait: true }
    : 'interact' in selected && Object.keys(args.value).length
      ? { ...selected, arguments: args.value }
      : 'activity' in selected && Object.keys(args.value).length
        ? { ...selected, parameters: args.value }
        : selected
  emit(
    'submit',
    {
      kind: 'player',
      id: id.value,
      input,
      ...(failure.value ? { intent: 'negative', expectedFailure: failure.value } : {}),
    },
    false,
    candidate.value ? label(candidate.value) : selection.value === -1 ? '发言' : '静观一回合',
  )
}
</script>
<template>
  <div class="player-entry">
    <h4>玩家输入</h4>
    <label
      >当前可选动作
      <select v-model.number="selection" :disabled="!!pending" aria-label="玩家动作">
        <option :value="-1">发言</option>
        <option v-if="canWait" :value="-2">静观一回合</option>
        <option v-for="(row, index) in candidates" :value="index" :key="index">{{ label(row) }}</option>
      </select>
    </label>
    <textarea
      v-if="selection === -1"
      v-model="line"
      rows="3"
      aria-label="玩家台词"
      placeholder="输入一句话，观察哪些角色被唤醒"
    ></textarea>
    <template v-if="candidate">
      <small>{{ label(candidate) }}</small>
      <FrameArguments
        :key="selection"
        :c="c"
        :schema="candidate.argumentSchema"
        :label="candidate.label"
        :values="args"
        :operation="'interact' in candidate.selector ? candidate.selector.interact : undefined"
        @change="args = $event"
      />
    </template>
    <details>
      <summary>步骤名与负向测试</summary>
      <label>步骤名<input v-model="id" /></label>
      <p v-if="props.used?.includes(id)" role="alert">这一步已在录制或快照中使用，请更换步骤名。</p>
      <FrameFailure :failures="failures" :value="failure" @change="failure = $event" />
    </details>
    <button
      class="primary"
      :disabled="
        !!pending ||
        props.used?.includes(id) ||
        !id.trim() ||
        (selection === -1 && !line.trim()) ||
        failure?.code === ''
      "
      @click="submit"
    >
      提交玩家输入
    </button>
    <button
      v-if="canWait && selection < 0 && !line.trim() && !failure"
      :disabled="!!pending || props.used?.includes(id) || !id.trim()"
      @click="emit('submit', { kind: 'player', id, input: { wait: true } }, true)"
    >
      静观并推进一回合
    </button>
    <p v-if="!canWait">当前玩家菜单没有静观。活动进行中或包未启用回合脚本时，请选择其他动作。</p>
    <p>提交后选择推进方式。需要角色答复时会自动停下。</p>
  </div>
</template>
