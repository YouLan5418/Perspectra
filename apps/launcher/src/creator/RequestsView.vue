<script setup lang="ts">
import { promptCacheLabels } from '@perspectra/providers/chat/prompt-cache'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { InspectorSnapshot } from '@perspectra/providers/chat'
import { POLL_MS, useCreatorStore } from './store.ts'
import { dateTimeLabel, durationLabel, requestStatus } from './format.ts'

/** 原启动器“请求探查”对话框，迁入创作者页面作为一个视图；读写都经过同一数据源。 */
const store = useCreatorStore()
const snapshot = ref<InspectorSnapshot>(),
  selected = ref<number>(),
  busy = ref(false),
  error = ref(''),
  notice = ref('')
const actor = ref(''),
  search = ref(''),
  tab = ref<'messages' | 'context' | 'body'>('messages'),
  automatic = ref(true),
  followLatest = ref(true)
let epoch = 0,
  timer: ReturnType<typeof setInterval> | undefined
const label = (id: string) => store.label(id)
const actors = computed(() => [...new Set(snapshot.value?.requests.map(r => r.characterId) ?? [])])
const requests = computed(
  () => snapshot.value?.requests.filter(r => !actor.value || r.characterId === actor.value) ?? [],
)
const current = computed(() => requests.value.find(r => r.id === selected.value))
const matches = (text: string) => !search.value || text.toLocaleLowerCase().includes(search.value.toLocaleLowerCase())
function openRecord() {
  const entry = current.value
  if (entry) store.select({ kind: 'record', id: entry.recordId, label: '模型调用 · ' + label(entry.characterId) })
}
const messages = computed(
  () =>
    current.value?.messages
      .map((m, index) => ({ ...m, index }))
      .filter(m => matches(m.content + ' ' + m.source.name + ' ' + (m.source.original ?? ''))) ?? [],
)
const parts = computed(() => current.value?.contextParts.filter(p => matches(p.name + ' ' + p.content)) ?? [])
const partNames: Record<string, string> = {
  character: '当前角色',
  stimulus: '本次刺激',
  memories: '记忆',
  cognition: '认知',
  scene: '当前场景',
  observations: '可见观察',
  selfObservations: '自身观察',
  claims: '认识与声明',
  goals: '目标',
  items: '物品',
  affordances: '可用行动',
}

async function refresh(enabled?: boolean) {
  if (busy.value) return
  const ticket = ++epoch
  busy.value = true
  error.value = ''
  try {
    const next = await store.inspectRequests(enabled)
    if (ticket !== epoch) return
    snapshot.value = next
    if (actor.value && !actors.value.includes(actor.value)) actor.value = ''
    if (followLatest.value || !requests.value.some(r => r.id === selected.value))
      selected.value = requests.value.at(-1)?.id
  } catch {
    if (ticket === epoch) error.value = '读取失败，请确认游戏仍在运行。'
  } finally {
    if (ticket === epoch) busy.value = false
  }
}
function latest() {
  followLatest.value = true
  selected.value = requests.value.at(-1)?.id
}
watch(actor, latest)
onMounted(() => {
  void refresh()
  timer = setInterval(() => {
    if (!document.hidden && automatic.value && (snapshot.value?.enabled || store.captureEnabled || error.value))
      void refresh()
  }, POLL_MS)
})
onBeforeUnmount(() => {
  epoch++
  if (timer) clearInterval(timer)
})
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    notice.value = '已复制。'
  } catch {
    notice.value = '复制未完成，可在正文中选中文本复制。'
  }
}
</script>

