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
import {
  scopes,
  tools,
  defaultAccessLabel,
  defaultToolGuidance,
  hasToolNameConflict,
  setTool,
  setToolText,
  setAvailability,
  toolGuidance,
  toolNameConflictGuidance,
} from './operation-model.ts'
const props = defineProps<{
  project: EditorProject
  draft: InteractionsDraft
  saving?: boolean
  modified?: boolean
  locked?: boolean
  initialId?: string | undefined
  initialField?: string | undefined
}>()
const emit = defineEmits<{ grants: [id: string] }>()
const grantButton = ref<HTMLButtonElement>()
defineExpose({ focusGrantButton: () => grantButton.value?.focus({ preventScroll: true }) })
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
const sheet = ref<HTMLElement>()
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
const current = computed(() => rows.value[index.value])
const action = computed(() => (tab.value === 'interactions' ? props.draft.interactions[index.value] : undefined))
const toolNameConflict = computed(() => {
  const selected = action.value
  return !!selected && hasToolNameConflict(props.draft.interactions, selected)
})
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
  nextTick(() => {
    sheet.value?.querySelector('tr.chosen')?.scrollIntoView({ block: 'nearest' })
    const first = inspector.value?.querySelector<HTMLInputElement>(
      tab.value === 'interactions' ? '[data-name]' : 'input',
    )
    first?.select()
  })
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
type Row = (typeof rows.value)[number]
const name = (row: Row) =>
  'label' in row ? row.label || '未命名' : place(row.fromLocationId) + ' → ' + place(row.toLocationId)
