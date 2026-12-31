<script setup lang="ts">
import { ref, watch, computed, nextTick } from 'vue'
import { Plus, Trash2 } from '@lucide/vue'
import { assignPackRolePresets, characterPreset, rolePreset, type RolePreset } from '@perspectra/providers/chat/preset'
import type { PresetChoice } from '../core-types.ts'
import { useLauncherStore } from '../stores/launcher.ts'
import DialogFrame from './DialogFrame.vue'
import PresetLibraryPanel from './PresetLibraryPanel.vue'
import PresetContentEditor from './PresetContentEditor.vue'
import { Button } from './ui/button/index.ts'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()
const store = useLauncherStore()
const loading = ref(true)
const globalDraft = ref<RolePreset>({})
const initial = ref('')
const editorRevision = ref(0)
const view = ref<'editor' | 'library'>('editor')
const scope = ref<'instance' | 'character' | 'group' | 'global'>('instance')
const subTab = ref<'basic' | 'nodes' | 'rules' | 'preview'>('basic')
const characterId = ref('')
const groupId = ref('')
const choice = ref<PresetChoice>({ mode: 'auto', override: {} })
const draft = ref<RolePreset>({})
const stops = ref('')
const error = ref('')
const statusNote = ref('')
const characterCustom = ref(false)

const numeric = ['temperature', 'topP', 'maxOutputTokens', 'frequencyPenalty', 'presencePenalty'] as const
const labels: Record<(typeof numeric)[number], string> = {
  temperature: 'Temperature（0–2）',
  topP: 'Top P（0–1）',
  maxOutputTokens: '最大输出 Token（1–32768）',
  frequencyPenalty: '频率惩罚（-2–2）',
  presencePenalty: '存在惩罚（-2–2）',
}
const shortLabels: Record<(typeof numeric)[number], string> = {
  temperature: 'Temperature',
  topP: 'Top P',
  maxOutputTokens: '最大输出 Token',
  frequencyPenalty: '频率惩罚',
  presencePenalty: '存在惩罚',
}
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const groups = computed(() => Object.entries(choice.value.groups ?? {}))
const selectedGroup = computed(() => choice.value.groups?.[groupId.value])
const customCharacterCount = computed(() => Object.keys(choice.value.characters ?? {}).length)
const libraryCount = computed(() => store.presets.library?.length ?? 0)
const currentCharacter = computed(() => store.presetCharacters.find(c => c.id === characterId.value))

const base = computed(() =>
  choice.value.mode === 'custom'
    ? choice.value.override
    : choice.value.mode === 'global'
      ? globalDraft.value
      : { ...globalDraft.value, ...store.presets.recommended[store.selectedPackageId] },
)
const inherited = computed(() =>
  characterPreset(
    base.value,
    { groups: choice.value.groups ?? {}, memberships: choice.value.memberships ?? {} },
    characterId.value,
  ),
)
const inheritedSource = computed(() => {
  if (scope.value === 'instance') return choice.value.mode === 'auto' ? '全局默认 → 作品推荐' : '全局默认'
  const gid = choice.value.memberships?.[characterId.value]
  if (gid && choice.value.groups?.[gid]) return `角色组「${choice.value.groups[gid]!.name}」`
  return '档案默认'
})
const membership = computed({
  get: () => choice.value.memberships?.[characterId.value] ?? '',
  set: value => {
    const members = { ...choice.value.memberships }
    if (value) members[characterId.value] = value
    else delete members[characterId.value]
    choice.value.memberships = members
  },
})
const editable = computed(
  () =>
    scope.value === 'global' ||
    (scope.value === 'instance' && choice.value.mode === 'custom') ||
    (scope.value === 'character' && characterCustom.value) ||
    (scope.value === 'group' && !!selectedGroup.value),
)
const preview = computed(() => (scope.value === 'character' ? inherited.value : base.value))

