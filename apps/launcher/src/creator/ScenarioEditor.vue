<script setup lang="ts">
import { computed, ref, shallowRef, onMounted, nextTick, watch } from 'vue'
import type { LensScenario, LensScenarioStep, LensScenarioExpect } from '../../../host/src/simulation/scenario.ts'
import type { LensNpcPlan } from '../../../host/src/simulation/simulation.ts'
import type { exportTests } from '../../../host/src/editor/tests.ts'
import type { ValidationIssue, FrameActivityNames } from './frame-model.ts'
import FrameLab from './FrameLab.vue'
import ScenarioArguments from './ScenarioArguments.vue'
import { editorRequest } from './editor-api.ts'
import {
  outcomes,
  changedScenarioFiles,
  changedRevisions,
  samePack,
  stepKinds,
  stepLabel,
  patchStep,
  patchAssertion,
  type TestBook,
  type TestReport,
} from './scenario-model.ts'
import { assertionTarget, describeAssertion, namedOptions, type TestAssertion } from './workbench-model.ts'
import StudioSplitter from './StudioSplitter.vue'
import ScenarioAssertions from './ScenarioAssertions.vue'
import ScenarioStatus from './ScenarioStatus.vue'
import { editStartStatus, toggleSkip } from './scenario-status.ts'
import type { WorldJsonValue } from '@perspectra/sdk/contracts'

const props = defineProps<{
  activityNames?: FrameActivityNames | undefined
  report: TestReport | undefined
  single?: boolean
  stale: boolean
  testing: boolean
}>()
const emit = defineEmits<{ run: [id?: string]; preview: []; changed: []; notice: [message: string] }>()
type Entry = TestBook['cases'][number]
const lab = ref<InstanceType<typeof FrameLab>>(),
  debugging = ref(false),
  initialFile = ref<string>(),
  initialFailure = shallowRef<ValidationIssue>()
const book = shallowRef<TestBook>(),
  c = computed(() => book.value?.candidates)
const sceneOptions = computed(() => namedOptions(c.value?.scenes ?? []))
const source = shallowRef<LensScenario>(),
  base = shallowRef<Entry>(),
  id = ref(''),
  index = ref(0)
const tabs = ['步骤编辑', '起点设置', 'NPC 计划', '原始 JSON'] as const
const tab = ref<(typeof tabs)[number]>('步骤编辑')
const raw = ref(''),
  error = ref(''),
  working = ref(false)
const step = computed(() => source.value?.steps[index.value])
const pretty = (value: unknown) => JSON.stringify(value, null, 2)
const dirty = computed(() =>
  debugging.value
    ? !!lab.value?.dirty
    : source.value &&
      (!base.value || (tab.value === '原始 JSON' ? raw.value : pretty(source.value)) !== pretty(base.value.scenario)),
)
const hasChecks = computed(() => source.value?.steps.some(s => Object.keys(s.expect ?? {}).length))
function checkSpeech(key: 'knows' | 'doesNotKnow') {
  const current = step.value
  if (!current || !('say' in current) || !reader.value || !current.say.trim()) return
  const text = current.say.trim()
  const list = phrases(key)
  if (!list.includes(text)) phrase(key, list.length, text)
}
// A second client may create or replace a case while the debugger stays open.
// Compare the active reader's catalogue, never its dormant parent's old copy.
const catalogue = computed(() => (debugging.value ? lab.value?.catalogue : book.value))
watch([catalogue, () => lab.value?.currentPack, () => props.report], ([files, pack, report]) => {
  if (!files || !report || props.stale) return
  const stamp = report.verifiedAgainst
  const changed = stamp
    ? changedRevisions(files, stamp.files, props.single)
    : changedScenarioFiles(files.versioned ?? [], report.cases, props.single ? 'selected' : 'all')
  if (
    changed ||
    (pack && stamp?.exportDigest && pack.exportDigest !== stamp.exportDigest) ||
    (pack && report.cases.some(r => r.report && !samePack(r.report.identity.pack, pack)))
  )
    emit('changed')
})
const result = (key: string) => props.report?.cases.find(row => row.id === key)
function verdict(key: string) {
  const entry = result(key)
  return entry && props.stale ? '结果已过期' : outcomes[entry?.status ?? 'not-run']
}
const observed = computed(() => result(id.value)?.assertions.filter(a => a.stepIndex === index.value) ?? [])
const actor = ref(''),
  reader = ref(''),
  planKind = ref<'say' | 'abstain' | 'move' | 'interact'>('say')
