<script setup lang="ts">
import { computed, ref, watch, onMounted } from 'vue'
import { graphReferences } from '@perspectra/host/editor/activity-references'
import { conditionLeaves, type Scalar } from '@perspectra/world-pack/editor-fields'
import type { EditorGraphV2 } from '../../../host/src/editor/activity-graph.ts'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import type { playActivity } from '../../../host/src/editor/export.ts'
import { playablePath, phaseTitle, type TrialOperation } from './activity-flow-model.ts'
import { editorRequest } from './editor-api.ts'
import { namedOptions } from './workbench-model.ts'
import { scenarioFromTrial, outcomes, type TestReport } from './scenario-model.ts'
import ScalarField from './ScalarField.vue'
type Preview = Awaited<ReturnType<typeof playActivity>>
const props = defineProps<{ graph: EditorGraphV2; project: EditorProject }>()
const emit = defineEmits<{
  test: [id: string, debug?: boolean]
  preview: [result: Preview | undefined]
  busy: [state: boolean]
  error: [text: string]
  log: [lines: string[]]
}>()
const sceneOptions = computed(() => namedOptions(props.project.scenes))
const scenes = ref<Record<string, string>>({}),
  world = ref<Record<string, Scalar>>({}),
  take = ref<string[]>([])
const result = ref<Preview>(),
  busy = ref(false)