<template>
  <section class="cr-requests" aria-label="模型请求">
    <div class="cr-req-bar">
      <strong>{{ snapshot?.enabled ? '正在采集' : '采集未启用' }} · {{ snapshot?.requests.length ?? 0 }}/4 条</strong>
      <button class="cr-button" :disabled="busy || !snapshot" @click="refresh(!snapshot?.enabled)">
        {{ snapshot?.enabled ? '停止采集并清空临时列表' : '启用采集' }}
      </button>
      <button class="cr-button" :disabled="busy" @click="refresh()">刷新</button>
      <button class="cr-button" :disabled="busy || !snapshot?.requests.length" @click="refresh(snapshot?.enabled)">
        清空临时列表
      </button>
      <label><input v-model="automatic" type="checkbox" /> 自动刷新（3 秒）</label>
    </div>
    <p class="cr-req-hint">这里保留最近 4 次调用。清空临时列表后，仍可在「轨迹」中查看已保存的请求。</p>
    <p v-if="error" class="cr-banner danger" role="alert">{{ error }}</p>
    <p v-if="notice" class="cr-req-hint" role="status">{{ notice }}</p>
    <p v-if="snapshot && !snapshot.requests.length" class="cr-req-hint">
      {{ snapshot.enabled ? '等待角色互动。进行一次游戏互动后，这里会更新。' : '启用采集后，再进行一次角色互动。' }}
    </p>
    <div v-if="snapshot?.requests.length" class="cr-req-bar">
      <label
        >角色<select v-model="actor">
          <option value="">全部角色</option>
          <option v-for="id in actors" :key="id" :value="id">{{ label(id) }}</option>
        </select></label
      >
      <label
        >调用<select v-model="selected" @change="followLatest = false">
          <option v-for="request in requests" :key="request.id" :value="request.id">
            #{{ request.id }} · {{ label(request.characterId) }} · {{ request.continuation ? '继续处理' : '新刺激' }} ·
            {{ requestStatus(request.status)[0] }}
          </option>
        </select></label
      >
      <button class="cr-button" :aria-pressed="followLatest" @click="followLatest ? (followLatest = false) : latest()">
        {{ followLatest ? '跟随最新调用' : '切回最新调用' }}
      </button>
    </div>
    <template v-if="current">
      <section class="cr-req-summary">
        <div class="cr-req-bar">
          <strong>{{ label(current.characterId) }}</strong>
          <span>{{ current.model }}</span>
          <span class="cr-tag" :class="requestStatus(current.status)[1]">{{ requestStatus(current.status)[0] }}</span>
          <span v-if="current.durationMs !== undefined">{{ durationLabel(current.durationMs) }}</span>
          <span v-if="current.asOfWorldSeq !== undefined">请求视图 #{{ current.asOfWorldSeq }}</span>
          <span class="cr-muted">{{ dateTimeLabel(current.startedAt) }}</span>
          <button class="cr-button tiny" @click="openRecord">查看响应与耗时</button>
        </div>
        <div class="cr-req-bar cr-usage">
          <span>输入 {{ current.usage?.inputTokens ?? '未提供' }}</span>
          <span>输出 {{ current.usage?.outputTokens ?? '未提供' }}</span>
          <span>合计 {{ current.usage?.totalTokens ?? '未提供' }}</span>
          <template v-if="current.usage?.source === 'sdk'">
            <span>缓存读取 {{ current.usage.cacheReadTokens ?? '未提供' }}</span>
            <span>缓存写入 {{ current.usage.cacheWriteTokens ?? '未提供' }}</span>
            <span>未缓存输入 {{ current.usage.uncachedInputTokens ?? '未提供' }}</span>
          </template>
        </div>
        <details>
          <summary>
            本地估算 {{ current.estimatedBodyTokens }} token，含工具 {{ current.estimatedToolTokens }} · 计量说明
          </summary>
          <p v-if="current.cacheMode">缓存适配 · {{ promptCacheLabels[current.cacheMode] }}</p>
          <p>
            上方计数来自服务或
            SDK，可能与本地估算不同。缓存零值也可能表示上游未报告，缓存写入可能收费。请求返回只说明传输完成，行动是否成功请核对裁定。
          </p>
        </details>
      </section>
      <div class="cr-req-bar">
        <button class="cr-button" :aria-pressed="tab === 'messages'" @click="tab = 'messages'">
          消息 {{ current.messages.length }}
        </button>
        <button class="cr-button" :aria-pressed="tab === 'context'" @click="tab = 'context'">
          上下文分项 {{ current.contextParts.length }}
        </button>
        <button class="cr-button" :aria-pressed="tab === 'body'" @click="tab = 'body'">完整请求 JSON</button>
        <input
          v-if="tab !== 'body'"
          v-model="search"
          class="cr-req-search"
          placeholder="查找名称或正文"
          aria-label="查找请求内容"
        />
      </div>
      <p v-if="current.omitted" class="cr-req-hint">{{ current.omitted }}</p>
      <div v-if="tab === 'messages'">
        <p v-if="!messages.length" class="cr-req-hint">没有匹配的消息。</p>
        <details v-for="message in messages" :key="message.index" :open="message.source.source !== 'context'">
          <summary>
            {{ message.index + 1 }}. {{ message.source.name }} · {{ message.role }} · 估算
            {{ message.estimatedTokens }} token
          </summary>
          <button class="cr-button tiny" @click="copy(message.content)">复制消息</button>
          <details v-if="message.source.original !== undefined">
            <summary>预设原文{{ message.source.macroExpanded ? '（已展开宏）' : '' }}</summary>
            <pre>{{ message.source.original }}</pre>
          </details>
          <pre>{{ message.content }}</pre>
        </details>
      </div>
      <div v-else-if="tab === 'context'">
        <p v-if="!parts.length" class="cr-req-hint">没有匹配的上下文分项。</p>
        <details v-for="part in parts" :key="part.name">
          <summary>
            {{ partNames[part.name] ?? part.name }} · {{ part.name }} · 估算 {{ part.estimatedTokens }} token
          </summary>
          <button class="cr-button tiny" @click="copy(part.content)">复制分项</button>
          <pre>{{ part.content }}</pre>
        </details>
      </div>
      <div v-else>
        <button class="cr-button" :disabled="!current.body" @click="copy(JSON.stringify(current.body, null, 2))">
          复制完整请求 JSON
        </button>
        <pre>{{ JSON.stringify(current.body, null, 2) }}</pre>
      </div>
    </template>
  </section>
