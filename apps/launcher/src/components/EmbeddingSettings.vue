<script setup lang="ts">
import { computed, ref } from 'vue'
import { useLauncherStore } from '../stores/launcher.ts'
import { testEmbeddingConnection } from '../services/desktop.ts'
import { Button } from './ui/button/index.ts'
import { EMBEDDING_FIELDS, defaultEmbeddingParameters, embeddingParameters } from '@perspectra/host/play-settings'

defineEmits<{ connections: [] }>()
const store = useLauncherStore()
const choices = computed(() => store.preferencesDraft.embeddings)
const connections = computed(() => store.connections.filter(c => c.protocol === 'openai'))
const sections = [
  { id: 'memory', label: '长期记忆', hint: '用于建立记忆索引和查找相关经历。记忆整理仍使用当前档案的对话模型。' },
  { id: 'attention', label: '注意力', hint: '本地词语未命中时，可用向量判断新观察是否与角色关注的内容相关。' },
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
  <p class="muted">下次启动时对全部档案生效。安装包仅附带 E5，其他嵌入服务不可用时会回退到 E5。</p>
  <section v-for="{ id, label, hint } in sections" :key="id" class="embedding-section">
    <div class="form-field">
      <label :for="'embedding-' + id">{{ label }}</label>
      <small class="muted">{{ hint }}</small>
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
    <p v-if="id === 'memory' && store.preferencesDraft.memoryNone" class="muted">轻量模式已开启，长期记忆暂停使用。</p>
    <p v-if="choices[id] === 'auto'" class="muted">
      {{ choices.advanced[id].ollamaModel }} · {{ choices.advanced[id].ollamaEndpoint }}。请先启动 Ollama。
    </p>
    <template v-if="typeof choices[id] === 'object'">
      <div class="form-field">
        <label :for="'embedding-model-' + id">嵌入模型标识</label>
        <input
          :id="'embedding-model-' + id"
          v-model.trim="choices[id].model"
          :list="'embedding-list-' + id"
          :disabled="!!testing"
          maxlength="120"
          placeholder="选择或输入，例如 text-embedding-3-small"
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
        <small class="muted">{{ endpoint(id) }}</small>
      </div>
      <p class="embedding-privacy">
        {{
          id === 'memory'
            ? '检索问题和角色记忆片段会发送到此接口。切换模型后，已有记忆也会重新编码。'
            : '角色收到的观察和关注内容会发送到此接口。'
        }}云端服务可能收费。
      </p>
    </template>
    <details v-if="choices[id] !== 'off'" @input="messages[id] = ''">
      <summary>高级设置</summary>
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
            >前缀保留末尾空格。更换 Ollama 模型时请按模型要求修改或清空。仅在服务支持时指定输出维度。</small
          >
        </template>
        <small v-else class="muted">E5 固定输出 384 维，使用内置的查询和文档前缀，每条最多 256 个词元。</small>
        <small v-if="id === 'memory'" class="muted"
          >用 E5
          分词器计算长度以便离线回退。相似度与相对背景的提升须同时达标，关键词覆盖率可独立命中。修改分段、前缀或维度可能触发重新编码。</small
        >
        <small v-else class="muted"
          >阈值越高，语义命中越少。注意力总时限包含探测、编码和回退。使用外部服务时，建议为 E5 留出至少 1500
          毫秒。</small
        >
        <Button type="button" size="sm" variant="outline" @click="reset(id)">恢复{{ label }}默认参数</Button>
      </fieldset>
    </details>
    <div v-if="choices[id] === 'auto' || typeof choices[id] === 'object'" class="test-row">
      <Button
        variant="outline"
        size="sm"
        :disabled="!store.real || !!testing || (typeof choices[id] === 'object' && !choices[id].model)"
        @click="test(id)"
      >
        {{ testing === id ? '正在测试…' : '测试嵌入' }}
      </Button>
      <small role="status">{{
        messages[id] || (store.real ? '只发送示例文本，直接测试所选服务。' : '桌面版可测试嵌入。')
      }}</small>
    </div>
  </section>
  <p class="muted">
    要使用云端或自建服务，请在「模型接口」添加 OpenAI 兼容连接，填写基址或完整的 /embeddings 地址和 API
    Key，再回到这里选择。
  </p>
  <Button variant="outline" size="sm" @click="$emit('connections')">管理模型接口</Button>
</template>

<style scoped>
.embedding-section {
  display: grid;
  gap: 10px;
  margin-block: 8px;
  padding-block: 0 18px;
  border-bottom: 1px solid var(--border);
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
  font-size: 14px;
  font-weight: 500;
}
fieldset {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(250px, 100%), 1fr));
  gap: 12px 18px;
  margin-top: 14px;
  min-width: 0;
}
fieldset small,
fieldset button {
  grid-column: 1/-1;
  justify-self: start;
}
fieldset label {
  font-size: 13px;
  min-width: 0;
}
.embedding-privacy,
.test-row {
  font-size: 13px;
  line-height: 1.6;
}
.embedding-privacy {
  border-left: 3px solid var(--primary);
  padding-left: 10px;
}
.test-row {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
}
.test-row small {
  color: var(--muted-foreground);
}
</style>