const id = (row: Row) => ('id' in row ? row.id : row.key)
function changeResponders(e: Event) {
  const mode = (e.target as HTMLSelectElement).value
  if (action.value) action.value.responders = mode === 'scene' || mode === 'none' ? mode : []
}
const value = (e: Event) => (e.target as HTMLInputElement).value
</script>
<template>
  <div class="canvas-layout daily">
    <section class="canvas-column">
      <div class="strip">
        <button v-for="(label, key) in tabs" :key="key" :aria-pressed="tab === key" @click="changeTab(key)">
          {{ label }} · {{ draft[key]?.length ?? 0 }}
        </button>
      </div>
      <div class="create-actions">
        <button
          class="primary"
          :disabled="saving"
          :data-help="saving ? '请等待处理完成后再新增。' : '新增后会选中新记录，原记录保留在同一份草稿中。'"
          @click="append()"
        >
          新增{{ tab === 'variables' ? '公共变量' : tabs[tab] }}
        </button>
        <button
          :disabled="saving"
          data-help="创建每位操作者独立保存的变量，再回到交互中引用它。"
          @click="appendPersonal"
        >
          新增操作者个人状态
        </button>
        <span v-if="saving" role="status">可切换查看。请等待处理完成后再新增或编辑。</span>
      </div>
      <p v-if="tab === 'variables'" class="ownership">
        个人状态由每名角色各自保留，跨回合生效。交互和通行锁只检查操作者自己的值。活动选项可绑定同一交互。
      </p>
      <p v-if="index < 0" role="alert">引用的记录 {{ initialId }} 已变化，请重新选择。</p>
      <div ref="sheet" class="sheet" :inert="saving">
        <table>
          <thead>
            <tr>
              <th>{{ tab === 'travelLocks' ? '通行方向' : '显示名' }} / 标识</th>
              <th>{{ tab === 'interactions' ? '目标 / 效果' : tab === 'variables' ? '类型' : '拒绝提示' }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) in rows" :key="i" :class="{ chosen: i === index }" @click="index = i">
              <td>
                <strong>{{ name(row) }}</strong>
                <button
                  type="button"
                  :aria-current="i === index"
                  :data-help="'编辑「' + name(row) + '」'"
                  @click.stop="index = i"
                >
                  {{ id(row) || '缺少标识' }}
                </button>
              </td>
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
    <StudioSplitter v-if="current" panel="interaction" label="调整交互检查器宽度" />
    <aside v-if="current" ref="inspector" class="studio-inspector" :inert="saving" :key="tab + index">
      <h3 class="editing">
        <span
          ><small>正在编辑 · {{ tabs[tab] }}</small
          ><strong>{{ name(current) }}</strong
          ><small>{{ id(current) || '缺少标识' }}</small></span
        >
        <span class="draft-status" role="status" :class="{ changed: modified || saving || locked }">{{
          saving ? '草稿处理中…' : locked ? '草稿冲突' : modified ? '草稿未保存' : '无未保存修改'
        }}</span>
      </h3>
      <small v-if="action || lock"
        >引用世界变量时，定义保留在原处。限地点状态按角色已知信息判断可用性，条件中的值用于比较。</small
      >
      <small v-else-if="draft.variables?.[index]?.owner === 'character'"
        >操作者个人状态 · 初值对每人相同，使用后只改变本人。其他角色不会自动获知。</small
      >
      <small v-else>交互公共变量 · 由所有角色共享。需要直接用于事件或活动条件时，请在「世界变量」中定义。</small>
      <template v-if="action">
        <div class="settings">
          <details open>
            <summary>交互属性</summary>
            <label
              >文案（显示名）<input
                aria-label="文案"
                data-name
                v-model="action.label"
                maxlength="80"
                placeholder="给玩家看的交互名称"
            /></label>
            <label
              >标识<input
                v-model="action.id"
                placeholder="daily:greet"
                data-help="其他位置通过标识引用这条交互，改名时只需改显示名。"
            /></label>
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
            <label
              >允许 NPC<input
                type="checkbox"
                v-model="action.allowNpc"
                data-help="开放给角色尝试，仍需满足授权范围和出现条件。不会主动唤醒角色。"
            /></label>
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
          <div>
            <details open>
              <summary>授权与模型工具</summary>
              <label
                >授权范围
                <select
                  aria-label="授权范围"
                  data-help="限定操作在普通世界或活动中出现。仅获授权时还要指定执行者，角色仍需满足交互条件。"
                  :value="action.availability ? action.availability.scope + ':' + action.availability.access : ''"
                  @change="setAvailability(action, value($event))"
                >
                  <option value="">沿用默认 · {{ defaultAccessLabel }}</option>
                  <option
                    v-for="row in scopes"
                    :key="row.scope + ':' + row.access"
                    :value="row.scope + ':' + row.access"
                  >
                    {{ row.label }}
                  </option>
                </select>
              </label>
              <small>
                {{
                  action.availability?.scope === 'activity' ? '只能在活动内执行。' : '普通世界的操作也能在活动中复用。'
                }}保存后，在活动画布的选项里选择「绑定操作」。{{
                  action.availability?.access === 'assigned'
                    ? '须为执行者授权，也可在角色档案的「操作授权」中查看。'
                    : ''
                }}
              </small>
              <div class="grant-link">
                <button
                  ref="grantButton"
                  type="button"
                  :disabled="saving || locked"
                  :data-help="
                    locked
                      ? '交互已在别处更改，先重新载入草稿。'
                      : modified
                        ? '先预检并保存本页交互草稿，再设置谁可以执行。'
                        : '按角色查看授权，继承默认和组规则，拒绝优先。'
                  "
                  @click="emit('grants', action.id)"
                >
                  {{ modified ? '保存交互并配置执行者' : '配置执行者' }}
                </button>
                <small v-if="!action.allowNpc">当前未允许 NPC，单独授权不会开启 NPC 执行。</small>
              </div>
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
              <small>{{ toolGuidance[action.tool?.presentation ?? ''] ?? defaultToolGuidance }}</small>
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
                <small>操作 ID「{{ action.id }}」用于定位这项操作；这里填写的是模型工具名，不会更改操作 ID。</small>
                <small>{{ toolNameConflictGuidance }}</small>
                <small v-if="toolNameConflict" role="status"
                  >当前草稿中另一项操作也填写了此工具名。运行时会移除冲突的具名快捷入口，可为它改用唯一名称，或通过
                  interact 选择当前候选。</small
                >
                <label
                  >工具说明<textarea
                    :value="action.tool.description"
                    placeholder="可选，用于说明何时调用"
                    @input="setToolText(action, 'description', value($event))"
                  />
                </label>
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
          </div>
        </div>
        <details open>
          <summary>执行效果</summary>
          <small>只能选择允许日常交互写入的变量，变更经规则校验后生效。</small>
          <div class="effects">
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
                  >变量<select
                    :data-help="targets(effect.kind).find(v => v.key === effect.ref)?.label"
                    :value="effect.ref"
                    @change="setEffect(i, effect.kind, value($event))"
                  >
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
              <small v-if="'value' in effect && typeof effect.value === 'number'"
                >每次都写入这个固定数值，不会累加。</small
              >
            </div>
          </div>
          <small>「添加效果」默认{{ interactionEffects['emit-observation'].title }}，也可直接选择其他效果。</small>
          <div class="effect-menu" role="group" aria-label="新增执行效果">
            <button @click="setEffect(action.effects.length, 'emit-observation')">添加效果</button>
            <template v-for="(definition, key) in interactionEffects" :key="key">
              <button
                v-if="key !== 'emit-observation'"
                :disabled="unavailable(key)"
                :data-help="definition.description"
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
      <template v-else-if="draft.variables?.[index]">
        <VariableFields v-model="draft.variables[index]!" />
        <small v-if="draft.variables[index]?.type === 'number'"
          >交互效果每次写入固定整数，不会累加。比如设为 2，执行两次仍是 2。</small
        >
      </template>
      <button
        class="remove-current"
        :data-help="'从草稿删除「' + name(current) + '」，保存前可放弃整份草稿。'"
        @click="remove"
      >
        删除{{ tabs[tab] }}
      </button>
    </aside>
  </div>