</template>

<style scoped>
.cr-requests {
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding: 14px 18px;
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  overflow-wrap: anywhere;
  min-height: 0;
}
.cr-req-bar {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.cr-req-bar label {
  display: flex;
  gap: 6px;
  align-items: center;
  color: var(--cr-dim);
  max-width: 100%;
  white-space: nowrap;
}
.cr-req-bar select,
.cr-req-search {
  background: var(--cr-panel-2);
  color: var(--cr-text);
  border: 1px solid var(--cr-line-2);
  border-radius: 6px;
  padding: 5px 7px;
  max-width: 100%;
  min-width: 0;
}
.cr-req-search {
  flex: 1;
  min-width: 160px;
}
.cr-req-hint {
  margin: 0;
  color: var(--cr-dim);
  font-size: 12.5px;
  line-height: 1.7;
}
.cr-req-summary {
  padding: 10px 0 4px;
  border-block: 1px solid var(--cr-line-2);
}
.cr-req-summary button {
  margin-left: auto;
}
.cr-usage {
  font-size: 12.5px;
  margin: 8px 0;
  gap: 5px 18px;
}
.cr-req-summary details {
  font-size: 12px;
  color: var(--cr-faint);
}
.cr-req-bar input[type='checkbox'] {
  accent-color: var(--cr-blue);
}
@container viewport (max-width:600px) {
  .cr-requests {
    padding: 10px;
  }
  .cr-req-bar {
    gap: 6px;
  }
  .cr-req-search {
    flex-basis: 100%;
  }
}
details {
  margin: 6px 0;
}
summary {
  cursor: pointer;
  color: var(--cr-dim);
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 360px;
  overflow: auto;
  font: 12.5px/1.6 var(--cr-mono);
  padding: 10px;
  background: var(--cr-panel-2);
  border-radius: 6px;
}
</style>
