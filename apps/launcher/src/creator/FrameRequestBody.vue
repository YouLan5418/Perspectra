<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RunDisclosure } from '@perspectra/sdk/debug'
import { configObject } from '@perspectra/world-pack/editor-config'
import { pretty } from './frame-model.ts'
import FrameExcerpt from './FrameExcerpt.vue'

const props = defineProps<{ evidence: RunDisclosure; needle?: string }>()
const raw = computed(() => {
  const d = props.evidence
  return d.availability !== 'captured'
    ? d.reason
    : typeof d.value === 'string'
      ? d.value
      : pretty(
          Array.isArray(d.value)
            ? d.value.map(row => {
                if (!Object.hasOwn(configObject(row), 'rendered')) return row
                const { rendered: _metadata, ...message } = configObject(row)
                return message
              })
            : d.value,
        )
})
const titles = new Map(
  Object.entries({
    stimulus: '本次输入',
    history: '经历记录',
    historyDelta: '新增经历',
    knownStatus: '上次确认的状态',
    knownStatusNote: '状态说明',
    scene: '所在场景',
    items: '物品',
    knowledge: '知识条目',
    character: '角色信息',
    cognition: '认知',
    gameplay: '玩法信息',
    affordances: '可用行动',
    turnLimits: '回合限制',
    turnQueries: '可用查询',
  }),
)
// Only read the received message body. Never complete it from the author's
// state, the pack, a different request or even the tool/candidate catalogue.
function legacyRecordingFields(content: string) {
  if (!content.startsWith('{')) return []
  try {
    const value: unknown = JSON.parse(content)
    // Ambiguous keys or values that changed during parsing must stay verbatim.
    const envelope = configObject(value)
    if (
      JSON.stringify(value) === content &&
      (Object.hasOwn(envelope, 'toolProtocolMode') ||
        (typeof envelope.turnInstructions === 'string' &&
          typeof envelope.continuation === 'boolean' &&
          typeof envelope.canPerform === 'boolean' &&
          typeof envelope.canExpressBeforeAction === 'boolean' &&
          Array.isArray(configObject(envelope.context).history)))
    )
      return Object.entries(configObject(envelope.context))
  } catch {
    // Dialogue is plain text even if it begins with a brace.
  }
  return []
}
// A field from a canonical envelope is a literal slice of the wire JSON.
// Keep its whitespace intact when copying a fragment into a request check.
const text = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value))
// Only resolve the wire format's exact pointer against the same user message.
// Keep the unmodified stimulus and complete request separately available.
function legacyObservations(value: unknown, history: unknown) {
  if (!Array.isArray(value) || !Array.isArray(history)) return []
  const notes = new Map<number, string>()
  for (const item of value) {
    const target = configObject(item).observation
    if (typeof target !== 'string') continue
    const match = /^context\.history\[(0|[1-9]\d*)\]$/.exec(target)
    if (!match || match[0] !== target) continue
    const n = Number(match[1])
    if (!Number.isSafeInteger(n) || n >= history.length) continue
    const row = configObject(history[n])
    if (row.kind !== 'observed') continue
    const message = configObject(configObject(row.content).content).eventNotice
    if (typeof message === 'string' && message.trim()) notes.set(n, message)
  }
  return [...notes]
}
const sections = computed(() => {
  const d = props.evidence
  if (d.availability !== 'captured' || !Array.isArray(d.value)) return []
  return d.value.flatMap((row, i) => {
    const { role, content, rendered } = configObject(row)
    if (typeof role !== 'string' || content === undefined || content === '') return []
    const fields: [string, unknown][] = []
    if (role === 'user' && typeof content === 'string') {
      const ranges = configObject(rendered).sections
      if (rendered === undefined) fields.push(...legacyRecordingFields(content))
      else if (Array.isArray(ranges))
        for (const range of ranges) {
          const { name, start, end } = configObject(range)
          if (
            typeof name === 'string' &&
            typeof start === 'number' &&
            typeof end === 'number' &&
            Number.isSafeInteger(start) &&
            Number.isSafeInteger(end) &&
            start >= 0 &&
            end > start &&
            end <= content.length
          )
            fields.push([name, content.slice(start, end)])
        }
    }
    const prefix = i + 1 + ' · ' + role
    const history = fields.find(([key]) => key === 'history')?.[1]
    const recorded = configObject(rendered).notes
    const notes = Array.isArray(recorded)
      ? recorded.filter(
          (entry): entry is [number, string] =>
            Array.isArray(entry) && Number.isSafeInteger(entry[0]) && typeof entry[1] === 'string',
        )
      : []
    const base = { message: i, key: '', notes: [] as [number, string][] }
    if (fields.length)
      return [
        ...fields.map(([key, value]) => ({
          ...base,
          key,
          notes: key === 'stimulus' ? (rendered === undefined ? legacyObservations(value, history) : notes) : [],
          name: prefix + ' · ' + (titles.has(key) ? titles.get(key) + ' · ' : '') + key,
          body: text(value),
          priority: key === 'stimulus' ? 3 : key === 'history' ? 2 : 0,
        })),
        // Keep protocol headers and text spanning fields searchable as sent.
        { ...base, name: prefix + ' · 消息原文', body: text(content), priority: -1 },
      ]
    return [{ ...base, name: prefix, body: text(content), priority: role === 'user' ? 1 : 0 }]
  })
})
const choice = ref<number>()
const term = computed(() => props.needle?.trim() ?? '')
watch([() => props.evidence, term], () => {
  choice.value = undefined
})
const index = computed(() => {
  if (choice.value !== undefined && sections.value[choice.value]) return choice.value
  if (term.value) {
    const found = sections.value.findIndex(s => s.body.includes(term.value))
    if (found >= 0) return found
  }
  return sections.value.reduce((best, s, i, all) => (s.priority >= all[best]!.priority ? i : best), 0)
})
const selected = computed(() => sections.value[index.value])
const shortcuts = computed(() =>
  sections.value.flatMap((section, i) => {
    if (section.message !== selected.value?.message || !['stimulus', 'history', 'knowledge'].includes(section.key))
      return []
    return [{ index: i, label: titles.get(section.key) }]
  }),
)
const hit = computed(
  () =>
    !!term.value &&
    props.evidence.availability === 'captured' &&
    typeof props.evidence.value === 'string' &&
    props.evidence.value.includes(term.value),
)
</script>
<template>
  <div class="request-body">
    <template v-if="selected">
      <label
        >请求正文分段
        <select
          aria-label="请求正文分段"
          :value="index"
          @change="choice = Number(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="(section, i) in sections" :key="i" :value="i">{{ section.name }}</option>
        </select>
      </label>
      <div v-if="shortcuts.length > 1" class="rail" role="group" aria-label="同一条消息的请求分段">
        <button
          type="button"
          v-for="item in shortcuts"
          :key="item.index"
          :aria-pressed="item.index === index"
          @click="choice = item.index"
        >
          {{ item.label }}
        </button>
      </div>
      <FrameExcerpt reading :text="selected.body" :needle="term" />
      <div v-if="selected.notes.length" role="note" aria-label="本次输入引用的经历" class="context-notes">
        <strong>本次输入引用的经历</strong>
        <p v-for="[n, notice] in selected.notes" :key="n">第 {{ n + 1 }} 条 · {{ notice }}</p>
      </div>
      <details>
        <summary>完整请求原文</summary>
        <pre>{{ raw }}</pre>
      </details>
    </template>
    <FrameExcerpt v-else :text="raw" :needle="hit ? term : ''" />
  </div>
</template>
<style scoped>
.context-notes {
  border-inline-start: 2px solid #71bada;
  padding: 0.4rem 0.65rem;
  line-height: 1.55;
  background: #1f3039;
  overflow-wrap: anywhere;
}
.context-notes p {
  white-space: pre-wrap;
  margin: 0.3rem 0 0;
}
</style>
