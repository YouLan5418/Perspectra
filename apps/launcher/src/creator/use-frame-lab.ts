import type { WorldJsonValue } from '@perspectra/sdk/contracts'
import { computed, ref, shallowRef } from 'vue'
import type {
  CaseV1,
  CaseSnapshot,
  CaseLegacy,
  DebugStatus,
  DebugCapabilities,
  DebugSubmitInput,
  DebugStop,
  DebugResult,
  DebugHandle,
  RunTrace,
  RunRef,
  RunReport,
  RunDelivery,
  RunCandidate,
} from '@perspectra/sdk/debug'
import {
  frameClient,
  reachedEntry,
  FrameError,
  describe,
  unique,
  appendMark,
  inputKey,
  mergeRecordedBranch,
  locateStep,
  pretty,
  initialBudget,
  startSettings,
  newId,
  type Mark,
  type ValidationIssue,
  type Connection,
} from './frame-model.ts'
import { editorRequest } from './editor-api.ts'
import { outcomes, samePack, type TestBook } from './scenario-model.ts'

const available = new Map<string, CaseSnapshot[]>()
const links = new Map<string, Connection>()
export function useFrameLab(initial: TestBook, notify: () => void) {
  const call = frameClient()
  const book = shallowRef(initial),
    cap = shallowRef<DebugCapabilities>(),
    status = shallowRef<DebugStatus>()
  const instances = shallowRef<NonNullable<DebugCapabilities['instances']>>([]),
    snapshots = shallowRef<CaseSnapshot[]>([])
  const issues = ref(''),
    notice = ref(''),
    working = ref(false),
    stale = ref(false)
  const debugRole = ref('test-author'),
    deliveries = shallowRef<RunDelivery[]>([]),
    candidates = shallowRef<RunCandidate[]>([])
  const canWait = ref(false)
  const trace = shallowRef<RunTrace>(),
    report = shallowRef<RunReport>(),
    tools = shallowRef<DebugResult<'tools'>>()
  const doc = shallowRef<CaseV1>(),
    selection = shallowRef<RunRef>(),
    id = ref(''),
    route = ref('main'),
    base = ref<string | null>(null),
    saved = ref('')
  const raw = ref(''),
    mode = ref<'files' | 'case' | 'source'>('files'),
    snapshotIndex = ref(-1),
    connection = shallowRef<Connection>()
  const role = ref('')
  const dirty = computed(
    () => !!doc.value && ((mode.value === 'source' ? raw.value : pretty(doc.value)) !== saved.value || !base.value),
  )
  // Keep the project's binding plain. Rebound and converted cases must be
  // structured-cloneable on the very next edit, even before the first save.
  const project = () => {
    const value = cap.value?.project
    if (!value) throw new Error('请先刷新工程。')
    return value
  }
  const instance = () => {
    if (!status.value) throw new Error('请先打开实例。')
    return status.value
  }
  const caseRef = () => ({ projectId: project().projectId, caseId: id.value })
  const snapshot = computed(() => snapshots.value[snapshotIndex.value])
  const isReady = (s: DebugStatus) => s.drained && !s.queued && !['failed', 'terminated'].includes(s.state)
  const isManual = (s: DebugStatus) => isReady(s) && s.policy === 'interactive' && !s.nextStepId
  const ready = computed(() => status.value && isReady(status.value))
  const manual = computed(() => status.value && isManual(status.value))
  const actorStep = computed(
    () => status.value?.pending.find(p => p.at.actorId === role.value) ?? status.value?.pending[0],
  )
  const matchesProject = (pack: CaseV1['pack'] | undefined) => samePack(pack, cap.value?.project?.pack)
  const matched = computed(() => matchesProject(doc.value?.pack))
  // Updating a file's binding cannot change the frozen source of a live recording.
  const currentRun = computed(
    () => matchesProject(trace.value?.identity.pack) && matchesProject(report.value?.identity.pack),
  )
  // Only record() may map a derived route's observed steps onto a new linear
  // main path. A shared pack and two identical step names prove nothing.
  type Origin = { runId: string; flattened: boolean; registeredBranch?: string }
  const origin = shallowRef<Origin>()
  const openedInputs = ref('')
  const owner = computed(() => instances.value.find(row => row.status.handle.instance === trace.value?.runId))
  // Being able to add an assertion from an observation does not mean that
  // assertion has run. Attribute verdicts only to the exact file and route.
  const evaluation = computed(() => {
    const run = trace.value,
      result = report.value,
      active = owner.value
    if (!run || !result) return
    const source = [active?.title || '实例 ' + run.runId.slice(0, 8), active?.caseId, run.route]
      .filter(Boolean)
      .join(' · ')
    const explain = () => {
      if (
        stale.value ||
        !active ||
        run.runId !== status.value?.handle.instance ||
        run.runId !== result.runId ||
        run.identity.scenarioFileDigest !== result.identity.scenarioFileDigest
      )
        return '请刷新实例核对结果。'
      if (!currentRun.value)
        return cap.value?.project
          ? '此实例使用旧版作品。可保留原录制，验证当前作品请新建录制或重新回放。'
          : '未取得当前作品版本，请刷新实例。'
      if (!doc.value) return ''
      if (!base.value || !active.caseId) return '录制结果仅供参考，请保存并回放当前用例。'
      if (status.value?.policy !== 'strict') return '交互录制可能含人工补答。请保存并严格回放当前用例。'
      if (active.caseId !== id.value) return '右侧是另一份用例的结果。要验证左侧用例，请保存并回放。'
      if (dirty.value) return '当前修改尚未回放，请保存并回放。'
      if (run.identity.scenarioFileDigest !== base.value || !matched.value)
        return '当前版本尚未复验，请核对绑定后回放。'
      if (book.value.versioned && book.value.versioned.find(row => row.id === id.value)?.base !== base.value)
        return '文件已在外部更改，请核对并重读。'
      if (run.route !== route.value || result.routes[0]?.route !== route.value)
        return '所选路径与实测路径不同，请回放所选路径。'
      return ''
    }
    return { source, reason: explain() }
  })
  const binding = computed<Origin | undefined>(() => {
    const run = trace.value
    const file = doc.value
    if (
      !run ||
      !currentRun.value ||
      !file ||
      !matched.value ||
      mode.value !== 'case' ||
      stale.value ||
      run.runId !== status.value?.handle.instance ||
      openedInputs.value !== inputKey(file)
    )
      return
    if (origin.value?.runId === run.runId) {
      const recordedRoute = origin.value.flattened ? (origin.value.registeredBranch ?? 'main') : run.route
      return recordedRoute === route.value ? origin.value : undefined
    }
    if (run.route !== route.value) return
    if (status.value?.policy !== 'strict') return
    if (!base.value || owner.value?.caseId !== id.value || run.identity.scenarioFileDigest !== base.value) return
    return { runId: run.runId, flattened: false }
  })
  function fileStep(step: RunRef): RunRef {
    return binding.value?.flattened ? { branch: binding.value.registeredBranch ?? 'main', stepId: step.stepId } : step
  }
  function observedStep(step: RunRef) {
    if (!binding.value) return
    if (!binding.value.flattened) return step
    if (step.branch !== (binding.value.registeredBranch ?? 'main')) return
    const row = trace.value?.entries.find(
      e => e.kind === 'round' && e.edge === 'begin' && e.step.stepId === step.stepId,
    )
    return row && 'step' in row ? row.step : undefined
  }
  const requests = computed(() =>
    binding.value
      ? trace.value?.decisions.map(({ prepared }) => ({ ...prepared, step: fileStep(prepared.step) }))
      : undefined,
  )
  async function work(fn: () => Promise<unknown>, propagate = false) {
    if (working.value) return
    working.value = true
    issues.value = ''
    notice.value = ''
    try {
      await fn()
    } catch (error) {
      problem(error)
      if (propagate) throw error
    } finally {
      working.value = false
    }
  }
  function problem(error: unknown) {
    issues.value = (error as Error).message
    // A successful write and a failed refresh or replay can belong to the same action.
    if (notice.value) issues.value = notice.value + '。' + issues.value
    if (
      error instanceof FrameError &&
      ['STALE_SESSION', 'STALE_WINDOW', 'SESSION_NOT_FOUND'].includes(error.diagnostic.code)
    )
      stale.value = true
  }
  function setDoc(next: CaseV1, file: string, version: string | null) {
    origin.value = undefined
    openedInputs.value = inputKey(next)
    doc.value = next
    id.value = file
    base.value = version
    saved.value = version ? pretty(next) : ''
    route.value = 'main'
    mode.value = 'case'
    const first = next.steps[0]
    selection.value = first ? { branch: 'main', stepId: first.id } : undefined
  }
  function selectRoute(next: string) {
    const data = doc.value
    if (!data || route.value === next) return
    const branch = data.branches?.find(b => b.id === next)
    if (next !== 'main' && !branch) return
    const fork = data.branches?.find(b => b.id === route.value)
    // Explicit path changes always open the first step that differs.
    // A fork at the end of the main path has no main suffix.
    const index = fork ? data.steps.findIndex(s => s.id === fork.after) + 1 : 0
    const target = branch ? branch.steps[0] : (data.steps[index] ?? data.steps.at(-1))
    route.value = next
    selection.value = target ? { branch: next, stepId: target.id } : undefined
  }
  function syncPath(where = selection.value, selected = route.value) {
    const data = doc.value
    if (!data) return
    const branch = data.branches?.find(b => b.id === selected)
    route.value = branch?.id ?? 'main'
    if (
      where &&
      locateStep(data, where) &&
      (where.branch === route.value ||
        (where.branch === 'main' &&
          branch &&
          data.steps.findIndex(s => s.id === where.stepId) <= data.steps.findIndex(s => s.id === branch.after)))
    ) {
      selection.value = where
      return
    }
    const target = branch?.steps[0] ?? data.steps[0]
    selection.value = target ? { branch: route.value, stepId: target.id } : undefined
  }
  function selectStep(key: RunRef) {
    const draft = doc.value
    if (!draft || !locateStep(draft, key)) return
    if (key.branch !== 'main') route.value = key.branch
    else if (route.value !== 'main') {
      const path = draft.branches?.find(row => row.id === route.value)
      if (!path || draft.steps.findIndex(s => s.id === path.after) < draft.steps.findIndex(s => s.id === key.stepId))
        route.value = 'main'
    }
    selection.value = key
    mode.value = 'case'
  }
  function edit(transform: (draft: CaseV1) => void) {
    if (!doc.value) return
    const draft = structuredClone(doc.value)
    transform(draft)
    doc.value = draft
    notify()
  }
  async function validate(next: unknown = mode.value === 'source' ? raw.value : doc.value, syntax = false) {
    if (next === undefined) throw new Error('还没有用例。')
    const result = await call('case.validate', {
      ref: caseRef(),
      scenario: next as WorldJsonValue,
      mode: syntax ? 'syntax' : 'resolve',
    })
    if (!result.valid) throw new Error(result.diagnostics.map(describe).join(' · '))
  }
  async function program() {
    const input = mode.value === 'source' ? raw.value : doc.value
    await validate(input, true)
    if (mode.value === 'source' && input !== raw.value) throw new Error('用例原文已修改，请重新提交。')
    const value = typeof input === 'string' ? JSON.parse(input) : input
    if (value?.schemaVersion !== 'perspectra/scenario/v1') throw new Error('原文需要保留当前标准用例版本。')
    return value as CaseV1
  }
  async function textEdit() {
    if (mode.value === 'source') {
      const data = await program()
      doc.value = data
      syncPath()
      mode.value = 'case'
    } else {
      raw.value = pretty(doc.value)
      mode.value = 'source'
    }
  }
  async function save(copy = false) {
    if (!doc.value) return
    const next = await program()
    const file = copy ? unique('record') : id.value
    const row = await call('case.put', {
      ref: { ...caseRef(), caseId: file },
      base: copy ? null : base.value,
      scenario: next,
    })
    if (!('schemaVersion' in row.scenario)) throw new Error('保存结果格式有变，请重新读取。')
    const where = selection.value,
      branch = route.value
    const link = copy ? undefined : binding.value
    setDoc(row.scenario, file, row.base)
    origin.value = link
    syncPath(where, branch)
    notice.value = '已保存 creator-tests/' + file + '.json'
    // case.put returned the exact bytes' digest and scenario. Updating just
    // this entry keeps the candidate directory paired with the current pack
    // until an explicit refresh, even if another client edits the project.
    const list = (book.value.versioned ?? []).filter(item => item.id !== file)
    list.push({ id: file, mode: 'versioned', base: row.base, scenario: row.scenario })
    book.value = { ...book.value, versioned: list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) }
    notify()
  }
  async function flush() {
    if (working.value) throw new Error('调试操作尚未完成，请稍后重试。')
    // Navigation must wait for the write and stay on the draft on failure.
    if (dirty.value) await work(save, true)
  }
  async function catalog(refreshBook = false) {
    const next = await call('describe', {})
    if (refreshBook || (cap.value?.project && !matchesProject(next.project?.pack)))
      book.value = await editorRequest<TestBook>('tests-book')
    cap.value = next
    const key = project().projectId
    instances.value = cap.value.instances ?? []
    snapshots.value = available.get(key) ?? []
    connection.value = links.get(key) ?? (await editorRequest<{ connection?: Connection }>('debug-info')).connection
  }
  async function access(value?: Connection['access']) {
    const key = project().projectId
    if (value) {
      const grant = await editorRequest<Connection>('debug-connect', { access: value })
      links.set(key, grant)
      connection.value = grant
    } else {
      await editorRequest('debug-disconnect')
      links.delete(key)
      connection.value = undefined
    }
  }
  async function legacy(value: CaseLegacy) {
    if (Object.keys(value.npcPlans ?? {}).length || value.steps.some(step => 'action' in step || 'interact' in step))
      throw new Error(
        '旧用例含角色队列、原始行动或旧交互编号。请在原编辑器继续运行，或从真实候选重新录制。原稿未改动。',
      )
    const scenario: CaseV1 = {
      schemaVersion: 'perspectra/scenario/v1',
      title: value.title,
      pack: project().pack,
      start: value.start ?? {},
      unmatched: 'abstain',
      budget: initialBudget,
      determinism: startSettings(),
      steps: value.steps.map((step, i) => {
        if ('action' in step || 'interact' in step) throw new Error('此步骤需要重新录制。')
        return { ...step, id: step.id ?? newId(i) }
      }),
    }
    setDoc(scenario, unique('trial'), null)
    notice.value = '已从旧用例生成独立草稿。请核对并保存。'
  }
  async function open(file: string, discard = false, failure?: ValidationIssue) {
    if (dirty.value && !discard) await save()
    if (failure) await catalog(!!cap.value)
    const row = await call('case.get', { ref: { projectId: project().projectId, caseId: file } })
    if (row.mode === 'incompatible') throw new Error(row.diagnostics.map(describe).join(' · '))
    if ('schemaVersion' in row.scenario) setDoc(row.scenario, file, row.base)
    else await legacy(row.scenario)
    if (failure) {
      // A suite report has no live handle. Do not silently attach the last
      // successful run, even if it happens to have the same file name.
      status.value = undefined
      clear()
      debugRole.value = 'test-author'
      if (failure.id !== file || failure.base !== base.value) {
        notice.value = '校验后的文件已变化。请重新运行校验。'
        return
      }
      syncPath(failure.step, failure.route)
      notice.value =
        failure.summary +
        (matched.value ? '。保存并回放可查看本次路径的新轨迹。' : ' 请先核对用例版本，再决定是否更新绑定。')
    }
  }
  function currentView(expected: DebugHandle, actual: DebugHandle) {
    return (
      actual.instance === expected.instance &&
      actual.generation === expected.generation &&
      actual.branch === expected.branch &&
      actual.revision === expected.revision &&
      actual.headSeq === expected.headSeq &&
      actual.headHash === expected.headHash
    )
  }
  function requireView(expected: DebugHandle, actual: DebugHandle) {
    if (currentView(expected, actual)) return
    stale.value = true
    throw new Error('读取期间实例已发生变化，请刷新后核对本次请求。')
  }
  async function readRole(handle: DebugHandle) {
    const rows: RunDelivery[] = []
    if (debugRole.value !== 'test-author') {
      let after = 0
      while (true) {
        const page = await call('observe', { handle, perspective: debugRole.value, after, limit: 500 })
        requireView(handle, page.status.handle)
        rows.push(...page.deliveries)
        if (!page.more) break
        after = page.cursor
      }
    }
    deliveries.value = rows
  }
  async function viewpoint(next: string) {
    deliveries.value = []
    debugRole.value = next
    if (status.value) await readRole(status.value.handle)
  }
  async function windowFor(key?: string) {
    const current = instance()
    const p = current.pending.find(row => row.at.actorId === key) ?? current.pending[0]
    if (!p) return
    const window = await call('tools', { handle: current.handle, actorId: p.at.actorId, pointRef: p.pointRef })
    requireView(current.handle, window.status.handle)
    role.value = p.at.actorId
    tools.value = window
  }
  function clear() {
    trace.value = undefined
    report.value = undefined
    deliveries.value = []
    tools.value = undefined
    candidates.value = []
    canWait.value = false
    stale.value = false
  }
  // Once our target disappears, refreshing the list must not silently
  // redirect an author's input to another session, even a same-titled one.
  let closedInstance: string | undefined
  // Manual refresh may replace the current form after a peer has
  // answered or closed this instance. Check the authoritative result,
  // not the earlier catalogue, before changing the visible form.
  type ConfirmReplacement = () => boolean
  function guardReplacement(confirm?: ConfirmReplacement) {
    if (!confirm || confirm()) return
    stale.value = true
    throw new Error('已保留未提交的内容，当前表单已过期。请先复制需要保留的输入，再重新获取当前请求。')
  }
  async function display(next: DebugStatus, mode: 'receipt' | 'observe' = 'receipt', confirm?: ConfirmReplacement) {
    // Publish a coherent view. Clearing first would unmount a reply even on a
    // refresh of precisely the same question. A different point gets a new key.
    const same = next.handle.instance === status.value?.handle.instance
    const prior = same ? actorStep.value : undefined
    const entry = await call('result', { handle: next.handle, includeTrace: true })
    const current = entry.status
    const p = current.pending.find(row => row.pointRef === prior?.pointRef) ?? current.pending[0]
    const window = p
      ? await call('tools', { handle: current.handle, actorId: p.at.actorId, pointRef: p.pointRef })
      : undefined
    const menu =
      isManual(current) && current.playerId
        ? await call('options', { handle: current.handle, actorId: current.playerId })
        : undefined
    if (window) requireView(current.handle, window.status.handle)
    if (menu) requireView(current.handle, menu.status.handle)
    if (confirm) {
      const keepsReply = prior && prior.pointRef === p?.pointRef && prior.schemaDigest === p?.schemaDigest
      const keepsPlayer =
        same &&
        manual.value &&
        isManual(current) &&
        current.lastEntry === status.value?.lastEntry &&
        current.playerId === status.value?.playerId
      if (!keepsReply && !keepsPlayer) guardReplacement(confirm)
    }
    await readRole(current.handle)
    closedInstance = undefined
    status.value = current
    instances.value = instances.value.map(row =>
      row.status.handle.instance === current.handle.instance ? { ...row, status: current } : row,
    )
    tools.value = window
    role.value = p?.at.actorId ?? ''
    trace.value = entry.trace
    report.value = entry.report
    candidates.value = menu?.candidates ?? []
    canWait.value = menu?.canWait === true
    stale.value = false
    // A read may see a newer, valid version. Present it, but do not spend this
    // click's follow-on advance against someone else's queued proposal.
    if (mode === 'receipt' && !currentView(next.handle, current.handle))
      throw new Error('此实例已由其他客户端继续操作。已显示最新进度，请核对后再推进。')
  }
  async function selectInstance(handle: DebugHandle) {
    await display(await call('read', { handle }), 'observe')
  }
  async function refresh(confirm?: ConfirmReplacement) {
    const prior = status.value?.handle.instance
    await catalog(true)
    const row = prior
      ? instances.value.find(r => r.status.handle.instance === prior)
      : !closedInstance && instances.value.length === 1
        ? instances.value[0]
        : undefined
    if (row) {
      const priorPoint = actorStep.value?.pointRef
      await display(row.status, 'observe', confirm)
      if (priorPoint && priorPoint !== actorStep.value?.pointRef)
        notice.value = '原角色请求已结束或已被其他客户端处理。已读取当前进度，未发送旧回复。'
    } else {
      if (prior) {
        guardReplacement(confirm)
        closedInstance = prior
      }
      status.value = undefined
      clear()
      if (closedInstance)
        notice.value =
          '实例 ' +
          closedInstance.slice(0, 6) +
          ' 已关闭。' +
          (instances.value.length ? '请在上方选择要继续的测试实例。' : '可以新建录制，或从用例开始回放。')
      else if (instances.value.length) notice.value = '有多份录制或回放，请在上方选择测试实例。'
    }
  }
  async function boot(file?: string, failure?: ValidationIssue) {
    if (file && failure) return open(file, false, failure)
    await refresh()
    if (file) await open(file)
    else if (!doc.value && status.value) {
      const row = instances.value.find(r => r.status.handle.instance === status.value?.handle.instance)
      if (row?.caseId) await open(row.caseId)
    }
  }
  async function fresh(title: string, fromStart = false, mind?: CaseV1['mind']) {
    if (dirty.value) await save()
    await catalog()
    const { pack, projectId } = project()
    const reflection = fromStart ? doc.value?.mind : mind
    const next = await call('create', {
      ...(reflection ? { mind: reflection } : {}),
      projectId,
      pack,
      policy: 'interactive',
      budget: initialBudget,
      start: fromStart && doc.value ? doc.value.start : {},
      title,
      determinism: fromStart && doc.value ? doc.value.determinism : startSettings(),
    })
    if (!fromStart) {
      doc.value = undefined
      base.value = null
      id.value = ''
      mode.value = 'files'
    }
    debugRole.value = 'test-author'
    await catalog()
    await display(next)
    notice.value = '新实例已就绪，输入和角色回复将保留在本次测试中。'
  }
  async function advance(to: DebugStop) {
    const old = instance()
    const result = await call('advance', { expected: old.handle, to })
    await display(result.status)
    notice.value = result.diagnostics.length
      ? result.diagnostics.map(describe).join(' · ')
      : '本次新增 ' +
        result.committed.length +
        ' 帧 · ' +
        {
          boundary: '已停在所选位置',
          'needs-input': '请先填写这次角色回复，随后继续推进',
          frozen: '已冻结',
          drained: '回合结束',
          'no-frame': '没有新提交',
          failed: '本次执行失败',
          budget: '已到测试额度',
          conflict: '进度已改变',
          ended: '已终止',
        }[result.stopped]
    if (
      (result.stopped === 'boundary' ||
        result.stopped === 'needs-input' ||
        (to.unit === 'round' && (result.stopped === 'drained' || result.stopped === 'no-frame'))) &&
      trace.value &&
      status.value?.handle.instance === old.handle.instance &&
      status.value.handle.revision === result.status.handle.revision
    )
      return reachedEntry(trace.value.entries, old.lastEntry, to)
  }
  async function submit(proposal: DebugSubmitInput, playerOption?: string) {
    const next = await call('submit', { expected: instance().handle, proposal })
    await display(next.status)
    notice.value =
      proposal.kind === 'player'
        ? '玩家输入已就绪' +
          (playerOption && debugRole.value === 'test-author' ? ' · ' + playerOption : '') +
          '，请选择推进方式。'
        : '桩回复已确认。请继续推进，查看实际结果。'
  }
  async function replay(all = false, compare = false) {
    const requested = route.value
    if (dirty.value) await save()
    if (!doc.value || !base.value) throw new Error('请先保存用例。')
    await validate()
    if (requested !== route.value) throw new Error('原回放路径已移除，请核对用例并选择新的路径。')
    const file = { ref: caseRef(), base: base.value, route: requested }
    const compareTrace = compare ? trace.value?.normalizedDigest : undefined
    const next = status.value
      ? await call('replay', { expected: status.value.handle, ...file, ...(compareTrace ? { compareTrace } : {}) })
      : await call('create', { ...file, policy: 'strict' })
    debugRole.value = 'test-author'
    await display(next)
    await catalog()
    if (all) {
      while (
        status.value?.nextStepId &&
        status.value.state !== 'failed' &&
        status.value.state !== 'frozen' &&
        !status.value.pending.length
      ) {
        const result = await call('advance', { expected: status.value.handle, to: { unit: 'round' } })
        status.value = result.status
        if (result.stopped === 'failed' || !status.value.drained) break
      }
      await display(instance())
      notice.value = '已复验 ' + route.value + ' · ' + outcomes[report.value!.status]
    }
  }
  // Read handles intentionally follow the live instance. Bind only a draft
  // that still matches the exact trace the author saw, including its revision.
  async function viewedRecording(handle: DebugHandle) {
    const { draft } = await call('record', { handle, route: handle.branch })
    requireView(handle, (await call('read', { handle })).handle)
    requireView(handle, instance().handle)
    return draft
  }
  async function record() {
    const s = instance()
    if (dirty.value) await save()
    const draft = await viewedRecording(s.handle)
    setDoc(draft, unique('record'), null)
    origin.value = { runId: s.handle.instance, flattened: true }
    if (draft.steps.length) selection.value = { branch: 'main', stepId: draft.steps.at(-1)!.id }
    mode.value = 'case'
    notice.value = '已取得实际输入与桩回复，尚未保存。可回看并添加断言，再点「保存标准用例」。'
    notify()
  }
  async function recordBranch() {
    const s = instance(),
      run = trace.value,
      file = doc.value
    if (
      !run ||
      !currentRun.value ||
      !file ||
      !isManual(s) ||
      stale.value ||
      run.runId !== s.handle.instance ||
      !matched.value ||
      mode.value !== 'case'
    )
      throw new Error('请先打开对应的标准用例，核对工程绑定并完成快照后的回合。')
    if (origin.value?.runId === run.runId && origin.value.registeredBranch)
      throw new Error('已从这个实例添加分支。请先回放刚录制的分支。')
    const draft = await viewedRecording(s.handle)
    const routeId = unique('route')
    const next = mergeRecordedBranch(file, draft, run, routeId)
    await validate(next)
    if (file !== doc.value || status.value !== s || run !== trace.value || mode.value !== 'case')
      throw new Error('实例或用例刚刚改变。请重新核对。')
    const fork = next.branches!.at(-1)!
    doc.value = next
    openedInputs.value = inputKey(next)
    origin.value = { runId: run.runId, flattened: true, registeredBranch: routeId }
    route.value = routeId
    selection.value = { branch: routeId, stepId: fork.steps.at(-1)!.id }
    notice.value =
      '已从 ' + fork.after + ' 后加入 ' + fork.steps.length + ' 个回合。请从右侧加入分支断言，再保存并回放。'
    notify()
  }
  async function markObserved(value: Mark | Mark[]) {
    if (!currentRun.value) throw new Error('实例与当前作品版本不匹配。请先新建录制或重新回放。')
    if (!doc.value) await record()
    if (!binding.value) throw new Error('当前用例和实测轨迹不匹配。请先回放当前用例，或从实测生成新用例。')
    await mark((Array.isArray(value) ? value : [value]).map(item => ({ ...item, step: fileStep(item.step) })))
  }
  async function mark(value: Mark | Mark[]) {
    const items = Array.isArray(value) ? value : [value]
    if (!items.length) return
    if (!doc.value) await record()
    if (mode.value === 'source') await textEdit()
    const ref = items[0]!.step
    edit(d => items.forEach(item => appendMark(d, item)))
    selectStep(ref)
    notice.value = '已加入 ' + ref.stepId + '。保存后回放即可验证。'
  }
  async function rebind() {
    await catalog()
    if (!doc.value) return
    const data = { ...(await program()), pack: project().pack }
    await validate(data)
    doc.value = data
    syncPath()
    mode.value = 'case'
    notify()
    notice.value = '已按本次发布内容重新核对引用。保存后才会替换文件绑定。'
  }
  async function manage(op: 'snapshot.save' | 'snapshot.load' | 'fork' | 'stop' | 'freeze') {
    const expected = instance().handle
    if (op === 'snapshot.save') {
      const result = await call(op, { expected, id: unique('save') })
      snapshots.value = [...snapshots.value, result.snapshot]
      available.set(project().projectId, snapshots.value)
      snapshotIndex.value = snapshots.value.length - 1
      await display(result.status)
      notice.value = '已保存本机静止点，正式存档不受影响。'
    } else if (op === 'snapshot.load' && snapshot.value) {
      await display(await call(op, { expected, snapshot: snapshot.value }))
      await catalog()
      notice.value =
        '已恢复到新实例 ' + instance().handle.instance.slice(0, 6) + '。试走另一条路线后，可以把续录加入左侧用例。'
    } else if (op === 'fork') {
      await display(await call(op, { expected, route: unique('fork') }))
      await catalog()
      notice.value = '已另开分叉实例 ' + instance().handle.instance.slice(0, 6) + '。原实例仍可切回。'
    } else if (op === 'stop') {
      await call(op, { expected })
      closedInstance = expected.instance
      status.value = undefined
      clear()
      await refresh()
    } else if (op === 'freeze') {
      await display(await call(op, { expected }))
    }
  }
  async function interrupt(op: 'stop' | 'freeze') {
    try {
      const { handle: expected } = await call('read', { handle: instance().handle })
      await call(op, { expected })
      notice.value = op === 'freeze' ? '已请求在下一安全点冻结。' : '已请求关闭测试实例。'
    } catch (error) {
      problem(error)
    }
  }
  return {
    call,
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
    tools,
    actorStep,
    connection,
    doc,
    id,
    base,
    selection,
    selectStep,
    selectRoute,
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
    evaluation,
    requests,
    markObserved,
    fileStep,
    observedStep,
    manual,
    ready,
    work,
    problem,
    refresh,
    access,
    edit,
    open,
    save,
    validate,
    flush,
    boot,
    textEdit,
    fresh,
    viewpoint,
    selectInstance,
    windowFor,
    submit,
    advance,
    replay,
    record,
    recordBranch,
    mark,
    manage,
    rebind,
    interrupt,
  }
}
