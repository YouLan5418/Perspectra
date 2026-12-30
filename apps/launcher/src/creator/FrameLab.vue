<script setup lang="ts">
import { computed, onMounted, ref, nextTick } from 'vue'
import {
  FlaskConical,
  RefreshCw,
  BookOpenCheck,
  SlidersHorizontal,
  History,
  FileText,
  CircleDot,
  FolderOpen,
  Maximize2,
  Minimize2,
  FileSearch,
} from '@lucide/vue'
import type { RunRef, DebugStop } from '@perspectra/sdk/debug'
import { samePack, type TestBook } from './scenario-model.ts'
import { useFrameLab } from './use-frame-lab.ts'
import {
  actor,
  point,
  pretty,
  locateStep,
  states,
  describe,
  checkpointLabel,
  playerRecap,
  textValue,
  type Connection,
  type FrameActivityNames,
  type ValidationIssue,
} from './frame-model.ts'
import type { CaseReply, CaseExpectedFailure } from '@perspectra/sdk/debug'
import { provideFrameEdits } from './frame-edit-state.ts'
import FrameReply from './FrameReply.vue'
import FramePlayer from './FramePlayer.vue'
import FrameCase from './FrameCase.vue'
import FrameTimeline from './FrameTimeline.vue'
const props = defineProps<{
  activityNames?: FrameActivityNames | undefined
  initial: TestBook
  file?: string | undefined
  failure?: ValidationIssue | undefined
}>()
const emit = defineEmits<{ changed: []; leave: []; export: [] }>()
const lab = useFrameLab(props.initial, () => emit('changed'))
const {
  book,
  cap,
  instances,
  status,
  issues,
  notice,
  working,
  stale,
  trace,
  report,
  debugRole,
  deliveries,
  candidates,
  canWait,
  actorStep,
  tools,
  connection,
  doc,
  id,
  base,
  selection,
  route,
  mode,
  raw,
  snapshots,
  snapshotIndex,
  snapshot,
  dirty,
  matched,
  currentRun,
  binding,
  requests,
  manual,
  ready,
  work: run,
} = lab
const pending = provideFrameEdits()
const unsaved = computed(() => !!pending.value || dirty.value)
const work = async (fn: Parameters<typeof run>[0], forCurrentInput = false) => {
  if (pending.value && !(forCurrentInput && pending.value.kind === 'live')) {
    pending.value.focus()
    return
  }
  await run(fn)
}
async function flush() {
  if (pending.value) {
    pending.value.focus()
    throw new Error(pending.value.message)
  }
  await lab.flush()
}
const comparable = computed(() => {
  const t = trace.value
  const start = doc.value?.start
  const from = start && 'snapshot' in start ? start.snapshot : undefined
  return !awaitingTrace.value && !!binding.value && t?.route === route.value && t.fromSnapshot?.digest === from?.digest
})
const permission = ref<Connection['access']>('read'),
  title = ref('新路径录制'),
  mind = ref<'' | 'reflect' | 'move-habits'>('')
const player = ref<InstanceType<typeof FramePlayer>>()
const liveReply = ref<InstanceType<typeof FrameReply>>()
async function freshRecording(fromStart: boolean) {
  const before = status.value?.handle.instance
  await work(() =>
    fromStart && doc.value ? lab.fresh(doc.value.title, true) : lab.fresh(title.value, false, mind.value || undefined),
  )
  if (!status.value || status.value.handle.instance === before || issues.value) return
  await nextTick()
  player.value?.focusInput()
}
const c = computed(() => book.value.candidates)
// An older live instance can outlast a full content edit. Its handles and
// observed labels belong to that run. Never resolve old ids in a new book.
const observed = computed<TestBook['candidates']>(() => {
  const live = status.value
  if (!live || currentRun.value) return c.value
  type Actor = TestBook['candidates']['characters'][number]['id']
  return {
    characters: (live.actors ?? []).map(id => ({ id: id as Actor, name: id })),
    playerId: live.playerId as Actor | undefined,
    locations: [],
    items: [],
    scenes: [],
    statuses: [],
    knowledge: [],
    toolLabels: [],
    plugins: [],
    activities: [],
    interactionParameters: [],
    interactions: [],
    publicKeys: [],
    characterKeys: [],
  }
})
function refresh() {
  return work(
    () =>
      lab.refresh(() => {
        if (pending.value?.kind !== 'live') return true
        const field = player.value ? '玩家输入' : '角色回复'
        return window.confirm(
          '另一端已推进或关闭实例。放弃未提交的' + field + '并刷新吗？取消会保留文字和参数，旧内容不会自动发送。',
        )
      }),
    true,
  )
}
const recap = computed(() =>
  playerRecap(
    debugRole.value === 'test-author' ? (trace.value?.deliveries ?? []) : deliveries.value,
    status.value?.playerId,
    debugRole.value,
  ),
)
// During strict replay each round returns live status, but evidence is read only once at the end.
const awaitingTrace = computed(() => {
  const active = status.value
  return (
    active?.policy === 'strict' &&
    active.handle.instance === trace.value?.runId &&
    active.lastEntry > trace.value.entries.length
  )
})
const editingStep = computed(() => (selection.value && binding.value ? lab.observedStep(selection.value) : undefined))
const count = computed(() => trace.value?.entries.filter(e => e.kind === 'round' && e.edge === 'drained').length ?? 0)
const canAdvance = computed(
  () =>
    !!status.value &&
    !stale.value &&
    (!!status.value.nextStepId || !status.value.drained) &&
    !['terminated', 'failed', 'running', 'freezing', 'needs-input'].includes(status.value.state),
)
const stepHint = computed(() => {
  if (stale.value) return '先刷新实例。'
  if (canAdvance.value) return ''
  if (status.value?.state === 'needs-input') return '先提交角色回复。'
  if (status.value?.drained && !status.value.nextStepId && status.value.policy === 'interactive')
    return '先提交玩家输入。'
  return '请核对当前实例状态。'
})
const replayHint = computed(() => {
  if (pending.value) return '先处理未提交的表单。'
  if (!matched.value) return '先核对并更新绑定。'
  return dirty.value ? '有修改，回放前先保存用例。' : '用例未修改，回放不写文件。'
})
const checkpointHint = computed(() => (ready.value ? '' : '需先结束回合并处理待答。'))
const aim = ref('')
async function stepTo(to: DebugStop) {
  const target = await lab.advance(to)
  if (target && debugRole.value === 'test-author') {
    await nextTick()
    timeline.value?.land(target)
  }
}
const decision = (edge: 'before' | 'after') =>
  work(() => stepTo({ unit: 'decision', edge, ...(aim.value ? { actorId: aim.value } : {}) }))