function setDraft(value: RolePreset) {
  draft.value = clone(value)
  stops.value = value.stop?.join('\n') ?? ''
  error.value = ''
}
function resetDraft() {
  if (scope.value === 'global') setDraft(globalDraft.value)
  else if (scope.value === 'character') {
    characterCustom.value = Object.hasOwn(choice.value.characters ?? {}, characterId.value)
    setDraft(choice.value.characters?.[characterId.value] ?? inherited.value)
  } else if (scope.value === 'group') setDraft(selectedGroup.value?.preset ?? base.value)
  else setDraft(base.value)
}

const ready = ref(false)
function stage(target: string, actor: string, group: string) {
  const value = { ...draft.value }
  delete value.stop
  const preset = { ...value, ...(stops.value ? { stop: stops.value.split('\n') } : {}) }
  if (target === 'global') globalDraft.value = preset
  if (target === 'instance' && choice.value.mode === 'custom') choice.value.override = preset
  if (target === 'group' && choice.value.groups?.[group]) choice.value.groups[group]!.preset = preset
  if (target === 'character' && actor) {
    const updated = { ...choice.value.characters }
    if (characterCustom.value) updated[actor] = preset
    else delete updated[actor]
    if (Object.keys(updated).length) choice.value.characters = updated
    else delete choice.value.characters
  }
}

watch([scope, characterId, groupId], (_current, previous) => {
  if (ready.value) stage(previous[0]!, previous[1]!, previous[2]!)
  resetDraft()
})
watch(characterCustom, enabled => {
  if (enabled) setDraft(choice.value.characters?.[characterId.value] ?? inherited.value)
})
watch(
  () => choice.value.mode,
  (_mode, previous) => {
    if (ready.value && scope.value === 'instance' && previous === 'custom') {
      choice.value.override = currentDraft()
    }
    resetDraft()
  },
)

async function loadInitial() {
  ready.value = false
  loading.value = true
  error.value = ''
  statusNote.value = ''
  if (!props.open) return
  if (!(await store.inspectPreset())) {
    error.value = store.notice
    return
  }
  if (!props.open) return
  globalDraft.value = clone(store.presets.global)
  choice.value = clone(store.presets.instances[store.selectedInstanceId] ?? { mode: 'auto', override: {} })
  scope.value = 'instance'
  view.value = 'editor'
  subTab.value = 'basic'
  characterId.value = store.presetCharacters[0]?.id ?? ''
  groupId.value = Object.keys(choice.value.groups ?? {})[0] ?? ''
  resetDraft()
  await nextTick()
  initial.value = JSON.stringify({ global: globalDraft.value, choice: choice.value })
  ready.value = true
  loading.value = false
}

watch(() => props.open, loadInitial, { immediate: true })

function restoreAll() {
  if (!initial.value) return
  const snap = JSON.parse(initial.value) as { global: RolePreset; choice: PresetChoice }
  ready.value = false
  globalDraft.value = clone(snap.global)
  choice.value = clone(snap.choice)
  editorRevision.value++
  resetDraft()
  void nextTick(() => {
    ready.value = true
  })
  statusNote.value = '已还原未保存的修改'
}

function number(key: (typeof numeric)[number], event: Event) {
  const value = (event.target as HTMLInputElement).value
  if (value === '') delete draft.value[key]
  else draft.value[key] = Number(value)
}

function applyBundled() {
  const bundle = store.bundledPreset
  if (!bundle) return
  const { mode, override, ...mapping } = collected().choice
  choice.value = { mode, override, ...assignPackRolePresets(mapping, clone(bundle), () => crypto.randomUUID()) }
  editorRevision.value++
  if (scope.value === 'group' && !choice.value.groups?.[groupId.value])
    groupId.value = Object.keys(choice.value.groups ?? {})[0] ?? ''
  resetDraft()
  statusNote.value = '已合并随包角色预设到草稿，点击「保存全部配置」后生效。'
}

