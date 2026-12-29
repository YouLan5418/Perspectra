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
  initialId?: string | undefined
  initialField?: string | undefined
}>()
type Interaction = InteractionsDraft['interactions'][number]
type Effect = Interaction['effects'][number]
const tabs = { interactions: '日常交互', travelLocks: '地点通行锁', variables: '公共变量' }
// Resolve the reference against the newly opened draft only. Further edits never reset selection.
const [section, field, offset] = props.initialField?.split('/') ?? []
const initialTab = section === 'travelLocks' ? 'travelLocks' : 'interactions'
const tab = ref<keyof typeof tabs>(initialTab)
const index = ref(props.initialId ? props.draft[initialTab].findIndex(row => row.id === props.initialId) : 0)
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
  const definitions = owned.map(v => ({ ...v, kind: 'world' as const, label: v.label + ' · world.' + v.key }))
  const readers = [...definitions]
  const writers = [...definitions]
  for (const v of props.project.rules.variables) {
    if (!v.readable || keys.has(v.key)) continue
    const label = v.label + ' · world.' + v.key + (v.locations?.length ? ' · 限地点' : '')
    const option = { ...v, kind: 'world' as const, label }
    readers.push(option)
    if (v.editable && v.writable && !v.activities) writers.push(option)
  }
  return { readers, writers }
})
function append() {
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
        'shared',
        [...d.variables, ...props.project.rules.variables].map(v => ({ id: v.key })),
      ),
      label: '新变量',
      type: 'boolean',
      initial: false,
      alwaysKnown: true,
    })
  }
  index.value = rows.value.length - 1
}
function remove() {
  rows.value.splice(index.value, 1)
  index.value = Math.max(0, Math.min(index.value, rows.value.length - 1))
}
function setEffect(i: number, kind: Effect['kind'], key?: string) {
  const a = action.value
  if (!a) return
  if (kind === 'set-world-var') {
    const { writers } = candidates.value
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
        <button
          v-for="(label, key) in tabs"
          :key="key"
          :aria-pressed="tab === key"
          @click="
            () => {
              tab = key
              index = 0
            }
          "
        >
          {{ label }} · {{ draft[key]?.length ?? 0 }}
        </button>
        <button @click="append">新增{{ tabs[tab] }}</button>
      </div>
      <p v-if="index < 0" role="alert">引用的记录 {{ initialId }} 已变化，请重新选择。</p>
      <div class="sheet">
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
                      ? row.type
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
                  : '这里管理日常交互自有的变量。要与事件、活动共用，请在「世界变量」中定义。'
            }}
          </p>
          <button @click="append">创建第一个{{ tabs[tab] }}</button>
        </div>
      </div>
    </section>
    <StudioSplitter v-if="rows.length && index >= 0" panel="inspector" label="调整交互检查器宽度" />
    <aside v-if="rows.length && index >= 0" ref="inspector" class="studio-inspector" :key="tab + index">
      <h3>检查器 · {{ tabs[tab] }}</h3>
      <small v-if="action || lock"
        >引用世界变量时，定义保留在原处。限地点状态按角色已知信息判断可用性，条件中的值用于比较。</small
      >
      <small v-else>这里的变量归日常交互管理。需要跨模块复用时，请在「世界变量」中定义。</small>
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
          <small>在角色的「操作授权」中分配权限。活动内操作还须在活动选项中绑定。</small>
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
                  :disabled="
                    (key === 'set-world-var' && !candidates.writers.length) ||
                    (key === 'transfer-item' && !project.items.length)
                  "
                >
                  {{ definition.title }}
                </option>
              </select>
              <button @click="action.effects.splice(i, 1)">移除</button>
            </div>
            <template v-for="field in interactionEffects[effect.kind].fields" :key="field">
              <label v-if="field === 'ref' && 'ref' in effect"
                >变量<select :value="effect.ref" @change="setEffect(i, 'set-world-var', value($event))">
                  <option v-if="!candidates.writers.some(v => v.key === effect.ref)" :value="effect.ref" disabled>
                    失效 · world.{{ effect.ref }}
                  </option>
                  <option v-for="v in candidates.writers" :key="v.key" :value="v.key">{{ v.label }}</option>
                </select></label
              >
              <label v-if="field === 'value' && 'value' in effect && candidates.writers.some(v => v.key === effect.ref)"
                >写入值<ScalarField
                  :definition="candidates.writers.find(v => v.key === effect.ref)!"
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
          <button @click="setEffect(action.effects.length, 'emit-observation')">添加效果</button>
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
.effect-row {
  border-bottom: 1px solid #444;
  margin-bottom: 6px;
}
</style>
