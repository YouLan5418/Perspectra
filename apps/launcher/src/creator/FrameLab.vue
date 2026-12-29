<script setup lang="ts">
import { computed, onMounted, ref, nextTick } from 'vue'
import type { RunRef, DebugStop } from '@perspectra/sdk/debug'
import type { TestBook } from './scenario-model.ts'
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
  type ValidationIssue,
} from './frame-model.ts'
import type { CaseReply, CaseExpectedFailure } from '@perspectra/sdk/debug'
import { provideFrameEdits } from './frame-edit-state.ts'
import FrameReply from './FrameReply.vue'
import FramePlayer from './FramePlayer.vue'
import FrameCase from './FrameCase.vue'
import FrameTimeline from './FrameTimeline.vue'
const props = defineProps<{ initial: TestBook; file?: string | undefined; failure?: ValidationIssue | undefined }>()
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
  binding,
  requests,
  manual,
  ready,
  work: run,
} = lab
const pending = provideFrameEdits()
const unsaved = computed(() => !!pending.value || dirty.value)
const work: typeof run = async fn => {
  if (pending.value) {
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
  return !!binding.value && t?.route === route.value && t.fromSnapshot?.digest === from?.digest
})
const permission = ref<Connection['access']>('read'),
  title = ref('新路径录制'),
  mind = ref<'' | 'reflect' | 'move-habits'>('')
const c = computed(() => book.value.candidates)
const recap = computed(() =>
  playerRecap(
    debugRole.value === 'test-author' ? (trace.value?.deliveries ?? []) : deliveries.value,
    status.value?.playerId,
    debugRole.value,
  ),
)
const count = computed(() => trace.value?.entries.filter(e => e.kind === 'round' && e.edge === 'drained').length ?? 0)
const canAdvance = computed(
  () =>
    !!status.value &&
    !stale.value &&
    (!!status.value.nextStepId || !status.value.drained) &&
    !['terminated', 'failed', 'running', 'freezing', 'needs-input'].includes(status.value.state),
)
const aim = ref('')
async function stepTo(to: DebugStop) {
  const target = await lab.advance(to)
  if (target && debugRole.value === 'test-author') {
    await nextTick()
    timeline.value?.showVisit(target)
  }
}
const decision = (edge: 'before' | 'after') =>
  work(() => stepTo({ unit: 'decision', edge, ...(aim.value ? { actorId: aim.value } : {}) }))