function answer(reply: CaseReply, expectedFailure?: CaseExpectedFailure) {
  const pending = actorStep.value
  if (!pending || pending.pointRef !== tools.value?.pointRef) return
  return work(
    () =>
      lab.submit({ kind: 'stub', pending, reply, ...(expectedFailure ? { intent: 'negative', expectedFailure } : {}) }),
    true,
  )
}
const attach = (id: string) => {
  const row = instances.value.find(i => i.status.handle.instance === id)
  if (row) void work(() => lab.selectInstance(row.status.handle))
}
const timeline = ref<InstanceType<typeof FrameTimeline>>()
function review(observed: RunRef) {
  const key = lab.fileStep(observed)
  if (binding.value && !pending.value && mode.value === 'case' && doc.value && locateStep(doc.value, key))
    selection.value = key
}
const choose = (key: RunRef) => {
  const target = lab.observedStep(key)
  if (target) timeline.value?.focus(target)
  lab.selectStep(key)
}
function download(file: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([pretty(value) + '\n'], { type: 'application/json' }))
  const a = document.createElement('a')
  a.download = file + '.json'
  a.href = url
  a.click()
  notice.value = '已向浏览器请求下载 ' + a.download + '，请在下载列表核对。'
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
async function leave() {
  try {
    await flush()
    emit('leave')
  } catch {
    /* The editor keeps the draft on conflicts. */
  }
}
const maximized = ref(false)
const labHeader = ref<HTMLElement>()
const liveSource = computed(() => {
  const run = trace.value
  if (!run || run.runId !== status.value?.handle.instance || awaitingTrace.value) return
  return '实测实例 ' + run.runId.slice(0, 6) + ' · ' + (run.route === 'main' ? '主线' : '分支 ' + run.route)
})
const workspace = ref<HTMLDivElement>()
// On small screens move only the outer work area. The history and detail
// have their own reading positions, independent of the session stop point.
function jumpTo(section: 'files' | 'live' | 'history' | 'detail') {
  const outer = workspace.value
  const panel =
    section === 'detail'
      ? timeline.value?.readerPanel
      : outer?.querySelector<HTMLElement>('[data-pane="' + section + '"]')
  if (!outer || !panel) return
  outer.scrollBy({ top: panel.getBoundingClientRect().top - outer.getBoundingClientRect().top, behavior: 'instant' })
  panel.focus({ preventScroll: true })
}
const reviewBinding = ref<HTMLButtonElement>()
const outdated = computed(() =>
  cap.value?.project
    ? book.value.versioned.filter(file => !samePack(file.scenario.pack, cap.value?.project?.pack))
    : [],
)
const nextFile = computed(() => outdated.value.find(other => other.id !== id.value))
async function revealBinding(file?: string) {
  await nextTick()
  if (file === id.value && !pending.value && !issues.value && reviewBinding.value) {
    reviewBinding.value.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reviewBinding.value.focus({ preventScroll: true })
  }
}
async function open(file?: string, failure?: ValidationIssue) {
  await work(() => (file ? lab.open(file, false, failure) : lab.refresh()))
  if (failure) await revealBinding(file)
}
function reviewNext() {
  const target = nextFile.value
  if (target && !unsaved.value && !working.value)
    return open(target.id, {
      id: target.id,
      base: target.base,
      route: 'main',
      summary: '正在核对 ' + target.id + ' · 此文件的绑定与当前作品不同。',
    })
}
onMounted(async () => {
  await work(() => lab.boot(props.file, props.failure))
  if (props.failure) await revealBinding(props.file)
})
defineExpose({
  maximized,
  labHeader,
  dirty: unsaved,
  flush,
  open,
  caseDirty: dirty,
  catalogue: book,
  currentPack: computed(() => cap.value?.project?.pack),
})
</script>
<template>
  <section class="frame-lab" aria-label="世界帧调试器" :aria-busy="working">
    <header ref="labHeader" class="rail">
      <strong class="brand"><FlaskConical aria-hidden="true" :size="17" />世界帧调试器</strong>
      <span class="tag">隔离实例 · 桩模型</span>
      <button
        :aria-pressed="maximized"
        :data-help="
          maximized
            ? '显示工作区、主菜单和底部面板，保留选中记录。也可按 Escape。'
            : '临时收起编辑器导航和底部面板，给记录和回复留出更多空间。'
        "
        @click="maximized = !maximized"
      >
        <component :is="maximized ? Minimize2 : Maximize2" aria-hidden="true" :size="14" />
        {{ maximized ? '还原布局' : '专注调试' }}
      </button>
      <button data-help="读取共享实例和用例文件的最新状态，不会重发未提交的输入。" :disabled="working" @click="refresh">
        <RefreshCw aria-hidden="true" :size="14" /> 刷新实例
      </button>
      <select
        v-if="instances.length"
        :disabled="working || !!pending"
        aria-label="切换测试实例"
        data-help="回到本机正在保留的录制或回放。已有实例仍使用启动时的作品版本。"
        :value="status?.handle.instance ?? ''"
        @change="attach(textValue($event))"
      >
        <option v-if="!status" disabled value="">另选运行实例</option>
        <option v-for="r in instances" :key="r.status.handle.instance" :value="r.status.handle.instance">
          {{ r.status.handle.instance.slice(0, 6) }} ·
          {{
            r.status.policy === 'strict'
              ? r.status.state === 'settled' && r.status.drained && !r.status.nextStepId
                ? '回放结束'
                : '回放'
              : '录制'
          }}
          · {{ r.title }} · {{ r.status.handle.branch }} · {{ states[r.status.state] }}
        </option>
      </select>
      <span
        v-if="instances.length"
        class="tag"
        aria-label="测试实例用量"
        :class="{ nearbyLimit: instances.length >= book.sessionLimit - 1 }"
        tabindex="0"
        :data-help="
          (instances.length >= book.sessionLimit ? '实例已满。' : '') +
          '回放结束仍保留实例和轨迹。可先下载报告，再选择不再使用的实例关闭。如有其他客户端，点刷新实例核对用量。'
        "
        >{{ instances.length }} / {{ book.sessionLimit }} 个实例</span
      >
      <button
        v-if="status"
        :disabled="!!pending || working"
        @click="work(() => lab.manage('stop'))"
        data-help="关闭后无法在此实例继续。先生成并保存用例，供外部 Agent 和编辑器重放。"
      >
        关闭此实例
      </button>
      <span v-if="status" class="running-summary" :data-phase="status.state"
        ><CircleDot :size="13" aria-hidden="true" />{{ states[status.state] }} · 事件 {{ status.handle.headSeq }} · 修订
        {{ status.handle.revision }}</span
      >
      <span class="spacer"></span>
      <button
        v-if="working && status"
        data-help="请宿主在安全边界暂停，已提交的事实会保留。"
        @click="lab.interrupt('freeze')"
      >
        请求冻结
      </button>
      <button :disabled="working" @click="leave" data-help="返回工作台测试页。离开前会核对未保存的修改，实例仍保留。">
        <FolderOpen aria-hidden="true" :size="15" /> 返回用例列表
      </button>
    </header>
    <p v-if="pending && (!issues || pending.kind !== 'live')" class="note unsaved" role="status">
      {{ pending.message }} <button v-if="pending.kind !== 'live'" @click="pending.focus()">定位未应用的修改</button>
    </p>
    <p v-else-if="issues" class="warning" role="alert">
      {{ issues }}
      <button v-if="stale" :disabled="working" @click="refresh">重新获取当前请求</button>
      <span v-if="stale">同一请求会保留表单。请求已结束时，放弃未提交的内容前会请你确认。</span>
      <button
        v-if="stale && pending?.kind === 'live' && player"
        :disabled="working"
        @click="player?.discardLocalInput()"
      >
        放弃过期的玩家输入
      </button>
      <button v-else-if="stale && pending?.kind === 'live'" :disabled="working" @click="liveReply?.discardLocalReply()">
        放弃过期的本地回复
      </button>
    </p>
    <p
      v-else
      role="status"
      :class="
        status?.state === 'failed' ||
        (report?.status === 'failed' && notice?.startsWith('已复验')) ||
        (!status && notice?.startsWith('校验'))
          ? 'warning'
          : 'note'
      "
    >
      {{
        working
          ? '正在核对测试世界…'
          : notice ||
            (status
              ? '切换视角可核对每名角色实际收到的内容。'
              : '先选左侧用例或新建录制。回看时可按步骤定位角色请求与知识投递。')
      }}
    </p>
    <nav class="lab-nav" aria-label="调试区域">
      <button @click="jumpTo('files')"><BookOpenCheck aria-hidden="true" :size="15" />用例</button>
      <button @click="jumpTo('live')"><SlidersHorizontal aria-hidden="true" :size="15" />推进与回复</button>
      <button @click="jumpTo('history')"><History aria-hidden="true" :size="15" />历史</button>
      <button
        class="open-detail"
        v-if="debugRole === 'test-author' && timeline?.readerPanel"
        @click="jumpTo('detail')"
        data-help="移动到当前记录的详情，保留列表的阅读位置。"
      >
        <FileSearch aria-hidden="true" :size="15" />详情
      </button>
    </nav>
    <div ref="workspace" class="layout">
      <fieldset :disabled="working" class="column" data-pane="files" tabindex="-1" aria-label="用例编辑">
        <h3 class="panel-title">
          <BookOpenCheck aria-hidden="true" :size="17" />标准用例 <span class="badge">v1</span>
        </h3>
        <select
          :disabled="!!pending"
          aria-label="打开标准用例"
          data-help="打开工程内与 CLI 共用的测试文件。要执行这条路径，请选「保存并回放」。"
          :value="base ? id : ''"
          @change="open(textValue($event))"
        >
          <option value="" disabled>选择工程中的用例 · {{ book.versioned.length }}</option>
          <option v-for="row in book.versioned" :key="row.id" :value="row.id">
            {{ row.scenario.title }} · {{ row.id }}
          </option>
        </select>
        <details v-for="row in book.incompatible" :key="row.id">
          <summary>{{ row.id }} · 仅保留原稿</summary>
          <p role="alert" v-for="d in row.diagnostics" :key="d.pointer">{{ describe(d) }}</p>
          <pre>{{ row.source }}</pre>
        </details>
        <template v-if="doc">
          <div class="rail">
            <button
              class="primary"
              :disabled="!!pending"
              :data-help="
                pending ? '先处理未提交的表单。' : '把当前用例写入工程测试文件。不会运行测试，也不会保存现场实例。'
              "
              @click="work(() => lab.save())"
            >
              保存标准用例
            </button>
            <button data-help="新建一份测试文件，保留原用例。" @click="work(() => lab.save(true))">另存</button>
            <button
              :data-help="
                mode === 'source'
                  ? '核对原文并返回表单，保存后才替换文件。'
                  : '以公开协议 JSON 编辑当前用例，返回表单前会校验。'
              "
              @click="work(lab.textEdit)"
            >
              {{ mode === 'source' ? '应用原文' : '编辑原文' }}
            </button>
          </div>
          <p v-if="dirty" class="unsaved">有未保存修改</p>
          <small v-if="base" class="case-name"
            ><FileText aria-hidden="true" :size="13" /><span>creator-tests/{{ id }}.json</span></small
          >
          <label v-else>文件名<input aria-label="用例文件名" v-model="id" /></label>
          <div v-if="outdated.length" class="review-queue">
            <span>已保存用例中有 {{ outdated.length }} 份绑定待核对</span>
            <button
              v-if="nextFile"
              :disabled="unsaved"
              :data-help="unsaved ? '请先保存或放弃当前修改。' : '仅打开下一份用例供核对，不写入文件，也不接管旧实例。'"
              @click="reviewNext"
            >
              核对下一份 · {{ nextFile.id }}
            </button>
          </div>
          <div v-if="!matched" class="warning">
            用例与当前发布内容或引擎不同。核对原文后再更新。
            <button
              ref="reviewBinding"
              :disabled="!!pending"
              data-help="按当前作品版本核对引用，保存时才改文件。旧实例不会更新，请重新回放。"
              @click="work(lab.rebind)"
            >
              核对并更新绑定
            </button>
          </div>
          <div class="replay">
            <label
              >回放路径<select
                aria-label="回放路径"
                data-help="只更改将要执行的路径。分支从共同前缀开始，已显示的结果属于上一次运行。"
                :disabled="!!pending"
                :value="route"
                @change="lab.selectRoute(textValue($event))"
              >
                <option value="main">主线</option>
                <option v-for="b in doc.branches" :key="b.id" :value="b.id">{{ b.id }} · 从 {{ b.after }} 分叉</option>
              </select></label
            >
            <div class="rail">
              <button
                :disabled="!matched"
                :data-help="'从所选路径的起点手动推进严格回放。' + replayHint"
                @click="work(() => lab.replay())"
              >
                载入起点
              </button>
              <button
                class="primary"
                :disabled="!matched"
                :data-help="'在新实例严格回放所选路径并核对预期。' + replayHint"
                @click="work(() => lab.replay(true))"
              >
                保存并回放
              </button>
              <button
                v-if="trace?.normalizedDigest && comparable"
                :disabled="!matched"
                :data-help="'在新实例回放，并比较两次规范化轨迹。' + replayHint"
                @click="work(() => lab.replay(true, true))"
              >
                对比重放
              </button>
            </div>
            <small class="save-plan">{{ replayHint }}</small>
          </div>
          <template v-if="mode === 'source'">
            <textarea
              class="source"
              aria-label="标准用例 JSON"
              spellcheck="false"
              v-model="raw"
              rows="23"
              @input="emit('changed')"
            ></textarea>
            <button
              @click="
                work(async () => {
                  await lab.validate()
                  notice = '已通过结构与实际引用检查。'
                })
              "
            >
              校验原文
            </button>
          </template>
          <FrameCase
            v-else
            :key="base ? id : 'draft'"
            :doc="doc"
            :selection="selection"
            :c="c"
            :activity-names="activityNames"
            :prepared-windows="requests"
            @edit="lab.edit"
            @select="choose"
            @mark="item => work(() => lab.mark(item))"
            @raw="work(lab.textEdit)"
          />
          <details>
            <summary>文件与启动信息</summary>
            <p>随机种子 {{ doc.determinism.seed }} · {{ doc.determinism.clock.epochUtc }}</p>
            <pre>{{ pretty({ pack: doc.pack, start: doc.start, budget: doc.budget }) }}</pre>
            <button data-help="保留此用例的起点、反思设置和随机条件，另开交互录制。" @click="freshRecording(true)">
              沿用起点录制
            </button>
            <button v-if="base" @click="work(() => lab.open(id, true))">放弃修改并重读</button>
            <button
              :disabled="!!pending"
              data-help="导出工程内的测试用例，与供游玩的世界包分开保存。"
              @click="emit('export')"
            >
              导出验收套件
            </button>
          </details>
        </template>
        <template v-else>
          <p>从实时菜单开始，或打开外部 Agent 写入的文件。无需复制粘贴脚本。</p>
          <button v-for="row in book.versioned" class="row" :key="row.id" @click="open(row.id)">
            {{ row.scenario.title
            }}<small>{{ row.scenario.steps.length }} 步 · {{ row.scenario.branches?.length ?? 0 }} 条分支</small>
          </button>
          <p>录制完成后，把真实输入与桩回复转成用例，再从右侧选择需要保证的结果。</p>
        </template>
        <details>
          <summary data-help="让本机外部 Agent 使用同一个测试实例。只授权给可信客户端。">
            与本机 Agent 共用实例 {{ connection ? '· 已连接' : '' }}
          </summary>
          <p>只为本机受信任的创作者开启。读取权限包含完整测试记录和角色私密上下文。</p>
          <template v-if="connection">
            <p>
              服务名 <code>{{ connection.service }}</code> · {{ connection.access }}
            </p>
            <pre>worldpack debug request --service {{ connection.service }} --json</pre>
            <button @click="work(() => lab.access())">断开 Agent</button>
          </template>
          <template v-else>
            <select v-model="permission" aria-label="Agent 权限">
              <option value="read">只读记录</option>
              <option value="operate">可操控实例</option>
              <option value="edit">可操控及保存用例</option>
            </select>
            <button @click="work(() => lab.access(permission))">开启本机连接</button>
          </template>
        </details>
      </fieldset>
      <fieldset
        class="column live-column"
        data-pane="live"
        :class="{ recording: status?.policy === 'interactive' }"
        tabindex="-1"
        aria-label="现场控制"
        :disabled="working || stale"
      >
        <div class="live-head">
          <h3 class="panel-title">
            <SlidersHorizontal aria-hidden="true" :size="17" />现场控制
            <span v-if="status" class="badge">{{ status.policy === 'strict' ? '严格回放' : '交互录制' }}</span>
          </h3>
          <div v-if="status" class="live-controls" role="group" aria-label="单步推进">
            <div class="controls">
              <button
                v-if="cap?.liveUnits.includes('frame')"
                :disabled="!canAdvance"
                class="primary"
                :data-help="'推进到下一笔世界提交。一帧可含多个事件，遇到待答先暂停。' + stepHint"
                @click="work(() => stepTo({ unit: 'frame' }))"
              >
                下一世界帧
              </button>
              <button
                :disabled="!canAdvance"
                :data-help="'推进到当前回合结束，角色决策待答时先暂停。' + stepHint"
                @click="work(() => stepTo({ unit: 'round' }))"
              >
                下一回合
              </button>
              <button
                :disabled="status.frozen || !ready"
                :data-help="status.frozen ? '实例已冻结。' : '暂停当前测试实例，保留提交和轨迹。' + checkpointHint"
                @click="work(() => lab.manage('freeze'))"
              >
                冻结
              </button>
            </div>
            <div v-if="cap?.liveUnits.includes('decision')" class="controls decisions">
              <select
                v-model="aim"
                aria-label="跟踪角色决策"
                data-help="选择要停下查看的角色，不改变系统调度和提交顺序。"
              >
                <option value="">下一个角色</option>
                <option v-for="id in status.actors?.filter(v => v !== status?.playerId)" :key="id" :value="id">
                  {{ actor(observed, id) }}
                </option>
              </select>
              <button
                :disabled="!canAdvance"
                :data-help="'在目标角色决策前停下，查看实际请求和可用工具。' + stepHint"
                @click="decision('before')"
              >
                决策前
              </button>
              <button
                :disabled="!canAdvance"
                :data-help="'到角色决策后的回填位置，核对每个调用的实际结果。' + stepHint"
                @click="decision('after')"
              >
                决策后
              </button>
            </div>
            <p v-if="status.nextStepId">
              {{ status.drained ? '下一步' : '执行中' }} · {{ status.nextStepId }}
              <span v-if="status.queued">· 已确认，等待推进</span>
            </p>
          </div>
        </div>
        <template v-if="status">
          <p v-if="awaitingTrace">
            严格回放 · 已取得 {{ status.lastEntry }} 条记录 · 虚拟时间 {{ status.virtualMs }} ms
          </p>
          <p v-else class="progress">
            {{ trace?.fromSnapshot ? '本次新增' : '已完成' }} {{ count }} 回合 · 虚拟时间 {{ status.virtualMs }} ms
            <span v-if="status.mind"> · {{ status.mind === 'reflect' ? '反思草案' : '反思和自动移动' }}</span>
          </p>
          <small v-if="recap && !awaitingTrace" class="recap">上个完整回合 · 玩家所见<br />{{ recap }}</small>
          <template v-if="status.pending.length && actorStep">
            <select
              v-if="status.pending.length > 1"
              aria-label="待答角色"
              :disabled="!!pending"
              :value="actorStep.at.actorId"
              @change="work(() => lab.windowFor(textValue($event)))"
            >
              <option v-for="p in status.pending" :key="p.pointRef" :value="p.at.actorId">
                {{ actor(observed, p.at.actorId) }} · {{ point(p.at) }}
              </option>
            </select>
            <FrameReply
              v-if="tools?.pointRef === actorStep.pointRef"
              ref="liveReply"
              :key="status.handle.instance + '/' + actorStep.pointRef + '/' + actorStep.schemaDigest"
              :request="tools.request"
              :failures="cap?.failureEffects?.stub"
              :c="observed"
              :strict="status.policy === 'strict'"
              @apply="answer"
            />
          </template>
          <FramePlayer
            v-if="manual"
            ref="player"
            :key="status.handle.instance + '/' + count"
            :c="observed"
            :candidates="candidates"
            :can-wait="canWait"
            :failures="cap?.failureEffects?.player"
            :count="count"
            :used="status.recordedIds"
            @submit="
              (proposal, advance, playerOption) =>
                work(async () => {
                  await lab.submit(proposal, playerOption)
                  if (advance) await lab.advance({ unit: 'round' })
                }, true)
            "
          />
          <p v-else-if="status.state === 'failed'">本次未完整执行。请检查时间线和已提交的世界帧，再从起点回放。</p>
          <p v-else-if="status.drained && !status.nextStepId && status.policy === 'strict'">
            本路径已结束。可从静止点分叉，尝试不同的操作。
          </p>
          <p v-if="count && status.nextStepId && ready">生成用例只会保留已完成的回合，尚未执行的步骤仍在原文件中。</p>
          <p v-if="trace?.fromSnapshot" class="note">
            快照续录 · {{ checkpointLabel(trace.fromSnapshot) }} · 新增 {{ count }} 回合。左侧用例需另行保存。
          </p>
          <button
            v-if="
              trace?.fromSnapshot &&
              count &&
              doc &&
              mode === 'case' &&
              status.policy === 'interactive' &&
              !binding?.registeredBranch
            "
            :disabled="!manual || !matched || !currentRun || stale"
            class="primary"
            :data-help="
              !currentRun || !matched
                ? '请核对作品版本，从当前用例重新回放。'
                : '保留原路线，把快照后的新回合加入当前用例，保存后可重放。' + checkpointHint
            "
            @click="work(lab.recordBranch)"
          >
            把续录加入当前用例为分支
          </button>
          <button
            v-if="count"
            :disabled="!ready || stale"
            :data-help="'把已结束回合的输入和桩回复转成草稿。需要另加断言并保存。' + checkpointHint"
            @click="work(lab.record)"
          >
            从实测生成用例
          </button>
          <small v-if="count && status.policy === 'interactive'"
            >关闭实例或退出调试服务前，请生成并保存标准用例。保存作品不会自动保存现场录制。</small
          >
          <details>
            <summary data-help="在回合结束时保留进度，另开一条路线。原实例可继续查看。">快照、分叉与关闭</summary>
            <p>
              在回合结束、没有待答时保存。恢复会另开实例。走完另一种结局后，可以将新增回合录为分支，或另存完整用例。
            </p>
            <div class="rail">
              <button
                :disabled="!ready"
                :data-help="'保存回合结束时的本机恢复点，不会写入正式存档。' + checkpointHint"
                @click="work(() => lab.manage('snapshot.save'))"
              >
                保存快照
              </button>
              <button
                :disabled="!ready"
                :data-help="'从当前进度打开新实例，保留原实例。' + checkpointHint"
                @click="work(() => lab.manage('fork'))"
              >
                从此处分叉
              </button>
            </div>
            <template v-if="snapshots.length">
              <select v-model.number="snapshotIndex" aria-label="恢复点">
                <option v-for="(s, i) in snapshots" :key="s.digest" :value="i">{{ checkpointLabel(s) }}</option>
              </select>
              <button
                :disabled="!snapshot || !ready"
                :data-help="!snapshot ? '先选择本机恢复点。' : '从所选快照另开实例，保留已有分支。' + checkpointHint"
                @click="work(() => lab.manage('snapshot.load'))"
              >
                恢复到新实例
              </button>
            </template>
          </details>
          <details v-if="trace && report && !awaitingTrace">
            <summary data-help="下载本次结果和执行证据。重放需要另存标准用例，分享前请检查私密内容。">
              保存报告与实际轨迹
            </summary>
            <p>包含作者可见的私密剧情与角色请求。分享前请自行检查。</p>
            <button @click="download('report-' + report.runId, report)">下载报告</button>
            <button @click="download('trace-' + trace.runId, trace)">下载轨迹</button>
            <pre>{{
              pretty({ base: trace.base, handle: status.handle, spent: report.spent, summary: trace.normalizedDigest })
            }}</pre>
          </details>
        </template>
        <template v-else>
          <h4>从哪里开始</h4>
          <p>用「新建录制」开一份独立测试世界，也可在左侧打开标准用例，从「载入起点」逐步复验。</p>
          <p>现场录制是临时的。回合结束后点「从实测生成用例」，再点「保存标准用例」，才能随作品带走。</p>
          <p>世界帧对应一笔正式提交。一次输入可能产生多帧，也可能没有提交。角色决策前后可查看当时的请求与回填。</p>
        </template>
        <h3 class="new-run">{{ status ? '另开独立录制' : '现场调试' }}</h3>
        <label
          >新录制的反思与习惯
          <select
            aria-label="新录制的反思与习惯"
            data-help="只影响新实例。测试习惯自动执行时，需要授权反思和习惯移动。"
            v-model="mind"
          >
            <option value="">只模拟角色行动</option>
            <option value="reflect">开启反思 · 只学习草案</option>
            <option value="move-habits">开启反思 · 允许习惯移动</option>
          </select>
        </label>
        <small v-if="status?.mind && status.mind !== mind" class="mode-alert"
          >当前实例已开启{{
            status.mind === 'reflect' ? '反思草案' : '反思和自动移动'
          }}。新录制只按上方选择授权。</small
        >
        <div class="rail">
          <input v-model="title" aria-label="录制名称" placeholder="测试路径名称" /><button
            class="primary"
            :disabled="!title.trim() || !cap?.project"
            :data-help="
              !title.trim()
                ? '先填写录制名称。'
                : !cap?.project
                  ? '正在取得作品信息。'
                  : '新建隔离测试实例。现场进度是临时的，生成用例后需另行保存。'
            "
            @click="freshRecording(false)"
          >
            新建录制
          </button>
        </div>
        <p v-if="cap && !status">
          本次可现场推进
          {{ cap.liveUnits.map(u => ({ frame: '世界帧', decision: '角色决策', round: '回合' })[u]).join('、') }}。
        </p>
        <p v-if="mind">
          先在「反思与习惯」设置触发条件。用玩家输入积累证据，出现反思窗口时选取本人观察。测试授权仅作用于新建实例。
        </p>
      </fieldset>
      <div class="column evidence" tabindex="-1" data-pane="history" role="region" aria-label="执行记录">
        <p v-if="awaitingTrace" role="status">
          {{
            working
              ? '回放进行中。停止后显示完整轨迹和本次检查结果。'
              : '当前进度还有记录未读取。请刷新实例，核对已提交内容。'
          }}
        </p>
        <div
          v-else-if="liveSource && debugRole !== 'test-author'"
          aria-label="实测实例"
          role="status"
          class="run-origin"
          :class="{ mismatch: lab.evaluation.value?.reason }"
        >
          <span>{{ liveSource }}</span>
          <strong v-if="lab.evaluation.value?.reason">{{ lab.evaluation.value.reason }}</strong>
        </div>
        <FrameTimeline
          v-if="!awaitingTrace"
          ref="timeline"
          :session="status"
          :editing-step="editingStep"
          :activity-names="currentRun ? activityNames : undefined"
          :previous-pack="!currentRun"
          @review="review"
          :c="observed"
          :trace="trace"
          :report="report"
          :evaluation="lab.evaluation.value"
          :run-label="liveSource"
          :role="debugRole"
          :cannot-switch="working || (!!pending && pending.kind !== 'live')"
          :deliveries="deliveries"
          :allow-mark="!!ready && !stale && !!count && !working && !pending && currentRun && (!doc || !!binding)"
          @mark="item => work(() => lab.markObserved(item))"
          @inspect="
            item =>
              work(async () => {
                if (!doc) await lab.record()
                if (binding) choose(lab.fileStep(item))
              })
          "
          @role="value => work(() => lab.viewpoint(value), true)"
        />
      </div>
    </div>
  </section>
