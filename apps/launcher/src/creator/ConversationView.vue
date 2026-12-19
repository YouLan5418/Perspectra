<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown, ChevronRight } from '@lucide/vue'
import RecordStream from './RecordStream.vue'
import type { InspectedRequest } from '@perspectra/providers/chat'
import { asRecord, durationLabel, KIND_LABEL, timeLabel } from './format.ts'
import { openingLength, type ConversationEntry, type TraceNode } from './model.ts'
import { useCreatorStore } from './store.ts'

const store = useCreatorStore()

const unfolded = ref(false)
const opening = computed(() =>
  store.server.search ||
  store.server.characterId ||
  store.server.entityId ||
  store.local.kinds.length ||
  store.local.tones.length
    ? 0
    : openingLength(store.conversation),
)
const entries = computed(() => (unfolded.value ? store.conversation : store.conversation.slice(opening.value)))

function requestOf(node: TraceNode | undefined): InspectedRequest | null {
  if (!node?.recordId) return null
  return (store.details[node.recordId]?.data as InspectedRequest | undefined) ?? null
}

/** 模型思考、工具调用与召回始终折叠展示；上下文、决策、轮次随「显示处理过程」展开。 */
const ALWAYS = new Set(['model', 'recall'])
function chain(entry: ConversationEntry): TraceNode[] {
  const always = entry.process.filter(node => ALWAYS.has(node.kind))
  const others = store.showProcess ? entry.process.filter(node => !ALWAYS.has(node.kind)) : []
  return [...others, ...always]
}

function thinkingOf(node: TraceNode) {
  const response = requestOf(node)?.response
  if (!response) return null
  if (!response.thinking.length) return response.thinkingStatus === 'not_provided' ? [] : null
  return response.thinking
}
function thinkingLabel(node: TraceNode): string {
  if (!requestOf(node)) return '点开查看调用记录'
  const thinking = thinkingOf(node)
  if (!thinking?.length) {
    const toolCount = toolsOf(node).length
    return toolCount ? `${toolCount} 次工具调用` : node.statusLabel
  }
  return thinking.every(item => item.kind === 'summary') ? '思考摘要（服务返回）' : '服务返回的思考'
}
function toolsOf(node: TraceNode) {
  return requestOf(node)?.response?.toolCalls ?? []
}
function modelTime(node: TraceNode): string {
  return timeLabel(requestOf(node)?.startedAt)
}

function audience(node: TraceNode) {
  const item = node.history
  if (!item) return []
  const data = asRecord(item.event.data)
  const addressees = Array.isArray(data.addresseeIds)
    ? data.addresseeIds.filter((id): id is string => typeof id === 'string')
    : []
  // 事件行为者自己的观察不算听众。
  const others = item.recipients.filter(recipient => recipient.characterId !== node.characterId)
  return [
    ...addressees.map(id => ({ tone: 'accent', label: '对话对象', id })),
    ...others.map(r =>
      r.visibility === 'full'
        ? { tone: 'ok', label: '完整观察', id: r.characterId }
        : { tone: 'muted', label: '仅知发生', id: r.characterId },
    ),
  ]
}

function initial(name: string): string {
  return name.slice(0, 1)
}

/** 合并观察行：一位观察者显示名字，多位显示人数，名单放在副文本。 */
function rowActor(entry: ConversationEntry): string {
  const members = entry.members ?? []
  if (members.length > 1) return `${members.length} 位观察者`
  return store.label(entry.node!.characterId) || '世界'
}
function rowDetail(entry: ConversationEntry): string {
  const members = entry.members ?? []
  if (members.length > 1) return members.map(node => store.label(node.characterId)).join('、')
  return entry.node!.detail
}
</script>

