<script setup lang="ts">
import { computed, nextTick, ref, shallowRef } from 'vue'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import type { RunPrepared, CaseExpectedFailure, CaseProposalCall, CaseReply } from '@perspectra/sdk/debug'
import { configObject, type ConfigField } from '@perspectra/world-pack/editor-config'
import { newField, pluginFormProblem } from './config-form.ts'
import type { TestBook } from './scenario-model.ts'
import { actor, point, pretty } from './frame-model.ts'
import { trackFrameEdit, useFramePending, sameProposal, provideInputScope } from './frame-edit-state.ts'
import { decisionCandidateLabel } from './frame-labels.ts'
import FrameRequestBody from './FrameRequestBody.vue'
import FrameArguments from './FrameArguments.vue'
import FrameReflection from './FrameReflection.vue'
import FrameFailure from './FrameFailure.vue'

const props = defineProps<{
  request: RunPrepared
  c: TestBook['candidates']
  failures?: Record<string, string[]> | undefined
  strict?: boolean
  initial?: CaseReply
  compact?: boolean
}>()
const emit = defineEmits<{ apply: [reply: CaseReply, expectedFailure?: CaseExpectedFailure] }>()
type Choice = {
  label: string
  description: string
  schema: WorldJsonObject
  operation?: string
  shortcut?: string
  build: (args: WorldJsonObject) => CaseProposalCall
}
type Entry = { key: number; choice: Choice; args: WorldJsonObject }
const choices = computed(() => {
  const request = props.request
  const items: Choice[] = []
  for (const row of request.candidates) {
    const s = row.selector
    if ('move' in s)
      items.push({
        label: decisionCandidateLabel(row),
        description: '目的地 ' + s.move,
        schema: row.argumentSchema,
        build: () => ({ kind: 'move', locationId: s.move }),
      })
    else if ('interact' in s)
      items.push({
        label: decisionCandidateLabel(row),
        description: [s.interact, s.target, s.select.activity?.phase].filter(Boolean).join(' / '),
        schema: row.argumentSchema,
        operation: s.interact,
        build: args => ({ kind: 'operation', ...s, ...(Object.keys(args).length ? { arguments: args } : {}) }),
      })
  }
  for (const t of request.members ?? request.tools) {
    const kind = t.proposal
    if (kind !== 'query' && kind !== 'tool') continue
    items.push({
      label: (kind === 'query' ? '查询 · ' : '工具 · ') + t.name,
      description: t.description,
      schema: t.parameters,
      shortcut: props.c.toolLabels?.find(row => row.key === t.name)?.title ?? t.name,
      build: args => ({ kind, name: t.name, arguments: args }),
    })
  }
  return items
})
const shortcuts = computed(() =>
  choices.value.flatMap((item, index) =>
    item.shortcut ? [{ index, title: item.shortcut, description: item.description }] : [],
  ),
)
const selection = ref(0)
const selected = computed(() => choices.value[selection.value])
const failure = ref<CaseExpectedFailure>()
const entries = shallowRef<Entry[]>([])
let counter = 0
const mayAdd = computed(() => !raw.value && !(props.request.singleDecision && entries.value.length && !failure.value))
async function add(index = selection.value) {
  const choice = choices.value[index]
  if (!mayAdd.value || !choice) return
  selection.value = index
  const args = pluginFormProblem(choice.schema)
    ? {}
    : (configObject(newField(choice.schema as ConfigField)) as WorldJsonObject)
  entries.value = [...entries.value, { key: counter++, choice, args }]
  // Only the newly added call can claim focus. Recorded replies and closed raw editors stay untouched.
  await nextTick()
  const row = root.value?.querySelector<HTMLElement>(':scope > article:last-of-type')
  if (!row) return
  const inputs = row.querySelectorAll<HTMLTextAreaElement>('.config-field textarea:enabled')
  const first = Array.from(inputs).find(input => !input.value && input.getClientRects().length)
  // The sticky submit bar may already be on screen while the new call
  // is below the fold. Reveal the call itself, including its remove action.
  const target = first ?? (!props.initial && row.querySelector('[data-no-fields="true"]') ? row : undefined)
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'center', inline: 'nearest' })
}
function update(i: number, args: WorldJsonObject) {
  entries.value = entries.value.map((e, k) => (k === i ? { ...e, args } : e))
}
function earlier(i: number) {
  const next = entries.value.slice()
  next.splice(i - 1, 0, ...next.splice(i, 1))
  entries.value = next
}
function send(abstain = false) {
  const { protocol } = props.request
  if (protocol === 'reflection') return
  const calls = entries.value.map(row => row.choice.build(row.args))
  const reply: CaseReply = abstain
    ? { protocol, abstain: true }
    : protocol === 'legacy_single'
      ? { protocol: 'legacy_single', calls }
      : { protocol, calls }
  apply(reply, abstain ? undefined : failure.value)
}
// File editing reuses the recorded selectors, never an ephemeral choice number.
// If a selector disappeared, preserve the original and require an explicit edit.
const incompatible = ref(false)
if (props.initial) {
  incompatible.value = props.request.protocol !== props.initial.protocol
  if ('calls' in props.initial)
    for (const call of props.initial.calls) {
      const matches = choices.value.filter(c => sameProposal(c.build({}), call))
      if (matches.length !== 1) {
        incompatible.value = true
        break
      }
      const args = 'arguments' in call && call.arguments ? call.arguments : {}
      entries.value.push({ key: counter++, choice: matches[0]!, args })
    }
}
const { owner, blocked } = provideInputScope()
const pending = useFramePending()
const raw = computed(() => pending.value?.kind === 'raw')
const root = ref<HTMLElement>()
const initialEntries = entries.value
const reflectionKey = ref(0)
const reflecting = ref(false)
const changed = computed(() => !!props.initial && (reflecting.value || entries.value !== initialEntries))
trackFrameEdit(() => changed.value, 'reply', '已修改录制的回复，请先应用到用例或还原。', root, owner)
const liveDraft = computed(() => !props.initial && (entries.value.length > 0 || !!failure.value || reflecting.value))
trackFrameEdit(() => liveDraft.value, 'live', '已填写现场回复。切换前请提交或放弃这条回复。', root, owner)
function restore() {
  reflecting.value = false
  failure.value = undefined
  reflectionKey.value++
  entries.value = initialEntries
}
defineExpose({ discardLocalReply: restore })
function apply(reply: CaseReply, expected?: CaseExpectedFailure) {
  if (raw.value || blocked.value) return
  emit('apply', reply, expected)
  if (props.initial) restore()
}
</script>
<template>
  <fieldset class="reply" :class="{ compact }" ref="root" tabindex="-1" :disabled="blocked">
    <div class="reply-head">
      <h4 v-if="!compact">{{ actor(c, request.at.actorId) }} · {{ point(request.at) }}</h4>
      <span
        class="meta-pill"
        tabindex="0"
        data-help-label="请求上下文概要"
        :data-help="
          '读取到事件 #' +
          request.asOfWorldSeq +
          ' · 协议 ' +
          request.protocol +
          ' · ' +
          (request.singleDecision ? '单项决策' : '允许多项提议') +
          (request.remaining
            ? ' · 剩余 ' +
              request.remaining.worldActions +
              ' 次行动 / ' +
              request.remaining.readSteps +
              ' 次查询 / ' +
              request.remaining.mindOps +
              ' 次心智操作'
            : '')
        "
      >
        #{{ request.asOfWorldSeq }} · {{ request.singleDecision ? '单项' : '多项'
        }}<template v-if="request.remaining">
          · 余 {{ request.remaining.worldActions }}/{{ request.remaining.readSteps }}/{{
            request.remaining.mindOps
          }}</template
        >
      </span>
      <details class="req-fold">
        <summary data-help="展开核对角色本次实际收到的请求正文与工具声明。">查看请求与工具</summary>
        <div class="req-body">
          <FrameRequestBody :evidence="request.context" />
          <details>
            <summary>工具与回复格式</summary>
            <pre>{{ pretty(request.responseSchema ?? request.tools) }}</pre>
          </details>
        </div>
      </details>
    </div>
    <p v-if="strict" class="strict-note">严格回放使用用例中约定的回复，直接推进即可查看回执。</p>
    <p v-else-if="incompatible" role="alert">
      这条旧回复无法与本次候选唯一匹配。原回复已保留，请查看原文或运行对应版本。
    </p>
    <FrameReflection
      v-else-if="request.protocol === 'reflection'"
      :initial="initial"
      :request="request"
      :c="c"
      :key="reflectionKey"
      @edit="reflecting = true"
      @apply="apply"
    />
    <template v-else>
      <template v-if="selected">
        <div class="rail shortcuts" v-if="shortcuts.length" role="group" aria-label="从本次请求快速添加">
          <button
            v-for="item in shortcuts"
            :key="item.index"
            :title="item.description"
            :disabled="!mayAdd"
            @click="add(item.index)"
          >
            {{ item.title }}
          </button>
        </div>
        <div class="proposal">
          <select
            aria-label="添加工具或操作"
            :data-help="
              (selected.description ? selected.description + ' · ' : '') +
              '来自本次真实请求。选择候选后点「添加调用」，参数按本次声明填写。'
            "
            v-model.number="selection"
          >
            <option v-for="(item, i) in choices" :value="i" :key="i">{{ item.label }}</option>
          </select>
          <button
            :disabled="!mayAdd"
            :data-help="
              mayAdd
                ? '追加到待答列表。提交前可改参数或调整顺序。'
                : raw
                  ? '先处理原文修改。'
                  : '本次请求只允许一项决策。'
            "
            @click="add()"
          >
            添加调用
          </button>
        </div>
      </template>
      <p v-else class="empty-choices">该请求没有可用的结构化提议，可直接选择本次不行动。</p>
      <article v-for="(row, i) in entries" :key="row.key" tabindex="-1">
        <div class="rail call-head">
          <b>{{ i + 1 }} · {{ row.choice.label }}</b>
          <span class="call-spacer"></span>
          <button v-if="i" :disabled="raw" @click="earlier(i)">上移</button>
          <button :disabled="raw" @click="entries = entries.filter(e => e !== row)">移除</button>
        </div>
        <FrameArguments
          :label="row.choice.label"
          :schema="row.choice.schema"
          :values="row.args"
          :operation="row.choice.operation"
          :people="request.people"
          :c="c"
          @change="update(i, $event)"
        />
      </article>
      <div class="rail" :class="{ 'live-confirm': !initial }">
        <div class="confirm-left">
          <button
            class="primary"
            :disabled="raw || !entries.length || failure?.code === ''"
            :data-help="
              initial
                ? '把回复写到用例草稿，另需保存。'
                : !entries.length
                  ? '请先添加调用，或选本次不行动。'
                  : '确认本次模拟桩回复，随后推进以查看规则裁定与实际回填。'
            "
            @click="send()"
          >
            {{ initial ? '应用到用例' : '提交桩回复' }}
          </button>
          <button
            :disabled="raw"
            :data-help="initial ? '只修改当前用例中的这次回复，保存后生效。' : '跳过这次决策，已添加的调用不会发送。'"
            @click="send(true)"
          >
            {{ initial ? '改为不行动' : '本次不行动' }}
          </button>
          <span v-if="!initial && entries.length" class="send-count" aria-live="polite"
            >{{ entries.length }} 次调用</span
          >
          <button v-if="changed" :disabled="raw" @click="restore">还原</button>
          <button v-if="liveDraft" :disabled="raw" @click="restore">放弃</button>
        </div>
        <details v-if="!initial" class="neg-fold">
          <summary data-help="记录预期拒绝原因和允许的副作用，提交时仍走正式协议与规则。">验证非法提议</summary>
          <FrameFailure
            :failures="failures"
            :at="request.at"
            :calls="entries.length"
            :value="failure"
            @change="failure = $event"
          />
        </details>
      </div>
    </template>
  </fieldset>
