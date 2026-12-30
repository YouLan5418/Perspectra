<script setup lang="ts">
import { computed, ref, nextTick } from 'vue'
import {
  assignmentDefinitions,
  boundContinuations,
  quietSegments,
  flowAudiences,
  isOutcomeField,
  nodeDefinitions,
} from '@perspectra/host/editor/activity-references'
import { acceptsVariableValue, variableCandidates, type VariableUse } from '@perspectra/world-pack/editor-fields'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import type { EditorGraphV2 } from '../../../host/src/editor/activity-graph.ts'
import { addPort, removeNode, removePort, outputs, uniqueId, type FlowNode, type Edge } from './activity-flow-model.ts'
import { settlementNotice, bindingLabels } from './operation-model.ts'
import ChoiceRuling from './ChoiceRuling.vue'
import OperationBindingField from './OperationBindingField.vue'
import ScalarField from './ScalarField.vue'
import VariableFields from './VariableFields.vue'
import ConditionBuilder from './ConditionBuilder.vue'
import FlowParticipants from './FlowParticipants.vue'
import FlowDestinations from './FlowDestinations.vue'
import FlowOutcomes from './FlowOutcomes.vue'
import FlowEligibility from './FlowEligibility.vue'
const props = defineProps<{
  graph: EditorGraphV2
  project: EditorProject
  others: EditorGraphV2[]
  node: FlowNode | undefined
  edge: Edge | undefined
}>()
const emit = defineEmits<{
  script: [key: string]
  uses: [key: string]
  open: [key: string]
  clear: []
  binding: [stage: string, port: string]
  locate: [id: string]
}>()
const receives = computed(() =>
  props.others.some(g => g.nodes.some(n => n.kind === 'end' && n.nextActivity === props.graph.key)),
)
const target = computed(() => {
  const node = props.node
  return node?.kind === 'end' && props.others.find(g => g.key === node.nextActivity)
})
function toggleStart(enabled: boolean) {
  if (enabled) props.graph.autoStart = { condition: { kind: 'always' }, once: true }
  else delete props.graph.autoStart
}
function setTarget(key: string) {
  if (props.node?.kind !== 'end') return
  if (key) props.node.nextActivity = key
  else delete props.node.nextActivity
}
const readers = computed(() =>
  variableCandidates(props.project.rules.variables, props.graph.variables ?? [], props.graph.key, 'condition'),
)
const limits = computed(() => quietSegments(props.graph).limits)
const blocks = computed(() => limits.value.filter(v => v.node.id === props.node?.id))
const conflicts = computed(() =>
  limits.value.filter(v => v.origin.id === props.node?.id && v.node.kind === 'effect' && v.node.speech),
)
const binding = computed(() => props.node && boundContinuations(props.graph).get(props.node.id))
const source = computed(() => {
  if (!binding.value) return
  for (const stage of props.graph.nodes) {
    if (stage.kind !== 'stage') continue
    const port = stage.ports.find(p => p.id === binding.value && p.operation)
    if (port?.operation) return { stage, port, operation: port.operation }
  }
})
// Keep the variable and outcome controls stationary when a predecessor changes speech eligibility.
const fields = computed(() =>
  props.node
    ? [...nodeDefinitions[props.node.kind].fields].sort((a, b) => Number(a === 'speech') - Number(b === 'speech'))
    : [],
)
const incoming = computed(() => props.graph.edges.filter(e => e.toNode === props.node?.id))
const writers = computed(() =>
  variableCandidates(props.project.rules.variables, props.graph.variables ?? [], props.graph.key, 'effect').filter(
    v => !binding.value || v.kind === 'local',
  ),
)
const byId = (id: string) => props.graph.nodes.find(n => n.id === id)!
const definition = (v: VariableUse) => writers.value.find(x => x.kind === v.kind && x.key === v.ref)
function assign(node: Extract<FlowNode, { kind: 'effect' | 'auto' }>, index: number, target: number) {
  const v = writers.value[target]
  if (!v) return
  node.effects ??= []
  const previous = node.effects[index]?.value
  node.effects[index] = { kind: v.kind, ref: v.key, value: acceptsVariableValue(v, previous) ? previous : v.initial }
}
function addAssignment(node: Extract<FlowNode, { kind: 'effect' | 'auto' }>, event: Event) {
  const select = event.target as HTMLSelectElement
  if (select.value !== '') assign(node, node.effects?.length ?? 0, Number(select.value))
  select.value = ''
}
const count = computed(() => props.graph.nodes.reduce((n, x) => n + (x.kind === 'stage' ? x.ports.length : 0), 0))
const root = ref<HTMLElement>(),
  ruling = ref<InstanceType<typeof ChoiceRuling>[]>([])
