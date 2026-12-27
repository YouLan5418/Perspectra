<script setup lang="ts">
import { computed, ref, nextTick } from 'vue'
import { assignmentDefinitions, audiences, nodeDefinitions } from '@perspectra/host/editor/activity-references'
import { variableCandidates, type VariableUse } from '@perspectra/world-pack/editor-fields'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import type { EditorGraphV2 } from '../../../host/src/editor/activity-graph.ts'
import { addPort, removeNode, removePort, outputs, uniqueId, type FlowNode, type Edge } from './activity-flow-model.ts'
import ChoiceRuling from './ChoiceRuling.vue'
import ScalarField from './ScalarField.vue'
import VariableFields from './VariableFields.vue'
import ConditionBuilder from './ConditionBuilder.vue'
const props = defineProps<{
  graph: EditorGraphV2
  project: EditorProject
  others: EditorGraphV2[]
  node: FlowNode | undefined
  edge: Edge | undefined
}>()
const emit = defineEmits<{ script: [key: string]; uses: [key: string]; open: [key: string]; clear: [] }>()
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
const writers = computed(() =>
  variableCandidates(props.project.rules.variables, props.graph.variables ?? [], props.graph.key, 'effect'),
)
const byId = (id: string) => props.graph.nodes.find(n => n.id === id)!
const definition = (v: VariableUse) => writers.value.find(x => x.kind === v.kind && x.key === v.ref)
function assign(node: Extract<FlowNode, { kind: 'effect' | 'auto' }>, index: number, target: number) {
  const v = writers.value[target]
  if (!v) return
  node.effects ??= []
  node.effects[index] = { kind: v.kind, ref: v.key, value: v.initial }
}
const count = computed(() => props.graph.nodes.reduce((n, x) => n + (x.kind === 'stage' ? x.ports.length : 0), 0))
const root = ref<HTMLElement>(),
  ruling = ref<InstanceType<typeof ChoiceRuling>[]>([])
async function focus(id: string, field: string) {
  await nextTick()
  if (field === 'ruling' || field === 'script') {
    ruling.value[0]?.focus(field)
    return
  }
  const index = Number(field.split('/')[1] ?? 0)
  const group =
    field === 'local'
      ? root.value?.querySelectorAll('details[data-variable]')[
          props.graph.variables?.findIndex(v => v.key === id) ?? -1
        ]
      : field.startsWith('autoStart')
        ? root.value?.querySelector('[data-start] [data-condition="' + index + '"]')
        : field === 'nextActivity'
          ? root.value?.querySelector('[data-handoff]')
          : field.startsWith('condition')
            ? root.value?.querySelector('[data-port="' + CSS.escape(id) + '"] [data-condition="' + index + '"]')
            : root.value?.querySelector('[data-effect="' + index + '"]')
  if (!group) return
  for (let p: Element | null = group; p; p = p.parentElement) if (p instanceof HTMLDetailsElement) p.open = true
  group.querySelector<HTMLElement>('input,select')?.focus()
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
  <aside class="studio-inspector" ref="root">
    <h3>
      检查器 <small>{{ node ? nodeDefinitions[node.kind].title + ' · ' + node.id : edge ? '连线' : graph.key }}</small>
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
    <details data-start>
      <summary>自动开始条件（autoStart）</summary>
      <label
        >启用自动开始<input
          type="checkbox"
          :checked="!!graph.autoStart"
          @change="toggleStart(($event.target as HTMLInputElement).checked)"
      /></label>
      <template v-if="graph.autoStart">
        <ConditionBuilder
          v-model="graph.autoStart.condition"
          :project="project"
          :variables="readers"
          context="autoStart"
        />
        <label
          >仅自动触发一次<input
            type="checkbox"
            :checked="graph.autoStart.once !== false"
            @change="graph.autoStart.once = ($event.target as HTMLInputElement).checked"
        /></label>
        <small v-if="graph.autoStart.once === false">条件持续满足时，活动结束后会再次开始。请在结束前更新条件。</small>
        <small v-else>已有开始记录后不再按条件启动，手动开始也受此限制。</small>
        <small v-if="receives">每次新接力都可单独启动本活动。</small>
      </template>
      <label v-else-if="receives">仅由接力开始<input type="checkbox" v-model="graph.handoffOnly" /></label>
    </details>
    <details v-if="edge" open :key="edge.id">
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
      <details open :key="node.id">
        <summary>{{ nodeDefinitions[node.kind].title }}属性</summary>
        <small>{{ nodeDefinitions[node.kind].description }}</small>
        <label>标题<input v-model="node.title" maxlength="80" /></label>
        <template v-for="field in nodeDefinitions[node.kind].fields" :key="field">
          <label v-if="field === 'description' && node.kind !== 'ruling'"
            >{{ node.kind === 'end' ? '结局描述' : '描述'
            }}<textarea v-model="node.description" rows="3" maxlength="2000" />
          </label>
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
                <option v-for="g in others" :key="g.key" :value="g.key">{{ g.title }} · {{ g.key }}</option>
              </select>
            </label>
            <button v-if="target" @click="emit('open', target.key)">打开目标活动</button>
            <small v-else-if="node.nextActivity" class="invalid">接力目标已失效，请重新选择。</small>
          </template>
          <label v-else-if="field === 'freeTalk' && node.kind === 'stage'"
            >自由发言<input
              type="checkbox"
              :checked="node.freeTalk !== false"
              @change="node.freeTalk = ($event.target as HTMLInputElement).checked"
          /></label>
          <template v-else-if="field === 'ports' && node.kind === 'stage'">
            <details v-for="(port, i) in node.ports" :key="port.id" :data-port="port.id" :open="i === 0">
              <summary>
                {{ i + 1 }} · {{ port.label }} <small>{{ port.id }}</small>
              </summary>
              <label>选项文案<input v-model="port.label" maxlength="80" /></label>
              <label
                >玩家发言<input
                  v-model="port.speech"
                  maxlength="2000"
                  :disabled="node.freeTalk === false && !port.speech"
              /></label>
              <ConditionBuilder v-model="port.condition" :project="project" :variables="readers" context="activity" />
              <button :disabled="!i" @click="node.ports.splice(i - 1, 0, ...node.ports.splice(i, 1))">上移</button>
              <button @click="removePort(graph, node, port)">移除选项</button>
            </details>
            <button :disabled="count >= 16" @click="addPort(graph, node)">添加选项 · {{ count }}/16</button>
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
            <label v-if="field === 'audience'"
              >受众<select
                :value="node.audience ?? 'self'"
                @change="node.audience = ($event.target as HTMLSelectElement).value === 'scene' ? 'scene' : 'self'"
              >
                <option v-for="(name, audience) in audiences" :key="audience" :value="audience">{{ name }}</option>
              </select></label
            >
            <label v-else-if="field === 'speech' && node.kind === 'effect'"
              >玩家发言<input v-model="node.speech" maxlength="2000"
            /></label>
            <template v-else-if="field === 'effects'">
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
                <ScalarField v-if="definition(effect)" v-model="effect.value" :definition="definition(effect)!" />
                <button @click="node.effects?.splice(i, 1)">移除</button>
              </div>
              <button :disabled="!writers.length" @click="assign(node, node.effects?.length ?? 0, 0)">添加赋值</button>
              <small v-if="!writers.length">请先声明可写变量</small>
            </template>
          </template>
        </template>
        <button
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
    <details open>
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
