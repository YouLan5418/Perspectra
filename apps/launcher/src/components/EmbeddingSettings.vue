<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowUpRight } from '@lucide/vue'
import { useLauncherStore } from '../stores/launcher.ts'
import { testEmbeddingConnection } from '../services/desktop.ts'
import { Button } from './ui/button/index.ts'
import { EMBEDDING_FIELDS, defaultEmbeddingParameters, embeddingParameters } from '@perspectra/host/play-settings'

defineEmits<{ connections: [] }>()
const store = useLauncherStore()
const choices = computed(() => store.preferencesDraft.embeddings)
const connections = computed(() => store.connections.filter(c => c.protocol === 'openai'))
const sections = [
  {
    id: 'memory',
    label: '长期记忆索引',
    hint: '用于建立记忆向量索引与语义召回；记忆整理仍使用当前档案的对话模型。使用外部接口时，检索问题与角色记忆片段会发送至该服务，切换模型将重新编码已有记忆。',
  },
  {
    id: 'attention',
    label: '注意力语义匹配',
    hint: '本地关键词未命中时，用向量评估新观察是否与角色关注的内容相关。使用外部接口时，角色收到的观察与关注内容会发送至该服务。',
  },
] as const
type Slot = (typeof sections)[number]['id']
const testing = ref<Slot>()
const messages = ref({ memory: '', attention: '' })
function fields(slot: Slot) {
  const choice = choices.value[slot]
  return EMBEDDING_FIELDS.filter(({ key }) => {
    if (key === 'probeMs') return choice === 'auto'
    if (key === 'e5BatchSize') return true
    if (key === 'timeoutMs' || key === 'batchSize' || key === 'dimensions') return choice !== 'e5'
    return key.startsWith('attention') === (slot === 'attention')
  })
}
function reset(slot: Slot) {
  choices.value.advanced[slot] = defaultEmbeddingParameters(slot, choices.value[slot] === 'auto')
  messages.value[slot] = ''
}
function endpoint(slot: Slot) {
  const choice = choices.value[slot]
  if (typeof choice === 'object')
    return (
      connections.value
        .find(c => c.id === choice.connectionId)
        ?.endpoint.replace(/\/chat\/completions$/, '/embeddings') ?? '连接已删除，请重新选择。'
    )
}
function select(slot: Slot, value: string) {
  messages.value[slot] = ''
  if (slot === 'attention' && value === 'off') choices.value.attention = 'off'
  else if (value === 'auto' || value === 'e5') choices.value[slot] = value
  else {
    choices.value[slot] = { connectionId: value, model: '' }
    if (!store.modelLists[value]) void store.refreshModels(value)
  }
  const defaults = defaultEmbeddingParameters(slot, value === 'auto')
  const advanced = choices.value.advanced[slot]
  if (value === 'off') reset(slot)
  else {
    advanced.queryPrefix = defaults.queryPrefix
    advanced.passagePrefix = defaults.passagePrefix
    advanced.dimensions = defaults.dimensions
    if (value === 'e5') {
      advanced.batchSize = defaults.batchSize
      advanced.timeoutMs = defaults.timeoutMs
    }
    if (value !== 'auto') {
      advanced.ollamaModel = defaults.ollamaModel
      advanced.ollamaEndpoint = defaults.ollamaEndpoint
      advanced.probeMs = defaults.probeMs
    }
  }
}
async function test(slot: Slot) {
  const choice = choices.value[slot]
  testing.value = slot
  messages.value[slot] = ''
  try {
    const options = embeddingParameters(slot, choice === 'auto', choices.value.advanced[slot])
    messages.value[slot] = await testEmbeddingConnection(
      slot,
      options,
      typeof choice === 'object' ? { ...choice } : undefined,
    )
  } catch (error) {
    messages.value[slot] =
      typeof error === 'string' ? error : error instanceof Error ? error.message : '未能取得向量，请检查服务与模型。'
  } finally {
    testing.value = undefined
  }
}
</script>