</template>
<style scoped>
.reply {
  min-inline-size: 0;
  border: 0;
  border-top: 1px solid #404b57;
  padding: 6px 0 2px;
  margin: 4px 0;
}
.reply.compact {
  border-top: 0;
  padding: 0;
  margin: 0;
}
.reply-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 8px;
  margin-bottom: 6px;
}
.reply-head h4 {
  margin: 0 !important;
  font-size: 13px;
}
.meta-pill {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: #a9bfd6;
  background: #1d2530;
  border: 1px solid #354150;
  border-radius: 4px;
  padding: 1px 6px;
  cursor: help;
}
.req-fold {
  border-top: 0 !important;
  margin: 0 0 0 auto !important;
  padding: 0 !important;
}
.req-fold[open] {
  flex-basis: 100%;
  margin: 4px 0 !important;
  padding: 6px 8px !important;
  background: #1a2028;
  border: 1px solid #36414f !important;
  border-radius: 5px;
}
.req-fold > summary {
  font-size: 12px;
  padding: 1px 4px;
}
.req-body {
  max-height: 220px;
  overflow: auto;
  margin-top: 4px;
}
.strict-note,
.empty-choices {
  font-size: 12px;
  color: var(--work-muted, #a7b4c4);
  margin: 4px 0;
}
.reply :deep(.config-field textarea) {
  scroll-margin-block-end: min(10rem, 22vh);
}
.reply :deep(.config-field) {
  gap: 0.25rem;
}
.reply :deep(.config-field .optional) {
  margin-top: 0;
}
.reply :deep(.config-field label),
.reply :deep(.config-field small) {
  margin-block: 0.1rem;
}
.shortcuts {
  gap: 4px;
  margin: 0 0 6px !important;
}
.shortcuts button:not(.port) {
  font-size: 12px !important;
  padding: 2px 7px !important;
  min-height: 24px !important;
}
.reply .proposal {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
  margin: 4px 0 6px;
}
.reply article {
  border-left: 1px solid #6b9dc2;
  margin: 6px 0;
  padding: 5px 8px;
  background: #1c222a;
  border-radius: 0 4px 4px 0;
}
.reply article:focus-visible {
  outline: 2px solid #86c5fc;
  outline-offset: 2px;
}
.call-head {
  margin: 0 0 4px !important;
  gap: 5px;
}
.call-head b {
  font-size: 12px;
  color: #e4eefb;
}
.call-spacer {
  flex: 1;
}
.reply .rail.live-confirm {
  position: sticky;
  bottom: 0;
  z-index: 1;
  justify-content: space-between;
  align-items: center;
  padding: 6px 0 2px;
  margin: 6px 0 0;
  background: inherit;
  border-top: 1px solid #3c4755;
}
.confirm-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.neg-fold {
  border-top: 0 !important;
  margin: 0 !important;
  padding: 0 !important;
}
.neg-fold[open] {
  flex-basis: 100%;
  margin-top: 6px !important;
  padding-top: 6px !important;
  border-top: 1px solid #3c4755 !important;
}
.neg-fold > summary {
  font-size: 12px;
  padding: 2px 4px;
}
.send-count {
  font-variant-numeric: tabular-nums;
  color: #b9d7f3;
  font-size: 12px;
}
.reply article :deep(:is(input, select, button, textarea)),
.reply summary {
  scroll-margin-block-end: 3.5rem;
}
@media (max-height: 560px) {
  .reply .rail.live-confirm {
    position: static;
  }
}
</style>