<template>
  <div class="cr-center">
    <RecordStream :last-key="entries.at(-1)?.key">
      <div v-if="!store.conversation.length" class="cr-empty">
        没有可显示的对话。{{
          store.captureEnabled ? '等待角色互动，或调整筛选条件。' : '模型调用与思考需要先开启采集。'
        }}
      </div>
      <div v-else class="cr-conversation">
        <button v-if="opening" class="cr-opening" :aria-expanded="unfolded" @click="unfolded = !unfolded">
          <ChevronDown v-if="unfolded" :size="14" /><ChevronRight v-else :size="14" /> 开局记录 · {{ opening }} 条
          <span>#1 至 #{{ opening }}</span>
        </button>
        <template v-for="entry in entries" :key="entry.key">
          <!-- 未发表的处理过程：默认收起，展开后按紧凑条目阅读 -->
          <div v-if="entry.kind === 'process'" class="cr-process" style="margin-left: 0">
            <button
              v-for="node in entry.process"
              :key="node.key"
              class="cr-process-row"
              :class="{ selected: store.selectedKey === node.key }"
              :data-key="node.key"
              @click="store.selectNode(node)"
            >
              <span class="cr-kind" :class="node.tone">{{ KIND_LABEL[node.kind] }}</span>
              <strong class="cr-compact-actor">{{ store.label(node.characterId) || '世界' }}</strong>
              <span class="cr-compact-main">{{ node.summary }}</span>
              <span class="cr-tag line">{{ node.statusLabel }}</span>
              <span v-if="node.durationMs !== undefined" class="cr-cell-num">{{ durationLabel(node.durationMs) }}</span>
            </button>
          </div>

          <article
            v-else-if="entry.kind === 'message'"
            class="cr-message"
            :class="{ selected: store.selectedKey === entry.key }"
            :data-key="entry.key"
            :data-seq="entry.node!.seq"
            tabindex="0"
            @click="store.selectNode(entry.node!)"
            @keydown.enter.self="store.selectNode(entry.node!)"
          >
            <div v-if="chain(entry).length" class="cr-process">
              <template v-for="node in chain(entry)" :key="node.key">
                <button
                  v-if="node.kind !== 'model'"
                  class="cr-process-row"
                  :class="{ selected: store.selectedKey === node.key }"
                  @click.stop="store.selectNode(node)"
                >
                  <span class="cr-kind" :class="node.tone">{{ KIND_LABEL[node.kind] }}</span>
                  <span class="cr-compact-main">{{ node.summary }}</span>
                  <span class="cr-tag line">{{ node.statusLabel }}</span>
                </button>
                <details v-else class="cr-thought" :data-key="node.key" @click.stop>
                  <summary>
                    <span class="cr-kind accent" style="margin-right: 6px">模型</span>
                    {{ thinkingLabel(node) }}<span v-if="modelTime(node)"> · {{ modelTime(node) }}</span> ·
                    {{ node.durationMs === undefined ? node.statusLabel : durationLabel(node.durationMs) }}
                  </summary>
                  <pre v-for="(item, index) in thinkingOf(node) ?? []" :key="index">{{ item.text }}</pre>
                  <p
                    v-if="requestOf(node) && !thinkingOf(node)?.length"
                    style="margin: 6px 0 0; color: var(--cr-faint)"
                  >
                    此次请求没有可显示的思考内容。
                  </p>
                  <div v-if="toolsOf(node).length" class="cr-tools">
                    <span v-for="(call, index) in toolsOf(node)" :key="index" class="cr-tag warn"
                      >工具 {{ call.name }} · {{ JSON.stringify(call.arguments).slice(0, 60) }}</span
                    >
                  </div>
                  <p style="margin: 6px 0 0">
                    <button class="cr-button tiny" @click.stop="store.selectNode(node)">查看这次调用</button>
                  </p>
                </details>
              </template>
            </div>

            <div class="cr-message-head">
              <span class="cr-avatar">{{ initial(store.label(entry.node!.characterId)) }}</span>
              <strong>{{ store.label(entry.node!.characterId) }}</strong>
              <span>#{{ entry.node!.seq }} · 时刻 {{ entry.node!.tick }}</span>
              <span v-if="entry.node!.history" class="cr-tag line">{{ entry.node!.statusLabel }}</span>
              <span class="cr-audience">
                <template v-for="tag in audience(entry.node!)" :key="tag.label + tag.id">
                  <button
                    v-if="store.characters.some(c => c.id === tag.id)"
                    class="cr-tag"
                    :class="tag.tone"
                    :title="'查看' + store.label(tag.id) + '当前的授权观察'"
                    @click.stop="store.selectCharacter(tag.id, '授权观察')"
                  >
                    {{ tag.label }} · {{ store.label(tag.id) }}
                  </button>
                  <span v-else class="cr-tag" :class="tag.tone">{{ tag.label }} · {{ store.label(tag.id) }}</span>
                </template>
              </span>
            </div>
            <p class="cr-message-body">
              <template v-if="entry.node!.segments?.length">
                <span
                  v-for="(segment, index) in entry.node!.segments"
                  :key="index"
                  :class="segment.type === 'narration' ? 'cr-narration' : 'cr-speech'"
                  >{{ segment.text }}</span
                >
              </template>
              <template v-else>{{ entry.node!.summary }}</template>
            </p>
          </article>

          <div
            v-else-if="entry.node!.kind === 'world'"
            class="cr-divider"
            :data-key="entry.node!.key"
            :data-seq="entry.node!.seq"
            @click="store.selectNode(entry.node!)"
          >
            <span>{{ entry.node!.summary }}</span>
          </div>

          <div
            v-else
            class="cr-compact"
            :class="{ selected: store.selectedKey === entry.node!.key }"
            :data-key="entry.node!.key"
            :data-seq="entry.node!.seq"
            tabindex="0"
            @click="store.selectNode(entry.node!)"
            @keydown.enter="store.selectNode(entry.node!)"
          >
            <span class="cr-kind" :class="entry.node!.tone">{{ KIND_LABEL[entry.node!.kind] }}</span>
            <strong class="cr-compact-actor">{{ rowActor(entry) }}</strong>
            <span class="cr-compact-main" :title="entry.node!.summary">{{ entry.node!.summary }}</span>
            <span v-if="rowDetail(entry)" class="cr-cell-sub" :title="rowDetail(entry)">{{ rowDetail(entry) }}</span>
            <span class="cr-tag" :class="entry.node!.tone">{{ entry.node!.statusLabel }}</span>
            <span v-if="entry.node!.durationMs !== undefined" class="cr-cell-num">{{
              durationLabel(entry.node!.durationMs)
            }}</span>
          </div>
        </template>
      </div>
    </RecordStream>
  </div>
</template>
