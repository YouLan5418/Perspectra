<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowUpRight, ChevronDown, ChevronRight } from '@lucide/vue'
import { useLauncherStore } from '../stores/launcher.ts'
import { draftModels, modelsDraft, type ModelsDraft } from '../model-choices.ts'
import type { ModelTarget, ThinkingLevel } from '../core-types.ts'
import { Button } from './ui/button/index.ts'
import DialogFrame from './DialogFrame.vue'
import ModelPicker from './ModelPicker.vue'
import ThinkingOptions from './ThinkingOptions.vue'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: []; connections: [] }>()
const store = useLauncherStore()
const connections = computed(() => store.chatConnections)
const draft = ref<ModelsDraft>(modelsDraft(undefined, []))
const baseline = ref('')
const savedNotice = ref('')
const expandedRoles = ref<Set<string>>(new Set())
const dirty = computed(() => JSON.stringify(draft.value) !== baseline.value)
defineExpose({ dirty })

const models = computed(() =>
  draftModels(
    draft.value,
    connections.value.map(c => c.id),
  ),
)

const thinkingLabel: Record<ThinkingLevel, string> = {
  off: '关闭',
  low: '低',
  medium: '中',
  high: '高',
}

function resetDraft() {
  draft.value = modelsDraft(
    store.currentModels,
    store.presetCharacters.map(c => c.id),
  )
  baseline.value = JSON.stringify(draft.value)
  expandedRoles.value = new Set(
    Object.entries(draft.value.characters)
      .filter(([, role]) => role.override)
      .map(([id]) => id),
  )
  savedNotice.value = ''
}

watch(
  () => props.open,
  open => {
    if (open) resetDraft()
  },
  { immediate: true },
)
watch(dirty, isDirty => {
  if (isDirty) savedNotice.value = ''
})

const overrides = computed(() => Object.values(draft.value.characters).filter(role => role.override).length)

function targetSummary(target: ModelTarget | undefined): string {
  if (!target?.model.trim()) return '未指定模型'
  const conn = connections.value.find(c => c.id === target.connectionId)
  if (!conn) return '连接已移除 · ' + target.model
  return conn.name + ' · ' + target.model
}

function toggleOverride(characterId: string) {
  const role = draft.value.characters[characterId]
  if (!role) return
  role.override = !role.override
  const next = new Set(expandedRoles.value)
  if (role.override) next.add(characterId)
  else next.delete(characterId)
  expandedRoles.value = next
}

function toggleRoleExpand(characterId: string) {
  const role = draft.value.characters[characterId]
  if (!role?.override) return
  const next = new Set(expandedRoles.value)
  if (next.has(characterId)) next.delete(characterId)
  else next.add(characterId)
  expandedRoles.value = next
}

