<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, nextTick, watch } from 'vue'
import {
  FlaskConical,
  RefreshCw,
  FileText,
  CircleDot,
  FolderOpen,
  Maximize2,
  Minimize2,
  Play,
  StepForward,
  SkipForward,
  Pause,
  ScanEye,
  Plus,
  MoreHorizontal,
  ChevronDown,
  ChevronUp,
  X,
} from '@lucide/vue'
import type { RunRef, DebugStop } from '@perspectra/sdk/debug'
import { samePack, outcomes, type TestBook } from './scenario-model.ts'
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
const newRunMenu = ref<HTMLDetailsElement>()
const moreMenu = ref<HTMLDetailsElement>()
const dockCollapsed = ref(false)
function closeMenus() {
  if (newRunMenu.value) newRunMenu.value.open = false
  if (moreMenu.value) moreMenu.value.open = false
}
function fromMenu(fn: () => void) {
  closeMenus()
  fn()
}
async function freshRecording(fromStart: boolean) {
  closeMenus()
  const before = status.value?.handle.instance
  await work(() =>
    fromStart && doc.value ? lab.fresh(doc.value.title, true) : lab.fresh(title.value, false, mind.value || undefined),
  )
  if (!status.value || status.value.handle.instance === before || issues.value) return
  dockCollapsed.value = false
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
const viewers = computed(() => observed.value.characters.filter(a => a.id !== 'test-author'))
function refresh() {
  closeMenus()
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
  if (stale.value) return ' 先刷新实例。'
  if (canAdvance.value) return ''
  if (status.value?.state === 'needs-input') return ' 先提交下方角色回复。'
  if (status.value?.drained && !status.value.nextStepId && status.value.policy === 'interactive')
    return ' 先提交下方玩家输入。'
  return ' 请核对当前实例状态。'
})
const replayHint = computed(() => {
  if (pending.value) return ' 先处理未提交的表单。'
  if (!matched.value) return ' 先核对并更新绑定。'
  return dirty.value ? ' 有未保存修改，回放前自动保存用例。' : ' 用例未修改，回放不写文件。'
})
const checkpointHint = computed(() => (ready.value ? '' : ' 需先结束回合并处理待答。'))
const hasPendingReply = computed(() => !!(status.value && status.value.pending.length && actorStep.value))
const dockKind = computed<'reply' | 'player' | 'bar' | 'none'>(() => {
  if (!status.value) return 'none'
  if (hasPendingReply.value) return 'reply'
  if (manual.value) return 'player'
  return 'bar'
})
// 有新的角色待答或等待玩家输入时自动展开底部操控区
watch([hasPendingReply, manual, () => actorStep.value?.pointRef], ([needReply, needPlayer]) => {
  if (needReply || needPlayer) dockCollapsed.value = false
})
const topOutcome = computed(() => {
  const t = trace.value
  const r = report.value
  if (debugRole.value !== 'test-author' || !t || !r || r.runId !== t.runId) return
  const rr = r.routes.find(item => item.route === t.route)
  if (!rr) return
  const s = status.value
  const unusedCount = rr.unused?.length ?? 0
  const diagCount = r.routes.length === 1 ? r.diagnostics.length : (t.diagnostics?.length ?? 0)
  const isOngoing =
    !!t.entries.length &&
    !!s &&
    s.handle.instance === t.runId &&
    s.state !== 'failed' &&
    s.state !== 'terminated' &&
    rr.status !== 'failed' &&
    !unusedCount &&
    !diagCount &&
    !rr.checks.some(item => item.status !== 'passed')
  if (isOngoing && s.policy === 'strict' && !t.complete && s.nextStepId)
    return { kind: 'running', text: '回放中 · ' + rr.checks.length }
  if (isOngoing && s.policy === 'interactive' && !rr.checks.length && !s.drained)
    return { kind: 'running', text: '录制中' }
  if (rr.status === 'insufficient' && rr.executed?.length && !rr.checks.length && !unusedCount && !r.diagnostics.length)
    return { kind: 'insufficient', text: '尚无断言' }
  return {
    kind: lab.evaluation.value?.reason ? 'previous' : rr.status,
    text: (lab.evaluation.value?.reason ? '旧实例 ' : '') + outcomes[rr.status] + ' · ' + rr.checks.length,
  }
})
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
  const current = actorStep.value
  if (!current || current.pointRef !== tools.value?.pointRef) return
  return work(
    () =>
      lab.submit({
        kind: 'stub',
        pending: current,
        reply,
        ...(expectedFailure ? { intent: 'negative', expectedFailure } : {}),
      }),
    true,
  )
}
const attach = (instanceId: string) => {
  const row = instances.value.find(i => i.status.handle.instance === instanceId)
  closeMenus()
  if (row) void work(() => lab.selectInstance(row.status.handle))
}
const timeline = ref<InstanceType<typeof FrameTimeline>>()
function review(observedStep: RunRef) {
  const key = lab.fileStep(observedStep)
  if (binding.value && !pending.value && mode.value === 'case' && doc.value && locateStep(doc.value, key))
    selection.value = key
}
const choose = (key: RunRef) => {
  const target = lab.observedStep(key)
  if (target) timeline.value?.focus(target)
  lab.selectStep(key)
}
function inspectStep(item: RunRef) {
  void work(async () => {
    if (!doc.value) await lab.record()
    if (binding.value) choose(lab.fileStep(item))
    timeline.value?.openTab('case')
  })
}
function download(file: string, value: unknown) {
  closeMenus()
  const url = URL.createObjectURL(new Blob([pretty(value) + '\n'], { type: 'application/json' }))
  const a = document.createElement('a')
  a.download = file + '.json'
  a.href = url
  a.click()
  notice.value = '已向浏览器请求下载 ' + a.download + '，请在下载列表核对。'
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
async function leave() {
  closeMenus()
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
  const runData = trace.value
  if (!runData || runData.runId !== status.value?.handle.instance || awaitingTrace.value) return
  return '实测实例 ' + runData.runId.slice(0, 6) + ' · ' + (runData.route === 'main' ? '主线' : '分支 ' + runData.route)
})
const reviewBinding = ref<HTMLButtonElement>()
const outdated = computed(() =>
  cap.value?.project
    ? book.value.versioned.filter(file => !samePack(file.scenario.pack, cap.value?.project?.pack))
    : [],
)
const nextFile = computed(() => outdated.value.find(other => other.id !== id.value))
async function revealBinding(file?: string) {
  timeline.value?.openTab('case')
  await nextTick()
  if (file === id.value && !pending.value && !issues.value && reviewBinding.value) {
    reviewBinding.value.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reviewBinding.value.focus({ preventScroll: true })
  }
}
async function open(file?: string, failure?: ValidationIssue) {
  await work(() => (file ? lab.open(file, false, failure) : lab.refresh()))
  if (failure) await revealBinding(file)
  else if (file && !trace.value) timeline.value?.openTab('case')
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
const statusSummaryHelp = computed(() => {
  const s = status.value
  if (!s) return ''
  const parts = [
    s.policy === 'strict' ? '严格回放' : '交互录制',
    '状态 ' + states[s.state],
    '事件 #' + s.handle.headSeq,
    '修订 ' + s.handle.revision,
    (trace.value?.fromSnapshot ? '本次新增 ' : '已完成 ') + count.value + ' 回合',
    '虚拟时间 ' + s.virtualMs + ' ms',
  ]
  if (s.mind) parts.push(s.mind === 'reflect' ? '已开启反思草案' : '已开启反思与习惯移动')
  if (s.nextStepId) parts.push((s.drained ? '下一步 ' : '执行中 ') + s.nextStepId + (s.queued ? '（已排队）' : ''))
  return parts.join(' · ')
})
const hasBanner = computed(() => !!(pending.value || issues.value || working.value || notice.value))
const bannerKind = computed(() => {
  if (pending.value && (!issues.value || pending.value.kind !== 'live')) return 'unsaved'
  if (issues.value) return 'warning'
  if (
    status.value?.state === 'failed' ||
    (report.value?.status === 'failed' && notice.value?.startsWith('已复验')) ||
    (!status.value && notice.value?.startsWith('校验'))
  )
    return 'warning'
  return 'note'
})
function onDocumentPointerDown(e: PointerEvent) {
  const target = e.target as Node | null
  if (!target) return
  if (newRunMenu.value?.open && !newRunMenu.value.contains(target)) newRunMenu.value.open = false
  if (moreMenu.value?.open && !moreMenu.value.contains(target)) moreMenu.value.open = false
}
onMounted(async () => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  await work(() => lab.boot(props.file, props.failure))
  if (props.failure) await revealBinding(props.file)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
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
    <!-- 单行紧凑引擎顶栏 -->
    <header ref="labHeader" class="lab-topbar">
      <div class="bar-left">
        <strong
          class="brand"
          data-help-label="世界帧调试器"
          data-help="使用隔离测试实例与桩模型复验世界规则、角色请求与知识投递，不影响正式游玩存档。"
        >
          <FlaskConical aria-hidden="true" :size="15" />世界帧
        </strong>
        <select
          class="case-picker"
          :disabled="working || !!pending"
          aria-label="打开标准用例"
          data-help="选择工程内与 CLI 共用的标准用例（v1）。右侧「用例」页可编辑步骤与断言。"
          :value="base ? id : ''"
          @change="open(textValue($event))"
        >
          <option value="" disabled>
            {{ doc && !base ? '草稿 · ' + doc.title : '选择用例 (' + book.versioned.length + ')' }}
          </option>
          <option v-for="row in book.versioned" :key="row.id" :value="row.id">
            {{ row.scenario.title }} · {{ row.id }}
          </option>
        </select>
        <span
          v-if="status"
          class="status-pill"
          :data-phase="status.state"
          tabindex="0"
          data-help-label="当前实例状态"
          :data-help="statusSummaryHelp"
        >
          <CircleDot :size="12" aria-hidden="true" />
          {{ states[status.state] }} · #{{ status.handle.headSeq }}
        </span>
        <span
          v-if="topOutcome"
          class="outcome-pill"
          :data-outcome="topOutcome.kind"
          @click="timeline?.openTab('checks')"
          data-help-label="断言结果"
          data-help="点击在右侧打开完整断言与诊断列表。"
        >
          {{ topOutcome.text }}
        </span>
      </div>

      <!-- 中央播放与单步控制条 -->
      <div class="bar-transport" role="group" aria-label="回放与单步推进">
        <button
          v-if="doc"
          type="button"
          class="primary transport-btn"
          :disabled="working || !matched"
          :data-help="'在新实例严格回放所选路径并核对预期。' + replayHint"
          @click="work(() => lab.replay(true))"
        >
          <Play :size="13" aria-hidden="true" /> 回放
        </button>
        <template v-if="status">
          <span v-if="doc" class="v-sep" aria-hidden="true"></span>
          <button
            v-if="cap?.liveUnits.includes('frame')"
            type="button"
            class="transport-btn"
            :class="{ primary: !doc }"
            :disabled="working || stale || !canAdvance"
            :data-help="'推进到下一笔世界提交（一帧可含多事件，遇待答暂停）。' + stepHint"
            @click="work(() => stepTo({ unit: 'frame' }))"
          >
            <StepForward :size="13" aria-hidden="true" /> 下一帧
          </button>
          <button
            type="button"
            class="transport-btn"
            :disabled="working || stale || !canAdvance"
            :data-help="'推进到当前回合结束（遇角色待答暂停）。' + stepHint"
            @click="work(() => stepTo({ unit: 'round' }))"
          >
            <SkipForward :size="13" aria-hidden="true" /> 下一回合
          </button>
          <template v-if="cap?.liveUnits.includes('decision')">
            <span class="v-sep" aria-hidden="true"></span>
            <select
              v-model="aim"
              class="aim-select"
              :disabled="working || stale"
              aria-label="跟踪角色决策"
              data-help="指定决策断点监听的目标角色，不改变系统调度与提交顺序。"
            >
              <option value="">下一角色</option>
              <option
                v-for="actorId in status.actors?.filter(v => v !== status?.playerId)"
                :key="actorId"
                :value="actorId"
              >
                {{ actor(observed, actorId) }}
              </option>
            </select>
            <button
              type="button"
              class="transport-btn"
              :disabled="working || stale || !canAdvance"
              :data-help="'在目标角色决策前停下，检查实际请求和可用工具。' + stepHint"
              @click="decision('before')"
            >
              决策前
            </button>
            <button
              type="button"
              class="transport-btn"
              :disabled="working || stale || !canAdvance"
              :data-help="'到角色决策后停下，检查回复与工具回执。' + stepHint"
              @click="decision('after')"
            >
              决策后
            </button>
          </template>
          <button
            v-if="working"
            type="button"
            class="transport-btn warn-btn"
            data-help="请求宿主在安全边界暂停，已提交事实保留。"
            @click="lab.interrupt('freeze')"
          >
            <Pause :size="13" aria-hidden="true" /> 请求冻结
          </button>
          <button
            v-else
            type="button"
            class="transport-btn"
            :disabled="stale || status.frozen || !ready"
            :data-help="status.frozen ? '实例已冻结。' : '暂停当前测试实例并保留轨迹。' + checkpointHint"
            @click="work(() => lab.manage('freeze'))"
          >
            <Pause :size="13" aria-hidden="true" /> 冻结
          </button>
        </template>
      </div>

      <!-- 右侧视角切换、录制与更多弹层 -->
      <div class="bar-right">
        <label class="role-box">
          <ScanEye aria-hidden="true" :size="14" class="eye" />
          <select
            :value="debugRole"
            aria-label="观察视角"
            :disabled="working || (!!pending && pending.kind !== 'live')"
            :data-help="
              working || (!!pending && pending.kind !== 'live')
                ? '等待当前操作完成或先处理未应用的草稿。'
                : '切换为具体角色时仅展示该角色实际收到的内容，严禁泄露作者真相。'
            "
            @change="work(() => lab.viewpoint(textValue($event)), true)"
          >
            <option value="test-author">作者视角</option>
            <option v-for="a in viewers" :key="a.id" :value="a.id">{{ actor(observed, a.id) }} · 收件</option>
          </select>
        </label>

        <!-- 新建录制弹层 -->
        <details ref="newRunMenu" class="popover">
          <summary
            class="pop-trigger"
            :class="{ primary: !status && !doc }"
            data-help="新建隔离交互录制实例，支持按需授权反思与习惯自动移动。"
          >
            <Plus :size="13" aria-hidden="true" /> 新建录制
          </summary>
          <div class="pop-panel">
            <div class="pop-title">新建独立录制</div>
            <label
              >录制名称
              <input v-model="title" aria-label="录制名称" placeholder="测试路径名称" />
            </label>
            <label
              >反思与习惯
              <select
                aria-label="新录制的反思与习惯"
                data-help="仅影响新实例；测试习惯自动执行需授权反思和习惯移动。"
                v-model="mind"
              >
                <option value="">只模拟角色行动</option>
                <option value="reflect">开启反思 · 只学习草案</option>
                <option value="move-habits">开启反思 · 允许习惯移动</option>
              </select>
            </label>
            <div v-if="status?.mind && status.mind !== mind" class="pop-warn">
              当前实例已开启{{ status.mind === 'reflect' ? '反思草案' : '反思和自动移动' }}
            </div>
            <div class="rail">
              <button
                type="button"
                class="primary"
                :disabled="working || !title.trim() || !cap?.project"
                @click="freshRecording(false)"
              >
                启动录制
              </button>
              <button
                v-if="doc"
                type="button"
                :disabled="working"
                data-help="保留当前用例的起点、反思设置和随机条件，另开交互录制。"
                @click="freshRecording(true)"
              >
                沿用当前用例起点
              </button>
            </div>
          </div>
        </details>

        <!-- 更多工具弹层（实例管理 / 快照分叉 / 报告导出 / 本机 Agent） -->
        <details ref="moreMenu" class="popover more-pop">
          <summary
            class="pop-trigger icon-trigger"
            aria-label="更多调试工具"
            data-help="管理测试实例、快照分叉、下载报告轨迹、导出验收套件及本机 Agent 共用。"
          >
            <MoreHorizontal :size="15" aria-hidden="true" />
            <i v-if="connection || instances.length >= book.sessionLimit - 1" class="pop-dot"></i>
          </summary>
          <div class="pop-panel wide">
            <div class="pop-section">
              <div class="pop-title">
                <span>测试实例</span>
                <span
                  v-if="instances.length"
                  class="quota-pill"
                  aria-label="测试实例用量"
                  :class="{ nearbyLimit: instances.length >= book.sessionLimit - 1 }"
                  >{{ instances.length }} / {{ book.sessionLimit }}</span
                >
              </div>
              <select
                v-if="instances.length"
                :disabled="working || !!pending"
                aria-label="切换测试实例"
                :value="status?.handle.instance ?? ''"
                @change="attach(textValue($event))"
              >
                <option v-if="!status" disabled value="">选择运行实例</option>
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
              <div class="rail">
                <button type="button" :disabled="working" @click="refresh">
                  <RefreshCw :size="13" aria-hidden="true" /> 刷新实例
                </button>
                <button
                  v-if="status"
                  type="button"
                  :disabled="!!pending || working"
                  data-help="关闭后无法在此实例继续，请先生成并保存用例。"
                  @click="fromMenu(() => work(() => lab.manage('stop')))"
                >
                  关闭此实例
                </button>
              </div>
            </div>

            <div v-if="status" class="pop-section">
              <div class="pop-title">快照与分叉</div>
              <div class="rail">
                <button
                  type="button"
                  :disabled="working || stale || !ready"
                  :data-help="'保存回合结束时的本机恢复点，不写入正式存档。' + checkpointHint"
                  @click="fromMenu(() => work(() => lab.manage('snapshot.save')))"
                >
                  保存快照
                </button>
                <button
                  type="button"
                  :disabled="working || stale || !ready"
                  :data-help="'从当前进度打开新实例并保留原实例。' + checkpointHint"
                  @click="fromMenu(() => work(() => lab.manage('fork')))"
                >
                  从此处分叉
                </button>
              </div>
              <div v-if="snapshots.length" class="rail snap-row">
                <select v-model.number="snapshotIndex" aria-label="恢复点">
                  <option v-for="(s, i) in snapshots" :key="s.digest" :value="i">{{ checkpointLabel(s) }}</option>
                </select>
                <button
                  type="button"
                  :disabled="working || stale || !snapshot || !ready"
                  @click="fromMenu(() => work(() => lab.manage('snapshot.load')))"
                >
                  恢复
                </button>
              </div>
            </div>

            <div class="pop-section">
              <div class="pop-title">报告与导出</div>
              <div class="rail">
                <button
                  v-if="trace && report && !awaitingTrace"
                  type="button"
                  data-help="包含作者可见的私密剧情与角色请求，分享前请自行检查。"
                  @click="download('report-' + report.runId, report)"
                >
                  下载报告
                </button>
                <button
                  v-if="trace && report && !awaitingTrace"
                  type="button"
                  data-help="包含作者可见的私密剧情与角色请求，分享前请自行检查。"
                  @click="download('trace-' + trace.runId, trace)"
                >
                  下载轨迹
                </button>
                <button
                  type="button"
                  :disabled="!!pending"
                  data-help="导出工程内的测试用例与验收清单，与游玩世界包分开保存。"
                  @click="fromMenu(() => emit('export'))"
                >
                  导出验收套件
                </button>
              </div>
              <details v-if="trace && report && !awaitingTrace && status" class="meta-fold">
                <summary>摘要与哈希</summary>
                <pre>{{
                  pretty({
                    base: trace.base,
                    handle: status.handle,
                    spent: report.spent,
                    summary: trace.normalizedDigest,
                  })
                }}</pre>
              </details>
            </div>

            <div class="pop-section">
              <div
                class="pop-title"
                data-help-label="本机 Agent 共用"
                data-help="仅向本机受信任的创作者客户端授权。读取权限包含完整测试记录和角色私密上下文。"
              >
                <span>本机 Agent 共用</span>
                <span v-if="connection" class="conn-badge">已连接</span>
              </div>
              <template v-if="connection">
                <div class="conn-info">
                  <code>{{ connection.service }}</code> · {{ connection.access }}
                </div>
                <pre>worldpack debug request --service {{ connection.service }} --json</pre>
                <button type="button" :disabled="working" @click="work(() => lab.access())">断开 Agent</button>
              </template>
              <div v-else class="rail">
                <select v-model="permission" aria-label="Agent 权限">
                  <option value="read">只读记录</option>
                  <option value="operate">可操控实例</option>
                  <option value="edit">可操控及保存用例</option>
                </select>
                <button type="button" :disabled="working" @click="work(() => lab.access(permission))">开启</button>
              </div>
            </div>
          </div>
        </details>

        <button
          type="button"
          class="icon-trigger"
          :aria-pressed="maximized"
          :aria-label="maximized ? '还原布局' : '专注调试'"
          :data-help="
            maximized ? '恢复编辑器导航与底部面板（也可按 Escape）。' : '临时收起编辑器导航和底部面板，专注世界帧调试。'
          "
          @click="maximized = !maximized"
        >
          <component :is="maximized ? Minimize2 : Maximize2" aria-hidden="true" :size="14" />
        </button>
        <button
          type="button"
          class="leave-btn"
          :disabled="working"
          @click="leave"
          data-help="返回工作台测试页。离开前会核对未保存的修改，运行实例仍保留。"
        >
          <FolderOpen aria-hidden="true" :size="14" /> 返回
        </button>
      </div>
    </header>

    <!-- 仅在存在阻塞、警告、进行中或反馈时显示的按需单行通知 -->
    <div v-if="hasBanner" class="status-banner" :class="bannerKind" :role="issues ? 'alert' : 'status'">
      <template v-if="pending && (!issues || pending.kind !== 'live')">
        <span>{{ pending.message }}</span>
        <button v-if="pending.kind !== 'live'" type="button" @click="pending.focus()">定位未应用的修改</button>
      </template>
      <template v-else-if="issues">
        <span>{{ issues }}</span>
        <button v-if="stale" type="button" :disabled="working" @click="refresh">刷新当前请求</button>
        <button
          v-if="stale && pending?.kind === 'live' && player"
          type="button"
          :disabled="working"
          @click="player?.discardLocalInput()"
        >
          放弃过期玩家输入
        </button>
        <button
          v-else-if="stale && pending?.kind === 'live'"
          type="button"
          :disabled="working"
          @click="liveReply?.discardLocalReply()"
        >
          放弃过期本地回复
        </button>
      </template>
      <template v-else-if="working">
        <span>正在核对测试世界…</span>
      </template>
      <template v-else-if="notice">
        <span>{{ notice }}</span>
        <button type="button" class="banner-close" aria-label="关闭提示" @click="notice = ''">
          <X :size="13" aria-hidden="true" />
        </button>
      </template>
    </div>

    <!-- 主工作区：左宽（执行树 + 左侧底部模拟回复/玩家输入停靠区）｜右窄（详情 / 知识投递 / 断言 / 用例） -->
    <div class="lab-body">
      <div
        v-if="!awaitingTrace && liveSource && debugRole !== 'test-author'"
        aria-label="实测实例"
        role="status"
        class="run-origin"
        :class="{ mismatch: lab.evaluation.value?.reason }"
      >
        <span>{{ liveSource }}</span>
        <strong v-if="lab.evaluation.value?.reason">{{ lab.evaluation.value.reason }}</strong>
      </div>

      <FrameTimeline
        ref="timeline"
        hide-role-bar
        has-case
        :case-dirty="dirty"
        :case-warning="!!(doc && !matched) || !!outdated.length"
        :session="status"
        :editing-step="editingStep"
        :activity-names="currentRun ? activityNames : undefined"
        :previous-pack="!currentRun"
        @review="review"
        :c="observed"
        :trace="awaitingTrace ? undefined : trace"
        :report="awaitingTrace ? undefined : report"
        :evaluation="lab.evaluation.value"
        :run-label="liveSource"
        :role="debugRole"
        :cannot-switch="working || (!!pending && pending.kind !== 'live')"
        :deliveries="deliveries"
        :allow-mark="!!ready && !stale && !!count && !working && !pending && currentRun && (!doc || !!binding)"
        @mark="item => work(() => lab.markObserved(item))"
        @inspect="inspectStep"
        @role="value => work(() => lab.viewpoint(value), true)"
      >
        <!-- 左侧无执行记录时的简洁引导 -->
        <template #empty>
          <div v-if="awaitingTrace" class="empty-hero" role="status">
            <strong>{{ working ? '严格回放进行中…' : '仍有未读取的轨迹记录' }}</strong>
            <button v-if="!working" type="button" @click="refresh">刷新实例</button>
          </div>
          <div v-else-if="status" class="empty-hero">
            <strong>实例已就绪 · 等待首个世界事件</strong>
            <div class="rail">
              <button v-if="canAdvance" type="button" class="primary" @click="work(() => stepTo({ unit: 'round' }))">
                推进第一回合
              </button>
            </div>
          </div>
          <div v-else class="empty-hero">
            <strong>选择标准用例回放，或新建交互录制</strong>
            <div class="rail">
              <button
                v-if="doc"
                type="button"
                class="primary"
                :disabled="!matched || working"
                @click="work(() => lab.replay(true))"
              >
                <Play :size="13" aria-hidden="true" /> 回放「{{ doc.title }}」
              </button>
              <button v-if="doc" type="button" :disabled="!matched || working" @click="work(() => lab.replay())">
                载入起点
              </button>
              <button
                type="button"
                :class="{ primary: !doc }"
                :disabled="working || !cap?.project"
                @click="freshRecording(false)"
              >
                <Plus :size="13" aria-hidden="true" /> 新建录制
              </button>
            </div>
            <div v-if="!doc && book.versioned.length" class="quick-cases">
              <button v-for="row in book.versioned.slice(0, 6)" :key="row.id" type="button" @click="open(row.id)">
                {{ row.scenario.title }}
                <span>{{ row.scenario.steps.length }} 步</span>
              </button>
            </div>
          </div>
        </template>

        <!-- 左侧底部停靠区：模拟角色回复 / 玩家输入 / 紧凑进度与转用例底栏 -->
        <template v-if="dockKind !== 'none'" #dock>
          <fieldset class="dock-field" :class="'dock-' + dockKind" :disabled="working || stale">
            <template v-if="dockKind === 'reply' && status && actorStep">
              <div class="dock-head">
                <span class="dock-title">
                  <span class="dock-badge reply">待答</span>
                  <strong>{{ actor(observed, actorStep.at.actorId) }}</strong>
                  <span class="dock-sub">{{ point(actorStep.at) }}</span>
                </span>
                <select
                  v-if="status.pending.length > 1"
                  class="pending-select"
                  aria-label="待答角色"
                  :disabled="!!pending"
                  :value="actorStep.at.actorId"
                  @change="work(() => lab.windowFor(textValue($event)))"
                >
                  <option v-for="p in status.pending" :key="p.pointRef" :value="p.at.actorId">
                    {{ actor(observed, p.at.actorId) }} · {{ point(p.at) }}
                  </option>
                </select>
                <button
                  type="button"
                  class="dock-toggle"
                  :aria-expanded="!dockCollapsed"
                  @click="dockCollapsed = !dockCollapsed"
                >
                  <component :is="dockCollapsed ? ChevronUp : ChevronDown" :size="14" aria-hidden="true" />
                  {{ dockCollapsed ? '展开模拟回复' : '收起' }}
                </button>
              </div>
              <div v-show="!dockCollapsed" class="dock-body">
                <FrameReply
                  v-if="tools?.pointRef === actorStep.pointRef"
                  ref="liveReply"
                  compact
                  :key="status.handle.instance + '/' + actorStep.pointRef + '/' + actorStep.schemaDigest"
                  :request="tools.request"
                  :failures="cap?.failureEffects?.stub"
                  :c="observed"
                  :strict="status.policy === 'strict'"
                  @apply="answer"
                />
              </div>
            </template>

            <template v-else-if="dockKind === 'player' && status">
              <div class="dock-head">
                <span class="dock-title">
                  <span class="dock-badge player">玩家输入</span>
                  <span v-if="status.nextStepId" class="dock-sub">
                    {{ status.drained ? '下一步' : '执行中' }} · {{ status.nextStepId }}
                  </span>
                  <span
                    v-if="recap && !awaitingTrace"
                    class="recap-pill"
                    tabindex="0"
                    data-help-label="上个完整回合 · 玩家所见"
                    :data-help="recap"
                  >
                    {{ recap }}
                  </span>
                </span>
                <div class="dock-right">
                  <button
                    v-if="
                      trace?.fromSnapshot &&
                      count &&
                      doc &&
                      mode === 'case' &&
                      status.policy === 'interactive' &&
                      !binding?.registeredBranch
                    "
                    type="button"
                    class="mini-action primary"
                    :disabled="!manual || !matched || !currentRun || stale"
                    :data-help="
                      !currentRun || !matched
                        ? '请核对作品版本，从当前用例重新回放。'
                        : '保留原路线，把快照后的新回合加入当前用例为分支。' + checkpointHint
                    "
                    @click="work(lab.recordBranch)"
                  >
                    加入为分支
                  </button>
                  <button
                    v-if="count"
                    type="button"
                    class="mini-action"
                    :disabled="!ready || stale"
                    :data-help="'把已结束回合的输入和桩回复转成用例草稿（关闭实例前请保存）。' + checkpointHint"
                    @click="work(lab.record)"
                  >
                    生成用例
                  </button>
                  <button
                    type="button"
                    class="dock-toggle"
                    :aria-expanded="!dockCollapsed"
                    @click="dockCollapsed = !dockCollapsed"
                  >
                    <component :is="dockCollapsed ? ChevronUp : ChevronDown" :size="14" aria-hidden="true" />
                    {{ dockCollapsed ? '展开输入' : '收起' }}
                  </button>
                </div>
              </div>
              <div v-show="!dockCollapsed" class="dock-body">
                <FramePlayer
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
              </div>
            </template>

            <!-- 回放结束 / 空闲 / 失败 时的极简单行底栏 -->
            <div v-else-if="status" class="dock-bar">
              <span class="dock-summary">
                <template v-if="status.state === 'failed'">本次未完整执行，请检查上方执行树与世界帧</template>
                <template v-else-if="status.drained && !status.nextStepId && status.policy === 'strict'">
                  回放已结束 · {{ count }} 回合 · {{ status.virtualMs }} ms
                </template>
                <template v-else-if="trace?.fromSnapshot">
                  快照续录 · {{ checkpointLabel(trace.fromSnapshot) }} · 新增 {{ count }} 回合
                </template>
                <template v-else>
                  已完成 {{ count }} 回合 · {{ status.virtualMs }} ms
                  <template v-if="status.nextStepId"> · 下一步 {{ status.nextStepId }}</template>
                </template>
              </span>
              <span
                v-if="recap && !awaitingTrace"
                class="recap-pill"
                tabindex="0"
                data-help-label="上个完整回合 · 玩家所见"
                :data-help="recap"
              >
                {{ recap }}
              </span>
              <div class="dock-right">
                <button
                  v-if="count"
                  type="button"
                  class="mini-action"
                  :disabled="!ready || stale"
                  :data-help="'把已结束回合的输入和桩回复转成草稿，另加断言并保存。' + checkpointHint"
                  @click="work(lab.record)"
                >
                  从实测生成用例
                </button>
                <button
                  type="button"
                  class="mini-action"
                  :disabled="!ready"
                  :data-help="'从当前静止点打开新实例尝试其他分支。' + checkpointHint"
                  @click="work(() => lab.manage('fork'))"
                >
                  分叉
                </button>
                <button
                  type="button"
                  class="mini-action"
                  :disabled="!ready"
                  :data-help="'保存当前回合结束的恢复点。' + checkpointHint"
                  @click="work(() => lab.manage('snapshot.save'))"
                >
                  快照
                </button>
              </div>
            </div>
          </fieldset>
        </template>

        <!-- 右侧检查器「用例」标签页 -->
        <template #case>
          <fieldset :disabled="working" class="case-pane" aria-label="用例编辑">
            <template v-if="doc">
              <div class="case-toolbar">
                <button
                  type="button"
                  class="primary"
                  :disabled="!!pending"
                  :data-help="
                    pending ? '先处理未提交的表单。' : '把当前用例写入工程测试文件，不会运行测试或保存现场实例。'
                  "
                  @click="work(() => lab.save())"
                >
                  保存
                </button>
                <button type="button" data-help="新建一份测试文件，保留原用例。" @click="work(() => lab.save(true))">
                  另存
                </button>
                <button
                  type="button"
                  :data-help="
                    mode === 'source'
                      ? '核对原文并返回表单，保存后才替换文件。'
                      : '以公开协议 JSON 编辑当前用例，返回表单前会校验。'
                  "
                  @click="work(lab.textEdit)"
                >
                  {{ mode === 'source' ? '应用原文' : '原文' }}
                </button>
                <span v-if="dirty" class="dirty-tag">未保存</span>
              </div>
              <div v-if="base" class="case-path">
                <FileText aria-hidden="true" :size="12" />
                <span>creator-tests/{{ id }}.json</span>
              </div>
              <label v-else>文件名<input aria-label="用例文件名" v-model="id" /></label>

              <div v-if="outdated.length" class="review-queue">
                <span>{{ outdated.length }} 份用例绑定待核对</span>
                <button
                  v-if="nextFile"
                  type="button"
                  :disabled="unsaved"
                  :data-help="unsaved ? '请先保存或放弃当前修改。' : '打开下一份绑定待核对的用例，不写入文件。'"
                  @click="reviewNext"
                >
                  核对 {{ nextFile.id }}
                </button>
              </div>
              <div v-if="!matched" class="bind-warn">
                <span>用例绑定与当前作品或引擎版本不同</span>
                <button
                  ref="reviewBinding"
                  type="button"
                  :disabled="!!pending"
                  data-help="按当前作品版本核对引用，保存时才改文件。请核对后重新回放。"
                  @click="work(lab.rebind)"
                >
                  核对并更新绑定
                </button>
              </div>

              <div class="route-row">
                <select
                  aria-label="回放路径"
                  data-help="选择将要回放的路线，分支从共同前缀开始。"
                  :disabled="!!pending"
                  :value="route"
                  @change="lab.selectRoute(textValue($event))"
                >
                  <option value="main">路径 · 主线</option>
                  <option v-for="b in doc.branches" :key="b.id" :value="b.id">
                    路径 · {{ b.id }}（自 {{ b.after }}）
                  </option>
                </select>
                <button
                  type="button"
                  :disabled="!matched"
                  :data-help="'从所选路径起点手动推进严格回放。' + replayHint"
                  @click="work(() => lab.replay())"
                >
                  载入起点
                </button>
                <button
                  v-if="trace?.normalizedDigest && comparable"
                  type="button"
                  :disabled="!matched"
                  :data-help="'在新实例回放并对比两次规范化轨迹。' + replayHint"
                  @click="work(() => lab.replay(true, true))"
                >
                  对比重放
                </button>
              </div>

              <template v-if="mode === 'source'">
                <textarea
                  class="source"
                  aria-label="标准用例 JSON"
                  spellcheck="false"
                  v-model="raw"
                  rows="20"
                  @input="emit('changed')"
                ></textarea>
                <button
                  type="button"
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

              <details class="case-meta-fold">
                <summary>文件与启动信息</summary>
                <div class="meta-kv">种子 {{ doc.determinism.seed }} · {{ doc.determinism.clock.epochUtc }}</div>
                <pre>{{ pretty({ pack: doc.pack, start: doc.start, budget: doc.budget }) }}</pre>
                <div class="rail">
                  <button
                    type="button"
                    data-help="保留此用例的起点、反思设置和随机条件，另开交互录制。"
                    @click="freshRecording(true)"
                  >
                    沿用起点录制
                  </button>
                  <button v-if="base" type="button" @click="work(() => lab.open(id, true))">放弃修改并重读</button>
                </div>
              </details>
            </template>
            <template v-else>
              <div class="case-list">
                <div class="case-list-head">工程标准用例 · {{ book.versioned.length }}</div>
                <button
                  v-for="row in book.versioned"
                  class="row case-item"
                  :key="row.id"
                  type="button"
                  @click="open(row.id)"
                >
                  <b>{{ row.scenario.title }}</b>
                  <span>{{ row.scenario.steps.length }} 步 · {{ row.scenario.branches?.length ?? 0 }} 分支</span>
                </button>
                <p v-if="!book.versioned.length" class="empty-case-msg">
                  暂无已保存标准用例，可先新建录制并从实测生成。
                </p>
              </div>
            </template>

            <details v-for="row in book.incompatible" :key="row.id">
              <summary>{{ row.id }} · 仅保留原稿</summary>
              <p role="alert" v-for="d in row.diagnostics" :key="d.pointer">{{ describe(d) }}</p>
              <pre>{{ row.source }}</pre>
            </details>
          </fieldset>
        </template>
      </FrameTimeline>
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
  background: #181d24;
  container-type: inline-size;
  line-height: 1.45;
}
/* 单行紧凑引擎顶栏 */
.lab-topbar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  padding: 6px 10px;
  background: #1c222b;
  border-bottom: 1px solid #323c48;
  min-height: 42px;
}
.bar-left,
.bar-transport,
.bar-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}
.bar-transport {
  background: #151a21;
  border: 1px solid #2e3845;
  border-radius: 6px;
  padding: 2px 4px;
  gap: 3px;
}
.v-sep {
  width: 1px;
  height: 16px;
  background: #323d4b;
  margin: 0 2px;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 13px;
  font-weight: 600;
  color: #edf3fc;
  white-space: nowrap;
  cursor: help;
}
.brand svg {
  color: #82b5f6;
}
.case-picker {
  max-width: 190px;
  min-width: 110px;
  min-height: 26px !important;
  padding: 2px 6px !important;
  font-size: 12px;
  background: #141920;
  color: #e4ebf5;
  border: 1px solid #384352;
  border-radius: 4px;
}
.status-pill,
.outcome-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  padding: 2px 7px;
  border-radius: 999px;
  white-space: nowrap;
  background: #232c38;
  color: #c5d4e6;
}
.status-pill {
  cursor: help;
}
.status-pill svg {
  color: #79d4b4;
}
.status-pill[data-phase='failed'] svg {
  color: #ff9a92;
}
.status-pill[data-phase='needs-input'] svg {
  color: #ffd074;
}
.outcome-pill {
  cursor: pointer;
  background: #1b3830;
  color: #8fe3c2;
}
.outcome-pill[data-outcome='running'] {
  background: #20374c;
  color: #b4d8ff;
}
.outcome-pill[data-outcome='failed'] {
  background: #4b2b2f;
  color: #ffb2ac;
}
.outcome-pill[data-outcome='insufficient'],
.outcome-pill[data-outcome='previous'] {
  background: #3d3223;
  color: #f4d28d;
}
.transport-btn:not(.port) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 24px !important;
  padding: 2px 8px !important;
  font-size: 12px !important;
  border-radius: 4px !important;
}
.warn-btn:not(.port) {
  background: #5c3b20 !important;
  border-color: #c08a49 !important;
  color: #ffe3b0 !important;
}
.aim-select {
  width: auto;
  max-width: 118px;
  min-height: 24px !important;
  padding: 1px 5px !important;
  font-size: 12px;
  background: #1c232d;
  color: #dce6f3;
  border: 1px solid #394555;
  border-radius: 4px;
}
.role-box {
  display: inline-flex !important;
  align-items: center;
  gap: 4px;
  margin: 0 !important;
  padding: 0 4px 0 6px;
  background: #151a21;
  border: 1px solid #35404f;
  border-radius: 5px;
}
.role-box .eye {
  color: #89bfd6;
  flex: none;
}
.role-box select {
  width: auto;
  max-width: 150px;
  border: 0 !important;
  background: transparent !important;
  color: #e4ecf6;
  min-height: 24px !important;
  padding: 2px 4px !important;
  font-size: 12px;
}
/* 顶栏弹出菜单 */
.popover {
  position: relative;
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
}
.popover > summary {
  list-style: none;
}
.popover > summary::-webkit-details-marker {
  display: none;
}
.pop-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 26px;
  padding: 2px 8px !important;
  font-size: 12px;
  border: 1px solid #3d4857;
  border-radius: 5px;
  background: #242c37;
  color: #dce7f5 !important;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}