const leaves = computed(() => graphReferences(props.graph).flatMap(row => conditionLeaves(row.condition)))
const items = computed(() =>
  props.project.items.filter(i => leaves.value.some(c => c.kind === 'held' && c.ref === i.id)),
)
const variables = computed(() =>
  props.project.rules.variables.filter(
    v => v.readable && leaves.value.some(c => c.kind === 'world' && c.ref === v.key),
  ),
)
const steps = computed(() => result.value?.steps ?? [])
const nextTitle = computed(() => {
  const key = steps.value.at(-1)?.nextActivity
  return key && (props.project.graphs.find(g => g.key === key)?.title ?? key)
})
const failure = ref('')
const saved = ref('')
const choosing = ref('')
const selected = computed(() => result.value?.currentChecks.find(c => c.id === choosing.value && c.available))
watch(result, () => {
  choosing.value = ''
  saved.value = ''
})
async function saveTrial() {
  if (!result.value || busy.value) return
  busy.value = true
  emit('busy', true)
  try {
    const id = 'flow-' + crypto.randomUUID()
    const scenario = scenarioFromTrial(result.value, world.value, take.value)
    await editorRequest('tests-save', { id, base: null, scenario })
    saved.value = id
    emit('log', ['已存为自动化用例「' + scenario.title + '」，正在回跑'])
    const report = await editorRequest<TestReport>('tests-run', { ids: [id] })
    const row = report.cases[0]!
    emit('log', [
      '已保存「' + scenario.title + '」 · 回跑' + outcomes[row.status],
      ...report.diagnostics.map(d => d.message),
      ...row.assertions.filter(a => !a.ok).map(a => a.message),
      '可在「调试 → 自动化测试」中继续编辑。',
    ])
  } catch (e) {
    emit('error', (e as Error).message)
  } finally {
    busy.value = false
    emit('busy', false)
  }
}
watch(
  [scenes, world, take],
  () => {
    result.value = undefined
    emit('preview', undefined)
    emit('log', ['起点已更改，请重新推演。'])
  },
  { deep: true },
)
function settlement(s: Preview['settlement']) {
  return s ? [s.label + ' ' + (s.before ?? '未显示') + ' → ' + (s.after ?? '未显示')] : []
}
async function play(operations: TrialOperation[] = []) {
  if (busy.value) return
  failure.value = ''
  busy.value = true
  emit('busy', true)
  try {
    const r = await editorRequest<Preview>('play', {
      key: props.graph.key,
      expected: props.graph,
      scenes: scenes.value,
      operations,
      take: take.value,
      world: world.value,
    })
    result.value = r
    emit('preview', r)
    emit('log', [
      '起点 · ' + phaseTitle(props.graph, r.steps[0]?.fromPhase ?? r.phase),
      ...r.steps.flatMap((step, i) => [
        i +
          1 +
          ' · ' +
          phaseTitle(props.graph, step.fromPhase) +
          ' → ' +
          phaseTitle(props.graph, step.phase) +
          ' / ' +
          step.operation +
          (step.target ? ' · ' + step.target : ''),
        ...step.lines.map(l => l.text),
        ...settlement((step as { settlement?: Preview['settlement'] }).settlement),
        ...(step.rejectReason ? ['拒绝 · ' + step.rejectReason] : []),
      ]),
      ...settlement(r.settlement),
    ])
  } catch (e) {
    failure.value = (e as Error).message
    emit('error', failure.value)
  } finally {
    busy.value = false
    emit('busy', false)
  }
}
function step(id: string, target?: string, variant?: string) {
  const check = result.value?.currentChecks.find(c => c.id === id && c.available)
  if (!check || busy.value) return
  if (!target && check.targets && check.targets.length > 1) {
    choosing.value = id
    return
  }
  choosing.value = ''
  void play([...playablePath(steps.value), target ? { id, target, ...(variant ? { variant } : {}) } : id])
}
onMounted(() => play())
defineExpose({ step })
</script>
<template>
  <fieldset class="studio-inspector" :disabled="busy">
    <h3>路径推演 · {{ busy ? '运行中' : result ? phaseTitle(graph, result.phase) : '设置起点' }}</h3>
    <div class="line">
      <button :disabled="!steps.length" @click="play(playablePath(steps.slice(0, -1)))">单步回退</button>
      <button @click="play()">重置推演</button>
    </div>
    <div v-if="selected" aria-live="polite">
      <h4>为「{{ selected.label }}」选择目标</h4>
      <button v-for="t in selected.targets" :key="t.variant ?? t.id" @click="step(choosing, t.id, t.variant)">
        {{ t.name }} · {{ t.id }}
      </button>
      <button @click="choosing = ''">取消选择</button>
    </div>
    <p v-if="result?.scene && !failure && !busy" class="trial-scene">
      <strong>{{ result.scene.locationName }}</strong> ·
      {{
        result.scene.visibleCharacters.length
          ? '与' + result.scene.visibleCharacters.join('、') + '同场'
          : '未看到其他角色'
      }}
    </p>
    <p v-if="failure" role="alert" class="invalid">{{ failure }}</p>
    <p v-else-if="nextTitle">活动已结束，已接力到「{{ nextTitle }}」。保存为自动化用例后，可继续添加目标活动的操作。</p>
    <p v-else-if="result?.phase === 'ended'">推演已结束。可以单步回退，或保存这条路径用于回归测试。</p>
    <p v-else-if="result && !result.currentChecks.some(c => c.available)">
      当前没有可选操作。检查节点条件，或调整起点后重置推演。
    </p>
    <p v-else-if="result">点击亮起的端口继续。修改起点后点击重置。</p>
    <p v-else-if="!busy">起点已修改，请重置推演。</p>
    <p v-if="graph.autoStart">
      {{
        result?.startedOnTake
          ? '拿取物品时已自动开始。'
          : '起点须满足自动开始条件。可在自动化测试中用静观或交互验证触发时机。'
      }}
    </p>
    <button v-if="saved" class="primary" @click="emit('test', saved)">打开已保存用例</button>
    <button v-else-if="steps.length" @click="saveTrial">存为自动化用例</button>
    <button v-if="saved" @click="emit('test', saved, true)">转到世界帧调试器</button>
    <details open>
      <summary>角色所在场景</summary>
      <label v-for="c in project.characters" :key="c.id"
        >{{ c.name }}
        <select
          :value="scenes[c.id] ?? ''"
          @change="
            ($event.target as HTMLSelectElement).value
              ? (scenes[c.id] = ($event.target as HTMLSelectElement).value)
              : delete scenes[c.id]
          "
        >
          <option value="">包内开局</option>
          <option v-for="s in sceneOptions" :key="s.id" :value="s.id" :title="s.id">{{ s.label }}</option>
        </select></label
      >
    </details>
    <details open>
      <summary>条件关联的物品与世界变量</summary>
      <p v-if="!items.length && !variables.length">当前活动未引用物品或世界变量条件。</p>
      <label v-for="i in items" :key="i.id"
        >拿取 {{ i.name }}<input v-model="take" type="checkbox" :value="i.id"
      /></label>
      <template v-for="v in variables" :key="v.key"
        ><label
          >覆盖 {{ v.label
          }}<input
            type="checkbox"
            :checked="Object.hasOwn(world, v.key)"
            @change="($event.target as HTMLInputElement).checked ? (world[v.key] = v.initial) : delete world[v.key]"
        /></label>
        <label v-if="Object.hasOwn(world, v.key)"
          >开局值<ScalarField toggle-label="开局值" v-model="world[v.key]!" :definition="v" /></label
      ></template>
    </details>
  </fieldset>
</template>