</template>
<style scoped>
.frame-lab {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  color: var(--work-ink, #e1e5ed);
  container-type: inline-size;
  line-height: 1.5;
}
header.rail {
  padding: 8px 12px;
  background: #202731;
  border-bottom: 1px solid var(--work-line);
  gap: 5px 8px;
  margin: 0;
  flex: none;
}
.brand,
.running-summary,
.lab-nav button,
.panel-title,
.case-name,
.frame-lab header button:not(.port) {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
}
.brand,
.panel-title {
  font-size: 14px;
  font-weight: 600;
  color: #eef3fc;
  letter-spacing: 0.025em;
}
.brand svg,
.panel-title svg {
  color: #87bafa;
  flex: none;
}
.running-summary {
  color: #c9d4e3;
  font-variant-numeric: tabular-nums;
}
.running-summary svg {
  color: #84d0b7;
}
.running-summary[data-phase='failed'] svg {
  color: #ffa598;
}
.running-summary[data-phase='needs-input'] svg {
  color: #ffd47e;
}
.frame-lab > p {
  font-size: 13px;
  background: #222932;
  max-height: min(110px, 17vh);
  overflow: auto;
  padding: 6px 12px;
  border-bottom: 1px solid #35404d;
  flex: none;
}
.frame-lab > p.warning {
  background: #492f31;
  color: #ffc4b7;
}
.frame-lab .panel-title {
  display: flex;
  min-height: 25px;
  margin: 0 0 0.48rem;
  line-height: 1.4;
}
.badge {
  color: #c5ddfa;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  border-radius: 4px;
  background: #273b50;
  padding: 1px 6px;
}
.panel-title .badge {
  margin-left: auto;
}
.frame-lab .run-origin {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px 12px;
  margin-bottom: 6px;
  font-size: 13px;
  padding: 4px 8px;
  background: #263441;
  color: #c8e0fc;
  border-left: 3px solid #82aff0;
}
.frame-lab .run-origin.mismatch {
  background: #49391d;
  color: #ffe4ac;
  border-color: #e4b151;
}
.save-plan {
  display: block;
  color: #b8c9d7;
  margin: 3px 0;
  font-size: 13px;
}
.frame-lab .case-name {
  display: flex;
  align-items: flex-start;
  font-size: 12px;
  color: #acbacb;
}
.case-name svg {
  flex: none;
  margin-top: 3px;
}
.frame-lab .progress {
  font-size: 13px;
  line-height: 1.55;
  font-variant-numeric: tabular-nums;
}
.frame-lab .new-run {
  margin: 14px 0 7px;
  border-top: 1px solid #404650;
  padding-top: 12px;
}
.frame-lab .mode-alert {
  color: #ffdaa1;
}
.lab-nav,
.frame-lab .lab-nav .open-detail {
  display: none;
}
.frame-lab .column:focus-visible {
  outline: 2px solid #8ebef6;
  outline-offset: -2px;
}
.frame-lab .rail > button:enabled:active:not(.port) {
  filter: brightness(0.91);
}
.frame-lab :deep(svg) {
  flex-shrink: 0;
}
.frame-lab :deep(legend) {
  color: #c6daf3;
}

.frame-lab header.rail select {
  flex: 0 1 255px;
  width: auto;
  min-width: 110px;
  max-width: 21em;
  font-size: 13px;
}
.controls.decisions select {
  width: auto;
  min-width: 8em;
  flex: 1;
}
.spacer {
  flex: 1;
}
.tag {
  font-size: 12px;
  color: #a8ebca;
  padding: 2px 6px;
  background: #203e36;
  border-radius: 5px;
}
.layout {
  display: grid;
  grid-template-columns: clamp(248px, 20%, 338px) clamp(296px, 24%, 394px) minmax(0, 1fr);
  gap: 1px;
  background: #414955;
  min-height: 0;
  flex: 1;
}
.column {
  min-width: 0;
  min-height: 0;
  border: 0;
  padding: 11px;
  margin: 0;
  overflow: auto;
  background: #272c33;
  overflow-wrap: anywhere;
  scrollbar-width: thin;
  scrollbar-color: #566377 transparent;
}
.recap {
  padding: 4px 8px;
  border-inline-start: 2px solid #72cfa9;
  color: #b6e9d8;
  background: #233734;
}
@media (min-height: 680px) {
  @container (min-width:821px) {
    .column:first-child {
      scroll-padding-top: 122px;
    }
    .replay {
      position: sticky;
      top: -11px;
      z-index: 1;
      padding: 3px 0;
      background: #272c33;
      border-bottom: 1px solid #404650;
    }
    .replay label {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
    }
  }
}
@media (min-height: 680px) {
  @container (min-width: 891px) {
    .layout .live-column {
      scroll-padding-block: 139px 54px;
      scrollbar-gutter: stable;
    }
    .live-column:has(.live-controls) {
      padding-block-start: 0;
    }
    /* Keep the title with the controls. When a submitted reply collapses,
       the next action must stay where it was while reading the form. */
    .live-head:has(.live-controls) {
      position: sticky;
      top: 0;
      z-index: 2;
      padding: 6px 0 3px;
      background: #272c33;
      border-bottom: 1px solid #404650;
    }
    .live-head .panel-title {
      margin-bottom: 3px;
    }
    .live-controls p {
      font-size: 12px;
      margin: 3px 0;
      max-height: 2.9em;
      overflow: auto;
    }
  }
}
.evidence {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #23282f;
}
:deep(.rail),
.controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin: 4px 0;
}
:deep(.rail input) {
  flex: 1;
  min-width: 90px;
}
:deep(h3),
:deep(h4) {
  font-size: 14px;
  margin: 6px 0 8px;
  font-weight: 600;
}
:deep(h4) {
  font-size: 13px;
  color: #c5d9ee;
}
:deep(small),
:deep(p) {
  display: block;
  color: var(--work-muted, #b7bec9);
  margin: 5px 0 8px;
  line-height: 1.55;
}
:deep(article) {
  padding: 7px 0;
  border-bottom: 1px solid #383f48;
}
:deep(article strong) {
  display: block;
}
:deep(details) {
  margin: 7px 0;
  border-top: 1px solid #404650;
  padding: 4px 0;
}
:deep(summary) {
  cursor: pointer;
  line-height: 1.6;
  padding: 4px 0;
  color: #bcd8f3;
  overflow-wrap: anywhere;
}
:deep(label) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin: 6px 0;
  color: #cbd4e0;
}
.column :deep(select),
.column :deep(input:not([type='checkbox'], [type='radio'])),
.column :deep(textarea) {
  display: block;
  background: #191e25;
  max-width: 100%;
  min-width: 0;
  width: 100%;
  min-height: 28px;
  box-sizing: border-box;
  border: 1px solid #495362;
  padding: 5px;
  border-radius: 4px;
  color: #e4e8ee;
}
.column :deep(.rail select) {
  width: auto;
}
:deep(textarea) {
  resize: vertical;
  line-height: 1.5;
}
:deep(button) {
  height: auto;
  min-height: 28px;
  max-width: 100%;
  white-space: normal;
  line-height: 1.4;
}
:deep(button.row) {
  display: block;
  width: 100%;
  margin: 5px 0;
  text-align: left;
}
:deep(pre),
.source {
  font: 12px/1.55 var(--work-mono, monospace);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 7px;
  background: #181e25;
  max-height: 290px;
  overflow: auto;
  margin: 5px 0;
  user-select: text;
}
.tag.nearbyLimit {
  background: #523b27;
  color: #ffd39b;
}
.source {
  max-height: none;
}
.note,
.warning,
:deep([role='alert']) {
  padding: 6px 10px;
  margin: 0;
  user-select: text;
  overflow-wrap: anywhere;
}
.note,
:deep([data-outcome='passed']) {
  color: #a5e5cc;
}
.warning,
:deep([role='alert']),
:deep([data-outcome='failed']) {
  color: #ffb49f;
  background: #472f2c;
}
.unsaved,
:deep([data-outcome='insufficient']) {
  color: #f3d298;
}
@container (max-width:1210px) {
  .layout {
    grid-template-columns: minmax(280px, 33%) minmax(0, 1fr);
    grid-template-rows: minmax(190px, 46fr) minmax(240px, 54fr);
    overflow: auto;
  }
  .layout .replay {
    position: static;
  }
  .layout .column:first-child {
    scroll-padding-top: 8px;
  }
  .layout .evidence {
    grid-column: 2;
    grid-row: 1/3;
    padding: 8px;
  }
}
@media (min-height: 680px) {
  @container (891px <= width <= 1210px) {
    /* Leave enough room between the controls and the reply footer for
       the focused field, even with the workbench sidebar open. */
    .layout:has(.recording) {
      grid-template-rows: minmax(120px, 32fr) minmax(316px, 68fr);
    }
  }
}
@container (max-width:890px) {
  .lab-nav {
    display: grid;
    grid-template-columns: 1fr 1.28fr 1fr;
    gap: 5px;
    flex: none;
    padding: 4px 7px;
    background: #202731;
  }
  .lab-nav button {
    justify-content: center;
  }
  .frame-lab header.rail {
    padding: 6px 8px;
    gap: 4px 6px;
    max-height: 24vh;
    overflow-y: auto;
  }
  .frame-lab header.rail select {
    flex: 1 1 175px;
  }
  .layout {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    grid-template-rows: minmax(288px, 72%) minmax(600px, 100%);
  }
  .layout .column {
    scrollbar-gutter: stable;
  }
  .layout .column.evidence {
    scrollbar-gutter: auto;
  }
  .layout .column.evidence {
    grid-column: 1/-1;
    grid-row: 2;
  }
}
@container (max-width:580px) {
  .layout {
    display: flex;
    flex-direction: column;
  }
  .layout .column {
    flex: none;
    max-height: 82%;
    min-height: 140px;
    padding: 9px;
  }
  .layout .column.evidence {
    height: max(936px, 100%);
    max-height: none;
  }
  .frame-lab .lab-nav .open-detail {
    display: inline-flex;
  }
  .lab-nav:has(.open-detail) {
    grid-template-columns: 1fr 1.42fr 1fr 1fr;
    gap: 4px;
  }
  .lab-nav button {
    gap: 4px;
  }
  .frame-lab .lab-nav button:not(.port) {
    padding-inline: 3px !important;
    font-size: 13px !important;
  }
  .frame-lab .running-summary {
    font-size: 12px;
  }
  .frame-lab header.rail select {
    order: 3;
    flex-basis: 60%;
    max-width: 100%;
  }
  .frame-lab .brand {
    font-size: 13px;
  }
  .frame-lab .spacer {
    display: none;
  }
}
@media (max-height: 610px) {
  .layout {
    overflow: auto;
  }
  .layout .column.evidence {
    min-height: 550px;
  }
}
.review-queue {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.25rem 0.45rem;
  color: #eed8ab;
  font-size: 13px;
  margin: 0.45rem 0;
  padding: 0.45rem 0.55rem;
  background: #39332b;
  border-left: 2px solid #c29959;
  border-radius: 3px;
}
.review-queue button {
  min-width: 0;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}
</style>