function addGroup() {
  const id = crypto.randomUUID()
  choice.value.groups = { ...choice.value.groups, [id]: { name: '新角色组', preset: clone(base.value) } }
  groupId.value = id
  scope.value = 'group'
}

function removeGroup() {
  const updated = { ...choice.value.groups }
  delete updated[groupId.value]
  choice.value.groups = updated
  choice.value.memberships = Object.fromEntries(
    Object.entries(choice.value.memberships ?? {}).filter(([, id]) => id !== groupId.value),
  )
  groupId.value = Object.keys(updated)[0] ?? ''
  resetDraft()
}

function enableCustomFromInherited() {
  if (scope.value === 'instance') choice.value.mode = 'custom'
  else if (scope.value === 'character') characterCustom.value = true
}

function convertPromptToNode() {
  const content = draft.value.prompt ?? ''
  if (!content) return
  draft.value = {
    ...draft.value,
    prompt: '',
    nodes: [
      {
        id: crypto.randomUUID(),
        name: '角色表达',
        enabled: true,
        role: 'system',
        position: 'beforeContext',
        content,
      },
      ...(draft.value.nodes ?? []),
    ],
  }
  editorRevision.value++
  subTab.value = 'nodes'
  statusNote.value = '已将附加提示转为提示节点。'
}

function currentDraft(): RolePreset {
  const value = { ...draft.value }
  delete value.stop
  return { ...value, ...(stops.value ? { stop: stops.value.split('\n') } : {}) }
}

function collected() {
  const next = clone(choice.value),
    global = scope.value === 'global' ? currentDraft() : clone(globalDraft.value)
  if (editable.value) {
    if (scope.value === 'instance') next.override = currentDraft()
    if (scope.value === 'group' && next.groups?.[groupId.value]) next.groups[groupId.value]!.preset = currentDraft()
    if (scope.value === 'character' && characterCustom.value)
      next.characters = { ...next.characters, [characterId.value]: currentDraft() }
  }
  if (scope.value === 'character' && !characterCustom.value) {
    const characters = { ...next.characters }
    delete characters[characterId.value]
    if (Object.keys(characters).length) next.characters = characters
    else delete next.characters
  }
  return { global, choice: next }
}

const dirty = computed(() => ready.value && initial.value !== JSON.stringify(collected()))
watch(dirty, isDirty => {
  if (isDirty && statusNote.value === '全部预设配置已保存') statusNote.value = ''
})

const libraryDraft = computed(() =>
  editable.value
    ? currentDraft()
    : scope.value === 'group'
      ? (selectedGroup.value?.preset ?? base.value)
      : preview.value,
)

function applyLibrary(preset: RolePreset) {
  editorRevision.value++
  if (scope.value === 'instance') {
    choice.value.mode = 'custom'
    choice.value.override = clone(preset)
  }
  if (scope.value === 'character') {
    characterCustom.value = true
    choice.value.characters = { ...choice.value.characters, [characterId.value]: clone(preset) }
  }
  if (scope.value === 'global') globalDraft.value = clone(preset)
  if (scope.value === 'group' && selectedGroup.value) selectedGroup.value.preset = clone(preset)
  setDraft(preset)
  view.value = 'editor'
  statusNote.value = '已应用预设库内容到当前范围，点击「保存全部配置」后生效。'
}

defineExpose({ dirty })

async function save() {
  try {
    error.value = ''
    const values = collected()
    if (await store.savePresetDrafts(rolePreset(values.global), values.choice)) {
      initial.value = JSON.stringify(values)
      statusNote.value = '全部预设配置已保存'
    } else error.value = store.notice
  } catch (e) {
    error.value = e instanceof Error ? e.message : '预设无效。'
  }
}
</script>

