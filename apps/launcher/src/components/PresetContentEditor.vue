<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import { ChevronDown, ChevronRight, ArrowUp, ArrowDown, Copy, Trash2, Plus, Play } from '@lucide/vue'
import { rolePreset, type RolePreset, type PromptNode, type TextRule } from '@perspectra/providers/chat/preset'
import { presetSampleMessages } from '@perspectra/providers/chat/preset-macros'
import { REGEX_WORKER_PROGRAM, type TextResult } from '@perspectra/providers/chat/preset-regex'

const props = withDefaults(
  defineProps<{
    modelValue: RolePreset
    section?: 'all' | 'nodes' | 'rules' | 'preview'
  }>(),
  { section: 'all' },
)
const emit = defineEmits<{ 'update:modelValue': [RolePreset] }>()

const innerTab = ref<'nodes' | 'rules' | 'preview'>('nodes')
const activeSection = computed(() => (props.section === 'all' ? innerTab.value : props.section))
const nodes = computed(() => props.modelValue.nodes ?? [])
const rules = computed(() => props.modelValue.textRules ?? [])

const roleLabels: Record<PromptNode['role'], string> = {
  system: '系统',
  user: '用户',
  assistant: '助手',
}
const positionLabels: Record<PromptNode['position'], string> = {
  beforeContext: '上下文之前',
  afterContext: '上下文之后',
}
const stageLabels: Record<TextRule['stage'], string> = {
  input: '输入副本',
  history: '历史上下文',
  output: '发布前表达',
  display: '玩家展示',
}
const targetLabels: Record<TextRule['target'], string> = {
  both: '对白与叙述',
  speech: '仅对白',
  narration: '仅叙述',
}
const quickMacros = [
  '{{char}}',
  '{{user}}',
  '{{scene}}',
  '{{date}}',
  '{{time}}',
  '{{random::甲::乙}}',
  '{{roll::1d6}}',
  '{{trim}}',
]

function setNodes(value: PromptNode[]) {
  emit('update:modelValue', { ...props.modelValue, nodes: value })
}
function setRules(value: TextRule[]) {
  emit('update:modelValue', { ...props.modelValue, textRules: value })
}
function node(index: number, patch: Partial<PromptNode>) {
  setNodes(nodes.value.map((n, i) => (i === index ? { ...n, ...patch } : n)))
}
function rule(index: number, patch: Partial<TextRule>) {
  setRules(rules.value.map((r, i) => (i === index ? { ...r, ...patch } : r)))
}
function move<T>(values: readonly T[], index: number, delta: number): T[] {
  const result = [...values],
    destination = index + delta
  if (destination >= 0 && destination < result.length)
    [result[index], result[destination]] = [result[destination]!, result[index]!]
  return result
}
const expandedNode = ref(props.modelValue.nodes?.[0]?.id ?? '')
const expandedRule = ref(props.modelValue.textRules?.[0]?.id ?? '')
const removed = ref<
  { kind: 'node'; value: PromptNode; index: number } | { kind: 'rule'; value: TextRule; index: number }
>()