<template>
  <header class="embed-head">
    <div class="embed-head-title">
      <h2>嵌入模型</h2>
      <span class="scope-pill">
        全局生效 · 自动回退 E5
        <span class="hint-tip below align-left">
          <button type="button" class="hint-tip-btn" aria-label="嵌入模型生效范围说明">?</button>
          <span class="hint-tip-bubble">
            下次启动时对全部档案生效。安装包内置离线
            E5，其他嵌入服务不可用时自动回退。如需使用云端或自建服务，请先在「模型接口」添加 OpenAI 兼容连接。
          </span>
        </span>
      </span>
    </div>
    <Button variant="outline" size="sm" @click="$emit('connections')">
      管理模型接口
      <ArrowUpRight :size="14" />
    </Button>
  </header>

  <section v-for="{ id, label, hint } in sections" :key="id" class="embedding-card">
    <div class="card-head">
      <div class="card-title">
        <h3>{{ label }}</h3>
        <span class="hint-tip align-left">
          <button type="button" class="hint-tip-btn" :aria-label="label + '说明'">?</button>
          <span class="hint-tip-bubble">{{ hint }}</span>
        </span>
        <span v-if="id === 'memory' && store.preferencesDraft.memoryNone" class="status-pill">轻量模式暂停</span>
      </div>
      <div v-if="choices[id] === 'auto' || typeof choices[id] === 'object'" class="card-actions">
        <Button
          variant="outline"
          size="sm"
          :disabled="!store.real || !!testing || (typeof choices[id] === 'object' && !choices[id].model)"
          :title="store.real ? '发送示例文本测试当前所选服务' : '桌面版可测试嵌入'"
          @click="test(id)"
        >
          {{ testing === id ? '正在测试…' : '测试嵌入' }}
        </Button>
      </div>
    </div>

    <div class="embed-grid" :class="{ paired: typeof choices[id] === 'object' }">
      <div class="form-field">
        <label :for="'embedding-' + id">运行方式</label>
        <select
          :id="'embedding-' + id"
          :value="typeof choices[id] === 'object' ? choices[id].connectionId : choices[id]"
          :disabled="!!testing"
          @change="select(id, ($event.target as HTMLSelectElement).value)"
        >
          <option v-if="id === 'attention'" value="off">仅本地词语匹配（默认）</option>
          <option value="auto">本机 Ollama 优先{{ id === 'memory' ? '（默认）' : '' }}</option>
          <option value="e5">内置 E5 · 离线运行</option>
          <optgroup v-if="connections.length" label="OpenAI 兼容接口">
            <option v-for="item in connections" :key="item.id" :value="item.id">{{ item.name }}</option>
          </optgroup>
        </select>
      </div>
      <div v-if="typeof choices[id] === 'object'" class="form-field">
        <label :for="'embedding-model-' + id" class="label-with-tip">
          嵌入模型标识
          <span class="hint-tip align-right">
            <button type="button" class="hint-tip-btn" aria-label="接口与计费说明">?</button>
            <span class="hint-tip-bubble"> 请求地址：{{ endpoint(id) }}。云端服务可能按量计费。 </span>
          </span>
        </label>
        <input
          :id="'embedding-model-' + id"
          v-model.trim="choices[id].model"
          :list="'embedding-list-' + id"
          :disabled="!!testing"
          maxlength="120"
          placeholder="例如 text-embedding-3-small"
          @input="messages[id] = ''"
          autocomplete="off"
          spellcheck="false"
        />
        <datalist :id="'embedding-list-' + id">
          <option
            v-for="model in store.modelLists[choices[id].connectionId]?.models ?? []"
            :key="model"
            :value="model"
          />
        </datalist>
      </div>
    </div>

    <div v-if="choices[id] === 'auto'" class="meta-line">
      <code>{{ choices.advanced[id].ollamaModel }}</code>
      <span>· {{ choices.advanced[id].ollamaEndpoint }}（需先启动本机 Ollama）</span>
    </div>
    <p v-if="messages[id]" class="test-result" role="status">{{ messages[id] }}</p>

    <details v-if="choices[id] !== 'off'" class="advanced-fold" @input="messages[id] = ''">
      <summary>高级参数</summary>
      <fieldset :disabled="!!testing">
        <template v-if="choices[id] === 'auto'">
          <label class="form-field"
            >Ollama 本机基址<input v-model.trim="choices.advanced[id].ollamaEndpoint" type="url" autocomplete="off"
          /></label>
          <label class="form-field"
            >本机模型名<input v-model.trim="choices.advanced[id].ollamaModel" maxlength="120" autocomplete="off"
          /></label>
        </template>
        <label v-for="field in fields(id)" :key="field.key" class="form-field">
          {{ id === 'attention' && field.key === 'timeoutMs' ? '首选服务总时限（毫秒）' : field.label }}
          <input
            v-model.number="choices.advanced[id][field.key]"
            type="number"
            :min="field.min"
            :max="field.max"
            :step="field.step"
          />
        </label>
        <template v-if="choices[id] !== 'e5'">
          <label class="form-field"
            >查询前缀<input
              v-model="choices.advanced[id].queryPrefix"
              maxlength="512"
              placeholder="留空不添加"
              autocomplete="off"
          /></label>
          <label class="form-field"
            >文档前缀<input
              v-model="choices.advanced[id].passagePrefix"
              maxlength="512"
              placeholder="留空不添加"
              autocomplete="off"
          /></label>
          <small class="muted"
            >前缀保留末尾空格；更换 Ollama 模型时按模型要求修改或清空。仅在服务支持时指定输出维度。</small
          >
        </template>
        <small v-else class="muted">E5 固定输出 384 维，使用内置查询与文档前缀，每条最多 256 词元。</small>
        <small v-if="id === 'memory'" class="muted"
          >修改分段、前缀或维度可能触发重新编码；相似度与相对背景提升须同时达标，关键词覆盖率可独立命中。</small
        >
        <small v-else class="muted"
          >阈值越高，语义命中越少。总时限含探测、编码与回退，使用外部服务建议为 E5 预留至少 1500 毫秒。</small
        >
        <Button type="button" size="sm" variant="outline" @click="reset(id)">恢复{{ label }}默认参数</Button>
      </fieldset>
    </details>
  </section>