const queue = computed(() => source.value?.npcPlans?.[actor.value] ?? [])
const input = (e: Event) => (e.target as HTMLInputElement).value
function change(next: LensScenario) {
  source.value = next
  emit('changed')
}
function select(entry?: Entry, position = 0) {
  base.value = entry
  source.value = entry?.scenario
  id.value = entry?.id ?? ''
  index.value = Math.min(position, (entry?.scenario.steps.length ?? 1) - 1)
  tab.value = '步骤编辑'
  error.value = ''
}
async function load() {
  const data = await editorRequest<TestBook>('tests-book')
  book.value = data
  actor.value = data.candidates.characters.find(a => a.id !== data.candidates.playerId)?.id ?? ''
  reader.value = actor.value || data.candidates.characters[0]?.id || ''
  select(data.cases.find(row => row.id === id.value) ?? data.cases[0])
}
async function work(fn: () => Promise<void>) {
  if (working.value) return
  working.value = true
  error.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    working.value = false
  }
}
async function persist() {
  if (!dirty.value || !book.value) return
  const scenario = tab.value === '原始 JSON' ? JSON.parse(raw.value) : source.value
  const entry = await editorRequest<Entry>('tests-save', { id: id.value, base: base.value?.base ?? null, scenario })
  const list = book.value.cases
  const i = list.findIndex(row => row.id === entry.id)
  list.splice(i < 0 ? list.length : i, i < 0 ? 0 : 1, entry)
  book.value = { ...book.value, cases: list }
  base.value = entry
  source.value = entry.scenario
  raw.value = pretty(entry.scenario)
  index.value = Math.min(index.value, entry.scenario.steps.length - 1)
  emit('notice', '已保存用例 · ' + entry.id)
}
async function debug(file?: string, failure?: ValidationIssue) {
  await ready
  if (debugging.value) return lab.value?.open(file, failure)
  await work(async () => {
    await persist()
    initialFile.value = file
    initialFailure.value = failure
    debugging.value = true
  })
}
async function leave() {
  book.value = undefined
  debugging.value = false
  await work(load)
}
async function flush() {
  if (debugging.value) return lab.value?.flush()
  if (working.value) throw new Error('用例正在处理，请稍后重试')
  working.value = true
  error.value = ''
  try {
    await persist()
  } catch (e) {
    error.value = (e as Error).message
    throw e
  } finally {
    working.value = false
  }
}
function open(entry?: Entry) {
  void work(async () => {
    await persist()
    select(entry ? book.value?.cases.find(row => row.id === entry.id) : undefined)
    if (!entry) {
      id.value = 'case-' + crypto.randomUUID().slice(0, 8)
      change({ title: '新建用例', steps: [{ say: '你好' }] })
    }
  })
}
async function remove() {
  if (!base.value || !book.value || !confirm('删除用例「' + base.value.scenario.title + '」及当前修改？')) return
  await editorRequest('tests-delete', { id: id.value, base: base.value.base })
  book.value = { ...book.value, cases: book.value.cases.filter(row => row.id !== id.value) }
  select(book.value.cases[0])
}
async function deliver() {
  if (debugging.value) await lab.value?.flush()
  else await persist()
  const result = await editorRequest<ReturnType<typeof exportTests>>('tests-export')
  emit(
    'notice',
    (result.directory ? '验收套件已导出 ' + result.count + ' 份用例 · ' + result.directory : '没有可导出的断言') +
      (result.skipped.length ? ' · 跳过无断言用例 ' + result.skipped.join('、') : ''),
  )
}
function switchTab(next: typeof tab.value) {
  void work(async () => {
    if (tab.value === '原始 JSON') await persist()
    if (next === '原始 JSON') raw.value = pretty(source.value)
    tab.value = next
  })
}
function edit(patch: Partial<LensScenarioStep>) {
  change(patchStep(source.value!, index.value, patch))
}
function assertion(key: keyof LensScenarioExpect, value: unknown) {
  change(patchAssertion(source.value!, index.value, key, value))
}
function add(kind: keyof typeof stepKinds) {
  const options = {
    say: { say: '' },
    move: { move: c.value?.locations[0]?.id ?? '' },
    interact: { interact: c.value?.interactions[0] ?? '' },
    activity: { activity: c.value?.activities[0]?.key ?? '', operation: 'start' },
    wait: { wait: true as const },
  }
  const steps = source.value!.steps.slice()
  steps.splice(++index.value, 0, options[kind])
  change({ ...source.value!, steps })
}
function shift(offset: number) {
  const steps = source.value!.steps.slice()
  const [removed] = steps.splice(index.value, 1)
  if (offset) steps.splice((index.value += offset), 0, removed!)
  index.value = Math.min(index.value, steps.length - 1)
  change({ ...source.value!, steps })
}
function setScene(key: string, value: string) {
  const scenes = { ...source.value!.start?.scenes, [key]: value }
  if (!value) delete scenes[key]
  change({ ...source.value!, start: { ...source.value!.start, scenes } })
}
function startStatus(actor: string, key: string, value?: WorldJsonValue) {
  change({ ...source.value!, start: editStartStatus(source.value!.start, actor, key, value) })
}
function skip(key: string, event: Event) {
  change({ ...source.value!, start: toggleSkip(source.value!.start, key, (event.target as HTMLInputElement).checked) })
}
const skipOptions = computed(() => {
  const activities = new Map(c.value?.activities.map(a => [a.key, a.title]))
  for (const key of source.value?.start?.skipAutoStart ?? [])
    if (!activities.has(key)) activities.set(key, '未找到活动')
  return [...activities].map(([key, title]) => ({ key, title }))
})
function updatePlan(i: number, plan?: LensNpcPlan) {
  const plans = queue.value.slice()
  plans.splice(i, 1, ...(plan ? [plan] : []))
  change({ ...source.value!, npcPlans: { ...source.value!.npcPlans, [actor.value]: plans } })
}
function addPlan() {
  const plans: Record<typeof planKind.value, LensNpcPlan> = {
    abstain: { kind: 'abstain' },
    say: { kind: 'say', text: '' },
    move: { kind: 'perform', move: '' },
    interact: { kind: 'perform', interact: '' },
  }
  updatePlan(queue.value.length, plans[planKind.value])
}
const channels = [
  { name: '角色感知', positive: 'knows', negative: 'doesNotKnow' },
  { name: '模型输入', positive: 'contextContains', negative: 'contextExcludes' },
  { name: '玩家面板', positive: 'panelsContain', negative: 'panelsExclude' },
] as const
type Channel = (typeof channels)[number]['positive' | 'negative']
function phrases(key: Channel) {
  const value = step.value?.expect?.[key]
  const list =
    key === 'panelsContain' || key === 'panelsExclude'
      ? step.value?.expect?.[key]
      : (value as LensScenarioExpect['knows'])?.[reader.value]
  return typeof list === 'string' ? [list] : (list ?? [])
}
function phrase(key: Channel, i: number, value?: string) {
  const list = phrases(key).slice()
  list.splice(i, 1, ...(value === undefined ? [] : [value]))
  if (key === 'panelsContain' || key === 'panelsExclude') assertion(key, list.length ? list : undefined)
  else {
    const map = { ...step.value?.expect?.[key] }
    if (list.length) map[reader.value] = list
    else delete map[reader.value]
    assertion(key, Object.keys(map).length ? map : undefined)
  }
}
let ready: Promise<void>
onMounted(() => {
  ready = work(load)
})
async function locate(key: string, position: number, issue?: TestAssertion, failure?: ValidationIssue) {
  await ready
  if (failure || result(key)?.report || book.value?.versioned?.some(r => r.id === key)) return debug(key, failure)
  if (debugging.value) {
    await lab.value?.flush()
    await leave()
  }
  const entry = book.value?.cases.find(row => row.id === key)
  if (!entry) {
    error.value = '用例已变化，请重新读取'
    return
  }
  select(entry, position)
  const target = assertionTarget(issue)
  if (target && c.value?.characters.some(r => r.id === target.characterId)) reader.value = target.characterId
  await nextTick()
  if (target && reader.value === target.characterId) {
    const inputs = document.querySelectorAll<HTMLInputElement>('.scenario .channels input')
    const match = Array.from(inputs).find(
      el => el.getAttribute('aria-label') === target.kind && el.value === target.phrase,
    )
    if (match) {
      match.focus()
      match.select()
      match.scrollIntoView({ block: 'nearest' })
    }
  }
  document.querySelector('.scenario-steps [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' })
}
defineExpose({
  dirty,
  flush,
  locate,
  debug,
  focusedLab: computed(() => !!lab.value?.maximized),
  focusedBar: computed(() => (lab.value?.maximized ? lab.value.labHeader : undefined)),
  restoreLayout() {
    if (lab.value) lab.value.maximized = false
  },
  temporaryInput: computed(() => debugging.value && !!lab.value?.dirty && !lab.value.caseDirty),
  scenario: computed(() => (debugging.value ? undefined : source.value)),
})
</script>
<template>
  <FrameLab
    v-if="debugging && book"
    ref="lab"
    :initial="book"
    :activity-names="activityNames"
    :file="initialFile"
    :failure="initialFailure"
    @leave="leave"
    @changed="emit('changed')"
    @export="work(deliver)"
  />
  <fieldset v-else class="scenario" :disabled="working">
    <div class="strip">
      <button @click="debug()" :disabled="!book">调试与录制</button>
      <button @click="open()" :disabled="!book">新建用例</button>
      <button :disabled="!dirty" @click="work(persist)">保存</button>
      <button v-if="dirty || error" @click="work(load)">放弃修改并重读</button>
      <button v-if="base" @click="work(remove)">删除</button>
      <button class="primary" :disabled="!source || testing" @click="emit('run', id)">运行当前</button>
      <button :disabled="testing" @click="emit('run')">运行全部</button>
      <button title="单独导出带断言的标准和旧版用例，以及验收清单" @click="work(deliver)">导出验收套件</button>
      <button :disabled="!source" title="沿用当前起点和 NPC 计划，不执行步骤" @click="emit('preview')">
        用此起点与计划试玩
      </button>
      <small v-if="dirty">未保存</small>
    </div>
    <p v-if="error || book?.warning" role="alert">{{ error || book?.warning }}</p>
    <div class="columns" :class="{ 'has-step': step }">
      <aside>
        <h3>标准用例 · {{ book?.versioned?.length ?? 0 }}</h3>
        <p>用「调试与录制」新建，或点选已有用例，在世界帧调试器里编辑、回放。可与外部 Agent 共用。</p>
        <p>这里显示最近一次运行校验的结果，单条路径的回放结果请看调试器。</p>
        <p>世界包不含测试。请另行导出验收套件，交付带断言的用例和清单。</p>
        <template v-if="book?.versioned?.length">
          <button
            v-for="row in book.versioned"
            :key="row.id"
            class="case"
            :title="row.scenario.title + ' · ' + row.id"
            @click="debug(row.id)"
          >
            <i :class="stale ? '' : result(row.id)?.status"></i>
            <span
              >{{ row.scenario.title }}<small>{{ verdict(row.id) }} · v1 · {{ row.id }}</small></span
            >
          </button>
        </template>
        <button v-if="book?.incompatible?.length" @click="debug()">
          待检查的文件 · {{ book.incompatible.length }}
        </button>
        <h3>旧版用例 · {{ book?.cases.length ?? 0 }}</h3>
        <p>「新建用例」使用旧版格式，可在这里编辑步骤与 NPC 计划。</p>
        <button
          v-for="entry in book?.cases"
          :key="entry.id"
          class="case"
          :title="entry.id"
          :aria-pressed="entry.id === id"
          @click="open(entry)"
        >
          <i :class="stale ? '' : result(entry.id)?.status"></i>
          <span
            >{{ entry.id === id ? source?.title : entry.scenario.title
            }}<small>{{ verdict(entry.id) }} · {{ entry.id }}</small></span
          >
        </button>
        <p v-if="source && !base">正在新建 · {{ id }}</p>
      </aside>
      <template v-if="source && c">
        <section>
          <nav class="studio-tabs">
            <button
              v-for="name in tabs"
              :key="name"
              :aria-current="tab === name ? 'page' : undefined"
              @click="switchTab(name)"
            >
              {{ name }}
            </button>
          </nav>
          <div v-if="tab === '原始 JSON'" class="raw">
            <p>切回表单时校验并保存。支持 action、fault、error 和完整起点。</p>
            <textarea aria-label="原始 JSON" spellcheck="false" v-model="raw" @input="emit('changed')" />
          </div>
          <template v-else>
            <div class="strip">
              <input v-if="!base" aria-label="用例 ID" v-model="id" @input="emit('changed')" /><input
                aria-label="用例标题"
                :value="source.title"
                @input="change({ ...source, title: input($event) })"
              />
            </div>
            <template v-if="tab === '步骤编辑'">
              <div class="strip">
                插入<button v-for="(name, kind) in stepKinds" :key="kind" @click="add(kind)">+ {{ name }}</button>
              </div>
              <p v-if="!hasChecks" class="no-checks">
                未设置检查项。可以先选一个角色，检查他能否听见玩家发言。没有检查项时，运行结果会显示“证据不足”。
              </p>
              <div class="scenario-steps">
                <button v-for="(row, i) in source.steps" :key="i" :aria-pressed="index === i" @click="index = i">
                  <small>{{ i + 1 }}</small
                  ><span>{{ stepLabel(row) }}</span
                  ><small>{{ Object.keys(row.expect ?? {}).length }} 类断言</small>
                </button>
              </div>
              <div class="strip">
                认知隔离<select aria-label="检查角色" v-model="reader">
                  <option v-for="a in namedOptions(c.characters)" :key="a.id" :value="a.id" :title="a.id">
                    {{ a.label }}
                  </option>
                </select>
              </div>
              <div v-if="step && 'say' in step && step.say.trim() && reader" class="strip add-checks">
                <span title="检查此步之后，该角色可感知的内容中是否包含这句原文。重复的台词可能在前面就已出现。"
                  >用这句发言检查</span
                >
                <button
                  :disabled="
                    phrases('knows').includes(step.say.trim()) || phrases('doesNotKnow').includes(step.say.trim())
                  "
                  @click="checkSpeech('knows')"
                >
                  应当听见
                </button>
                <button
                  :disabled="
                    phrases('knows').includes(step.say.trim()) || phrases('doesNotKnow').includes(step.say.trim())
                  "
                  @click="checkSpeech('doesNotKnow')"
                >
                  不应听见
                </button>
              </div>
              <div class="channels">
                <div v-for="group in channels" :key="group.name">
                  <h3>{{ group.name }}</h3>
                  <template v-for="key in [group.positive, group.negative]" :key="key">
                    <button :title="key" @click="phrase(key, phrases(key).length, '')">
                      + {{ key === group.positive ? '包含' : '不含' }}
                    </button>
                    <div class="line" v-for="(p, i) in phrases(key)" :key="i">
                      <input :aria-label="key" :value="p" @input="phrase(key, i, input($event))" /><button
                        title="移除"
                        @click="phrase(key, i)"
                      >
                        ×
                      </button>
                    </div>
                  </template>
                </div>
              </div>
            </template>
            <div class="settings" v-else-if="tab === '起点设置'">
              <h3>角色所在场景</h3>
              <label v-for="a in c.characters" :key="a.id"
                >{{ a.name
                }}<select :value="source.start?.scenes?.[a.id] ?? ''" @change="setScene(a.id, input($event))">
                  <option value="">包内开局</option>
                  <option v-for="s in sceneOptions" :key="s.id" :value="s.id" :title="s.id">{{ s.label }}</option>
                </select></label
              >
              <h3>起点状态覆盖</h3>
              <ScenarioStatus :key="id" mode="起点" :start="source.start" :candidates="c" @write="startStatus" />
              <h3>跳过自动启动</h3>
              <p v-if="!skipOptions.length">尚无可选活动。</p>
              <p v-else>仅在本用例中跳过勾选活动的自动启动，仍可手动开始。</p>
              <label v-for="a in skipOptions" :key="a.key" class="skip">
                <input
                  type="checkbox"
                  :checked="source.start?.skipAutoStart?.includes(a.key)"
                  @change="skip(a.key, $event)"
                />
                {{ a.title }} · {{ a.key }}
              </label>
            </div>
            <div v-else class="settings">
              <label
                >计划角色<select v-model="actor">
                  <option v-for="a in c.characters.filter(a => a.id !== c?.playerId)" :key="a.id" :value="a.id">
                    {{ a.name }} · {{ source.npcPlans?.[a.id]?.length ?? 0 }} 条
                  </option>
                </select></label
              >
              <p>按响应机会依次消费，队列用完后默认沉默。</p>
              <div class="line">
                <select v-model="planKind">
                  <option value="abstain">沉默</option>
                  <option value="say">发言</option>
                  <option value="move">行动 · 移动</option>
                  <option value="interact">行动 · 交互</option></select
                ><button :disabled="!actor" @click="addPlan">追加计划</button>
              </div>
              <template v-for="(plan, i) in queue" :key="i">
                <div class="line">
                  {{ i + 1 }}
                  <span v-if="plan.kind === 'abstain'">沉默</span>
                  <input
                    v-else-if="plan.kind === 'say'"
                    placeholder="台词"
                    :value="plan.text"
                    @input="updatePlan(i, { ...plan, text: input($event) })"
                  />
                  <input
                    v-else-if="'move' in plan"
                    list="scenario-places"
                    placeholder="移动地点"
                    :value="plan.move"
                    @input="updatePlan(i, { ...plan, move: input($event) })"
                  />
                  <template v-else-if="'interact' in plan"
                    ><input
                      list="scenario-operations"
                      placeholder="交互"
                      :value="plan.interact"
                      @input="updatePlan(i, { ...plan, interact: input($event) })" /><input
                      list="scenario-targets"
                      placeholder="可选目标"
                      :value="plan.target"
                      @input="updatePlan(i, { ...plan, target: input($event) || undefined } as LensNpcPlan)"
                  /></template>
                  <span v-else>原始行动 · {{ plan.action.actionType }}</span>
                  <button @click="updatePlan(i)">移除</button>
                </div>
                <ScenarioArguments
                  v-if="'interact' in plan"
                  :key="actor + '/' + plan.interact"
                  :action="plan"
                  :candidates="c"
                  @change="updatePlan(i, { ...plan, arguments: $event } as LensNpcPlan)"
                  @raw="switchTab('原始 JSON')"
                />
              </template>
            </div>
          </template>
        </section>
        <StudioSplitter v-if="step" panel="inspector" label="调整步骤检查器宽度" />
        <aside class="studio-inspector" v-if="step">
          <h3>步骤检查器 · {{ index + 1 }}</h3>
          <fieldset :disabled="tab === '原始 JSON'">
            <div class="line">
              <button :disabled="!index" @click="shift(-1)">上移</button
              ><button :disabled="index + 1 === source.steps.length" @click="shift(1)">下移</button
              ><button :disabled="source.steps.length === 1" @click="shift(0)">删除步骤</button>
            </div>
            <label
              >标识<input
                :value="step.id"
                placeholder="可选"
                @input="edit({ id: input($event) || undefined } as Partial<LensScenarioStep>)"
            /></label>
            <label v-if="'say' in step"
              >玩家发言<textarea :value="step.say" @input="edit({ say: input($event) })" />
            </label>
            <label v-else-if="'move' in step"
              >目的地点<input list="scenario-places" :value="step.move" @input="edit({ move: input($event) })"
            /></label>
            <template v-else-if="'interact' in step">
              <label
                >交互<input
                  list="scenario-operations"
                  :value="step.interact"
                  @input="edit({ interact: input($event) })"
              /></label>
              <label
                >目标<input
                  list="scenario-targets"
                  :value="step.target"
                  placeholder="可选"
                  @input="edit({ target: input($event) || undefined } as Partial<LensScenarioStep>)"
              /></label>
              <ScenarioArguments
                :key="step.interact"
                :action="step"
                :candidates="c"
                @change="edit({ arguments: $event } as Partial<LensScenarioStep>)"
                @raw="switchTab('原始 JSON')"
              />
            </template>
            <template v-else-if="'activity' in step">
              <label
                >活动<input
                  list="scenario-activities"
                  :value="step.activity"
                  @input="edit({ activity: input($event) })"
              /></label>
              <label
                >操作<input list="scenario-actions" :value="step.operation" @input="edit({ operation: input($event) })"
              /></label>
              <datalist id="scenario-actions">
                <option
                  v-for="op in c.activities.find(a => step && 'activity' in step && a.key === step.activity)
                    ?.operations"
                  :key="op"
                  :value="op"
                />
              </datalist>
              <ScenarioArguments
                v-if="step.operation !== 'start' || step.parameters"
                :key="step.activity + '/' + step.operation"
                :action="step"
                :candidates="c"
                @change="edit({ parameters: $event } as Partial<LensScenarioStep>)"
                @raw="switchTab('原始 JSON')"
              />
            </template>
            <p v-else>{{ stepLabel(step) }}</p>
            <p v-if="step.expect?.started && !('activity' in step && step.operation === 'start')">
              本步应自动开始「{{
                c.activities.find(a => a.key === step?.expect?.started)?.title ?? step.expect.started
              }}」。下一步可直接选择该活动的操作。
            </p>
            <ScenarioAssertions :key="id + '-' + index" :expect="step.expect ?? {}" :candidates="c" @set="assertion" />
          </fieldset>
          <h3 v-if="observed.length">{{ stale ? '已过期 · ' : '' }}断言记录</h3>
          <p v-for="a in observed" :key="a.assertionIndex" :class="{ warning: !a.ok }">
            {{ a.ok ? '通过' : a.missing ? '未验证' : '失败' }} · {{ describeAssertion(a, c.characters) }}
          </p>
        </aside>
        <datalist id="scenario-activities">
          <option v-for="a in c.activities" :key="a.key" :value="a.key">{{ a.title }}</option>
        </datalist>
        <datalist id="scenario-operations">
          <option
            v-for="key in new Set([
              ...c.interactions,
              ...c.activities.flatMap(a => a.operations.map(op => 'activity:' + op)),
            ])"
            :key="key"
            :value="key"
          />
        </datalist>
        <datalist id="scenario-places">
          <option v-for="a in c.locations" :key="a.id" :value="a.id">{{ a.name }}</option>
        </datalist>
        <datalist id="scenario-targets">
          <option v-for="a in [...c.items, ...c.characters, ...c.locations]" :key="a.id" :value="a.id">
            {{ a.name }}
          </option>
        </datalist>
      </template>
      <section class="no-tests" v-else>
        <p v-if="working">正在读取用例…</p>
        <template v-else>
          <h2>录制标准用例</h2>
          <p>从一次真实的玩家输入开始，逐帧查看世界变化和角色收到的消息。选好要检查的结果后，保存标准用例并回放。</p>
          <button class="primary" :disabled="!book" @click="debug()">进入世界帧调试器</button>
          <h3>用旧版表单验证一次开局</h3>
          <p>写一句玩家发言，选定能听见或不应听见它的角色，再运行用例。也可以把活动画布的推演路径保存为测试。</p>
          <button :disabled="!book" @click="open()">从发言开始</button>
        </template>
      </section>
    </div>
  </fieldset>