function answer(reply: CaseReply, expectedFailure?: CaseExpectedFailure) {
  const pending = actorStep.value
  if (!pending || pending.pointRef !== tools.value?.pointRef) return
  return work(() =>
    lab.submit({ kind: 'stub', pending, reply, ...(expectedFailure ? { intent: 'negative', expectedFailure } : {}) }),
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
async function open(file?: string, failure?: ValidationIssue) {
  await work(() => (file ? lab.open(file, false, failure) : lab.refresh()))
}
onMounted(() => work(() => lab.boot(props.file, props.failure)))
defineExpose({ dirty: unsaved, flush, open })
</script>
<template>
  <section class="frame-lab" aria-label="世界帧调试器" :aria-busy="working">
    <header class="rail">
      <strong>世界帧调试器</strong>
      <span class="tag">隔离实例 · 桩模型</span>
      <button :disabled="working" @click="work(lab.refresh)">刷新实例</button>
      <select
        v-if="instances.length"
        :disabled="working || !!pending"
        aria-label="切换测试实例"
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
        :title="
          (instances.length >= book.sessionLimit ? '实例已满。' : '') +
          '回放结束仍保留实例和轨迹。可先下载报告，再选择不再使用的实例关闭。如有其他客户端，点刷新实例核对用量。'
        "
        >{{ instances.length }} / {{ book.sessionLimit }} 个实例</span
      >
      <button
        v-if="status"
        :disabled="!!pending || working"
        @click="work(() => lab.manage('stop'))"
        title="只关闭当前测试实例，未录成用例的输入将无法继续"
      >
        关闭此实例
      </button>
      <span v-if="status"
        >{{ states[status.state] }} · 事件 {{ status.handle.headSeq }} · 修订 {{ status.handle.revision }}</span
      >
      <span class="spacer"></span>
      <button v-if="working && status" @click="lab.interrupt('freeze')">请求冻结</button>
      <button :disabled="working" @click="leave">返回用例列表</button>
    </header>
    <p v-if="pending" class="unsaved" role="status">
      {{ pending.message }} <button @click="pending.focus()">定位未应用的修改</button>
    </p>
    <p v-else-if="issues" class="warning" role="alert">
      {{ issues }}
      <button v-if="stale" :disabled="working" @click="work(lab.refresh)">重新获取当前请求</button>
      <span v-if="stale">同一请求会保留表单。若请求已结束，旧回复不会自动提交。</span>
    </p>
    <p
      v-else
      role="status"
      :class="status?.state === 'failed' || (!status && notice?.startsWith('校验')) ? 'warning' : 'note'"
    >
      {{ working ? '正在核对测试世界…' : notice || '先选左侧用例或新建录制。回看时可按步骤定位角色请求与知识投递。' }}
    </p>
    <div class="layout">
      <fieldset :disabled="working" class="column">
        <h3>标准用例 <small>v1</small></h3>
        <select
          :disabled="!!pending"
          aria-label="打开标准用例"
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
            <button class="primary" :disabled="!!pending" @click="work(() => lab.save())">保存标准用例</button>
            <button @click="work(() => lab.save(true))">另存</button>
            <button @click="work(lab.textEdit)">{{ mode === 'source' ? '应用原文' : '编辑原文' }}</button>
          </div>
          <p v-if="dirty" class="unsaved">有未保存修改</p>
          <small v-if="base">creator-tests/{{ id }}.json</small>
          <label v-else>文件名<input aria-label="用例文件名" v-model="id" /></label>
          <div v-if="!matched" class="warning">
            用例与当前发布内容或引擎不同。核对原文后再更新。
            <button @click="work(lab.rebind)">核对并更新绑定</button>
          </div>
          <div class="replay">
            <label
              >回放路径<select
                aria-label="回放路径"
                :disabled="!!pending"
                :value="route"
                @change="lab.selectRoute(textValue($event))"
              >
                <option value="main">主线</option>
                <option v-for="b in doc.branches" :key="b.id" :value="b.id">{{ b.id }} · 从 {{ b.after }} 分叉</option>
              </select></label
            >
            <div class="rail">
              <button :disabled="!matched" @click="work(() => lab.replay())">载入起点</button>
              <button class="primary" :disabled="!matched" @click="work(() => lab.replay(true))">保存并回放</button>
              <button
                v-if="trace?.normalizedDigest && comparable"
                :disabled="!matched"
                @click="work(() => lab.replay(true, true))"
              >
                对比重放
              </button>
            </div>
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
            <button @click="work(() => lab.fresh(doc!.title, true))">沿用起点录制</button>
            <button v-if="base" @click="work(() => lab.open(id, true))">放弃修改并重读</button>
            <button :disabled="!!pending" @click="emit('export')">导出验收套件</button>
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
          <summary>与本机 Agent 共用实例 {{ connection ? '· 已连接' : '' }}</summary>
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
      <fieldset class="column live-column" :disabled="working || stale">
        <h3>现场调试</h3>
        <label
          >新录制的反思与习惯
          <select aria-label="新录制的反思与习惯" v-model="mind">
            <option value="">只模拟角色行动</option>
            <option value="reflect">开启反思 · 只学习草案</option>
            <option value="move-habits">开启反思 · 允许习惯移动</option>
          </select>
        </label>
        <div class="rail">
          <input v-model="title" aria-label="录制名称" placeholder="测试路径名称" /><button
            class="primary"
            :disabled="!title.trim() || !cap?.project"
            @click="work(() => lab.fresh(title, false, mind || undefined))"
          >
            新建录制
          </button>
        </div>
        <p v-if="mind">
          先在「反思与习惯」设置触发条件。用玩家输入积累证据，出现反思窗口时选取本人观察。测试授权仅作用于新建实例。
        </p>
        <template v-if="status">
          <div class="live-controls" role="group" aria-label="单步推进">
            <div class="controls">
              <button
                v-if="cap?.liveUnits.includes('frame')"
                :disabled="!canAdvance"
                class="primary"
                @click="work(() => stepTo({ unit: 'frame' }))"
              >
                下一世界帧
              </button>
              <button :disabled="!canAdvance" @click="work(() => stepTo({ unit: 'round' }))">下一回合</button>
              <button :disabled="status.frozen || !ready" @click="work(() => lab.manage('freeze'))">冻结</button>
            </div>
            <div v-if="cap?.liveUnits.includes('decision')" class="controls decisions">
              <select v-model="aim" aria-label="跟踪角色决策">
                <option value="">下一个角色</option>
                <option v-for="id in status.actors?.filter(v => v !== status?.playerId)" :key="id" :value="id">
                  {{ actor(c, id) }}
                </option>
              </select>
              <button :disabled="!canAdvance" @click="decision('before')">决策前</button>
              <button :disabled="!canAdvance" @click="decision('after')">决策后</button>
            </div>
            <p v-if="status.nextStepId">
              {{ status.drained ? '下一步' : '执行中' }} · {{ status.nextStepId }}
              <span v-if="status.queued">· 已确认，等待推进</span>
            </p>
          </div>
          <p>
            {{ status.policy === 'strict' ? '严格回放' : '交互录制' }} · 已完成 {{ count }} 回合 · 虚拟时间
            {{ status.virtualMs }} ms
            <span v-if="status.mind"> · {{ status.mind === 'reflect' ? '反思草案' : '反思和自动移动' }}</span>
          </p>
          <small v-if="recap" class="recap">上个完整回合 · 玩家所见<br />{{ recap }}</small>
          <template v-if="status.pending.length && actorStep">
            <select
              v-if="status.pending.length > 1"
              aria-label="待答角色"
              :disabled="!!pending"
              :value="actorStep.at.actorId"
              @change="work(() => lab.windowFor(textValue($event)))"
            >
              <option v-for="p in status.pending" :key="p.pointRef" :value="p.at.actorId">
                {{ actor(c, p.at.actorId) }} · {{ point(p.at) }}
              </option>
            </select>
            <FrameReply
              v-if="tools?.pointRef === actorStep.pointRef"
              :key="status.handle.instance + '/' + actorStep.pointRef + '/' + actorStep.schemaDigest"
              :request="tools.request"
              :failures="cap?.failureEffects?.stub"
              :c="c"
              :strict="status.policy === 'strict'"
              @apply="answer"
            />
          </template>
          <FramePlayer
            v-if="manual"
            :key="status.handle.instance + '/' + count"
            :c="c"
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
                })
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
            :disabled="!manual || !matched || stale"
            class="primary"
            @click="work(lab.recordBranch)"
          >
            把续录加入当前用例为分支
          </button>
          <button v-if="count" :disabled="!ready || stale" @click="work(lab.record)">从实测生成用例</button>
          <details>
            <summary>快照、分叉与关闭</summary>
            <p>
              在回合结束、没有待答时保存。恢复会另开实例。走完另一种结局后，可以将新增回合录为分支，或另存完整用例。
            </p>
            <div class="rail">
              <button :disabled="!ready" @click="work(() => lab.manage('snapshot.save'))">保存快照</button>
              <button :disabled="!ready" @click="work(() => lab.manage('fork'))">从此处分叉</button>
            </div>
            <template v-if="snapshots.length">
              <select v-model.number="snapshotIndex" aria-label="恢复点">
                <option v-for="(s, i) in snapshots" :key="s.digest" :value="i">{{ checkpointLabel(s) }}</option>
              </select>
              <button :disabled="!snapshot || !ready" @click="work(() => lab.manage('snapshot.load'))">
                恢复到新实例
              </button>
            </template>
          </details>
          <details v-if="trace && report">
            <summary>保存报告与实际轨迹</summary>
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
          <p>世界帧对应一笔正式提交。一次输入可能产生多帧，也可能没有提交。角色决策前后可查看当时的请求与回填。</p>
          <p v-if="cap">
            本次可现场推进
            {{ cap.liveUnits.map(u => ({ frame: '世界帧', decision: '角色决策', round: '回合' })[u]).join('、') }}。
          </p>
        </template>
      </fieldset>
      <div class="column evidence">
        <FrameTimeline
          ref="timeline"
          @review="review"
          :c="c"
          :trace="trace"
          :report="report"
          :evaluation="lab.evaluation.value"
          :role="debugRole"
          :deliveries="deliveries"
          :allow-mark="!!ready && !stale && !!count && !working && !pending && (!doc || !!binding)"
          @mark="item => work(() => lab.markObserved(item))"
          @inspect="
            item =>
              work(async () => {
                if (!doc) await lab.record()
                if (binding) choose(lab.fileStep(item))
              })
          "
          @role="value => work(() => lab.viewpoint(value))"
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
  color: var(--work-text, #e1e5ed);
  container-type: inline-size;
  line-height: 1.5;
}
header {
  padding: 6px 10px;
  background: #2b333b;
  border-bottom: 1px solid var(--gutter);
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
  grid-template-columns: minmax(245px, 26%) minmax(274px, 31%) minmax(0, 1fr);
  gap: 2px;
  background: var(--gutter);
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
@media (min-height: 740px) {
  @container (min-width: 980px) {
    .live-column {
      scroll-padding-top: 134px;
    }
    .live-controls {
      position: sticky;
      top: -11px;
      z-index: 1;
      padding: 3px 0;
      background: #272c33;
      border-bottom: 1px solid #404650;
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
@container (max-width:820px) {
  .layout {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    overflow: auto;
  }
  .column {
    overflow: visible;
    min-height: 280px;
  }
  .evidence {
    grid-column: 1/-1;
    min-height: 460px;
    overflow: auto;
  }
  .evidence :deep(.reader) {
    overflow: visible;
  }
}
@container (max-width:520px) {
  .layout {
    display: block;
  }
}
</style>
