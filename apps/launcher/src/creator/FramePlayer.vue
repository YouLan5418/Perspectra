<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import type { DebugSubmitInput, CaseWritableInput, CaseExpectedFailure, RunCandidate } from '@perspectra/sdk/debug'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { configObject, type ConfigField } from '@perspectra/world-pack/editor-config'
import { newField } from './config-form.ts'
import type { TestBook } from './scenario-model.ts'
import { newId } from './frame-model.ts'
import { provideInputScope, sameValue, trackFrameEdit, useFramePending } from './frame-edit-state.ts'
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
const firstLine = ref<HTMLTextAreaElement>()
const root = ref<HTMLElement>()
const { owner, blocked } = provideInputScope()
defineExpose({ focusInput: () => firstLine.value?.focus(), discardLocalInput: reset })
const pending = useFramePending()
const candidate = computed(() => props.candidates[selection.value])
const args = shallowRef<WorldJsonObject>({})
const defaults = shallowRef<WorldJsonObject>({})
const editingAction = computed(() => line.value !== '' || !sameValue(args.value, defaults.value))
const draft = computed(() => editingAction.value || id.value !== nextId() || !!failure.value)
const raw = computed(() => pending.value?.kind === 'raw')
trackFrameEdit(() => draft.value, 'live', '玩家输入尚未提交。切换前请提交或放弃本次玩家输入。', root, owner)
function reset() {
  selection.value = -1
  line.value = ''
  id.value = nextId()
  failure.value = undefined
  defaults.value = args.value = {}
}
watch(selection, () => {
  defaults.value = args.value = candidate.value
    ? (configObject(newField(candidate.value.argumentSchema as ConfigField)) as WorldJsonObject)
    : {}
})
const label = (c: RunCandidate) => {
  const op = c.selector
  const place = 'interact' in op ? op.select.activity?.phase : undefined
  return ('move' in op ? '移动' : 'activity' in op ? '活动' : place ? '活动 · ' + place : '世界') + ' / ' + c.label
}
// Keep host order and menu identity. A shortcut only changes selection, never dispatches an action.
const activities = computed(() =>
  props.candidates.flatMap((row, index) => {
    const s = row.selector
    return 'activity' in s || ('interact' in s && s.select.activity) ? [{ index, title: label(row) }] : []
  }),
)
function submit() {
  if (raw.value || blocked.value) return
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
  <fieldset ref="root" class="player-entry" tabindex="-1" :disabled="blocked">
    <h4>玩家输入</h4>
    <label
      >当前可选动作
      <select
        v-model.number="selection"
        :disabled="raw || editingAction"
        aria-label="玩家动作"
        data-help="选择当前玩家真实可用的候选。提交后再选择推进方式。"
      >
        <option :value="-1">发言</option>
        <option v-if="canWait" :value="-2">静观一回合</option>
        <option v-for="(row, index) in candidates" :value="index" :key="index">{{ label(row) }}</option>
      </select>
    </label>
    <div v-if="activities.length" role="group" aria-label="本步活动操作" class="activity-actions">
      <small>本步活动操作 · 选好后再提交。发言也须通过当前规则。</small>
      <button
        v-for="row in activities"
        :key="row.index"
        type="button"
        :aria-pressed="selection === row.index"
        :disabled="raw || editingAction"
        @click="selection = row.index"
      >
        {{ row.title }}
      </button>
    </div>
    <textarea
      v-if="selection === -1"
      ref="firstLine"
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
      <summary data-help="记录应被拒绝的输入和允许的副作用，验证真实规则。">步骤名与负向测试</summary>
      <label>步骤名<input v-model="id" /></label>
      <p v-if="props.used?.includes(id)" role="alert">这一步已在录制或快照中使用，请更换步骤名。</p>
      <FrameFailure :failures="failures" :value="failure" @change="failure = $event" />
    </details>
    <button
      class="primary"
      :disabled="
        raw || props.used?.includes(id) || !id.trim() || (selection === -1 && !line.trim()) || failure?.code === ''
      "
      :data-help="
        raw
          ? '先处理原文修改。'
          : selection === -1 && !line.trim()
            ? '先填写台词或选择玩家动作。'
            : '确认本步输入，推进后才会由宿主裁定。'
      "
      @click="submit"
    >
      提交玩家输入
    </button>
    <button
      v-if="canWait && selection < 0 && !line.trim() && !failure"
      :disabled="raw || props.used?.includes(id) || !id.trim()"
      data-help="玩家暂不行动，世界仍推进一回合。遇到角色请求时停下来补答。"
      @click="emit('submit', { kind: 'player', id, input: { wait: true } }, true)"
    >
      静观并推进一回合
    </button>
    <button v-if="draft" :disabled="raw" @click="reset">放弃本次玩家输入</button>
    <p v-if="!canWait">当前玩家菜单没有静观。活动进行中或包未启用回合脚本时，请选择其他动作。</p>
    <p>提交后选择推进方式。需要角色答复时会自动停下。</p>
  </fieldset>
</template>
<style scoped>
.player-entry {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.activity-actions {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  align-items: center;
  max-height: 11rem;
  overflow: auto;
  margin: 5px 0;
}
.activity-actions small {
  flex-basis: 100%;
}
.activity-actions button[aria-pressed='true'] {
  background: #1d5044;
  border-color: #70bdac;
}
</style>
