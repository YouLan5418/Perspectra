<script setup lang="ts">
import StudioSplitter from './StudioSplitter.vue'
import { computed, nextTick, ref, watch } from 'vue'
import { Plus, Network } from '@lucide/vue'
import { rulingTargets } from '@perspectra/world-pack/editor-fields'
import { handoffTargets } from '@perspectra/host/editor/activity-references'
import type { EditorGraphV2 } from '../../../host/src/editor/activity-graph.ts'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import type { playActivity } from '../../../host/src/editor/export.ts'
import {
  arrange,
  connect,
  coordinate,
  curve,
  entryLabel,
  kinds,
  nodeWidth,
  phaseTitle,
  outputs,
  uniqueId,
  type FlowNode,
  type Point,
} from './activity-flow-model.ts'
import CanvasViewport from './CanvasViewport.vue'
import FlowInspector from './FlowInspector.vue'
import FlowTrial from './FlowTrial.vue'
const props = defineProps<{ graph: EditorGraphV2; project: EditorProject; simulating: boolean; busy: boolean }>()
const emit = defineEmits<{
  test: [id: string]
  script: [id: string]
  uses: [key: string]
  open: [key: string]
  busy: [state: boolean]
  error: [text: string]
  log: [lines: string[]]
}>()
const viewport = ref<InstanceType<typeof CanvasViewport>>(),
  inspector = ref<InstanceType<typeof FlowInspector>>(),
  trial = ref<InstanceType<typeof FlowTrial>>()
const selected = ref(props.graph.entryStageId),
  selectedEdge = ref('')
