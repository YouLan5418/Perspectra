<script setup lang="ts">
import StudioSplitter from './StudioSplitter.vue'
import { audiences, destinations, interactionEffects } from '@perspectra/host/editor/activity-references'
import { computed, nextTick, onMounted, ref } from 'vue'
import type { InteractionsDraft } from '../../../host/src/editor/interaction-compiler.ts'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import { uniqueId } from './activity-flow-model.ts'
import VariableFields from './VariableFields.vue'
import ScalarField from './ScalarField.vue'
import ConditionBuilder from './ConditionBuilder.vue'
import { toolNamePattern } from '@perspectra/host/editor/activity-references'
import { scopes, tools, defaultAccessLabel, setTool, setToolText, setAvailability } from './operation-model.ts'
const props = defineProps<{
  project: EditorProject
  draft: InteractionsDraft
  saving?: boolean
  initialId?: string | undefined
  initialField?: string | undefined
}>()
type Interaction = InteractionsDraft['interactions'][number]
type Effect = Interaction['effects'][number]
const tabs = { interactions: '日常交互', travelLocks: '地点通行锁', variables: '交互变量' }
// Resolve the reference against the newly opened draft only. Further edits never reset selection.
const [section, field, offset] = props.initialField?.split('/') ?? []
const initialTab =
  section === 'variables' || section === 'personal'
    ? 'variables'
    : section === 'travelLocks'
      ? 'travelLocks'
      : 'interactions'