async function save() {
  if (!models.value) return
  if (!(await store.configureModels(models.value))) return
  baseline.value = JSON.stringify(draft.value)
  savedNotice.value = '模型配置已保存'
}
</script>
<template>
  <DialogFrame :open="open" title="" description="" @close="emit('close')">
    <!-- 顶部清爽页头：标题 + 作用域徽章 + 直达接口管理 -->
    <header class="model-head">
      <div class="model-head-title">
        <h2>模型配置</h2>
        <span class="scope-pill">
          当前档案
          <span class="hint-tip below align-left">
            <button type="button" class="hint-tip-btn" aria-label="生效范围说明">?</button>
            <span class="hint-tip-bubble">
              此处的修改仅作用于当前档案。之后新建的档案将默认沿用最近一次保存且连接有效的默认模型与记忆整理模型，不包含各角色的单独配置。
            </span>
          </span>
        </span>
      </div>
      <Button variant="outline" size="sm" @click="emit('connections')">
        管理模型接口
        <ArrowUpRight :size="14" />
      </Button>
    </header>

    <p v-if="store.currentRealInstance?.brokenConnection" class="inline-info broken-alert" role="alert">
      部分原模型连接已被删除，请为标注「连接已移除」的配置项重新选择连接；其余角色与记忆配置已保留。
    </p>

    <div v-if="!connections.length" class="empty-connections">
      <p>还没有可用的对话模型连接，请先添加服务商接口。</p>
      <Button @click="emit('connections')">前往添加模型接口</Button>
    </div>

    <template v-else>
      <!-- 区块 1：默认对话模型 -->
      <section class="model-card">
        <div class="card-head">
          <div class="card-title">
            <h3>默认对话模型</h3>
            <span class="hint-tip below align-left">
              <button type="button" class="hint-tip-btn" aria-label="默认对话模型说明">?</button>
              <span class="hint-tip-bubble">未单独指定模型的角色，将统一使用此连接与模型进行决策和对话。</span>
            </span>
          </div>
          <span class="summary-chip" :class="{ missing: !draft.decision?.model }">{{
            targetSummary(draft.decision)
          }}</span>
        </div>
        <ModelPicker v-model="draft.decision" label="所有角色" id-prefix="instance-default" />
        <ThinkingOptions
          v-model="draft.thinkingLevel"
          :connection-id="draft.decision?.connectionId"
          :model="draft.decision?.model ?? ''"
          label="思考强度"
          inline
          hint="仅影响角色决策。更强的思考可能增加等待与消耗；可选档位由模型自身声明决定，不支持的档位会变灰。"
        />
      </section>

      <!-- 区块 2：记忆整理模型 -->
      <section class="model-card">
        <div class="card-head">
          <div class="card-title">
            <h3>记忆整理模型</h3>
            <span class="hint-tip align-left">
              <button type="button" class="hint-tip-btn" aria-label="记忆整理模型说明">?</button>
              <span class="hint-tip-bubble">
                用于定期归纳角色的长期记忆摘要。单独指定轻快模型可降低开销；向量检索在「全局设置 → 嵌入模型」配置。
              </span>
            </span>
          </div>
          <div class="seg-control" role="group" aria-label="记忆整理模型方式">
            <button type="button" :aria-pressed="draft.memoryFollows" @click="draft.memoryFollows = true">
              跟随默认
            </button>
            <button type="button" :aria-pressed="!draft.memoryFollows" @click="draft.memoryFollows = false">
              单独指定
            </button>
          </div>
        </div>
        <div v-if="draft.memoryFollows" class="follow-line">
          <span>当前沿用</span>
          <code>{{ targetSummary(draft.decision) }}</code>
        </div>
        <ModelPicker v-else v-model="draft.memory" label="记忆整理" id-prefix="instance-memory" />
      </section>

      <!-- 区块 3：按角色单独指定（正向开关 + 紧凑行摘要） -->
      <section v-if="store.presetCharacters.length" class="role-section">
        <div class="section-head">
          <div class="card-title">
            <h3>按角色单独指定</h3>
            <span class="count-pill">{{ overrides }} / {{ store.presetCharacters.length }}</span>
            <span class="hint-tip align-left">
              <button type="button" class="hint-tip-btn" aria-label="按角色单独指定说明">?</button>
              <span class="hint-tip-bubble">适合给核心角色换推理更强、文笔更好的模型，其余角色保持跟随默认。</span>
            </span>
          </div>
        </div>
        <div class="role-list">
          <div
            v-for="character in store.presetCharacters"
            :key="character.id"
            class="role-item"
            :class="{ overridden: draft.characters[character.id]?.override }"
          >
            <template v-if="draft.characters[character.id]">
              <div class="role-summary">
                <button
                  type="button"
                  class="role-toggle-expand"
                  :disabled="!draft.characters[character.id]!.override"
                  @click="toggleRoleExpand(character.id)"
                >
                  <component
                    :is="
                      draft.characters[character.id]!.override
                        ? expandedRoles.has(character.id)
                          ? ChevronDown
                          : ChevronRight
                        : ChevronRight
                    "
                    :size="15"
                    class="role-chevron"
                    :class="{ hidden: !draft.characters[character.id]!.override }"
                  />
                  <strong>{{ character.name }}</strong>
                  <template v-if="draft.characters[character.id]!.override">
                    <span class="role-model-chip">{{ targetSummary(draft.characters[character.id]!.decision) }}</span>
                    <span class="role-think-chip"
                      >思考 {{ thinkingLabel[draft.characters[character.id]!.thinkingLevel] }}</span
                    >
                  </template>
                  <span v-else class="role-default-hint">跟随默认</span>
                </button>
                <div class="role-switch-wrap">
                  <span class="role-switch-label">{{
                    draft.characters[character.id]!.override ? '单独指定' : '默认'
                  }}</span>
                  <button
                    type="button"
                    role="switch"
                    class="toggle-switch"
                    :aria-checked="draft.characters[character.id]!.override"
                    :aria-label="character.name + ' 单独指定模型'"
                    @click="toggleOverride(character.id)"
                  ></button>
                </div>
              </div>
              <div v-if="draft.characters[character.id]!.override && expandedRoles.has(character.id)" class="role-body">
                <ModelPicker
                  v-model="draft.characters[character.id]!.decision"
                  :label="character.name"
                  :id-prefix="'role-' + character.id"
                />
                <ThinkingOptions
                  v-model="draft.characters[character.id]!.thinkingLevel"
                  :connection-id="draft.characters[character.id]!.decision?.connectionId"
                  :model="draft.characters[character.id]!.decision?.model ?? ''"
                  :label="character.name + ' · 思考强度'"
                  inline
                />
                <div class="role-memory-row">
                  <span class="role-memory-label">该角色的记忆整理</span>
                  <div class="seg-control" role="group" :aria-label="character.name + '记忆整理方式'">
                    <button
                      type="button"
                      :aria-pressed="draft.characters[character.id]!.memoryFollows"
                      @click="draft.characters[character.id]!.memoryFollows = true"
                    >
                      跟随该角色
                    </button>
                    <button
                      type="button"
                      :aria-pressed="!draft.characters[character.id]!.memoryFollows"
                      @click="draft.characters[character.id]!.memoryFollows = false"
                    >
                      单独指定
                    </button>
                  </div>
                </div>
                <ModelPicker
                  v-if="!draft.characters[character.id]!.memoryFollows"
                  v-model="draft.characters[character.id]!.memory"
                  :label="character.name + ' · 记忆整理'"
                  :id-prefix="'role-memory-' + character.id"
                />
              </div>
            </template>
          </div>
        </div>
      </section>
    </template>

    <div class="dialog-actions model-actions">
      <span class="save-status" role="status" :class="{ ok: !!savedNotice, warn: !savedNotice && (!models || dirty) }">
        <template v-if="savedNotice">{{ savedNotice }}</template>
        <template v-else-if="connections.length && !models">请为启用的配置选择连接并填写模型标识</template>
        <template v-else-if="dirty">有未保存的修改</template>
      </span>
      <Button v-if="dirty" variant="outline" :disabled="store.busy" @click="resetDraft">还原</Button>
      <Button :disabled="store.busy || !models || !dirty" @click="save">保存配置</Button>
    </div>
  </DialogFrame>
