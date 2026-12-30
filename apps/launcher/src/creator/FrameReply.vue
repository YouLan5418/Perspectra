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
  <fieldset class="reply" ref="root" tabindex="-1" :disabled="blocked">
    <h4>{{ actor(c, request.at.actorId) }} · {{ point(request.at) }}</h4>
    <small
      >读取到事件 {{ request.asOfWorldSeq }} · {{ request.protocol }} ·
      {{ request.singleDecision ? '单项决策' : '允许多项提议' }}</small
    >
    <p v-if="request.remaining">
      本次剩余 {{ request.remaining.worldActions }} 次行动、{{ request.remaining.readSteps }} 次查询、{{
        request.remaining.mindOps
      }}
      次心智操作。
    </p>
    <details>
      <summary>角色实际看到的请求与工具</summary>
      <FrameRequestBody :evidence="request.context" />
      <details>
        <summary>本次工具与回复格式</summary>
        <pre>{{ pretty(request.responseSchema ?? request.tools) }}</pre>
      </details>
    </details>
    <p v-if="strict">严格回放使用用例中约定的回复。继续推进即可查看回执。</p>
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
      <p v-if="!initial">模拟这一次角色回复。提交后继续推进，查看规则裁定和实际回填。</p>
      <template v-if="selected">
        <div class="rail" v-if="shortcuts.length" role="group" aria-label="从本次请求快速添加">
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
          <label
            >从当前候选添加提议
            <select
              aria-label="添加工具或操作"
              data-help="来自本次真实请求。选择候选后点「添加调用」，参数按本次声明填写。"
              v-model.number="selection"
            >
              <option v-for="(item, i) in choices" :value="i" :key="i">{{ item.label }}</option>
            </select>
          </label>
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
        <small class="candidate-note">{{ selected.description }}</small>
      </template>
      <p v-else>该请求没有可用的结构化提议。可核对声明并选择本次不行动。</p>
      <article v-for="(row, i) in entries" :key="row.key" tabindex="-1">
        <div class="rail">
          <b>{{ i + 1 }} · {{ row.choice.label }}</b>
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
      <details v-if="!initial">
        <summary data-help="记录预期拒绝原因和允许的副作用，提交时仍走正式协议。">验证非法提议</summary>
        <p>仍经过原协议和规则。请填写预期错误与允许的副作用。</p>
        <FrameFailure
          :failures="failures"
          :at="request.at"
          :calls="entries.length"
          :value="failure"
          @change="failure = $event"
        />
      </details>
      <div class="rail" :class="{ 'live-confirm': !initial }">
        <button
          class="primary"
          :disabled="raw || !entries.length || failure?.code === ''"
          :data-help="
            initial
              ? '把回复写到用例草稿，另需保存。'
              : !entries.length
                ? '请先添加调用，或选本次不行动。'
                : '只确认本次桩回复。继续推进，才能看到实际裁定。'
          "
          @click="send()"
        >
          {{ initial ? '应用到用例' : '提交桩回复' }}
        </button>
        <span v-if="!initial && entries.length" class="send-count" aria-live="polite">{{ entries.length }} 次调用</span>
        <button
          :disabled="raw"
          :data-help="initial ? '只修改当前用例中的这次回复，保存后生效。' : '跳过这次决策，已添加的调用不会发送。'"
          @click="send(true)"
        >
          {{ initial ? '改为不行动' : '本次不行动' }}
        </button>
      </div>
    </template>
    <button v-if="changed" :disabled="raw" @click="restore">还原本条回复</button>
    <button v-if="liveDraft" :disabled="raw" @click="restore">放弃未提交的回复</button>
  </fieldset>
</template>
<style scoped>
.reply {
  min-inline-size: 0;
  border: 0;
  border-block: 1px solid #4b5965;
  padding: 8px 0;
  margin: 8px 0;
}
.reply :deep(.config-field textarea) {
  scroll-margin-block-end: min(12rem, 25vh);
}
.reply :deep(.config-field) {
  gap: 0.3rem;
}
.reply :deep(.config-field .optional) {
  margin-top: 0;
}
.reply :deep(.config-field label),
.reply :deep(.config-field small) {
  margin-block: 0.15rem;
}
.reply .proposal {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  gap: 6px;
  margin: 6px 0;
}
.reply .proposal label {
  min-width: 0;
  margin: 0;
}
.reply .candidate-note {
  display: block;
  min-block-size: 3em;
  line-height: 1.5;
  color: var(--work-muted);
}
.reply article {
  border-left: 2px solid #7eb3d5;
  margin: 10px 0;
  padding: 5px 9px;
  background: #1e242b;
}
.reply article:focus-visible {
  outline: 2px solid #86c5fc;
  outline-offset: 2px;
}
.reply details {
  margin: 6px 0;
}
.reply p {
  margin: 5px 0;
}
.reply .rail.live-confirm {
  position: sticky;
  bottom: -1px;
  z-index: 1;
  justify-content: space-between;
  align-items: center;
  padding: 8px 0;
  margin: 8px 0 2px;
  background: #272c33;
  border-top: 1px solid #576675;
  box-shadow: 0 -9px 9px -6px #17191f88;
}
.send-count {
  font-variant-numeric: tabular-nums;
  color: #b9d7f3;
  font-size: 13px;
}
.reply article :deep(:is(input, select, button, textarea)),
.reply summary {
  scroll-margin-block-end: 4rem;
}
@media (min-height: 680px) {
  @container (min-width:891px) {
    /* The live column already reserves the sticky controls and the submit row. */
    .reply:has(.live-confirm) :deep(.config-field textarea) {
      scroll-margin-block: 4px;
    }
  }
}
@media (max-height: 560px) {
  .reply .rail.live-confirm {
    position: static;
  }
}
</style>