</template>
<style scoped>
.ownership {
  margin: 6px 12px;
  color: var(--work-muted);
  font-size: 13px;
}
.daily > .studio-inspector {
  container-name: daily-edit;
  container-type: inline-size;
  scroll-padding-top: 76px;
}
@media (min-width: 701px) {
  .daily > .studio-inspector {
    flex-basis: var(--interaction-size, 60%);
  }
}
@media (max-width: 700px) {
  .daily > .canvas-column:has(~ .studio-inspector) {
    min-height: 0;
    flex: 0 0 clamp(190px, 26dvh, 245px);
    overflow: auto;
  }
  .daily .sheet {
    min-height: 85px;
  }
  .daily td strong {
    display: inline;
    margin-right: 7px;
    font-size: 13px;
  }
  .daily > .studio-inspector {
    flex: 1 0 260px;
  }
}
.create-actions,
.grant-link {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.create-actions {
  padding: 8px;
  position: relative;
  border-bottom: 1px solid var(--work-line);
}
.create-actions [role='status'] {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: var(--bar);
  color: var(--accent);
  cursor: wait;
}
.daily .studio-inspector h3.editing {
  position: sticky;
  z-index: 1;
  top: 0;
  padding-block: 7px;
}
.editing > span:first-child {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: baseline;
  gap: 12px;
}
.editing strong {
  font-size: 15px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.editing small {
  font-weight: 400;
}
.editing .draft-status {
  font-size: 12px;
  font-weight: 400;
  color: var(--work-muted);
}
.editing .draft-status.changed {
  color: var(--accent);
}
@container daily-edit (max-width: 570px) {
  .editing > span:first-child {
    display: grid;
    gap: 0;
  }
  .editing > span:first-child small:first-child {
    display: none;
  }
}
@container daily-edit (min-width: 780px) {
  .settings {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 32px;
    align-items: start;
  }
}
.daily .studio-inspector details > label,
.daily .effect-row label {
  grid-template-columns: minmax(82px, min(25%, 110px)) minmax(0, 1fr);
}
.daily .studio-inspector small:not(.editing small) {
  display: block;
  line-height: 1.6;
}
.grant-link {
  margin-block: 4px;
}
.effects {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 295px), 1fr));
  gap: 10px;
}
.effects:not(:empty) {
  margin-block: 8px 12px;
}
.daily .studio-inspector .effect-row {
  border: 1px solid var(--work-line);
  padding: 6px 10px 10px;
}
.daily .studio-inspector .remove-current:not(:hover) {
  border-color: transparent !important;
  background: transparent !important;
  color: var(--work-muted) !important;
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
  scroll-padding-top: 35px;
}
table {
  width: 100%;
  text-align: left;
  table-layout: fixed;
}
td,
th,
.sheet p {
  padding: 7px 10px;
  overflow-wrap: anywhere;
  border-bottom: 1px solid var(--work-line);
}
th {
  background: var(--bar);
  color: var(--work-muted);
  position: sticky;
  top: 0;
}
th:first-child {
  width: 62%;
}
tbody tr {
  cursor: pointer;
}
td strong {
  display: block;
  font-size: 14px;
}
.sheet td button:not(.port) {
  text-align: left;
  white-space: normal;
  overflow-wrap: anywhere;
  font-size: 12px;
  padding: 0 !important;
  background: transparent !important;
  border-color: transparent !important;
  color: var(--work-muted) !important;
}
.sheet tr.chosen td button:not(.port) {
  color: var(--work-ink) !important;
}
tbody tr:hover {
  background: var(--hover);
}
tbody tr.chosen {
  background: var(--selection);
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
</style>