async function addOption(stage: Extract<FlowNode, { kind: 'stage' }>) {
  const index = stage.ports.length
  addPort(props.graph, stage)
  const added = stage.ports[index]
  if (!added) return
  await nextTick()
  const detail = root.value?.querySelector<HTMLDetailsElement>('details[data-port="' + CSS.escape(added.id) + '"]')
  if (!detail) return
  detail.open = true
  const label = detail.querySelector<HTMLInputElement>('input[data-option-label]')
  label?.focus()
  label?.select()
}
async function focus(id: string, field: string) {
  await nextTick()
  if (field === 'ruling' || field === 'script') {
    ruling.value[0]?.focus(field)
    return
  }
  const index = Number(field.split('/')[1] ?? 0)
  const group =
    field === 'binding'
      ? root.value?.querySelector('details[data-port="' + CSS.escape(id) + '"] .operation-binding')
      : (root.value?.querySelector('[data-result="' + CSS.escape(field) + '"]') ??
        (field === 'local'
          ? root.value?.querySelectorAll('details[data-variable]')[
              props.graph.variables?.findIndex(v => v.key === id) ?? -1
            ]
          : field.startsWith('canStart')
            ? root.value?.querySelector('[data-eligibility] [data-condition="' + index + '"]')
            : field.startsWith('autoStart')
              ? (root.value?.querySelector('[data-start] [data-condition="' + index + '"]') ??
                root.value?.querySelector('[data-start]'))
              : field === 'nextActivity'
                ? root.value?.querySelector('[data-handoff]')
                : field.startsWith('condition')
                  ? root.value?.querySelector('[data-port="' + CSS.escape(id) + '"] [data-condition="' + index + '"]')
                  : root.value?.querySelector('[data-effect="' + index + '"]')))
  if (!group) return
  for (let p: Element | null = group; p; p = p.parentElement) if (p instanceof HTMLDetailsElement) p.open = true
  const control = group.querySelector<HTMLElement>('input,select')
  control?.focus()
  if (field === 'binding') control?.scrollIntoView({ block: 'center' })
}
const locals = ref<HTMLDetailsElement>()
const selection = ref<HTMLDetailsElement>()
function showSection(section?: HTMLDetailsElement) {
  if (!section) return
  section.open = true
  section.querySelector('summary')?.focus({ preventScroll: true })
  section.scrollIntoView({ block: 'start' })
}
function variable() {
  props.graph.variables ??= []
  const rows = props.graph.variables
  rows.push({
    key: uniqueId(
      'local',
      rows.map(v => ({ id: v.key })),
    ),
    label: '新变量',
    scope: 'shared',
    type: 'number',
    initial: 0,
  })
  void focus(rows.at(-1)!.key, 'local')
}
defineExpose({ focus })
</script>
<template>
  <aside class="studio-inspector flow-inspector" ref="root" aria-label="活动检查器">
    <h3>
      <button type="button" data-help="回到活动属性、参与者和启动资格，保留当前选择。" @click="root?.scrollTo(0, 0)">
        活动
      </button>
      <button
        v-if="node || edge"
        class="show-selection"
        type="button"
        :data-help="node ? '定位当前节点属性 · ' + node.id : '定位起点、端口与去向。'"
        @click="showSection(selection)"
      >
        {{ node ? nodeDefinitions[node.kind].title + ' · ' + (node.title || node.id) : '连线' }}
      </button>
      <button
        type="button"
        aria-label="定位本活动变量"
        data-help="查看或新建只在这项活动中生效的变量。"
        @click="showSection(locals)"
      >
        局部变量 {{ graph.variables?.length ?? 0 }} ↓
      </button>
    </h3>
    <details open>
      <summary>活动属性</summary>
      <label>活动名称<input v-model="graph.title" maxlength="80" /></label>
      <label
        >入口阶段<select v-model="graph.entryStageId">
          <option v-for="n in graph.nodes.filter(n => n.kind === 'stage')" :key="n.id" :value="n.id">
            {{ n.title }} · {{ n.id }}
          </option>
        </select></label
      >
    </details>
    <FlowParticipants :graph="graph" :project="project" />
    <details data-start>
      <summary data-help="普通回合结束时检查当前位置和条件。首次未满足时，之后仍可能触发。">
        自动开始条件（autoStart）· 首访剧情
      </summary>
      <small>
        选「位于…」并勾选「仅自动触发一次」。「位于」在普通回合结束时检查玩家当前位置，不追踪玩家或 NPC 的到访历史。
        首访时若其他条件或独立启动资格未满足，复访仍可能触发。
      </small>
      <p><small>次数按本存档中的活动计算，手动开始也计入。要让每个地点各触发一次，请分建活动。</small></p>
      <label
        >启用自动开始<input
          data-help="按普通回合结束时的条件尝试启动。未设独立资格时，手动开始也会受限。"
          type="checkbox"
          :checked="!!graph.autoStart"
          @change="toggleStart(($event.target as HTMLInputElement).checked)"
      /></label>
      <template v-if="graph.autoStart">
        <p v-if="graph.npcIds?.length">
          <small
            >需与{{
              graph.npcIds.map(id => project.characters.find(c => c.id === id)?.name ?? id).join('、')
            }}同场。缺人时先等待，手动开始也不可用。会合后在普通回合结束时重新检查，不消耗本次自动开始机会。</small
          >
        </p>
        <ConditionBuilder
          v-model="graph.autoStart.condition"
          :project="project"
          :variables="readers"
          context="autoStart"
        />
        <label
          >仅自动触发一次<input
            data-help="限制本存档中这个活动的自动触发次数，手动开始也计入。"
            type="checkbox"
            :checked="graph.autoStart.once !== false"
            @change="graph.autoStart.once = ($event.target as HTMLInputElement).checked"
        /></label>
        <small v-if="graph.autoStart.once === false"
          >条件持续满足时，活动结束后可能再次开始。请在结束前更新条件。</small
        >
        <small v-else-if="graph.canStart">已有开始记录后不再按条件启动。手动进入按独立启动资格判断。</small>
        <small v-else>已有开始记录后不再按条件启动，手动开始也受此限制。</small>
        <small v-if="receives">每次新接力都可提名本活动，开始时仍须满足参与者与资格要求。</small>
      </template>
      <label v-if="(receives && !graph.autoStart) || graph.handoffOnly"
        >仅由接力开始<input type="checkbox" :disabled="!!graph.canStart" v-model="graph.handoffOnly"
      /></label>
    </details>
    <FlowEligibility :graph="graph" :project="project" @automatic="focus('', 'autoStart')" />
    <details v-if="edge" ref="selection" open :key="edge.id">
      <summary>连线</summary>
      <p>起点　{{ byId(edge.fromNode).title }} · {{ edge.fromNode }}</p>
      <p>端口　{{ outputs(byId(edge.fromNode)).find(p => p.id === edge?.fromPort)?.label }} · {{ edge.fromPort }}</p>
      <p>目标　{{ byId(edge.toNode).title }} · {{ edge.toNode }}</p>
      <button
        @click="
          () => {
            graph.edges = graph.edges.filter(e => e.id !== edge?.id)
            emit('clear')
          }
        "
      >
        断开连线
      </button>
    </details>
    <template v-else-if="node">
      <details open ref="selection" :key="node.id" class="node-settings">
        <summary>
          {{ nodeDefinitions[node.kind].title }}属性 · {{ node.id }}
          <small>{{
            node.id === graph.entryStageId ? '入口' : incoming.length ? incoming.length + ' 条入线' : '未接入'
          }}</small>
        </summary>
        <small>{{ nodeDefinitions[node.kind].description }}</small>
        <label>标题<input v-model="node.title" maxlength="80" /></label>
        <FlowDestinations :node="node" :graph="graph" @locate="emit('locate', $event)" />
        <div v-if="source" class="settlement">
          <button
            type="button"
            data-help="回到前序阶段的绑定操作，可在原选项调整条件与模式。"
            @click="emit('binding', source.stage.id, source.port.id)"
          >
            返回选项「{{ source.port.label || source.port.id }}」
          </button>
          <small
            >{{ bindingLabels[source.operation.mode] }} · {{ source.operation.id }}@{{
              source.operation.version
            }}</small
          >
          <small v-if="source.operation.mode === 'allow'" class="invalid">仅放行的出口须直接连回原阶段。</small>
          <small v-else-if="node.kind === 'auto' || node.kind === 'ruling'" class="invalid"
            >绑定操作不能追加裁定或自动步。请调整连线，或解除绑定。</small
          >
          <small v-else
            >只可追加局部赋值、个人说明与阶段变化。{{
              settlementNotice
            }}物品、移动、告知和个人记录请改用独立选项。</small
          >
        </div>
        <template v-for="field in fields" :key="field">
          <label v-if="field === 'description' && node.kind !== 'ruling'"
            >{{ node.kind === 'end' ? '结局描述' : '描述'
            }}<textarea v-model="node.description" rows="3" maxlength="2000" />
          </label>
          <template
            v-else-if="field === 'audience' && (node.kind === 'end' || node.kind === 'effect' || node.kind === 'auto')"
          >
            <label>
              {{ node.kind === 'end' ? '结局文字受众' : '结果文字受众' }}
              <select
                :data-help="
                  binding
                    ? '绑定操作的追加说明只给操作者。'
                    : '仅决定这段文字的读者。告知状态真值请在提交节点单独设置。'
                "
                :value="node.audience === 'scene' ? 'participants' : (node.audience ?? 'self')"
                @change="node.audience = ($event.target as HTMLSelectElement).value as keyof typeof flowAudiences"
              >
                <option
                  v-for="(name, audience) in flowAudiences"
                  :key="audience"
                  :value="audience"
                  :disabled="!!binding && audience !== 'self'"
                >
                  {{ binding && audience === 'self' ? '仅自己（本次操作者）' : name }}
                </option>
              </select>
            </label>
            <small v-if="!binding"
              >当前参与者为玩家{{
                graph.npcIds?.length ? '与 ' + graph.npcIds.length + ' 名 NPC' : '本人'
              }}。同一次结算的结果与结局文字用换行拼接，含换行最多 2000
              字。任一段仅自己可见，合并后也仅自己可见。</small
            >
          </template>
          <template v-else-if="field === 'nextActivity' && node.kind === 'end'">
            <label data-handoff
              >结束后接力到活动
              <select
                :value="node.nextActivity ?? ''"
                :aria-invalid="!!node.nextActivity && !target"
                @change="setTarget(($event.target as HTMLSelectElement).value)"
              >
                <option value="">无 · 回到日常</option>
                <option v-if="node.nextActivity && !target" :value="node.nextActivity" disabled>
                  失效 · {{ node.nextActivity }}
                </option>
                <option v-for="g in others" :key="g.key" :value="g.key" :disabled="!!binding">
                  {{ g.title }} · {{ g.key }}
                </option>
              </select>
            </label>
            <button v-if="target" @click="emit('open', target.key)">打开目标活动</button>
            <small v-else-if="node.nextActivity" class="invalid">接力目标已失效，请重新选择。</small>
          </template>
          <template v-else-if="field === 'freeTalk' && node.kind === 'stage'"
            ><label
              >自由发言<input
                type="checkbox"
                data-help="关闭后本阶段选项与后续提交不可代玩家发言。已填文字保留，请先核对。"
                :checked="node.freeTalk !== false"
                @change="node.freeTalk = ($event.target as HTMLInputElement).checked"
            /></label>
            <small v-for="limit in conflicts" :key="limit.node.id" class="invalid">{{ limit.message }}</small>
          </template>
          <template v-else-if="field === 'ports' && node.kind === 'stage'">
            <details v-for="(port, i) in node.ports" :key="port.id" :data-port="port.id" :open="i === 0">
              <summary>
                {{ i + 1 }} · {{ port.label }} <small>{{ port.id }}</small>
              </summary>
              <label>选项文案<input data-option-label v-model="port.label" maxlength="80" /></label>
              <fieldset class="option-condition">
                <legend>选项条件</legend>
                <ConditionBuilder v-model="port.condition" :project="project" :variables="readers" context="activity" />
              </fieldset>
              <OperationBindingField :graph="graph" :port="port" />
              <label
                >玩家发言<input
                  v-model="port.speech"
                  maxlength="2000"
                  :disabled="(node.freeTalk === false || !!port.operation) && !port.speech"
              /></label>
              <small v-if="port.operation" :class="{ invalid: port.speech }">
                已绑定操作，不能代替玩家发言。{{
                  port.speech
                    ? '请清空发言或清除绑定，原文会保留到你修改为止。'
                    : '如需玩家发言，请清除绑定并开启本阶段自由发言。'
                }}
              </small>
              <div v-else-if="node.freeTalk === false" class="speech-limit">
                <small :class="{ invalid: port.speech }"
                  >本阶段已关闭自由发言，选项也不能替玩家发言。{{
                    port.speech ? '请开启自由发言或清空已有文字。' : ''
                  }}</small
                >
                <button type="button" @click="node.freeTalk = true">开启本阶段自由发言</button>
              </div>
              <small v-if="port.speech">同一次结算的选项和结果中的玩家发言合计最多 2000 字，含段间换行。</small>
              <button :disabled="!i" @click="node.ports.splice(i - 1, 0, ...node.ports.splice(i, 1))">上移</button>
              <button @click="removePort(graph, node, port)">移除选项</button>
            </details>
            <button aria-label="添加选项" :disabled="count >= 16" @click="addOption(node)">添加选项</button>
            <small>本阶段 {{ node.ports.length }} 项 · 全活动 {{ count }}/16</small>
          </template>
          <template v-else-if="field === 'ruling' && node.kind === 'ruling'">
            <ChoiceRuling
              ref="ruling"
              required
              :choice="node"
              :graph="graph"
              :project="project"
              @change="
                r => {
                  if (r && node?.kind === 'ruling') node.ruling = r
                }
              "
              @open="id => emit('script', 'ruling/' + id)"
            />
            <small>拒绝端口留空时，裁定失败会保留当前阶段。</small>
          </template>
          <template v-else-if="node.kind === 'auto' || node.kind === 'effect'">
            <template v-if="field === 'speech' && node.kind === 'effect'">
              <label
                >玩家发言<input
                  v-model="node.speech"
                  :disabled="(!!binding || !!blocks.length) && !node.speech"
                  maxlength="2000"
              /></label>
              <small v-if="binding" :class="{ invalid: node.speech }"
                >此提交跟随操作绑定 {{ binding }}，不能替玩家发言。{{ node.speech ? '请清空玩家发言。' : '' }}</small
              >
              <template v-else>
                <div v-for="limit in blocks" :key="limit.origin.id" class="speech-limit">
                  <small :class="{ invalid: node.speech }">{{ limit.message }}</small>
                  <button
                    type="button"
                    v-if="limit.origin.kind === 'stage' && !blocks.some(b => b.origin.kind === 'auto')"
                    @click="limit.origin.freeTalk = true"
                  >
                    开启「{{ limit.origin.title }}」自由发言
                  </button>
                </div>
              </template>
              <small v-if="node.speech">同一次结算的选项和结果中的玩家发言合计最多 2000 字，含段间换行。</small>
            </template>
            <template v-else-if="field === 'effects'">
              <h4 class="effects-title">{{ binding ? '追加结算 · 本活动变量' : '变量赋值' }}</h4>
              <div v-for="(effect, i) in node.effects" :key="i" class="line" :data-effect="i">
                <select
                  aria-label="结果变量"
                  :value="writers.indexOf(definition(effect)!)"
                  @change="assign(node, i, Number(($event.target as HTMLSelectElement).value))"
                >
                  <option v-if="!definition(effect)" :value="-1">失效 · {{ effect.ref }}</option>
                  <option v-for="(v, j) in writers" :key="v.kind + v.key" :value="j">
                    {{ assignmentDefinitions[v.kind].scope }} · {{ v.label }}
                  </option>
                </select>
                <ScalarField
                  v-if="definition(effect)"
                  toggle-label="写入值"
                  v-model="effect.value"
                  :definition="definition(effect)!"
                />
                <button @click="node.effects?.splice(i, 1)">移除</button>
              </div>
              <small v-if="binding && node.effects?.some(effect => effect.kind === 'world')" class="invalid">
                绑定操作只能追加本活动变量。原有世界变量赋值仍在，请改选本活动变量、移除赋值，或解除操作绑定。
              </small>
              <label
                >添加赋值<select
                  aria-label="添加赋值"
                  :data-help="
                    binding
                      ? '操作成功时一并写入本活动变量，基础效果由原操作结算。'
                      : '选择变量后设置新值，随本次提交生效。'
                  "
                  :disabled="!writers.length"
                  @change="addAssignment(node, $event)"
                >
                  <option value="" disabled selected>选择要写入的变量</option>
                  <option v-for="(v, j) in writers" :key="v.kind + v.key" :value="j">
                    {{ assignmentDefinitions[v.kind].scope }} · {{ v.label }}
                  </option>
                </select></label
              >
              <small v-if="!writers.length">{{
                binding ? '请先在下方「本活动变量」中新建局部变量。' : '请先声明可写变量'
              }}</small>
            </template>
            <FlowOutcomes
              v-else-if="isOutcomeField(field)"
              :field="field"
              :bound="!!binding"
              :node="node"
              :graph="graph"
              :project="project"
            />
          </template>
        </template>
        <button
          class="remove-node"
          data-help="同时移除连接此节点的所有线，可用画布撤销恢复。"
          v-if="node.id !== graph.entryStageId"
          @click="
            () => {
              if (node) removeNode(graph, node.id)
              emit('clear')
            }
          "
        >
          删除节点
        </button>
      </details>
    </template>
    <details open ref="locals">
      <summary>本活动变量 · {{ graph.variables?.length ?? 0 }}</summary>
      <details v-for="(v, i) in graph.variables" :key="i" data-variable>
        <summary>{{ v.label }} · {{ v.key }}</summary>
        <VariableFields v-model="graph.variables![i]!" />
        <label
          >范围<select v-model="v.scope">
            <option value="shared">共享</option>
            <option value="private">个人</option>
            <option value="internal">内部</option>
          </select></label
        >
        <button @click="emit('uses', v.key)">查看引用</button>
        <button @click="graph.variables?.splice(i, 1)">删除变量</button>
      </details>
      <button @click="variable">新建局部变量</button>
    </details>
  </aside>