</template>

<style scoped>
.model-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-right: 26px;
}
.model-head-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
}
.model-head-title h2 {
  margin: 0;
}
.scope-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 9999px;
  font-size: 12px;
  background: var(--secondary);
  color: var(--muted-foreground);
}
.broken-alert {
  border-color: var(--danger);
  background: var(--danger-bg);
  color: var(--danger);
}
.empty-connections {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 18px;
  border-radius: 14px;
  border: 1px dashed var(--border-strong);
  background: var(--card-bg);
  color: var(--muted-foreground);
}
.empty-connections p {
  margin: 0;
}
.model-card {
  display: grid;
  gap: 14px;
  padding: 16px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: var(--card-bg);
}
.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}
.card-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.card-title h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.summary-chip {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
  color: var(--muted-foreground);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.summary-chip.missing {
  color: var(--warning);
}
.follow-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--muted-foreground);
}
.follow-line code {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
  color: var(--foreground);
}
.role-section {
  display: grid;
  gap: 10px;
}
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.count-pill {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  padding: 1px 8px;
  border-radius: 9999px;
  background: var(--secondary);
  color: var(--muted-foreground);
}
.role-list {
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--card-bg);
  overflow: hidden;
}
.role-item + .role-item {
  border-top: 1px solid var(--border);
}
.role-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
}
.role-item.overridden > .role-summary {
  background: var(--muted);
}
.role-toggle-expand {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--foreground);
  text-align: left;
  cursor: pointer;
}
.role-toggle-expand:disabled {
  cursor: default;
}
.role-chevron {
  color: var(--muted-foreground);
  flex-shrink: 0;
}
.role-chevron.hidden {
  opacity: 0.25;
}
.role-model-chip {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--card-bg);
  border: 1px solid var(--border);
  color: var(--foreground);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.role-think-chip,
.role-default-hint {
  font-size: 12px;
  color: var(--muted-foreground);
}
.role-switch-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.role-switch-label {
  font-size: 12px;
  color: var(--muted-foreground);
}
.role-body {
  display: grid;
  gap: 12px;
  padding: 12px 14px 16px;
  border-top: 1px solid var(--border);
}
.role-memory-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.role-memory-label {
  font-size: 13px;
  color: var(--muted-foreground);
}
.model-actions {
  align-items: center;
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
.save-status {
  margin-right: auto;
  font-size: 12px;
  color: var(--muted-foreground);
}
.save-status.ok {
  color: var(--success);
}
.save-status.warn {
  color: var(--warning);
}
</style>