function removeNode(index: number) {
  removed.value = { kind: 'node', value: { ...nodes.value[index]! }, index }
  setNodes(nodes.value.filter((_, i) => i !== index))
}
function removeRule(index: number) {
  removed.value = { kind: 'rule', value: { ...rules.value[index]! }, index }
  setRules(rules.value.filter((_, i) => i !== index))
}
function undo() {
  const entry = removed.value
  if (!entry) return
  if (entry.kind === 'node') {
    const values = [...nodes.value]
    values.splice(entry.index, 0, entry.value)
    expandedNode.value = entry.value.id
    setNodes(values)
  } else {
    const values = [...rules.value]
    values.splice(entry.index, 0, entry.value)
    expandedRule.value = entry.value.id
    setRules(values)
  }
  removed.value = undefined
}
function duplicateNode(index: number) {
  const value = {
    ...nodes.value[index]!,
    id: crypto.randomUUID(),
    name: nodes.value[index]!.name.slice(0, 72) + ' 副本',
  }
  const values = [...nodes.value]
  values.splice(index + 1, 0, value)
  expandedNode.value = value.id
  setNodes(values)
}
function duplicateRule(index: number) {
  const value = {
    ...rules.value[index]!,
    id: crypto.randomUUID(),
    name: rules.value[index]!.name.slice(0, 72) + ' 副本',
  }
  const values = [...rules.value]
  values.splice(index + 1, 0, value)
  expandedRule.value = value.id
  setRules(values)
}
function regexError(ruleItem: TextRule) {
  try {
    if (!/^[gimsu]*$/.test(ruleItem.flags)) return '标志仅支持 g、i、m、s、u。'
    new RegExp(ruleItem.pattern, ruleItem.flags)
    return ''
  } catch (e) {
    return e instanceof Error ? e.message : '表达式无效。'
  }
}
function addNode() {
  const id = crypto.randomUUID()
  expandedNode.value = id
  setNodes([
    ...nodes.value,
    { id, name: '新提示节点', enabled: true, role: 'system', position: 'beforeContext', content: '' },
  ])
}
function addRule() {
  const id = crypto.randomUUID()
  expandedRule.value = id
  setRules([
    ...rules.value,
    {
      id,
      name: '新文本规则',
      enabled: true,
      stage: 'display',
      target: 'both',
      pattern: '',
      flags: 'g',
      replacement: '',
    },
  ])
}
function insertMacro(index: number, macro: string) {
  const current = nodes.value[index]?.content ?? ''
  node(index, { content: current + macro })
}
function convertPrompt() {
  const id = crypto.randomUUID()
  expandedNode.value = id
  emit('update:modelValue', {
    ...props.modelValue,
    prompt: '',
    nodes: [
      {
        id,
        name: '角色表达',
        enabled: true,
        role: 'system',
        position: 'beforeContext',
        content: props.modelValue.prompt ?? '',
      },
      ...nodes.value,
    ],
  })
}

const stage = ref<TextRule['stage']>('display'),
  target = ref<'speech' | 'narration'>('speech')
const sample = ref('你好，<draft>这段不公开</draft>欢迎回来。')
const result = ref<TextResult>(),
  error = ref(''),
  busy = ref(false)
const sampleMessages = ref<{ role: string; content: string }[]>([])
let worker: Worker | undefined
let cancel: (() => void) | undefined
onBeforeUnmount(() => cancel?.())
watch(
  () => props.modelValue,
  () => {
    cancel?.()
    result.value = undefined
    sampleMessages.value = []
    error.value = ''
  },
  { deep: true },
)
async function inspect() {
  cancel?.()
  error.value = ''
  result.value = undefined
  sampleMessages.value = []
  busy.value = true
  try {
    const preset = rolePreset(props.modelValue)
    sampleMessages.value = presetSampleMessages(preset)
    const url = URL.createObjectURL(
      new Blob(
        [
          REGEX_WORKER_PROGRAM +
            `self.onmessage=e=>{try{self.postMessage({results:run(e.data)})}catch(error){self.postMessage({error:error.message})}};`,
        ],
        { type: 'text/javascript' },
      ),
    )
    try {
      worker = new Worker(url)
    } finally {
      URL.revokeObjectURL(url)
    }
    const activeWorker = worker
    result.value = await new Promise<TextResult>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        activeWorker.terminate()
        if (worker === activeWorker) {
          worker = undefined
          cancel = undefined
        }
      }
      const fail = (message: string) => {
        cleanup()
        reject(new Error(message))
      }
      const timer = setTimeout(() => fail('文本处理超时，请调整表达式。'), 1000)
      cancel = () => fail('预览已取消。')
      activeWorker.onerror = () => fail('文本规则预览失败。')
      activeWorker.onmessage = event => {
        cleanup()
        if (event.data.error) reject(new Error(event.data.error))
        else resolve(event.data.results[0])
      }
      activeWorker.postMessage([
        { text: sample.value, stage: stage.value, target: target.value, rules: preset.textRules ?? [], inspect: true },
      ])
    })
  } catch (e) {
    error.value = e instanceof Error ? e.message : '预览失败。'
  } finally {
    busy.value = false
  }
}
const text = (event: Event) => (event.target as HTMLInputElement).value
</script>