</template>
<style scoped>
fieldset {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.scenario {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.columns {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: clamp(145px, 16%, 240px) minmax(0, 1fr);
  column-gap: 2px;
  background: var(--gutter);
}
.columns.has-step {
  grid-template-columns: clamp(130px, 16%, 230px) minmax(0, 1fr) 5px min(var(--inspector-size, 320px), 42%);
}
.columns > section {
  container-type: inline-size;
}
.columns .strip {
  flex-wrap: wrap;
}
.no-checks {
  color: #ffd393;
  line-height: 1.6;
}
.no-tests {
  padding: 26px;
}
.no-tests h2 {
  font-size: 16px;
  font-weight: 600;
}
.no-tests h3 {
  margin-top: 2rem;
  background: none;
  padding-inline: 0;
}
.no-tests p {
  max-width: 39em;
  line-height: 1.7;
  padding: 10px 0 15px;
  color: var(--work-muted);
}
@container (max-width: 525px) {
  .columns .channels {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 700px) {
  .columns,
  .columns.has-step {
    display: flex;
    flex-direction: column;
    overflow: auto;
  }
  .columns > :is(aside, section) {
    flex: none;
    overflow: visible;
  }
  .columns > .studio-inspector {
    flex: none;
  }
}
.columns > aside,
.columns > section,
.columns > p {
  overflow: auto;
  min-width: 0;
  background: var(--panel);
  overflow-wrap: anywhere;
}
h3,
p,
.settings {
  padding: 7px 9px;
}
h3 {
  font-weight: 600;
  background: #303030;
  border-bottom: 1px solid var(--work-line);
}
.case,
.scenario-steps button {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  text-align: left;
}
.case span,
.scenario-steps span {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.case small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}
.case i {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #888;
}
.case i.failed {
  background: #e38172;
}
.case i.passed {
  background: #83bd92;
}
.case i.insufficient {
  background: #dcab60;
}
.scenario-steps {
  min-height: 72px;
  padding-bottom: 16px;
}
.line input,
.strip input {
  min-width: 0;
  flex: 1;
  width: 100%;
}
.channels {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.channels > div {
  padding: 4px;
  border-right: 1px solid var(--work-line);
}
.channels button,
.line {
  margin: 4px 0;
}
.settings label {
  display: grid;
  grid-template-columns: 30% minmax(0, 1fr);
  align-items: center;
  margin: 6px;
}
.settings label.skip {
  display: flex;
  gap: 8px;
  align-items: center;
}
.raw {
  height: calc(100% - 32px);
  display: flex;
  flex-direction: column;
  padding: 6px;
}
.raw textarea {
  flex: 1;
  font-family: var(--work-mono);
  resize: none;
}
</style>