</template>

<style scoped>
.embed-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-right: 26px;
}
.embed-head-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
}
.embed-head-title h2 {
  margin: 0;
}
.scope-pill,
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 9999px;
  font-size: 12px;
  background: var(--secondary);
  color: var(--muted-foreground);
}
.status-pill {
  color: var(--warning);
  background: color-mix(in srgb, var(--warning) 16%, transparent);
}
.embedding-card {
  display: grid;
  gap: 12px;
  padding: 16px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: var(--card-bg);
  overflow-wrap: anywhere;
}
.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.card-title {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
}
.card-title h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.embed-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  align-items: end;
}
.embed-grid.paired {
  grid-template-columns: minmax(0, 42%) minmax(0, 58%);
}
.embed-grid .form-field {
  gap: 5px;
  min-width: 0;
}
.embed-grid label {
  font-size: 12px;
  font-weight: 500;
  color: var(--muted-foreground);
}
.embed-grid input {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 13px;
}
.label-with-tip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.meta-line {
  font-size: 12px;
  color: var(--muted-foreground);
}
.meta-line code {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  color: var(--foreground);
}
.test-result {
  margin: 0;
  font-size: 12px;
  color: var(--foreground);
}
.advanced-fold {
  border-top: 1px solid var(--border);
  padding-top: 10px;
}
.advanced-fold summary {
  cursor: pointer;
  font-size: 13px;
  font-weight: 500;
  color: var(--muted-foreground);
}
fieldset {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
  gap: 12px 16px;
  margin-top: 12px;
  min-width: 0;
}
fieldset small,
fieldset button {
  grid-column: 1 / -1;
  justify-self: start;
}
fieldset label {
  font-size: 13px;
  min-width: 0;
}
@container pane (max-width: 520px) {
  .embed-grid.paired {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
