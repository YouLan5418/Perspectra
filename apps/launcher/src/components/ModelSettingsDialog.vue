<script setup lang="ts">
import ConfirmAction from './ConfirmAction.vue'
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useLauncherStore } from '../stores/launcher.ts'
import { testModelConnection } from '../services/desktop.ts'
import type { ModelConnection } from '../core-types.ts'
import {
  effectivePromptCacheMode,
  promptCacheLabels,
  type PromptCacheMode,
} from '@perspectra/providers/chat/prompt-cache'
import { Button } from './ui/button/index.ts'
import DialogFrame from './DialogFrame.vue'
const props = defineProps<{ open: boolean; play?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const store = useLauncherStore()
const confirmation = ref<InstanceType<typeof ConfirmAction>>()
const protocolLabel = {
  openai: 'OpenAI 兼容（Chat Completions）',
  'openai-responses': 'OpenAI Responses',
  anthropic: 'Anthropic Messages',
  google: 'Google Gemini',
} as const
const quickConnections = [
  { name: 'DeepSeek', protocol: 'openai', endpoint: 'https://api.deepseek.com' },
  { name: 'OpenAI Chat', protocol: 'openai', endpoint: 'https://api.openai.com/v1' },
  { name: 'OpenAI Responses', protocol: 'openai-responses', endpoint: 'https://api.openai.com/v1/responses' },
  { name: 'Anthropic', protocol: 'anthropic', endpoint: 'https://api.anthropic.com' },
  { name: 'Google Gemini', protocol: 'google', endpoint: 'https://generativelanguage.googleapis.com/v1beta' },
] as const
const placeholder = {
  openai: 'http://127.0.0.1:8046/v1/chat/completions',
  'openai-responses': 'https://api.openai.com/v1/responses',
  anthropic: 'https://api.anthropic.com/v1/messages',
  google: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash:generateContent',
} as const
/** Draft of the connection being edited; the key field stays empty unless the user types a new one. */
const editing = ref<string | null>(null)
const draft = reactive({
  id: '',
  name: '',
  protocol: 'openai' as ModelConnection['protocol'],
  endpoint: '',
  apiKey: '',
  clearKey: false,
  cacheMode: 'auto' as PromptCacheMode,
})
const nameField = ref<HTMLInputElement>()
const keyField = ref<HTMLInputElement>()
const saved = computed(() => store.connections.find(c => c.id === editing.value))
const dirty = computed(
  () =>
    !!editing.value &&
    (draft.name !== (saved.value?.name ?? '') ||
      draft.endpoint !== (saved.value?.endpoint ?? '') ||
      draft.protocol !== (saved.value?.protocol ?? 'openai') ||
      draft.cacheMode !== (saved.value?.cacheMode ?? 'auto') ||
      draft.apiKey.length > 0 ||
      draft.clearKey),
)
async function cancelEdit() {
  if (dirty.value && !(await confirmation.value?.ask('这条连接尚未保存，放弃后会清空本次填写的内容。'))) return
  editing.value = null
  draft.apiKey = ''
  draft.clearKey = false
}
defineExpose({ editing, dirty, cancelEdit })
const expanded = ref<string | null>(null)
const testModel = ref(''),
  testing = ref(false),
  testNotice = ref('')
const supportsPromptKey = computed(() => draft.protocol === 'openai' || draft.protocol === 'openai-responses')
const supportsPrefix = computed(() => draft.protocol === 'openai' || draft.protocol === 'anthropic')
watch(
  () => draft.protocol,
  (protocol, previous) => {
    if (
      supportsPromptKey.value &&
      (previous === 'openai' || previous === 'openai-responses') &&
      URL.canParse(draft.endpoint)
    ) {
      const url = new URL(draft.endpoint)
      const path = url.pathname
      url.pathname =
        protocol === 'openai'
          ? path.replace(/\/responses\/*$/, '/chat/completions')
          : path.replace(/\/chat\/completions\/*$/, '/responses')
      if (url.pathname !== path) draft.endpoint = url.href
    }
    if (
      (!supportsPrefix.value && ['deepseek-user', 'prefix', 'openrouter'].includes(draft.cacheMode)) ||
      (!supportsPromptKey.value && draft.cacheMode === 'prompt-key')
    )
      draft.cacheMode = 'auto'
  },
)
watch(
  () => props.open,
  open => {
    if (!open) {
      editing.value = null
      draft.apiKey = ''
      testNotice.value = ''
    }
  },
)
const users = (id: string) =>
  store.realInstances
    .filter(i =>
      [
        i.models?.decision,
        i.models?.memory,
        ...Object.values(i.models?.characters ?? {}).flatMap(c => [c.decision, c.memory]),
      ].some(t => t?.connectionId === id),
    )
    .map(i => i.name)
const origin = (endpoint: string) => {
  try {
    return new URL(endpoint).origin
  } catch {
    return endpoint
  }
}
const hostChanged = computed(() => {
  const saved = store.connections.find(c => c.id === draft.id)
  return !!saved && origin(saved.endpoint) !== origin(draft.endpoint.trim())
})
function startEdit(connection?: ModelConnection) {
  Object.assign(
    draft,
    { cacheMode: 'auto' },
    connection
      ? { ...connection, apiKey: '', clearKey: false }
      : { id: crypto.randomUUID(), name: '', protocol: 'openai', endpoint: '', apiKey: '', clearKey: false },
  )
  preset.value = ''
  issue.value = ''
  editing.value = draft.id
  expanded.value = null
  void nextTick(() => (draft.name && !connection ? keyField.value : nameField.value)?.focus())
  testNotice.value = ''
  testModel.value = ''
}
function startPreset(item: (typeof quickConnections)[number]) {
  startEdit()
  Object.assign(draft, item)
}
async function save() {
  if (saving.value || store.busy || !draft.name.trim() || !draft.endpoint.trim()) return
  issue.value = ''
  if (props.play && /\/embeddings\/*$/.test(draft.endpoint.trim())) {
    issue.value = '这是嵌入接口，请填写对话模型接口。'
    return
  }
  const previous = store.connections.find(c => c.id === draft.id)
  const connection: ModelConnection = {
    id: draft.id,
    name: draft.name.trim(),
    protocol: draft.protocol,
    endpoint: draft.endpoint.trim(),
    ...(previous?.protocol === draft.protocol && previous.toolProtocolMode
      ? { toolProtocolMode: previous.toolProtocolMode }
      : {}),
    ...(draft.cacheMode === 'auto' ? {} : { cacheMode: draft.cacheMode }),
  }
  const key = draft.clearKey ? '' : draft.apiKey ? draft.apiKey : undefined
  saving.value = true
  try {
    if (!(await store.saveConnection(connection, key))) {
      showIssue()
      return
    }
  } finally {
    saving.value = false
  }
  if (props.play) store.notice = ''
  editing.value = null
  draft.apiKey = ''
  expanded.value = connection.id
  void store.refreshModels(connection.id)
}
function cacheLabel(connection: Pick<ModelConnection, 'protocol' | 'endpoint' | 'cacheMode'>): string {
  try {
    const mode = effectivePromptCacheMode(connection.protocol, new URL(connection.endpoint), connection.cacheMode)
    return promptCacheLabels[mode]
  } catch (error) {
    return (error as Error).message
  }
}
async function remove(id: string) {
  const connection = store.connections.find(c => c.id === id)
  if (!connection || store.busy) return
  const affected = users(id)
  const impact = affected.length ? '以下档案需重新选择模型：' + affected.join('、') : ''
  if (await confirmation.value?.ask('将移除「' + connection.name + '」和已保存的密钥。' + impact, '删除连接'))
    await store.removeConnection(id)
}
function toggle(id: string) {
  testModel.value = ''
  testNotice.value = ''
  expanded.value = expanded.value === id ? null : id
  if (expanded.value && !store.modelLists[id]) void store.refreshModels(id)
}
async function test(id: string) {
  const model = testModel.value.trim() || store.modelLists[id]?.models[0]
  if (!model) {
    testNotice.value = '请先获取模型列表，或填写一个用于测试的模型。'
    return
  }
  testing.value = true
  testNotice.value = ''
  try {
    const result = await testModelConnection(id, model)
    if (expanded.value === id) testNotice.value = result
  } catch (error) {
    if (expanded.value === id) testNotice.value = typeof error === 'string' ? error : '模型连接测试失败。'
  } finally {
    testing.value = false
  }
}
// 只有由当前档案发起的快速配置才提供「用于当前档案」。全局管理连接不写入游玩配置。
const targetId = store.selectedInstanceId
const saving = ref(false)
const issue = ref('')
const preset = ref('')
const playConnection = computed(() => store.chatConnections.find(c => c.id === expanded.value))
const listing = computed(() => (expanded.value ? store.modelLists[expanded.value] : undefined))
watch(testModel, () => {
  testNotice.value = ''
  issue.value = ''
})
function chooseConnection(id: string) {
  expanded.value = id
  testModel.value = ''
  testNotice.value = ''
  issue.value = ''
  if (!store.modelLists[id]) void store.refreshModels(id)
}
function changeProvider() {
  const item = quickConnections.find(c => c.name === preset.value)
  draft.apiKey = ''
  Object.assign(draft, item ?? { name: '', protocol: 'openai', endpoint: '' }, { cacheMode: 'auto' })
  issue.value = ''
}
async function close() {
  if (store.busy || saving.value) return
  if (editing.value) await cancelEdit()
  if (!editing.value) emit('close')
}
async function backToList() {
  await cancelEdit()
  if (editing.value) return
  const id = store.chatConnections[0]?.id
  if (id) chooseConnection(id)
  else emit('close')
}
function showIssue() {
  if (!props.play || !store.noticeError) return
  issue.value = store.notice
  store.notice = ''
}
async function useModel(model: string) {
  const connection = playConnection.value
  if (!connection || !model.trim() || store.busy || testing.value) return
  if (targetId !== store.selectedInstanceId || store.currentModels || store.running) {
    issue.value = '当前档案或模型配置已变化，请关闭后重新选择。'
    return
  }
  if (!(await store.configureModels({ decision: { connectionId: connection.id, model: model.trim() } }))) {
    showIssue()
    return
  }
  store.notice = ''
  emit('close')
}
if (props.play) {
  const first = store.chatConnections[0]
  if (first) chooseConnection(first.id)
  else startEdit()
}
</script>
<template>
  <DialogFrame
    :open="open"
    :wide="!play"
    :title="
      play
        ? editing
          ? saved
            ? '编辑模型连接'
            : '添加模型连接'
          : '选择游玩模型'
        : editing
          ? saved
            ? '编辑模型连接'
            : '添加模型连接'
          : '模型接口'
    "
    :description="
      play
        ? editing
          ? saved
            ? '连接供所有作品共用，修改会影响正在使用它的其他档案。'
            : '角色需要对话模型才能回应。连接保存后可供所有作品共用，请选择服务商或填写兼容接口。'
          : '为「' +
            store.currentInstance?.name +
            '」选择默认对话模型。选定后将返回首页；仅在测试连接或开始游戏时发起模型请求。'
        : editing
          ? '连接单独保存，API Key 由系统凭据管理器保管。'
          : '连接供所有作品共用，修改会影响正在使用它的档案。如需为特定档案选择对话模型，请前往「当前作品 → 模型」。'
    "
    @close="close"
  >
    <ConfirmAction ref="confirmation" />
    <template v-if="play && !editing">
      <div class="play-model">
        <div class="service-row">
          <div class="form-field">
            <label for="play-connection">模型连接</label>
            <select
              id="play-connection"
              :value="expanded"
              :disabled="testing || store.busy"
              @change="chooseConnection(($event.target as HTMLSelectElement).value)"
            >
              <option v-for="item in store.chatConnections" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select>
          </div>
          <Button variant="outline" :disabled="store.busy || testing" @click="startEdit(playConnection)">编辑</Button>
          <Button variant="outline" :disabled="store.busy || testing" @click="startEdit()">添加连接</Button>
        </div>
        <div class="connection-models-head">
          <span class="muted" role="status">{{
            listing?.loading
              ? '正在获取模型列表…'
              : listing?.error ||
                (listing?.models.length ? '请选择支持工具调用的对话模型。' : '未能获取模型列表，仍可手动输入模型标识。')
          }}</span>
          <Button
            v-if="playConnection"
            variant="ghost"
            size="sm"
            :disabled="listing?.loading || store.busy"
            @click="store.refreshModels(playConnection.id)"
            >刷新列表</Button
          >
        </div>
        <ul v-if="listing?.models.length" class="play-list" aria-label="可选模型">
          <li v-for="model in listing.models" :key="model">
            <button
              class="model-name"
              :disabled="testing || store.busy"
              title="填入下方输入框，可单独测试"
              @click="testModel = model"
            >
              {{ model }}
            </button>
            <Button size="sm" :disabled="store.busy || testing" @click="useModel(model)">用于当前档案</Button>
          </li>
        </ul>
        <div class="service-row">
          <div class="form-field">
            <label for="manual-model">手动输入模型标识</label>
            <input
              id="manual-model"
              v-model="testModel"
              autocomplete="off"
              spellcheck="false"
              :disabled="testing || store.busy"
              :placeholder="listing?.models.length ? '输入模型标识或点击上方模型名称' : '输入服务商提供的模型标识'"
            />
          </div>
          <Button v-if="testModel.trim()" :disabled="store.busy || testing" @click="useModel(testModel)"
            >用于当前档案</Button
          >
        </div>
        <p v-if="testNotice" role="status" class="muted">{{ testNotice }}</p>
        <p v-if="issue" role="alert">{{ issue }}</p>
        <div class="dialog-actions">
          <Button variant="ghost" @click="close" :disabled="store.busy">稍后设置</Button>
          <Button
            v-if="playConnection"
            variant="outline"
            :disabled="!testModel.trim() || store.busy || testing"
            title="仅测试输入框中的模型，不会将其设为当前配置"
            @click="test(playConnection.id)"
          >
            {{ testing ? '正在测试…' : '测试连接（可能计费）' }}
          </Button>
        </div>
      </div>
    </template>
    <ul v-else-if="!editing && store.connections.length" class="connection-list">
      <li v-for="connection in store.connections" :key="connection.id" class="connection-item">
        <div class="connection-head">
          <div class="connection-copy">
            <strong>{{ connection.name }}</strong>
            <small>{{ protocolLabel[connection.protocol] }} · {{ connection.endpoint }}</small>
            <small>{{ store.storedKeys.has(connection.id) ? '已保存 API Key' : '未保存 API Key' }}</small>
            <small v-if="connection.endpoint.endsWith('/embeddings')">嵌入专用</small>
            <small v-else>缓存优化：{{ cacheLabel(connection) }} · 命中情况需在游玩中查看</small>
          </div>
          <div class="connection-actions">
            <Button variant="outline" size="sm" @click="toggle(connection.id)">{{
              expanded === connection.id ? '收起模型' : '查看模型'
            }}</Button>
            <Button variant="outline" size="sm" :disabled="store.busy" @click="startEdit(connection)">编辑</Button>
            <Button variant="outline" size="sm" :disabled="store.busy" @click="remove(connection.id)">删除</Button>
          </div>
        </div>
        <div v-if="expanded === connection.id" class="connection-models">
          <div class="connection-models-head">
            <small v-if="store.modelLists[connection.id]?.loading" class="muted">正在获取模型列表…</small>
            <small v-else-if="store.modelLists[connection.id]?.error" class="muted">{{
              store.modelLists[connection.id]!.error
            }}</small>
            <small v-else class="muted"
              >共 {{ store.modelLists[connection.id]?.models.length ?? 0 }} 个可用模型。{{
                connection.endpoint.endsWith('/embeddings')
                  ? '在「嵌入模型」中选择。'
                  : '在「当前作品 → 模型」中选择对话模型。'
              }}</small
            >
            <Button
              variant="outline"
              size="sm"
              :disabled="store.modelLists[connection.id]?.loading"
              @click="store.refreshModels(connection.id)"
              >刷新</Button
            >
          </div>
          <ul v-if="store.modelLists[connection.id]?.models.length" class="model-chips">
            <li v-for="model in store.modelLists[connection.id]!.models" :key="model">{{ model }}</li>
          </ul>
          <div class="connection-test">
            <input
              v-model="testModel"
              :list="'test-' + connection.id"
              placeholder="测试用模型（默认列表第一个）"
              autocomplete="off"
              spellcheck="false"
            />
            <datalist :id="'test-' + connection.id">
              <option v-for="model in store.modelLists[connection.id]?.models ?? []" :key="model" :value="model" />
            </datalist>
            <Button variant="outline" size="sm" :disabled="!store.real || testing" @click="test(connection.id)">{{
              testing ? '正在测试…' : '测试连接（可能计费）'
            }}</Button>
          </div>
          <small v-if="connection.endpoint.endsWith('/embeddings')" class="muted"
            >测试只发送示例文本。要验证自定义前缀和维度，请到「嵌入模型」中测试。</small
          >
          <small v-else class="muted"
            >测试会发送一次简短请求，仅验证接口连通性，不验证工具调用、结构化输出或缓存命中。</small
          >
          <p v-if="testNotice" role="status">{{ testNotice }}</p>
        </div>
      </li>
    </ul>
    <p v-else-if="!editing" class="muted">选择服务商可自动填充协议与接口地址；本地网关请点击「添加连接」。</p>

    <form v-if="editing" class="connection-form" :class="{ 'play-form': play }" @submit.prevent="save">
      <div v-if="play && !saved" class="form-field full">
        <label for="play-provider">服务商</label>
        <select id="play-provider" v-model="preset" @change="changeProvider">
          <option value="">自定义兼容接口</option>
          <option v-for="item in quickConnections" :key="item.name" :value="item.name">{{ item.name }}</option>
        </select>
      </div>
      <div class="form-field">
        <label for="connection-name">名称</label
        ><input
          ref="nameField"
          required
          id="connection-name"
          v-model="draft.name"
          placeholder="例如：本地网关"
          maxlength="80"
          autocomplete="off"
        />
      </div>
      <div class="form-field">
        <label for="connection-protocol">接口协议</label
        ><select id="connection-protocol" v-model="draft.protocol">
          <option v-for="(label, protocol) in protocolLabel" :key="protocol" :value="protocol">{{ label }}</option>
        </select>
      </div>
      <div class="form-field full">
        <label for="connection-endpoint">接口地址</label
        ><input
          required
          id="connection-endpoint"
          v-model="draft.endpoint"
          :placeholder="placeholder[draft.protocol]"
          type="url"
          autocomplete="off"
        />
      </div>
      <p v-if="play && saved" class="muted full">修改此连接会影响正在使用它的其他档案。</p>
      <p v-if="draft.protocol === 'openai-responses'" class="muted full">
        可填写 /v1 基址或完整的 /v1/responses 地址。游戏需要接口支持流式响应与工具调用，请单独填写 API Key。
      </p>
      <p v-else-if="draft.protocol === 'openai'" class="muted full">
        可填写 /v1 基址或完整的 /chat/completions 地址{{
          play ? '' : '；嵌入专用连接可填写 /v1/embeddings 地址'
        }}。请单独填写 API Key。
      </p>
      <p v-else class="muted full">
        可填写服务商基址或完整请求地址。使用 Google 基址时将按所选模型自动补全，请单独填写 API Key。
      </p>
      <div class="form-field full">
        <label for="connection-key">API Key</label>
        <input
          ref="keyField"
          id="connection-key"
          v-model="draft.apiKey"
          type="password"
          :disabled="draft.clearKey"
          :placeholder="store.storedKeys.has(draft.id) ? '已保存；留空表示不修改' : '本地网关不需要可留空'"
          autocomplete="off"
          spellcheck="false"
        />
        <small v-if="play" class="muted"
          >密钥由系统凭据管理器保管。{{ !saved ? '切换服务商会清空本次填写的密钥。' : '' }}</small
        >
        <small v-if="hostChanged && store.storedKeys.has(draft.id) && !draft.apiKey" class="muted"
          >接口主机已变化：保存后会清除原 API Key，如需要请重新填写。</small
        >
        <label v-if="store.storedKeys.has(draft.id)" class="checkbox-row"
          ><input v-model="draft.clearKey" type="checkbox" />清除已保存的 API Key</label
        >
      </div>
      <details v-if="play" class="full">
        <summary>如何准备模型</summary>
        <p class="muted">
          请从模型服务商获取接口地址与 API Key，或填写本地已启动网关的地址（OpenAI 兼容接口可填写 /v1
          基址）。获取模型列表不会发起对话请求；测试连接与正式游玩可能按服务商标准计费。
        </p>
      </details>
      <details class="full">
        <summary>高级设置</summary>
        <div class="form-field">
          <label for="connection-cache">缓存适配</label>
          <select id="connection-cache" v-model="draft.cacheMode">
            <option value="auto">自动（默认）</option>
            <option value="passive">不主动优化</option>
            <option v-if="supportsPrefix" value="deepseek-user">DeepSeek 角色隔离</option>
            <option v-if="supportsPromptKey" value="prompt-key">缓存路由标识（需接口支持）</option>
            <option v-if="supportsPrefix" value="prefix">前缀缓存标记（需接口支持，可能有写入费用）</option>
            <option v-if="supportsPrefix" value="openrouter">OpenRouter 角色会话</option>
            <option value="opencode-go">OpenCode Go 角色会话</option>
          </select>
          <small class="muted"
            >当前适配：{{
              cacheLabel(draft)
            }}。自定义中转仅在确认支持后手动选择；不主动优化仍可能使用上游自动缓存。仅用于角色决策，重开游戏后重新预热。</small
          >
        </div>
      </details>
      <div class="dialog-actions full">
        <p v-if="issue" role="alert">{{ issue }}</p>
        <Button
          type="button"
          variant="outline"
          :disabled="store.busy || saving"
          @click="play ? backToList() : cancelEdit()"
          >{{ play ? (store.chatConnections.length ? '返回列表' : '稍后设置') : '取消编辑' }}</Button
        >
        <Button type="submit" :disabled="saving || store.busy || !draft.name.trim() || !draft.endpoint.trim()">{{
          play ? '保存连接并查看模型' : '保存连接'
        }}</Button>
      </div>
    </form>
    <div v-else-if="!play" class="dialog-actions">
      <Button
        v-for="item in quickConnections"
        :key="item.name"
        variant="outline"
        :disabled="store.busy"
        @click="startPreset(item)"
        >{{ item.name }}</Button
      >
      <Button :disabled="store.busy" @click="startEdit()">添加连接</Button>
    </div>
  </DialogFrame>
</template>

<style scoped>
.play-model {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}
.service-row,
.play-list li {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}
.service-row .form-field {
  min-width: 0;
  flex: 1;
}
.play-list {
  max-height: min(28vh, 280px);
  overflow: auto;
  border-block: 1px solid var(--border);
}
.play-list li {
  justify-content: space-between;
  align-items: center;
  padding: 10px 4px;
}
.play-list li + li {
  border-top: 1px solid var(--border);
}
.model-name {
  text-align: left;
  font-weight: 600;
  padding-block: 6px;
}
.model-name:hover {
  color: var(--primary);
}
.play-model,
.play-form {
  overflow-wrap: anywhere;
}
.play-form .full {
  grid-column: 1 / -1;
}
.play-form summary {
  cursor: pointer;
  color: var(--primary);
}
.play-form [role='alert'] {
  width: 100%;
}
@media (min-width: 550px) {
  .connection-form.play-form {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.55fr);
    gap: 10px 14px;
    padding-top: 0;
    border-top: 0;
  }
  .play-form .form-field {
    gap: 5px;
  }
}

.connection-form .dialog-actions {
  position: sticky;
  bottom: 0;
  background: var(--background);
  padding-block: 10px;
  z-index: 1;
}
.connection-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 10px;
  max-height: 46vh;
  overflow: auto;
}
.connection-item {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px 14px;
  display: grid;
  gap: 10px;
}
.connection-head {
  display: flex;
  gap: 12px;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
}
.connection-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.connection-copy small {
  color: var(--muted-foreground);
  overflow-wrap: anywhere;
}
.connection-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.connection-models {
  display: grid;
  gap: 8px;
}
.connection-models-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.model-chips {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 140px;
  overflow: auto;
}
.model-chips li {
  font-size: 12px;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--muted);
  color: var(--foreground);
}
.connection-test {
  display: flex;
  gap: 8px;
}
.connection-test input {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 6px 10px;
  background: transparent;
  color: inherit;
}
.connection-form {
  display: grid;
  gap: 12px;
  border-top: 1px solid var(--border);
  padding-top: 14px;
}
.checkbox-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 400 !important;
}
</style>