.pop-trigger:hover {
  background: #2c3745;
  border-color: #56687e;
}
.pop-trigger.primary {
  background: #204c75;
  border-color: #4f8bc2;
  color: #eef6ff !important;
}
.icon-trigger {
  position: relative;
  min-width: 28px;
  min-height: 26px !important;
  padding: 0 6px !important;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.pop-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #f0be6a;
}
.pop-panel {
  position: absolute;
  right: 0;
  top: calc(100% + 5px);
  z-index: 40;
  width: 280px;
  max-width: min(340px, 92vw);
  max-height: 75vh;
  overflow: auto;
  padding: 10px 12px;
  background: #212832;
  border: 1px solid #445163;
  border-radius: 8px;
  box-shadow: 0 10px 28px #00000066;
}
.pop-panel.wide {
  width: 320px;
}
.pop-section + .pop-section {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid #323c4a;
}
.pop-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  color: #d6e4f5;
  margin-bottom: 6px;
}
.pop-warn {
  font-size: 12px;
  color: #f6ce88;
  margin: 4px 0;
}
.quota-pill,
.conn-badge {
  font-size: 11px;
  padding: 0 6px;
  border-radius: 999px;
  background: #203c35;
  color: #93e2c4;
}
.quota-pill.nearbyLimit {
  background: #4e3822;
  color: #ffd399;
}
.conn-info {
  font-size: 12px;
  color: #b7c9dc;
  margin-bottom: 4px;
}
.snap-row {
  margin-top: 6px !important;
}
.snap-row select {
  flex: 1;
}
.meta-fold {
  margin-top: 6px !important;
}
.leave-btn:not(.port) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 26px !important;
  padding: 2px 8px !important;
  font-size: 12px !important;
}
/* 按需单行状态横幅 */
.status-banner {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 5px 12px;
  font-size: 12px;
  border-bottom: 1px solid #333e4c;
  background: #202833;
}
.status-banner.warning {
  background: #462b2d;
  border-bottom-color: #774246;
  color: #ffc2b8;
}
.status-banner.unsaved {
  background: #3a3122;
  border-bottom-color: #6a5331;
  color: #f6d799;
}
.status-banner.note {
  color: #a6e3cb;
}
.banner-close:not(.port) {
  margin-left: auto;
  min-height: 20px !important;
  min-width: 20px !important;
  padding: 0 3px !important;
  border: 0 !important;
  background: transparent !important;
}
/* 主工作区容器 */
.lab-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.run-origin {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  font-size: 12px;
  padding: 4px 10px;
  background: #23303d;
  color: #c5defa;
  border-bottom: 1px solid #374b5f;
}
.run-origin.mismatch {
  background: #46361c;
  color: #ffe3ab;
  border-bottom-color: #7f6230;
}
/* 左侧空态引导 */
.empty-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: 440px;
}
.empty-hero strong {
  font-size: 14px;
  font-weight: 600;
  color: #dce7f5;
}
.quick-cases {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
  margin-top: 4px;
}
.quick-cases button:not(.port) {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px !important;
  padding: 4px 9px !important;
  min-height: 26px !important;
  background: #222933 !important;
}
.quick-cases button span {
  font-size: 11px;
  color: #8fa5bc;
}
/* 左侧底部停靠操控区（Dock） */
.dock-field {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.dock-field.dock-reply {
  border-top: 1px solid #cfa058;
  background: #22252d;
}
.dock-field.dock-player {
  border-top: 1px solid #59a4d6;
  background: #1f2630;
}
.dock-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  padding: 5px 10px;
  background: #1c222b;
  border-bottom: 1px solid #303a47;
}
.dock-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
}
.dock-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  flex: none;
}
.dock-badge.reply {
  background: #4d391e;
  color: #ffd68c;
}
.dock-badge.player {
  background: #1d3c52;
  color: #9ed6ff;
}
.dock-sub {
  color: #98abc0;
  font-size: 12px;
}
.dock-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
}
.dock-toggle:not(.port),
.mini-action:not(.port) {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-height: 24px !important;
  padding: 1px 7px !important;
  font-size: 12px !important;
}
.pending-select {
  width: auto !important;
  max-width: 220px;
  min-height: 24px !important;
  padding: 1px 6px !important;
  font-size: 12px;
}
.dock-body {
  padding: 8px 10px 10px;
  max-height: min(320px, 42vh);
  overflow: auto;
  scrollbar-width: thin;
}
.dock-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  padding: 6px 10px;
  font-size: 12px;
  color: #b4c4d6;
  background: #1d232c;
}
.dock-summary {
  font-variant-numeric: tabular-nums;
}
.recap-pill {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 4px;
  background: #1f3331;
  color: #a8e2cf;
  cursor: help;
}
/* 右侧用例 Tab */
.case-pane {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.case-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-bottom: 6px;
}
.dirty-tag {
  margin-left: auto;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: #463720;
  color: #f6d38f;
}
.case-path {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-family: var(--work-mono, monospace);
  color: #93a6bc;
  margin-bottom: 6px;
}
.route-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin: 6px 0 8px;
}
.route-row select {
  flex: 1 1 140px;
  width: auto !important;
}
.review-queue,
.bind-warn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 12px;
  margin: 5px 0;
  padding: 5px 8px;
  border-radius: 4px;
}
.review-queue {
  color: #eed8ab;
  background: #383125;
  border-left: 1px solid #c29959;
}
.bind-warn {
  color: #ffbeb2;
  background: #462b2b;
  border-left: 1px solid #d47972;
}
.case-meta-fold {
  margin-top: 10px;
}
.meta-kv {
  font-size: 12px;
  color: #a6b7ca;
  margin-bottom: 4px;
}
.case-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.case-list-head {
  font-size: 12px;
  font-weight: 600;
  color: #a9bcd0;
  margin-bottom: 4px;
}
.case-item {
  display: flex !important;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.case-item span {
  font-size: 11px;
  color: #8fa4ba;
}
.empty-case-msg {
  font-size: 12px;
  color: #93a4b8;
}
/* 通用深层基础表单样式 */
.frame-lab :deep(svg) {
  flex-shrink: 0;
}
.frame-lab :deep(legend) {
  color: #c6daf3;
}
:deep(.rail) {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin: 4px 0;
}
:deep(.rail input) {
  flex: 1;
  min-width: 80px;
}
:deep(h3),
:deep(h4) {
  font-size: 13px;
  margin: 6px 0;
  font-weight: 600;
  color: #c8dcf0;
}
:deep(small),
:deep(p) {
  display: block;
  color: var(--work-muted, #a9b6c5);
  margin: 4px 0 6px;
  line-height: 1.5;
}
:deep(article) {
  padding: 6px 0;
  border-bottom: 1px solid #323a44;
}
:deep(details) {
  margin: 5px 0;
  border-top: 1px solid #343d48;
  padding: 3px 0;
}
:deep(summary) {
  cursor: pointer;
  line-height: 1.5;
  padding: 3px 0;
  color: #bad6f2;
  overflow-wrap: anywhere;
}
:deep(label) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin: 5px 0;
  color: #c5d1df;
  font-size: 12px;
}
.frame-lab :deep(select),
.frame-lab :deep(input:not([type='checkbox'], [type='radio'])),
.frame-lab :deep(textarea) {
  background: #151a21;
  max-width: 100%;
  min-width: 0;
  min-height: 26px;
  box-sizing: border-box;
  border: 1px solid #3f4a59;
  padding: 4px 6px;
  border-radius: 4px;
  color: #e4e8ee;
  font-size: 12px;
}
.lab-body :deep(label > select),
.lab-body :deep(label > input:not([type='checkbox'], [type='radio'])),
.lab-body :deep(label > textarea),
.lab-body :deep(textarea) {
  width: 100%;
}
:deep(textarea) {
  resize: vertical;
  line-height: 1.5;
}
:deep(button) {
  height: auto;
  min-height: 26px;
  max-width: 100%;
  white-space: normal;
  line-height: 1.35;
}
:deep(button.row) {
  display: block;
  width: 100%;
  margin: 4px 0;
  text-align: left;
}
:deep(pre),
.source {
  font: 12px/1.5 var(--work-mono, monospace);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 6px 8px;
  background: #141920;
  border-radius: 4px;
  max-height: 260px;
  overflow: auto;
  margin: 4px 0;
  user-select: text;
}
.source {
  max-height: none;
}
:deep([role='alert']),
:deep([data-outcome='failed']) {
  color: #ffb49f;
}
:deep([role='alert']) {
  padding: 5px 8px;
  background: #472f2c;
  border-radius: 4px;
}
:deep([data-outcome='passed']) {
  color: #8ee0c1;
}
:deep([data-outcome='insufficient']) {
  color: #f3d298;
}
@container (max-width:960px) {
  .lab-topbar {
    padding: 5px 8px;
    gap: 5px 6px;
  }
  .case-picker {
    max-width: 150px;
  }
  .pop-panel {
    right: 0;
    left: auto;
  }
}
</style>