</template>
<style scoped>
.flow-inspector {
  scroll-padding-block-start: 52px;
  container-type: inline-size;
}
.flow-inspector.studio-inspector h3:first-child {
  position: sticky;
  top: 0;
  z-index: 1;
  gap: 5px;
}
.flow-inspector h3 button {
  flex-shrink: 0;
}
.flow-inspector h3 button.show-selection {
  display: block;
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--accent) !important;
  border-color: color-mix(in srgb, var(--accent) 50%, var(--work-line)) !important;
}
.flow-inspector .node-settings > summary {
  box-shadow: inset 3px 0 var(--accent);
  background: color-mix(in srgb, var(--selection) 60%, var(--panel)) !important;
}
.node-settings > summary small {
  margin-left: 0.5em;
}
.flow-inspector :deep(details > small),
.settlement small,
.speech-limit small {
  display: block;
  line-height: 1.5;
  margin-block: 5px;
}
.flow-inspector :deep(details > label:has(textarea)) {
  align-items: baseline;
}
.option-condition,
.settlement {
  min-width: 0;
  border: 1px solid var(--work-line);
  background: color-mix(in srgb, var(--bar) 48%, var(--panel));
  border-radius: 5px;
  margin: 9px 0;
  padding: 5px 8px;
}
.flow-inspector .option-condition legend,
.flow-inspector .effects-title {
  color: var(--accent);
  font-weight: 600;
}
.effects-title {
  margin: 10px 0 5px;
}
.flow-inspector .settlement button {
  white-space: normal;
  overflow-wrap: anywhere;
}
.flow-inspector .remove-node {
  display: block;
  margin-top: 12px;
}
@container (max-width: 300px) {
  .flow-inspector h3 button {
    font-size: 12px;
  }
  .option-condition {
    padding-inline: 4px;
  }
}
</style>