<template>
  <section class="content-editor">
    <!-- 独立嵌入模式（如创作者编辑器）自带紧凑子标签 -->
    <div v-if="section === 'all'" class="ce-tabs" role="tablist">
      <button type="button" role="tab" :aria-selected="innerTab === 'nodes'" @click="innerTab = 'nodes'">
        提示节点 <span class="ce-badge">{{ nodes.filter(n => n.enabled).length }}/{{ nodes.length }}</span>
      </button>
      <button type="button" role="tab" :aria-selected="innerTab === 'rules'" @click="innerTab = 'rules'">
        文本规则 <span class="ce-badge">{{ rules.filter(r => r.enabled).length }}/{{ rules.length }}</span>
      </button>
      <button type="button" role="tab" :aria-selected="innerTab === 'preview'" @click="innerTab = 'preview'">
        示例预览
      </button>
    </div>

    <div v-if="removed" class="undo-bar">
      <span>已删除「{{ removed.value.name || '未命名' }}」</span>
      <button
        type="button"
        class="ce-btn"
        :disabled="removed.kind === 'node' ? nodes.length >= 64 : rules.length >= 32"
        @click="undo"
      >
        撤销删除
      </button>
    </div>

    <!-- 提示节点 -->
    <div v-if="activeSection === 'nodes'" class="ce-pane">
      <div class="ce-toolbar">
        <div class="ce-toolbar-title">
          <span>按顺序求值后注入所选位置</span>
          <span class="hint-tip align-left">
            <button type="button" class="hint-tip-btn" aria-label="提示节点说明">?</button>
            <span class="hint-tip-bubble">
              Core
              契约固定在最前，上下文仅属于当前角色。可用宏：char、user、scene、date、time、setvar::名::值、getvar::名、random、roll、trim、//注释（变量仅本次请求有效，不支持嵌套）。
            </span>
          </span>
        </div>
        <div class="ce-toolbar-actions">
          <button v-if="section === 'all' && modelValue.prompt" type="button" class="ce-btn" @click="convertPrompt">
            附加提示转为节点
          </button>
          <button type="button" class="ce-btn primary" :disabled="nodes.length >= 64" @click="addNode">
            <Plus :size="14" />添加节点
          </button>
        </div>
      </div>

      <div v-if="!nodes.length" class="ce-empty">暂无提示节点，点击右上角「添加节点」按顺序编排自定义提示。</div>

      <div v-else class="ce-list">
        <article v-for="(n, i) in nodes" :key="n.id" class="ce-card" :class="{ disabled: !n.enabled }">
          <div class="ce-card-head" :class="{ open: expandedNode === n.id }">
            <button type="button" class="ce-card-toggle" @click="expandedNode = expandedNode === n.id ? '' : n.id">
              <component :is="expandedNode === n.id ? ChevronDown : ChevronRight" :size="15" class="ce-chev" />
              <span class="ce-index">#{{ i + 1 }}</span>
              <strong>{{ n.name || '未命名节点' }}</strong>
              <span class="ce-pill">{{ roleLabels[n.role] }} · {{ positionLabels[n.position] }}</span>
              <span class="ce-chars">{{ n.content.length }} 字</span>
            </button>
            <div class="ce-card-ops">
              <button
                type="button"
                class="ce-icon-btn"
                title="上移"
                aria-label="上移"
                :disabled="i === 0"
                @click="setNodes(move(nodes, i, -1))"
              >
                <ArrowUp :size="13" />
              </button>
              <button
                type="button"
                class="ce-icon-btn"
                title="下移"
                aria-label="下移"
                :disabled="i === nodes.length - 1"
                @click="setNodes(move(nodes, i, 1))"
              >
                <ArrowDown :size="13" />
              </button>
              <button
                type="button"
                class="ce-icon-btn"
                title="复制"
                aria-label="复制"
                :disabled="nodes.length >= 64"
                @click="duplicateNode(i)"
              >
                <Copy :size="13" />
              </button>
              <button type="button" class="ce-icon-btn danger" title="删除" aria-label="删除" @click="removeNode(i)">
                <Trash2 :size="13" />
              </button>
              <button
                type="button"
                role="switch"
                class="toggle-switch"
                :aria-checked="n.enabled"
                :aria-label="(n.name || '节点') + ' 启用开关'"
                @click="node(i, { enabled: !n.enabled })"
              ></button>
            </div>
          </div>

          <div v-if="expandedNode === n.id" class="ce-card-body">
            <div class="ce-grid-3">
              <label class="ce-field">
                <span>节点名称</span>
                <input
                  :value="n.name"
                  maxlength="80"
                  placeholder="例如：对白风格"
                  @input="node(i, { name: text($event) })"
                />
              </label>
              <label class="ce-field">
                <span>身份</span>
                <select :value="n.role" @change="node(i, { role: text($event) as PromptNode['role'] })">
                  <option value="system">系统</option>
                  <option value="user">用户</option>
                  <option value="assistant">助手</option>
                </select>
              </label>
              <label class="ce-field">
                <span>注入位置</span>
                <select :value="n.position" @change="node(i, { position: text($event) as PromptNode['position'] })">
                  <option value="beforeContext">上下文之前</option>
                  <option value="afterContext">上下文之后</option>
                </select>
              </label>
            </div>

            <div class="ce-field">
              <div class="macro-head">
                <span>节点内容</span>
                <div class="macro-bar" role="group" aria-label="快速插入宏">
                  <button
                    v-for="m in quickMacros"
                    :key="m"
                    type="button"
                    class="macro-chip"
                    :title="'插入 ' + m"
                    @click="insertMacro(i, m)"
                  >
                    {{ m }}
                  </button>
                </div>
              </div>
              <textarea
                aria-label="节点内容"
                :value="n.content"
                maxlength="32000"
                rows="3"
                placeholder="输入该节点的提示词内容，可点击上方宏快速插入…"
                @input="node(i, { content: text($event) })"
              />
            </div>
          </div>
        </article>
      </div>
    </div>

    <!-- 文本处理规则 -->
    <div v-else-if="activeSection === 'rules'" class="ce-pane">
      <div class="ce-toolbar">
        <div class="ce-toolbar-title">
          <span>按顺序对指定阶段文本执行正则替换</span>
          <span class="hint-tip align-left">
            <button type="button" class="hint-tip-btn" aria-label="文本规则说明">?</button>
            <span class="hint-tip-bubble">
              发布前规则影响公开表达；展示规则仅改变玩家界面所见文字。替换结果按纯文本展示，支持 $1
              等捕获组，留空即删除匹配项。
            </span>
          </span>
        </div>
        <button type="button" class="ce-btn primary" :disabled="rules.length >= 32" @click="addRule">
          <Plus :size="14" />添加正则规则
        </button>
      </div>

      <div v-if="!rules.length" class="ce-empty">暂无文本处理规则，可用于清理草稿标签或统一排版格式。</div>

      <div v-else class="ce-list">
        <article v-for="(r, i) in rules" :key="r.id" class="ce-card" :class="{ disabled: !r.enabled }">
          <div class="ce-card-head" :class="{ open: expandedRule === r.id }">
            <button type="button" class="ce-card-toggle" @click="expandedRule = expandedRule === r.id ? '' : r.id">
              <component :is="expandedRule === r.id ? ChevronDown : ChevronRight" :size="15" class="ce-chev" />
              <strong>{{ r.name || '未命名规则' }}</strong>
              <span class="ce-pill">{{ stageLabels[r.stage] }} · {{ targetLabels[r.target] }}</span>
              <span v-if="regexError(r)" class="ce-err-pill">正则有误</span>
            </button>
            <div class="ce-card-ops">
              <button
                type="button"
                class="ce-icon-btn"
                title="上移"
                aria-label="上移"
                :disabled="i === 0"
                @click="setRules(move(rules, i, -1))"
              >
                <ArrowUp :size="13" />
              </button>
              <button
                type="button"
                class="ce-icon-btn"
                title="下移"
                aria-label="下移"
                :disabled="i === rules.length - 1"
                @click="setRules(move(rules, i, 1))"
              >
                <ArrowDown :size="13" />
              </button>
              <button
                type="button"
                class="ce-icon-btn"
                title="复制"
                aria-label="复制"
                :disabled="rules.length >= 32"
                @click="duplicateRule(i)"
              >
                <Copy :size="13" />
              </button>
              <button type="button" class="ce-icon-btn danger" title="删除" aria-label="删除" @click="removeRule(i)">
                <Trash2 :size="13" />
              </button>
              <button
                type="button"
                role="switch"
                class="toggle-switch"
                :aria-checked="r.enabled"
                :aria-label="(r.name || '规则') + ' 启用开关'"
                @click="rule(i, { enabled: !r.enabled })"
              ></button>
            </div>
          </div>

          <div v-if="expandedRule === r.id" class="ce-card-body">
            <div class="ce-grid-3">
              <label class="ce-field">
                <span>规则名称</span>
                <input :value="r.name" maxlength="80" @input="rule(i, { name: text($event) })" />
              </label>
              <label class="ce-field">
                <span>生效阶段</span>
                <select :value="r.stage" @change="rule(i, { stage: text($event) as TextRule['stage'] })">
                  <option value="input">最新玩家输入副本</option>
                  <option value="history">历史表达上下文</option>
                  <option value="output">发布前表达</option>
                  <option value="display">玩家展示</option>
                </select>
              </label>
              <label class="ce-field">
                <span>处理字段</span>
                <select :value="r.target" @change="rule(i, { target: text($event) as TextRule['target'] })">
                  <option value="both">对白与叙述</option>
                  <option value="speech">仅对白</option>
                  <option value="narration">仅叙述</option>
                </select>
              </label>
            </div>

            <div class="ce-grid-regex">
              <label class="ce-field">
                <span>正则表达式（不写 / 分隔符）</span>
                <input class="mono" :value="r.pattern" maxlength="1000" @input="rule(i, { pattern: text($event) })" />
              </label>
              <label class="ce-field">
                <span>标志（gimsu）</span>
                <input class="mono" :value="r.flags" maxlength="5" @input="rule(i, { flags: text($event) })" />
              </label>
            </div>

            <label class="ce-field">
              <span>替换为（支持 $1 捕获组，留空即删除）</span>
              <textarea
                class="mono"
                :value="r.replacement"
                maxlength="4000"
                rows="2"
                @input="rule(i, { replacement: text($event) })"
              />
            </label>
            <p v-if="regexError(r)" class="ce-alert" role="alert">{{ regexError(r) }}</p>
          </div>
        </article>
      </div>
    </div>

    <!-- 示例预览 -->
    <div v-else class="ce-pane">
      <div class="ce-preview-card">
        <div class="ce-preview-bar">
          <div class="ce-preview-selects">
            <select v-model="stage" aria-label="预览阶段">
              <option value="input">输入副本</option>
              <option value="history">历史上下文</option>
              <option value="output">发布前表达</option>
              <option value="display">玩家展示</option>
            </select>
            <select v-model="target" aria-label="预览字段">
              <option value="speech">对白</option>
              <option value="narration">叙述</option>
            </select>
          </div>
          <button type="button" class="ce-btn primary" :disabled="busy" @click="inspect">
            <Play :size="13" />{{ busy ? '运行中…' : '运行示例预览' }}
          </button>
        </div>

        <textarea
          v-model="sample"
          rows="3"
          maxlength="64000"
          aria-label="转换前文本"
          placeholder="输入一段测试文本，预览正则替换与提示排列…"
        />

        <p v-if="error" class="ce-alert" role="alert">{{ error }}</p>
        <p v-if="!result && !error" class="ce-hint">
          使用上方示例文本测试，不读取角色私密上下文；日期与时间使用示例值。
        </p>

        <div v-if="result" class="ce-result">
          <div class="ce-result-title">转换后文本</div>
          <pre>{{ result.text }}</pre>
          <details v-for="step in result.trace" :key="step.id" class="ce-trace">
            <summary>{{ step.name }}</summary>
            <pre>{{ step.text }}</pre>
          </details>
        </div>

        <details v-if="sampleMessages.length" class="ce-trace">
          <summary>提示排列示例（{{ sampleMessages.length }} 条消息）</summary>
          <div v-for="(message, i) in sampleMessages" :key="i" class="ce-msg">
            <strong>{{ message.role }}</strong>
            <pre>{{ message.content }}</pre>
          </div>
        </details>
      </div>
    </div>
  </section>