<template>
  <DialogFrame wide :open="open" title="" description="" @close="emit('close')">
    <!-- 顶部清爽页头：标题 + 随包预设 + 编辑/预设库切换 -->
    <header class="preset-head">
      <div class="preset-head-title">
        <h2>角色预设</h2>
        <span class="hint-tip below align-left">
          <button type="button" class="hint-tip-btn" aria-label="角色预设说明">?</button>
          <span class="hint-tip-bubble">
            调整角色的表达风格、提示节点与生成参数。仅用于角色模型请求，不影响模型接口、工具协议、记忆整理与世界裁定；保存后在下次启动时生效。
          </span>
        </span>
      </div>
      <div v-if="!loading" class="preset-head-ops">
        <Button
          v-if="store.bundledPreset && view === 'editor'"
          variant="outline"
          size="sm"
          :title="`作品附带：角色专属 ${Object.keys(store.bundledPreset.characters).length} 个，角色组 ${store.bundledPreset.groups.length} 个`"
          @click="applyBundled"
        >
          应用随包预设
        </Button>
        <div class="seg-control" role="tablist" aria-label="预设视图">
          <button type="button" :aria-pressed="view === 'editor'" @click="view = 'editor'">编辑预设</button>
          <button type="button" :aria-pressed="view === 'library'" @click="view = 'library'">
            预设库 ({{ libraryCount }})
          </button>
        </div>
      </div>
    </header>

    <template v-if="!loading">
      <!-- 视图 B：全宽预设库与导入导出 -->
      <PresetLibraryPanel
        v-if="view === 'library'"
        :preset="libraryDraft"
        :can-apply="scope !== 'group' || !!selectedGroup"
        @apply="applyLibrary"
      />

      <!-- 视图 A：主编辑区 -->
      <div v-else class="preset-editor">
        <!-- 四层作用域分段条 -->
        <div class="scope-bar">
          <div class="seg-control accent" role="group" aria-label="编辑范围">
            <button type="button" :aria-pressed="scope === 'instance'" @click="scope = 'instance'">档案默认</button>
            <button
              type="button"
              :disabled="!store.presetCharacters.length"
              :aria-pressed="scope === 'character'"
              @click="scope = 'character'"
            >
              角色专属{{ customCharacterCount ? ` (${customCharacterCount})` : '' }}
            </button>
            <button type="button" :aria-pressed="scope === 'group'" @click="scope = 'group'">
              角色组 ({{ groups.length }})
            </button>
            <button type="button" :aria-pressed="scope === 'global'" @click="scope = 'global'">全局默认</button>
          </div>
        </div>

        <!-- 作用域条件卡片 -->
        <section v-if="scope === 'instance'" class="scope-card inline">
          <div class="card-label">
            <span>档案生效方式</span>
            <span class="hint-tip align-left">
              <button type="button" class="hint-tip-btn" aria-label="档案生效方式说明">?</button>
              <span class="hint-tip-bubble">
                采用作品推荐时会与全局默认合并；选择「档案自定义」可在本档案完整替代下层预设，留空参数沿用 Core 默认。
              </span>
            </span>
          </div>
          <div class="seg-control" role="group" aria-label="使用方式">
            <button type="button" :aria-pressed="choice.mode === 'auto'" @click="choice.mode = 'auto'">
              作品推荐 + 全局
            </button>
            <button type="button" :aria-pressed="choice.mode === 'global'" @click="choice.mode = 'global'">
              仅全局默认
            </button>
            <button type="button" :aria-pressed="choice.mode === 'custom'" @click="choice.mode = 'custom'">
              档案自定义
            </button>
          </div>
        </section>

        <section v-else-if="scope === 'character'" class="scope-card">
          <div class="scope-grid-2">
            <div class="form-field">
              <label for="preset-character">当前角色</label>
              <select id="preset-character" v-model="characterId">
                <option v-for="character in store.presetCharacters" :key="character.id" :value="character.id">
                  {{ character.name }}{{ Object.hasOwn(choice.characters ?? {}, character.id) ? ' · 已专属' : '' }}
                </option>
              </select>
            </div>
            <div class="form-field">
              <label for="preset-membership">所属角色组</label>
              <select id="preset-membership" v-model="membership">
                <option value="">不分组（继承档案默认）</option>
                <option v-for="[id, group] in groups" :key="id" :value="id">{{ group.name }}</option>
              </select>
            </div>
          </div>
          <div class="switch-row">
            <div class="card-label">
              <span>启用「{{ currentCharacter?.name ?? '此角色' }}」专属预设</span>
              <span class="hint-tip align-left">
                <button type="button" class="hint-tip-btn" aria-label="角色专属预设说明">?</button>
                <span class="hint-tip-bubble">
                  角色专属优先于角色组；关闭后继承所属组或档案默认。仅显示世界包定义的角色，不包含运行时私有记忆或认知。
                </span>
              </span>
            </div>
            <button
              type="button"
              role="switch"
              class="toggle-switch"
              :aria-checked="characterCustom"
              aria-label="启用此角色专属预设"
              @click="characterCustom = !characterCustom"
            ></button>
          </div>
        </section>

        <section v-else-if="scope === 'group'" class="scope-card">
          <div class="group-bar">
            <div class="form-field">
              <label for="preset-group">当前角色组</label>
              <select id="preset-group" v-model="groupId">
                <option v-if="!groups.length" value="">尚无角色组</option>
                <option v-for="[id, group] in groups" :key="id" :value="id">{{ group.name }}</option>
              </select>
            </div>
            <div v-if="selectedGroup" class="form-field">
              <label for="preset-group-name">组名称</label>
              <input id="preset-group-name" v-model="selectedGroup.name" maxlength="80" />
            </div>
            <div class="group-ops">
              <Button variant="outline" size="sm" @click="addGroup"> <Plus :size="14" />新建组 </Button>
              <Button
                v-if="selectedGroup"
                variant="outline"
                size="sm"
                title="删除此组并解除成员分组（角色专属预设继续保留）"
                @click="removeGroup"
              >
                <Trash2 :size="14" />删除组
              </Button>
              <span class="hint-tip align-right">
                <button type="button" class="hint-tip-btn" aria-label="角色组说明">?</button>
                <span class="hint-tip-bubble">
                  在「角色专属」中为角色分配组。每个角色最多属一个组，分组不影响权限与世界关系；删除组仅解除分组，角色专属预设保留。
                </span>
              </span>
            </div>
          </div>
        </section>

        <div v-else class="global-banner">全局默认作用于所有继承全局设置的档案；作品推荐中明确填写的字段优先。</div>

        <!-- 可编辑态：四分栏子标签 -->
        <template v-if="editable">
          <div class="sub-tabs" role="tablist" aria-label="预设内容分类">
            <button type="button" role="tab" :aria-selected="subTab === 'basic'" @click="subTab = 'basic'">
              基础提示与参数
            </button>
            <button type="button" role="tab" :aria-selected="subTab === 'nodes'" @click="subTab = 'nodes'">
              提示节点
              <span class="sub-badge"
                >{{ (draft.nodes ?? []).filter(n => n.enabled).length }}/{{ (draft.nodes ?? []).length }}</span
              >
            </button>
            <button type="button" role="tab" :aria-selected="subTab === 'rules'" @click="subTab = 'rules'">
              文本规则
              <span class="sub-badge"
                >{{ (draft.textRules ?? []).filter(r => r.enabled).length }}/{{ (draft.textRules ?? []).length }}</span
              >
            </button>
            <button type="button" role="tab" :aria-selected="subTab === 'preview'" @click="subTab = 'preview'">
              示例预览
            </button>
          </div>

          <div v-if="subTab === 'basic'" class="basic-stack">
            <section class="preset-card">
              <div class="card-top">
                <div class="card-label">
                  <label for="preset-prompt">附加角色提示</label>
                  <span class="hint-tip align-left">
                    <button type="button" class="hint-tip-btn" aria-label="附加提示说明">?</button>
                    <span class="hint-tip-bubble">
                      追加到角色上下文前的简短表达约束；需要精细控制角色身份、注入位置和排序时可转为提示节点。
                    </span>
                  </span>
                </div>
                <button v-if="draft.prompt" type="button" class="link-btn" @click="convertPromptToNode">
                  转为提示节点 →
                </button>
              </div>
              <textarea
                id="preset-prompt"
                v-model="draft.prompt"
                rows="3"
                maxlength="16000"
                placeholder="例如：对白简短，保留角色自己的语气和判断。"
              ></textarea>
            </section>

            <section class="preset-card">
              <div class="card-label">
                <h3>生成参数</h3>
                <span class="hint-tip align-left">
                  <button type="button" class="hint-tip-btn" aria-label="生成参数说明">?</button>
                  <span class="hint-tip-bubble">留空参数将沿用 Core 默认值；仅作用于角色模型请求。</span>
                </span>
              </div>
              <div class="preset-grid">
                <div v-for="key in numeric" :key="key" class="form-field">
                  <label :for="'preset-' + key">{{ labels[key] }}</label>
                  <input
                    :id="'preset-' + key"
                    type="number"
                    class="mono"
                    :value="draft[key] ?? ''"
                    :step="key === 'maxOutputTokens' ? 1 : 0.1"
                    placeholder="Core 默认"
                    @input="number(key, $event)"
                  />
                </div>
              </div>
              <details class="stop-fold" :open="!!stops">
                <summary>停止词（每行一条，最多 4 条，通常留空）</summary>
                <textarea
                  v-model="stops"
                  class="mono"
                  rows="2"
                  aria-label="停止词"
                  placeholder="通常留空；停止词可能截断角色输出。"
                ></textarea>
              </details>
            </section>
          </div>

          <PresetContentEditor
            v-else
            :key="scope + characterId + groupId + editorRevision"
            v-model="draft"
            :section="subTab"
          />
        </template>

        <!-- 只读继承摘要卡片 -->
        <section v-else-if="scope !== 'group'" class="inherited-card">
          <div class="card-top">
            <div class="card-label">
              <h3>当前继承生效（只读）</h3>
              <span class="source-pill">{{ inheritedSource }}</span>
            </div>
            <Button variant="outline" size="sm" @click="enableCustomFromInherited">改为自定义编辑</Button>
          </div>
          <div class="prompt-box" :class="{ empty: !preview.prompt }">
            {{ preview.prompt || '无附加角色提示' }}
          </div>
          <div class="stat-grid">
            <div class="stat-cell">
              <span>提示节点</span><strong>{{ preview.nodes?.length ?? 0 }} 个</strong>
            </div>
            <div class="stat-cell">
              <span>文本规则</span><strong>{{ preview.textRules?.length ?? 0 }} 条</strong>
            </div>
            <div v-for="key in numeric" :key="key" class="stat-cell">
              <span>{{ shortLabels[key] }}</span
              ><strong class="mono">{{ preview[key] ?? 'Core 默认' }}</strong>
            </div>
            <div class="stat-cell">
              <span>停止词</span><strong>{{ preview.stop?.join('、') || '无' }}</strong>
            </div>
          </div>
        </section>

        <div v-else class="empty-group">
          <span>尚无角色组。新建组后可为一组角色统一配置表达预设。</span>
          <Button variant="outline" size="sm" @click="addGroup"> <Plus :size="14" />新建角色组 </Button>
        </div>
      </div>

      <p v-if="error" class="preset-error" role="alert">{{ error }}</p>

      <div class="dialog-actions preset-savebar">
        <span class="save-note" role="status" :class="{ ok: !!statusNote && !dirty, warn: dirty }">
          <template v-if="statusNote">{{ statusNote }}</template>
          <template v-else-if="dirty">有未保存的修改</template>
          <template v-else>所有预设配置均为最新状态</template>
        </span>
        <Button v-if="dirty" variant="outline" :disabled="store.busy" @click="restoreAll">还原</Button>
        <Button :disabled="store.busy || !dirty" @click="save">保存全部配置</Button>
      </div>
    </template>

    <div v-else class="loading-box">
      <p>{{ error || '正在读取作品角色与预设…' }}</p>
      <Button variant="outline" @click="emit('close')">取消</Button>
    </div>
  </DialogFrame>