const tab = ref<keyof typeof tabs>(initialTab)
const index = ref(
  props.initialId
    ? (props.draft[initialTab] ?? []).findIndex(row => ('id' in row ? row.id : row.key) === props.initialId)
    : section === 'personal'
      ? Math.max(0, props.draft.variables?.findIndex(v => v.owner === 'character') ?? 0)
      : 0,
)
const selected: Partial<Record<keyof typeof tabs, number>> = {}
function changeTab(next: keyof typeof tabs) {
  selected[tab.value] = index.value
  tab.value = next
  index.value = Math.max(0, Math.min(selected[next] ?? 0, (props.draft[next]?.length ?? 0) - 1))
}
const inspector = ref<HTMLElement>()
onMounted(async () => {
  if (!props.initialId || index.value < 0) return
  await nextTick()
  const line = offset && /^\d+$/.test(offset) ? Number(offset) : 0
  const selector = field === 'effects' ? '.effect-row' : '[data-condition]'
  const target = inspector.value?.querySelectorAll<HTMLElement>(selector)[line]
  target?.scrollIntoView({ block: 'nearest' })
  target?.querySelector('select')?.focus()
})
const rows = computed(() => props.draft[tab.value] ?? [])
const action = computed(() => (tab.value === 'interactions' ? props.draft.interactions[index.value] : undefined))
const lock = computed(() => (tab.value === 'travelLocks' ? props.draft.travelLocks[index.value] : undefined))
// Imported v1 drafts keep their own declarations. Shared references only carry the original key.
const candidates = computed(() => {
  const owned = props.draft.variables ?? []
  const keys = new Set(owned.map(v => v.key))
  const definitions = owned.map(v => {
    const kind = v.owner ?? ('world' as const)
    return { ...v, kind, label: v.label + ' · ' + kind + '.' + v.key }
  })
  const readers = [...definitions]
  const writers = definitions.filter(v => v.kind === 'world')
  const personal = definitions.filter(v => v.kind === 'character')
  for (const v of props.project.rules.variables) {
    if (!v.readable || keys.has(v.key)) continue
    const label = v.label + ' · world.' + v.key + (v.locations?.length ? ' · 限地点' : '')
    const option = { ...v, kind: 'world' as const, label }
    readers.push(option)
    if (v.editable && v.writable && !v.activities) writers.push(option)
  }
  return { readers, writers, personal }
})
function targets(kind: Effect['kind']) {
  return kind === 'set-character-var' ? candidates.value.personal : candidates.value.writers
}
function appendPersonal() {
  changeTab('variables')
  append(true)
}
function append(personal = false) {
  const d = props.draft
  const ids = [...d.interactions, ...d.travelLocks]
  if (tab.value === 'interactions')
    d.interactions.push({
      id: uniqueId('daily:action', ids),
      label: '新交互',
      targetKind: 'self',
      allowNpc: false,
      responders: 'scene',
      when: { kind: 'always' },
      effects: [],
    })
  else if (tab.value === 'travelLocks')
    d.travelLocks.push({
      id: uniqueId('lock', ids),
      toLocationId: props.project.locations[0]?.id ?? '',
      rejectMessage: '暂时无法前往。',
      condition: { kind: 'always' },
      showBlocked: true,
    })
  else {
    d.variables ??= []
    d.variables.push({
      key: uniqueId(
        personal ? 'personal' : 'shared',
        [...d.variables, ...props.project.rules.variables].map(v => ({ id: v.key })),
      ),
      label: personal ? '新个人状态' : '新变量',
      type: 'boolean',
      initial: false,
      ...(personal ? { owner: 'character' as const } : { alwaysKnown: true }),
    })
  }
  index.value = rows.value.length - 1
}
function remove() {
  rows.value.splice(index.value, 1)
  index.value = Math.max(0, Math.min(index.value, rows.value.length - 1))
}
function unavailable(kind: Effect['kind']) {
  if (kind === 'set-world-var' || kind === 'set-character-var') return !targets(kind).length
  return kind === 'transfer-item' && !props.project.items.length
}
function setEffect(i: number, kind: Effect['kind'], key?: string) {
  const a = action.value
  if (!a) return
  if (kind === 'set-world-var' || kind === 'set-character-var') {
    const writers = targets(kind)
    const v = key === undefined ? writers[0] : writers.find(v => v.key === key)
    if (v) a.effects[i] = { kind, ref: v.key, value: v.initial }
  } else if (kind === 'transfer-item') a.effects[i] = { kind, entityId: props.project.items[0]?.id ?? '', to: 'self' }
  else a.effects[i] = { kind, audience: 'scene', text: '' }
}
const place = (id?: string) => (id ? (props.project.locations.find(l => l.id === id)?.name ?? id) : '任意地点')
function changeResponders(e: Event) {
  const mode = (e.target as HTMLSelectElement).value
  if (action.value) action.value.responders = mode === 'scene' || mode === 'none' ? mode : []
}
const value = (e: Event) => (e.target as HTMLInputElement).value
</script>
<template>
  <div class="canvas-layout">
    <section class="canvas-column">
      <div class="strip">
        <button v-for="(label, key) in tabs" :key="key" :aria-pressed="tab === key" @click="changeTab(key)">
          {{ label }} · {{ draft[key]?.length ?? 0 }}
        </button>
        <button :disabled="saving" @click="append()">新增{{ tab === 'variables' ? '公共变量' : tabs[tab] }}</button>
        <button :disabled="saving" @click="appendPersonal">新增操作者个人状态</button>
      </div>
      <p v-if="tab === 'variables'" class="ownership">
        个人状态由每名角色各自保留，跨回合生效。交互和通行锁只检查操作者自己的值。活动选项可绑定同一交互。
      </p>
      <p v-if="index < 0" role="alert">引用的记录 {{ initialId }} 已变化，请重新选择。</p>
      <div class="sheet" :inert="saving">
        <table>
          <thead>
            <tr>
              <th>标识</th>
              <th>{{ tab === 'travelLocks' ? '通行方向' : '显示名' }}</th>
              <th>{{ tab === 'interactions' ? '目标 / 效果' : tab === 'variables' ? '类型' : '拒绝提示' }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) in rows" :key="i" :class="{ chosen: i === index }" @click="index = i">
              <td>
                <button @click="index = i">{{ 'id' in row ? row.id : row.key }}</button>
              </td>
              <td>{{ 'label' in row ? row.label : place(row.fromLocationId) + ' → ' + place(row.toLocationId) }}</td>
              <td>
                {{
                  'effects' in row
                    ? (row.targetKind === 'self' ? '自身' : '同场角色') + ' / ' + row.effects.length
                    : 'type' in row
                      ? (row.owner === 'character' ? '操作者个人状态' : '公共变量') + ' · ' + row.type
                      : row.rejectMessage
                }}
              </td>
            </tr>
          </tbody>
        </table>
        <div class="empty-table" v-if="!rows.length">
          <h3>还没有{{ tabs[tab] }}</h3>
          <p>
            {{
              tab === 'interactions'
                ? '为玩家或角色定义可执行的操作、可用条件和执行结果。'
                : tab === 'travelLocks'
                  ? '按条件限制从一个地点前往另一地点。'
                  : '在这里创建个人状态或公共变量。供事件和活动直接读写的公共变量请在「世界变量」中定义。'
            }}
          </p>
          <button @click="append()">创建第一个{{ tab === 'variables' ? '公共变量' : tabs[tab] }}</button>
        </div>
      </div>
    </section>
    <StudioSplitter v-if="rows.length && index >= 0" panel="inspector" label="调整交互检查器宽度" />
    <aside v-if="rows.length && index >= 0" ref="inspector" class="studio-inspector" :inert="saving" :key="tab + index">
      <h3>检查器 · {{ tabs[tab] }}</h3>
      <small v-if="action || lock"
        >引用世界变量时，定义保留在原处。限地点状态按角色已知信息判断可用性，条件中的值用于比较。</small
      >
      <small v-else-if="draft.variables?.[index]?.owner === 'character'"
        >操作者个人状态 · 初值对每人相同，使用后只改变本人。其他角色不会自动获知。</small
      >
      <small v-else>交互公共变量 · 由所有角色共享。需要直接用于事件或活动条件时，请在「世界变量」中定义。</small>
      <template v-if="action">
        <details open>
          <summary>交互属性</summary>
          <label>标识<input v-model="action.id" placeholder="daily:greet" /></label>
          <label>文案<input v-model="action.label" maxlength="80" /></label>
          <label
            >分组<input
              :value="action.group"
              maxlength="80"
              @input="value($event) ? (action.group = value($event)) : delete action.group"
          /></label>
          <label
            >目标<select v-model="action.targetKind">
              <option value="self">自身</option>
              <option value="scene-character">同场角色</option>
            </select></label
          >
          <label>允许 NPC<input type="checkbox" v-model="action.allowNpc" /></label>
          <label
            >NPC 提示<textarea
              :value="action.npcHint"
              maxlength="2000"
              @input="value($event) ? (action.npcHint = value($event)) : delete action.npcHint"
            />
          </label>
          <label
            >回应范围<select
              :value="Array.isArray(action.responders) ? 'choose' : action.responders"
              @change="changeResponders"
            >
              <option value="scene">按场景回应</option>
              <option value="none">仅回执</option>
              <option value="choose">指定角色</option>
            </select></label
          >
          <template v-if="Array.isArray(action.responders)">
            <label v-for="c in project.characters" :key="c.id"
              >{{ c.name }}<input type="checkbox" v-model="action.responders" :value="c.id"
            /></label>
          </template>
        </details>
        <details open>
          <summary>授权与模型工具</summary>
          <label
            >授权范围
            <select
              aria-label="授权范围"
              :value="action.availability ? action.availability.scope + ':' + action.availability.access : ''"
              @change="setAvailability(action, value($event))"
            >
              <option value="">沿用默认 · {{ defaultAccessLabel }}</option>
              <option v-for="row in scopes" :key="row.scope + ':' + row.access" :value="row.scope + ':' + row.access">
                {{ row.label }}
              </option>
            </select>
          </label>
          <small>
            {{
              action.availability?.scope === 'activity' ? '只能在活动内执行。' : '普通世界的操作也能在活动中复用。'
            }}保存后，在活动画布的选项里选择「绑定操作」。{{
              action.availability?.access === 'assigned' ? '还要在「角色与认知」中为执行者分配「操作授权」。' : ''
            }}
          </small>
          <label
            >工具呈现
            <select
              aria-label="工具呈现"
              :value="action.tool?.presentation ?? ''"
              @change="setTool(action, value($event))"
            >
              <option value="">沿用默认</option>
              <option v-for="tool in tools" :key="tool.id" :value="tool.id">{{ tool.label }}</option>
            </select>
          </label>
          <template v-if="action.tool">
            <label
              >工具名称<input
                :value="action.tool.name"
                :aria-invalid="!!action.tool.name && !toolNamePattern.test(action.tool.name)"
                placeholder="可选，如 search_here"
                @input="setToolText(action, 'name', value($event))"
            /></label>
            <small v-if="action.tool.name && !toolNamePattern.test(action.tool.name)" role="alert"
              >工具名称应以英文字母或下划线开头，仅用英文字母、数字、下划线或连字符，最多 64 个字符。</small
            >
            <label
              >工具说明<textarea
                :value="action.tool.description"
                placeholder="可选，用于说明何时调用"
                @input="setToolText(action, 'description', value($event))"
              />
            </label>
            <small>工具名称只影响模型展示。协议不支持时可回退为通用交互。</small>
          </template>
        </details>
        <details open>
          <summary>出现条件</summary>
          <ConditionBuilder
            context="interaction"
            v-model="action.when"
            :variables="candidates.readers"
            :project="project"
          />
        </details>
        <details open>
          <summary>执行效果</summary>
          <small>只能选择允许日常交互写入的变量，变更经规则校验后生效。</small>
          <div v-for="(effect, i) in action.effects" :key="i" class="effect-row">
            <div class="line">
              <select
                aria-label="效果类型"
                :value="effect.kind"
                @change="setEffect(i, value($event) as Effect['kind'])"
              >
                <option
                  v-for="(definition, key) in interactionEffects"
                  :key="key"
                  :value="key"
                  :disabled="unavailable(key)"
                >
                  {{ definition.title }}
                </option>
              </select>
              <button @click="action.effects.splice(i, 1)">移除</button>
            </div>
            <template v-for="field in interactionEffects[effect.kind].fields" :key="field">
              <label v-if="field === 'ref' && 'ref' in effect"
                >变量<select :value="effect.ref" @change="setEffect(i, effect.kind, value($event))">
                  <option v-if="!targets(effect.kind).some(v => v.key === effect.ref)" :value="effect.ref" disabled>
                    失效 · {{ effect.kind === 'set-character-var' ? 'character' : 'world' }}.{{ effect.ref }}
                  </option>
                  <option v-for="v in targets(effect.kind)" :key="v.key" :value="v.key">{{ v.label }}</option>
                </select></label
              >
              <label
                v-if="field === 'value' && 'value' in effect && targets(effect.kind).some(v => v.key === effect.ref)"
                >写入值<ScalarField
                  toggle-label="写入值"
                  :definition="targets(effect.kind).find(v => v.key === effect.ref)!"
                  v-model="effect.value"
              /></label>
              <label v-if="field === 'audience' && 'audience' in effect"
                >受众<select v-model="effect.audience">
                  <option v-for="(label, key) in audiences" :key="key" :value="key">{{ label }}</option>
                </select></label
              >
              <label v-if="field === 'text' && 'text' in effect"
                >观察内容<textarea v-model="effect.text" maxlength="2000" />
              </label>
              <label v-if="field === 'entityId' && 'entityId' in effect"
                >物品<select v-model="effect.entityId">
                  <option
                    v-if="!project.items.some(item => item.id === effect.entityId)"
                    :value="effect.entityId"
                    disabled
                  >
                    失效 · {{ effect.entityId }}
                  </option>
                  <option v-for="item in project.items" :key="item.id" :value="item.id">{{ item.name }}</option>
                </select></label
              >
              <label v-if="field === 'to' && 'to' in effect"
                >去向<select v-model="effect.to">
                  <option
                    v-for="(label, key) in destinations"
                    :key="key"
                    :value="key"
                    :disabled="key === 'target' && action.targetKind !== 'scene-character'"
                  >
                    {{ label }}
                  </option>
                </select></label
              >
            </template>
            <small>{{ interactionEffects[effect.kind].description }}</small>
          </div>
          <small>「添加效果」默认{{ interactionEffects['emit-observation'].title }}，也可直接选择其他效果。</small>
          <div class="effect-menu" role="group" aria-label="新增执行效果">
            <button @click="setEffect(action.effects.length, 'emit-observation')">添加效果</button>
            <template v-for="(definition, key) in interactionEffects" :key="key">
              <button
                v-if="key !== 'emit-observation'"
                :disabled="unavailable(key)"
                :title="definition.description"
                @click="setEffect(action.effects.length, key)"
              >
                {{ definition.title }}
              </button>
            </template>
          </div>
          <small v-if="unavailable('set-character-var')">要为每位操作者分别赋值，先新增操作者个人状态。</small>
        </details></template
      >
      <template v-else-if="lock">
        <details open>
          <summary>通行方向</summary>
          <label>标识<input v-model="lock.id" /></label>
          <label
            >起点<select
              :value="lock.fromLocationId ?? ''"
              @change="value($event) ? (lock.fromLocationId = value($event)) : delete lock.fromLocationId"
            >
              <option value="">任意地点</option>
              <option v-for="p in project.locations" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select></label
          >
          <label
            >终点<select v-model="lock.toLocationId">
              <option v-for="p in project.locations" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select></label
          >
          <label>拒绝提示<textarea v-model="lock.rejectMessage" maxlength="2000" /></label>
          <label
            >显示受阻入口<input
              type="checkbox"
              :checked="lock.showBlocked !== false"
              @change="lock.showBlocked = ($event.target as HTMLInputElement).checked"
          /></label>
        </details>
        <details open>
          <summary>通行条件</summary>
          <ConditionBuilder
            context="travelLock"
            v-model="lock.condition"
            :variables="candidates.readers"
            :project="project"
          /></details
      ></template>
      <VariableFields v-else-if="draft.variables?.[index]" v-model="draft.variables[index]!" />
      <button v-if="rows.length" @click="remove">删除{{ tabs[tab] }}</button>
    </aside>
  </div>
</template>
<style scoped>
.ownership {
  margin: 6px 12px;
  color: var(--work-muted);
  font-size: 13px;
}
.strip {
  flex-wrap: wrap;
}
.empty-table {
  margin: 36px auto;
  text-align: center;
  color: var(--work-muted);
  padding: 10px;
}
.empty-table h3 {
  color: var(--work-ink);
  font-size: 15px;
  font-weight: 600;
}
.empty-table p {
  margin: 8px auto 16px;
}
.sheet {
  overflow: auto;
  flex: 1;
}
table {
  width: 100%;
  text-align: left;
}
td,
th,
.sheet p {
  padding: 7px 10px;
  overflow-wrap: anywhere;
  border-bottom: 1px solid #404040;
}
th {
  background: #323232;
  position: sticky;
  top: 0;
}
tr {
  cursor: pointer;
}
tbody tr:hover {
  background: #383838;
}
tbody tr.chosen {
  background: #2c5d87;
}
.effect-menu {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 142px), 1fr));
  gap: 4px;
  margin-block: 6px;
}
.effect-menu button {
  white-space: normal;
  overflow-wrap: anywhere;
}
.effect-row {
  border-bottom: 1px solid #444;
  margin-bottom: 6px;
}
</style>