const node = computed(() => props.graph.nodes.find(n => n.id === selected.value))
const edge = computed(() => props.graph.edges.find(e => e.id === selectedEdge.value))
const preview = ref<Awaited<ReturnType<typeof playActivity>>>()
const others = computed(() => handoffTargets(props.project, props.graph.key))
const entry = computed(() => entryLabel(props.graph, others.value))
const destination = (key: string) => others.value.find(g => g.key === key)
const wire = ref<{ id: string; port: string; to: Point }>()
// Preview the drag locally. A cancelled drag makes no edit and a completed one makes exactly one.
const moving = ref<Point & { id: string }>()
const positions = computed(() => {
  const rows = new Map(arrange(props.graph).map(n => [n.id, n]))
  for (const r of props.graph.layout ?? [])
    if (r.x !== undefined && r.y !== undefined && rows.has(r.id)) rows.set(r.id, { id: r.id, x: r.x, y: r.y })
  if (moving.value) rows.set(moving.value.id, moving.value)
  return rows
})
const at = (id: string) => positions.value.get(id)!
const bounds = computed(() =>
  props.graph.nodes.map(n => ({ ...at(n.id), width: nodeWidth, height: 64 + outputs(n).length * 28 })),
)
function start(id: string, port: string) {
  const n = props.graph.nodes.find(n => n.id === id)!
  const i = outputs(n).findIndex(p => p.id === port)
  return { x: at(id).x + nodeWidth, y: at(id).y + 76 + i * 28 }
}
function target(id: string) {
  return { x: at(id).x, y: at(id).y + 17 }
}
function place(id: string, p: Point) {
  props.graph.layout ??= []
  const rows = props.graph.layout
  const row = rows.find(r => r.id === id)
  const coords = { x: coordinate(p.x), y: coordinate(p.y) }
  if (row) Object.assign(row, coords)
  else rows.push({ id, ...coords })
}
function choose(id = '') {
  selected.value = id
  selectedEdge.value = ''
}
function inspectEdge(id: string) {
  if (props.simulating) return
  choose()
  selectedEdge.value = id
}
function move(e: PointerEvent, id: string) {
  if (props.busy || props.simulating) return
  choose(id)
  const view = viewport.value!,
    from = view.point(e),
    p = at(id)
  const source = props.graph
  const cancel = () => {
    moving.value = undefined
  }
  view.capture(
    e,
    event => {
      const to = view.point(event)
      moving.value = { id, x: coordinate(p.x + to.x - from.x), y: coordinate(p.y + to.y - from.y) }
    },
    () => {
      const end = moving.value
      if (source === props.graph && end && (end.x !== p.x || end.y !== p.y)) place(id, end)
      cancel()
    },
    cancel,
  )
}
function link(e: PointerEvent, id: string, port: string) {
  if (props.simulating || props.busy || e.button !== 0) return
  const view = viewport.value!
  const clear = () => {
    wire.value = undefined
  }
  const source = props.graph
  wire.value = { id, port, to: view.point(e) }
  view.capture(
    e,
    event => {
      if (wire.value) wire.value.to = view.point(event)
    },
    event => {
      const destination = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>('[data-flow-node]')?.dataset.flowNode
      if (source === props.graph && destination && Math.hypot(event.clientX - e.clientX, event.clientY - e.clientY) > 3)
        connect(props.graph, id, port, destination)
      clear()
    },
    clear,
  )
}
function add(kind: FlowNode['kind']) {
  const graph = props.graph
  const base = { id: uniqueId(kind, [...graph.nodes, ...(graph.layout ?? [])]), title: '新' + kinds[kind] }
  let n: FlowNode
  if (kind === 'stage') n = { ...base, kind, description: '', ports: [] }
  else if (kind === 'ruling') {
    const v = rulingTargets(props.project.rules.variables, graph.variables ?? [], graph.key).find(
      v => v.type === 'number',
    )
    n = {
      ...base,
      kind,
      ruling: {
        kind: 'cost',
        target: { kind: v?.kind ?? 'local', ref: v?.key ?? '' },
        amount: 1,
        rejectReason: '数值不足。',
      },
    }
  } else n = { ...base, kind, description: '' }
  const p = viewport.value!.middle()
  const pos = { x: coordinate(p.x - nodeWidth / 2), y: coordinate(p.y - 55) }
  while (
    bounds.value.some(
      b => Math.abs(b.x - pos.x) < nodeWidth + 16 && pos.y < b.y + b.height + 20 && pos.y + 150 > b.y,
    ) &&
    pos.y < 12000
  )
    pos.y += 140
  graph.nodes.push(n)
  place(n.id, pos)
  choose(n.id)
  void nextTick(() => {
    const added = bounds.value.find(b => b.id === n.id)
    if (added) viewport.value?.reveal(added, true)
  })
}
async function tidy() {
  const layout = arrange(props.graph)
  const old = props.graph.layout ?? []
  props.graph.layout = [...old.filter(r => r.title), ...layout.map(p => ({ ...old.find(r => r.id === p.id), ...p }))]
  await nextTick()
  viewport.value?.fit()
}
function available(id: string, port: string) {
  return (
    props.simulating &&
    preview.value?.phase === id &&
    preview.value.currentChecks.some(c => c.id === port && c.available)
  )
}
function focus(id: string, field: string) {
  const n = field.startsWith('condition')
    ? props.graph.nodes.find(n => n.kind === 'stage' && n.ports.some(p => p.id === id))
    : props.graph.nodes.find(n => n.id === id)
  if (n) {
    choose(n.id)
    viewport.value?.center({ x: at(n.id).x + nodeWidth / 2, y: at(n.id).y + 60 }, true)
  }
  if (field !== 'phase') void inspector.value?.focus(id, field)
}
function show(result: typeof preview.value) {
  preview.value = result
  const active = result && bounds.value.find(b => b.id === result.phase)
  if (active) viewport.value?.reveal(active)
}
watch(
  () => props.simulating,
  () => {
    preview.value = undefined
  },
)
function revealSelection() {
  if (!node.value && !edge.value) choose(props.graph.entryStageId)
  const active = bounds.value.find(b => b.id === selected.value)
  if (active) viewport.value?.reveal(active)
}
defineExpose({ focus, revealSelection, dragging: computed(() => !!moving.value || !!wire.value) })
</script>
<template>
  <div class="canvas-layout">
    <section class="canvas-column">
      <div v-if="!simulating" class="strip">
        <button v-for="(name, kind) in kinds" :key="kind" @click="add(kind)"><Plus />{{ name }}</button>
        <button @click="tidy"><Network />自动整理</button>
      </div>
      <div v-else class="strip">
        <b>{{ graph.title }}</b>
        <span>{{ preview ? phaseTitle(graph, preview.phase) : '准备中' }}</span>
        <small v-if="preview">已走 {{ preview.steps.length }} 步</small>
      </div>
      <CanvasViewport ref="viewport" :bounds="bounds">
        <svg class="wires">
          <g
            v-for="e in graph.edges"
            :key="e.id"
            :class="{
              lit: available(e.fromNode, e.fromPort),
              dim: simulating && !available(e.fromNode, e.fromPort),
              picked: e.id === selectedEdge,
            }"
          >
            <path :d="curve(start(e.fromNode, e.fromPort), target(e.toNode))" />
            <path
              class="hit"
              :d="curve(start(e.fromNode, e.fromPort), target(e.toNode))"
              @pointerdown.stop="inspectEdge(e.id)"
            />
          </g>
          <path v-if="wire" class="pending" :d="curve(start(wire.id, wire.port), wire.to)" />
        </svg>
        <article
          v-for="n in graph.nodes"
          :key="n.id"
          :data-flow-node="n.id"
          :data-kind="n.kind"
          class="canvas-node"
          :class="{ picked: !simulating && selected === n.id, current: simulating && preview?.phase === n.id }"
          :style="{ left: at(n.id).x + 'px', top: at(n.id).y + 'px', width: nodeWidth + 'px' }"
          @pointerdown.stop="!simulating && choose(n.id)"
        >
          <header @pointerdown.stop="move($event, n.id)">
            <i class="pin input" /><small>{{ n.id === graph.entryStageId ? '入口' : kinds[n.kind] }}</small
            ><b>{{ n.title }}</b>
          </header>
          <button
            v-if="n.kind === 'end' && n.nextActivity"
            class="meta port relay"
            :class="{ invalid: !destination(n.nextActivity) }"
            :disabled="simulating || busy || !destination(n.nextActivity)"
            :title="destination(n.nextActivity)?.title ?? '接力目标已失效'"
            @click="emit('open', n.nextActivity)"
          >
            接力 → {{ destination(n.nextActivity)?.title ?? '失效 · ' + n.nextActivity }}
          </button>
          <div
            v-else-if="n.kind === 'stage' && n.id === graph.entryStageId && entry"
            class="meta"
            :title="entry + ' · ' + n.description"
          >
            {{ entry }}
          </div>
          <div v-else class="meta">
            {{
              n.kind === 'ruling'
                ? (n.ruling.kind === 'cost' ? '消耗 ' + n.ruling.amount : n.ruling.script) +
                  ' · ' +
                  (n.ruling.target.ref || '待绑定')
                : n.description || n.id
            }}
          </div>
          <button
            v-for="port in outputs(n)"
            :key="port.id"
            class="port"
            :data-port="port.id"
            :class="{ lit: available(n.id, port.id), dim: simulating && !available(n.id, port.id) }"
            :disabled="simulating && !available(n.id, port.id)"
            @click="simulating ? trial?.step(port.id) : choose(n.id)"
          >
            <span>{{ port.label }}</span
            ><i class="pin output" @pointerdown.stop="link($event, n.id, port.id)" />
          </button>
        </article>
      </CanvasViewport>
    </section>
    <StudioSplitter panel="inspector" label="调整活动检查器宽度" />
    <FlowTrial
      v-if="simulating"
      ref="trial"
      :graph="graph"
      :project="project"
      @preview="show"
      @test="emit('test', $event)"
      @busy="emit('busy', $event)"
      @error="emit('error', $event)"
      @log="emit('log', $event)"
    />
    <FlowInspector
      v-else
      ref="inspector"
      :node="node"
      :edge="edge"
      :graph="graph"
      :project="project"
      @clear="choose()"
      :others="others"
      @open="emit('open', $event)"
      @script="emit('script', $event)"
      @uses="emit('uses', $event)"
    />
  </div>
</template>
<style scoped>
.canvas-node button.port.relay {
  display: block;
  height: 30px;
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
}
.canvas-node button.relay:enabled:hover {
  text-decoration: underline;
}
</style>