</template>

<style scoped>
.preset-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-right: 26px;
}
.preset-head-title,
.preset-head-ops,
.card-label {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.preset-head-title h2,
.preset-card h3,
.inherited-card h3 {
  margin: 0;
}
.preset-card h3,
.inherited-card h3,
.card-label label,
.card-label > span:first-child {
  font-size: 14px;
  font-weight: 600;
  color: var(--foreground);
}
.preset-editor {
  display: grid;
  gap: 14px;
}
.scope-bar {
  display: flex;
  overflow-x: auto;
}
.scope-card,
.preset-card,
.inherited-card {
  display: grid;
  gap: 12px;
  padding: 15px 16px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: var(--card-bg);
}
.scope-card.inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.scope-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
}
.scope-grid-2 .form-field,
.group-bar .form-field,
.preset-grid .form-field {
  gap: 5px;
  min-width: 0;
}
.scope-grid-2 label,
.group-bar label,
.preset-grid label {
  font-size: 12px;
  font-weight: 500;
  color: var(--muted-foreground);
}
.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.group-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 10px;
}
.group-bar .form-field {
  flex: 1 1 150px;
}
.group-ops {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.global-banner {
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--muted);
  font-size: 12px;
  color: var(--muted-foreground);
}
.sub-tabs {
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
}
.sub-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--muted-foreground);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.sub-tabs button:hover {
  color: var(--foreground);
}
.sub-tabs button[aria-selected='true'] {
  color: var(--foreground);
  border-bottom-color: var(--primary);
  font-weight: 600;
}
.sub-badge {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  padding: 1px 6px;
  border-radius: 9999px;
  background: var(--secondary);
  color: var(--muted-foreground);
}
.basic-stack {
  display: grid;
  gap: 12px;
}
.card-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.link-btn {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.link-btn:hover {
  text-decoration: underline;
}
.preset-card textarea {
  width: 100%;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--background);
  color: var(--foreground);
  font: inherit;
  line-height: 1.55;
  resize: vertical;
}
.preset-card textarea:focus {
  outline: none;
  border-color: var(--primary);
}
.preset-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px 12px;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace !important;
  font-size: 13px;
}
.stop-fold {
  border-top: 1px solid var(--border);
  padding-top: 10px;
}
.stop-fold summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--muted-foreground);
}
.stop-fold textarea {
  margin-top: 8px;
}
.source-pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 9999px;
  background: var(--secondary);
  color: var(--muted-foreground);
}
.prompt-box {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--background);
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
}
.prompt-box.empty {
  color: var(--muted-foreground);
}
.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 8px;
}
.stat-cell {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 11px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--background);
  font-size: 12px;
}
.stat-cell span {
  color: var(--muted-foreground);
}
.empty-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 18px;
  border-radius: 14px;
  border: 1px dashed var(--border-strong);
  background: var(--card-bg);
  font-size: 13px;
  color: var(--muted-foreground);
}
.preset-error {
  margin: 0;
  font-size: 13px;
  color: var(--danger);
}
.preset-savebar {
  align-items: center;
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
.save-note {
  margin-right: auto;
  font-size: 12px;
  color: var(--muted-foreground);
}
.save-note.ok {
  color: var(--success);
}
.save-note.warn {
  color: var(--warning);
}
.loading-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
@container pane (max-width: 560px) {
  .scope-grid-2,
  .preset-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