</template>

<style scoped>
.content-editor {
  display: grid;
  gap: 12px;
  font-size: 13px;
}
.ce-tabs {
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--border, #3f4856);
  overflow-x: auto;
}
.ce-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 11px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--muted-foreground, #a5b1c2);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.ce-tabs button[aria-selected='true'] {
  color: var(--foreground, #eef2f8);
  border-bottom-color: var(--primary, #6cb0f5);
  font-weight: 600;
}
.ce-badge {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 9999px;
  background: var(--secondary, #2a313c);
  color: var(--muted-foreground, #a5b1c2);
}
.undo-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid var(--border, #3f4856);
  background: var(--secondary, #252c36);
  font-size: 12px;
}
.ce-pane {
  display: grid;
  gap: 10px;
}
.ce-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ce-toolbar-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--muted-foreground, #a5b1c2);
}
.ce-toolbar-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ce-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  border-radius: 9999px;
  border: 1px solid var(--border-strong, var(--border, #465060));
  background: var(--card-bg, var(--background, #1e242c));
  color: var(--foreground, #eef2f8);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.ce-btn:hover:enabled {
  border-color: var(--primary, #6cb0f5);
}
.ce-btn.primary {
  border-color: var(--primary, #6cb0f5);
  background: var(--primary, #6cb0f5);
  color: var(--primary-foreground, #111820);
  font-weight: 600;
}
.ce-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.ce-empty {
  padding: 18px;
  border-radius: 12px;
  border: 1px dashed var(--border-strong, var(--border, #465060));
  background: var(--card-bg, var(--background, transparent));
  text-align: center;
  font-size: 12px;
  color: var(--muted-foreground, #a5b1c2);
}
.ce-list {
  display: grid;
  gap: 8px;
}
.ce-card {
  border: 1px solid var(--border, #3f4856);
  border-radius: 12px;
  background: var(--card-bg, var(--background, #1d232b));
  overflow: hidden;
}
.ce-card.disabled > .ce-card-head strong {
  opacity: 0.55;
}
.ce-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
}
.ce-card-head.open {
  background: var(--muted, #242b35);
}
.ce-card-toggle {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--foreground, #eef2f8);
  text-align: left;
  cursor: pointer;
}
.ce-chev {
  color: var(--muted-foreground, #a5b1c2);
  flex-shrink: 0;
}
.ce-index {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
  color: var(--muted-foreground, #a5b1c2);
}
.ce-pill {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--secondary, #2a313c);
  color: var(--foreground, #dce4ef);
}
.ce-chars {
  font-size: 11px;
  color: var(--muted-foreground, #a5b1c2);
  font-variant-numeric: tabular-nums;
}
.ce-err-pill {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--danger-bg, #46282a);
  color: var(--danger, #ff9f9b);
}
.ce-card-ops {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.ce-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 6px;
  border: 1px solid var(--border, #3f4856);
  background: var(--background, #181d24);
  color: var(--muted-foreground, #a5b1c2);
  cursor: pointer;
}
.ce-icon-btn:hover:enabled {
  color: var(--foreground, #eef2f8);
  border-color: var(--primary, #6cb0f5);
}
.ce-icon-btn.danger:hover:enabled {
  color: var(--danger, #ff9f9b);
  border-color: var(--danger, #ff9f9b);
}
.ce-icon-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.ce-card-body {
  display: grid;
  gap: 10px;
  padding: 12px;
  border-top: 1px solid var(--border, #3f4856);
}
.ce-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px 10px;
}
.ce-grid-regex {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 104px;
  gap: 8px 10px;
}
.ce-field {
  display: grid;
  gap: 5px;
  min-width: 0;
}
.ce-field > span,
.macro-head > span {
  font-size: 12px;
  color: var(--muted-foreground, #a5b1c2);
}
.macro-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.macro-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.macro-chip {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid var(--border, #3f4856);
  background: var(--secondary, #262e39);
  color: var(--foreground, #dce4ef);
  cursor: pointer;
}
.macro-chip:hover {
  border-color: var(--primary, #6cb0f5);
  color: var(--primary, #6cb0f5);
}
.ce-card-body input,
.ce-card-body select,
.ce-card-body textarea,
.ce-preview-card select,
.ce-preview-card textarea {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--border, #3f4856);
  border-radius: 8px;
  background: var(--background, #181d24);
  color: var(--foreground, #eef2f8);
  font: inherit;
}
.ce-card-body input:focus,
.ce-card-body select:focus,
.ce-card-body textarea:focus,
.ce-preview-card textarea:focus {
  outline: none;
  border-color: var(--primary, #6cb0f5);
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace !important;
  font-size: 12px !important;
}
textarea {
  resize: vertical;
  line-height: 1.55;
}
.ce-preview-card {
  display: grid;
  gap: 10px;
  padding: 14px;
  border-radius: 12px;
  border: 1px solid var(--border, #3f4856);
  background: var(--card-bg, var(--background, #1d232b));
}
.ce-preview-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ce-preview-selects {
  display: inline-flex;
  gap: 6px;
}
.ce-preview-selects select {
  width: auto;
  padding: 5px 8px;
  font-size: 12px;
}
.ce-hint {
  margin: 0;
  font-size: 12px;
  color: var(--muted-foreground, #a5b1c2);
}
.ce-alert {
  margin: 0;
  font-size: 12px;
  color: var(--danger, #ff9f9b);
}
.ce-result {
  display: grid;
  gap: 6px;
}
.ce-result-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--success, #68d391);
}
.ce-trace {
  border-top: 1px solid var(--border, #3f4856);
  padding-top: 8px;
}
.ce-trace summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--muted-foreground, #a5b1c2);
}
.ce-msg {
  margin-top: 6px;
}
pre {
  margin: 4px 0 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 9px 10px;
  border-radius: 8px;
  background: var(--muted, #242b35);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
}
@container pane (max-width: 520px) {
  .ce-grid-3,
  .ce-grid-regex {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
