import { defineStore } from 'pinia'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import type { CreatorInspectionSnapshot } from '../../../host/src/runtime/creator-inspection.ts'
import type { CreatorHistoryItem } from '../../../host/src/runtime/creator-history.ts'
import type { CreatorRecord } from '../../../host/src/runtime/creator-records.ts'
import { buildConversation, buildTrace, type ConversationEntry, type RecordSummary } from './model.ts'
import { KIND_LABEL } from './format.ts'
import { creatorSource, type CreatorMeta, type CreatorSource } from './source.ts'
import { EMPTY_TIMELINE_FILTERS, type TimelineFilters } from './timeline.ts'
import type { ConsoleView, NameTables, Selection, StatusTone, TraceKind, TraceNode } from './types.ts'

/** 接口单次上限 100；一屏按一页加载，更早内容按需向前翻。 */
const PAGE = 100
const DETAIL_WINDOW = 80
export const POLL_MS = 3000

export interface ServerFilters {
  characterId: string
  entityId: string
  search: string
}
export interface LocalFilters {
  kinds: TraceKind[]
  tones: StatusTone[]
}
export const EMPTY_SERVER: ServerFilters = { characterId: '', entityId: '', search: '' }
export const EMPTY_LOCAL: LocalFilters = { kinds: [], tones: [] }

export const useCreatorStore = defineStore('creator', () => {
  const token = ref('')
  let source: CreatorSource = creatorSource('')
  const meta = ref<CreatorMeta>({ title: '', storyline: '', characters: [] })

  /** 快照含递归 JSON 结构；用 shallowRef 避免深层类型展开，替换时整体赋值。 */
  const world = shallowRef<CreatorInspectionSnapshot | null>(null)
  const history = shallowRef<CreatorHistoryItem[]>([])
  const records = shallowRef<RecordSummary[]>([])
  const details = shallowRef<Record<string, CreatorRecord>>({})
  const loading = ref(false)
  const busy = ref(false)
  const error = ref('')
  const updatedAt = ref('')
  const added = ref(0)
  const pollError = ref('')
  const follow = ref(true)

  const server = ref<ServerFilters>({ ...EMPTY_SERVER })
  const local = ref<LocalFilters>({ ...EMPTY_LOCAL })
  const showProcess = ref(false)
  const selection = shallowRef<Selection | null>(null)
  const stack = shallowRef<Selection[]>([])
  const detailOpen = ref(false)

  const navCollapsed = ref(false)
  const view = ref<ConsoleView>('conversation')
  const entityHistory = shallowRef<Record<string, CreatorHistoryItem[]>>({})
  /** 角色详情：currentView、最近请求与已安装档案分层。 */
  const characterDetails = shallowRef<Record<string, CreatorInspectionSnapshot['character']>>({})
  /** 关联跳转目标：对应视图把它滚动到可见位置。 */
  const focusKey = ref('')
  watch(follow, value => {
    if (value) {
      added.value = 0
      focusKey.value = ''
    }
  })
  /** 已扫描到的历史下界；向前翻页从这里继续。 */
  const historyFloor = ref(0)
  const recordFloor = ref(0)
  const recordTotal = ref(0)
  /** 末端候选来自 history 的 selection；切换期间接口返回 409，这里只展示最近一次成功读取。 */
  const candidate = ref<{ id: string | null; ids: string[]; tailId: string | null }>({
    id: null,
    ids: [],
    tailId: null,
  })

  const preview = computed(() => !token.value)
  const captureEnabled = computed(() => world.value?.captureEnabled ?? false)
  const sourceBusy = computed(() => (preview.value ? false : (world.value?.busy ?? false)))
  const paused = computed(() => world.value?.paused === true)
  const characters = computed(() => world.value?.characters ?? [])
  const entities = computed(() => world.value?.entities ?? [])
  const activities = computed(() => world.value?.activities ?? [])
  const truncated = computed(() => historyFloor.value > 0)

  const names = computed<NameTables>(() => {
    const tables: NameTables = { characters: {}, entities: {}, locations: {} }
    for (const character of characters.value) tables.characters[character.id] = character.name
    for (const entity of entities.value) tables.entities[entity.id] = entity.name
    for (const location of meta.value.locations ?? []) tables.locations[location.id] = location.name
    for (const character of characters.value)
      if (character.locationId && character.locationName)
        tables.locations[character.locationId] = character.locationName
    for (const item of history.value) {
      const data = item.event.data as Record<string, unknown>
      const bind = (table: Record<string, string>, id: unknown, name: unknown) => {
        if (typeof id === 'string' && typeof name === 'string' && !table[id]) table[id] = name
      }
      if (item.event.eventType === 'location.upsert') bind(tables.locations, data.locationId, data.name)
      if (item.event.eventType === 'entity.upsert') bind(tables.entities, data.entityId, data.name)
      if (item.event.eventType === 'character.upsert') bind(tables.characters, data.characterId, data.name)
    }
    return tables
  })

  function label(id: string | null | undefined, table: keyof NameTables = 'characters') {
    if (!id) return ''
    return names.value[table][id] ?? id.replace(/^[a-z-]+:/u, '')
  }

  const trace = computed<TraceNode[]>(() =>
    buildTrace({ history: history.value, records: records.value, details: details.value, names: names.value }),
  )
  const visibleTrace = computed(() =>
    trace.value.filter(node => {
      if (!showProcess.value && node.processing) return false
      if (local.value.kinds.length && !local.value.kinds.includes(node.kind)) return false
      if (local.value.tones.length && !local.value.tones.includes(node.tone)) return false
      return true
    }),
  )
  const conversation = computed<ConversationEntry[]>(() => buildConversation(visibleTrace.value))
  /** 时间线同时保留行动记录与已提交裁定事件：二者分属规则泳道与行为者泳道。 */
  const timelineTrace = computed<TraceNode[]>(() =>
    buildTrace({
      history: history.value,
      records: records.value,
      details: details.value,
      names: names.value,
      keepResolved: true,
    }),
  )
  /** 时间线自己的筛选；切换页面后保留，在工具栏中始终可见并可一键清除。 */
  const timelineFilters = ref<TimelineFilters>({ ...EMPTY_TIMELINE_FILTERS })
  const timelineCharacters = computed(() => {
    const listed = characters.value.map(character => ({ id: character.id, name: character.name }))
    if (listed.length) return listed
    return meta.value.characters
  })

  function mergeHistory(items: CreatorHistoryItem[]) {
    if (!items.length) return 0
    const seen = new Set(history.value.map(item => item.event.seq))
    const fresh = items.filter(item => !seen.has(item.event.seq))
    if (fresh.length) history.value = [...history.value, ...fresh].sort((a, b) => a.event.seq - b.event.seq)
    return fresh.length
  }

  function mergeRecords(items: RecordSummary[]) {
    const table = new Map(records.value.map(record => [record.id, record]))
    const before = table.size
    for (const record of items) table.set(record.id, record)
    const next = [...table.values()].sort(
      (a, b) => a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id),
    )
    records.value = next
    return next.length - before
  }

  function queryFilters() {
    const active = server.value
    return {
      ...(active.characterId ? { characterId: active.characterId } : {}),
      ...(active.entityId ? { entityId: active.entityId } : {}),
      ...(active.search ? { search: active.search } : {}),
    }
  }

  // 事件游标表示已经检查过的范围。筛选没有命中时也应前进。
  let historyCursor = 0
  let recordCursor = 0
  let revision = 0
  const inflight = new Map<string, Promise<CreatorRecord>>()
  const entityCursors = new Map<string, number>()
  const incomplete = ref(0)

  /** 换实例、候选或查询范围后，不再使用旧的分页结果及详情。 */
  function resetWindow() {
    revision++
    historyCursor = 0
    recordCursor = 0
    inflight.clear()
    entityCursors.clear()
    history.value = []
    records.value = []
    details.value = {}
    characterDetails.value = {}
    entityHistory.value = {}
    selection.value = null
    stack.value = []
    detailOpen.value = false
    focusKey.value = ''
    added.value = 0
    incomplete.value = 0
    historyFloor.value = 0
    recordFloor.value = 0
    recordTotal.value = 0
    candidate.value = { id: null, ids: [], tailId: null }
  }

  function checkVersion(actual: string, expected = world.value?.worldVersion) {
    if (actual !== expected) throw new Error('故事候选已切换，请刷新后查看。')
  }

  /** 同一条正文只读取一次。点击正在预取的记录时也能等到正文或收到错误。 */
  async function loadRecordDetail(recordId: string): Promise<CreatorRecord> {
    const cached = details.value[recordId]
    if (cached && cached.summary.status !== 'pending') return cached
    const active = inflight.get(recordId)
    if (active) return active
    const ticket = revision
    const pending = source.records({ recordId, limit: 1 }).then(snapshot => {
      if (!snapshot.record) throw new Error('记录不存在，或已被容量淘汰。')
      if (ticket === revision) {
        checkVersion(snapshot.scope.worldVersion)
        details.value = { ...details.value, [recordId]: snapshot.record }
      }
      return snapshot.record
    })
    inflight.set(recordId, pending)
    try {
      return await pending
    } finally {
      if (ticket === revision) inflight.delete(recordId)
    }
  }

  // 正文接口每次读取一条。默认只取可见的行动链及召回，展开处理过程或进入时间线再补全。
  const detailScope = computed(() => {
    if (view.value === 'timeline' || (showProcess.value && (view.value === 'conversation' || view.value === 'trace')))
      return 'all'
    return view.value === 'characters' ? 'turns' : 'visible'
  })
  watch(detailScope, () => void loadWindowDetails(revision))
  let batch = 0
  async function loadWindowDetails(ticket: number) {
    const current = ++batch
    const actionDecisions = new Set(
      records.value.flatMap(r => (r.kind === 'action' && r.decisionId ? [r.decisionId] : [])),
    )
    const queue = records.value
      .filter(record => {
        const cached = details.value[record.id]
        if (cached) return cached.summary.status === 'pending'
        if (detailScope.value === 'all' || record.kind === 'action' || record.kind === 'recall') return true
        if (detailScope.value === 'turns' && record.kind === 'turn') return true
        return !!record.decisionId && actionDecisions.has(record.decisionId)
      })
      .slice(-DETAIL_WINDOW)
    let failed = 0
    await Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (ticket === revision && current === batch && queue.length) {
          const record = queue.shift()!
          try {
            await loadRecordDetail(record.id)
          } catch {
            // 保留列表摘要，标明正文不完整，下次刷新再读。
            failed++
          }
        }
      }),
    )
    if (ticket === revision && current === batch) incomplete.value = failed
  }

  /** 世界与正在检查的角色来自同一个快照。自动、手动刷新均保留当前阅读位置。 */
  async function sync(reset: boolean, targetSeq?: number) {
    if (!reset && (busy.value || loading.value)) return
    if (reset) {
      resetWindow()
      error.value = ''
    }
    busy.value = reset
    loading.value = !reset
    let ticket = revision
    try {
      const current = detailOpen.value ? selection.value : null
      const characterId = current?.kind === 'character' ? current.id : undefined
      const snapshot = await source.debug(characterId ? { characterId, limit: 50 } : {})
      if (ticket !== revision) return
      if (
        world.value &&
        (world.value.worldVersion !== snapshot.worldVersion || snapshot.headSeq < world.value.headSeq)
      ) {
        resetWindow()
        ticket = revision
        reset = true
        follow.value = true
        timelineFilters.value = { ...EMPTY_TIMELINE_FILTERS }
      }
      const query = queryFilters()
      // 物品可能只在开局登记过。按物品筛选从登记开始，点击已知变更则直接读取它所在的区间。
      const endSeq = targetSeq ?? (query.entityId ? 0 : snapshot.headSeq)
      const afterSeq = reset ? Math.max(0, endSeq - PAGE) : historyCursor
      const historyPage =
        reset || snapshot.headSeq > historyCursor ? await source.history({ afterSeq, limit: PAGE, ...query }) : null
      if (ticket !== revision) return
      if (historyPage) checkVersion(historyPage.worldVersion, snapshot.worldVersion)
      // 物品关联由历史接口按保管关系和结构化目标判断，私有记录没有物品筛选。
      let offset = 0
      let recordPage
      if (!query.entityId) {
        offset = reset
          ? Math.max(0, (await source.records({ offset: 0, limit: 1, ...query })).total - PAGE)
          : Math.max(0, recordCursor - 20)
        if (ticket !== revision) return
        recordPage = await source.records({ offset, limit: PAGE, ...query })
        if (ticket !== revision) return
        checkVersion(recordPage.scope.worldVersion, snapshot.worldVersion)
      }

      world.value = snapshot
      if (
        !reset &&
        characterId &&
        current === selection.value &&
        detailOpen.value &&
        snapshot.character?.id === characterId
      ) {
        characterDetails.value = { [characterId]: snapshot.character }
      }
      let fresh = 0
      if (historyPage) {
        const scope = historyPage.selection
        if (scope) candidate.value = { id: scope.candidateId, ids: scope.candidateIds, tailId: scope.tailId }
        if (reset) historyFloor.value = afterSeq
        historyCursor = historyPage.nextAfterSeq
        fresh += mergeHistory(historyPage.items)
      }
      if (recordPage) {
        if (reset) recordFloor.value = offset
        recordCursor = recordPage.nextOffset
        recordTotal.value = recordPage.total
        fresh += mergeRecords(recordPage.items)
      }
      updatedAt.value = new Date().toISOString()
      if (follow.value || reset) added.value = 0
      else added.value += fresh
      pollError.value = ''
      error.value = ''
      if (detailOpen.value && current?.kind === 'entity' && selection.value === current)
        await loadEntityHistory(current.id)
      if (ticket === revision) await loadWindowDetails(ticket)
    } catch (cause) {
      if (ticket !== revision) return
      if (reset) error.value = cause instanceof Error ? cause.message : '读取失败，请确认游戏仍在运行。'
      else pollError.value = '同步中断，当前显示上次读取的内容。'
    } finally {
      if (ticket === revision) {
        busy.value = false
        loading.value = false
      }
    }
  }

  const load = () => sync(true)
  const poll = () => (busy.value || loading.value ? Promise.resolve() : sync(!world.value || !!error.value))

  async function loadOlder(kind: 'history' | 'records') {
    const floor = kind === 'history' ? historyFloor : recordFloor
    if (busy.value || loading.value || !floor.value) return
    busy.value = true
    const ticket = revision
    const offset = Math.max(0, floor.value - PAGE)
    try {
      if (kind === 'history') {
        const snapshot = await source.history({ afterSeq: offset, limit: PAGE, ...queryFilters() })
        if (ticket !== revision) return
        checkVersion(snapshot.worldVersion)
        mergeHistory(snapshot.items)
      } else {
        const snapshot = await source.records({ offset, limit: PAGE, ...queryFilters() })
        if (ticket !== revision) return
        checkVersion(snapshot.scope.worldVersion)
        mergeRecords(snapshot.items)
        await loadWindowDetails(ticket)
      }
      if (ticket === revision) floor.value = offset
    } catch {
      if (ticket === revision) pollError.value = '读取更早内容失败，请稍后重新载入。'
    } finally {
      if (ticket === revision) busy.value = false
    }
  }

  const loadOlderHistory = () => loadOlder('history')
  const loadOlderRecords = () => loadOlder('records')

  async function applyServer(next: Partial<ServerFilters>, targetSeq?: number) {
    server.value = { ...server.value, ...next }
    follow.value = true
    added.value = 0
    await sync(true, targetSeq)
  }

  async function resetFilters() {
    server.value = { ...EMPTY_SERVER }
    local.value = { ...EMPTY_LOCAL }
    await load()
  }

  function setLocal(next: Partial<LocalFilters>) {
    focusKey.value = ''
    local.value = { ...local.value, ...next }
  }

  /** 角色筛选走服务端查询，这样加载窗口里就是这个角色自己的事件与记录。 */
  async function focusCharacter(id: string) {
    await applyServer({ characterId: server.value.characterId === id ? '' : id })
  }

  async function setCapture(enabled: boolean) {
    try {
      await source.setCapture(enabled)
      if (world.value) world.value = { ...world.value, captureEnabled: enabled }
    } catch {
      error.value = '采集开关未生效，请确认实例仍在运行。'
    }
  }

  function select(next: Selection, options: { stack?: boolean } = {}) {
    if (
      options.stack !== false &&
      detailOpen.value &&
      selection.value &&
      (selection.value.kind !== next.kind || selection.value.id !== next.id)
    )
      stack.value = [...stack.value, selection.value]
    else if (!detailOpen.value) stack.value = []
    if (next.node?.key !== focusKey.value) focusKey.value = ''
    selection.value = next
    detailOpen.value = true
  }

  const selectedKey = computed(() => selection.value?.node?.key ?? '')

  /** 点击消息或条目：私有记录读正文，已提交事件直接展示。 */
  function selectNode(node: TraceNode) {
    const name = label(node.characterId) || '世界'
    if (node.recordId) select({ kind: 'record', id: node.recordId, label: `${KIND_LABEL[node.kind]} · ${name}`, node })
    else select({ kind: 'event', id: node.key, label: `${KIND_LABEL[node.kind]} · ${name}`, node })
  }

  function selectEntity(id: string, name: string) {
    select({ kind: 'entity', id, label: `物品 · ${name}` })
  }
  function selectCharacter(id: string, section?: Selection['section']) {
    select({ kind: 'character', id, label: `角色 · ${label(id)}`, ...(section ? { section } : {}) })
  }
  function showFailures() {
    view.value = 'trace'
    showProcess.value = true
    local.value = { kinds: [], tones: ['danger'] }
    follow.value = true
  }

  function closeDetail() {
    detailOpen.value = false
  }
  function back() {
    const previous = stack.value.at(-1)
    stack.value = stack.value.slice(0, -1)
    if (previous) selection.value = previous
    else detailOpen.value = false
  }
  const canGoBack = computed(() => stack.value.length > 0)

  async function loadEntityHistory(entityId: string) {
    const cursor = entityCursors.get(entityId)
    if (cursor !== undefined && cursor >= (world.value?.headSeq ?? 0)) return
    const ticket = revision
    const snapshot = await source.history({ entityId, afterSeq: cursor ?? 0, limit: PAGE })
    if (ticket !== revision || cursor !== entityCursors.get(entityId)) return
    checkVersion(snapshot.worldVersion)
    entityCursors.set(entityId, snapshot.nextAfterSeq)
    entityHistory.value = { ...entityHistory.value, [entityId]: [...entityFlow(entityId), ...snapshot.items] }
  }
  const entityFlow = (entityId: string) => entityHistory.value[entityId] ?? []

  async function loadCharacterDetail(characterId: string) {
    const ticket = revision
    const current = selection.value
    const snapshot = await source.debug({ characterId, limit: 50 })
    if (ticket !== revision || selection.value !== current || !detailOpen.value) return
    checkVersion(snapshot.worldVersion)
    if (snapshot.character?.id !== characterId) throw new Error('当前快照中没有这个角色。')
    const previous = characterDetails.value[characterId]
    if (!previous || previous.currentView.asOfWorldSeq <= snapshot.character.currentView.asOfWorldSeq)
      characterDetails.value = { [characterId]: snapshot.character }
  }
  const characterDetail = (characterId: string) => characterDetails.value[characterId] ?? null

  const selectionDetail = computed(() => (selection.value ? (details.value[selection.value.id] ?? null) : null))
  const limitations = computed(() => world.value?.limitations ?? [])
  const selectionNode = computed(() => {
    const node = selection.value?.node
    return node ? (trace.value.find(n => n.key === node.key) ?? node) : null
  })
  /** 失败项默认收在“处理过程”里，用计数提示它们确实存在。 */
  const failureCount = computed(() => trace.value.filter(node => node.tone === 'danger').length)
  const hiddenProcessCount = computed(() =>
    showProcess.value ? 0 : trace.value.filter(node => node.processing).length,
  )

  function focus(nodeKey: string) {
    if (nodeKey !== focusKey.value) {
      focusKey.value = nodeKey
      return
    }
    // 重复定位同一条时也要滚回目标，避免两次赋值在同一帧被合并。
    focusKey.value = ''
    const ticket = revision
    void nextTick(() => {
      if (ticket === revision && !focusKey.value) focusKey.value = nodeKey
    })
  }
  /**
   * 在轨迹页或时间线定位同一条记录。轨迹页用行动记录取代同一行动的裁定事件、并默认收起处理过程，
   * 所以定位前先换成轨迹里实际存在的键，并按需展开处理过程。
   */
  function reveal(target: 'trace' | 'timeline', nodeKey: string) {
    let key = nodeKey
    if (target === 'trace') {
      const node = timelineTrace.value.find(item => item.key === nodeKey)
      if (node && !trace.value.some(item => item.key === nodeKey) && node.actionId) {
        const replacement = trace.value.find(item => item.kind === 'action' && item.actionId === node.actionId)
        if (replacement) key = replacement.key
      }
      const shown = trace.value.find(item => item.key === key)
      if (shown?.processing) showProcess.value = true
      if (shown && local.value.kinds.length && !local.value.kinds.includes(shown.kind))
        local.value = { ...local.value, kinds: [] }
      if (shown && local.value.tones.length && !local.value.tones.includes(shown.tone))
        local.value = { ...local.value, tones: [] }
    }
    follow.value = false
    view.value = target
    // 目标页面在下一次渲染后才挂载，挂载后再发出定位。
    void nextTick(() => focus(key))
  }
  async function revealEntity(target: 'trace' | 'timeline', entityId: string, seq: number) {
    const key = 'e' + seq
    if (!history.value.some(item => item.event.seq === seq)) {
      const loadingItem = applyServer({ ...EMPTY_SERVER, entityId }, seq)
      const ticket = revision
      await loadingItem
      if (revision !== ticket || error.value) return
    }
    reveal(target, key)
  }

  async function timelineForCharacter(characterId: string) {
    timelineFilters.value = { ...EMPTY_TIMELINE_FILTERS, characterIds: [characterId] }
    follow.value = true
    view.value = 'timeline'
    // 排除其他角色的旧查询会同时遮住新角色的观察、关联行动和规则记录。
    if (server.value.characterId || server.value.entityId || server.value.search) await resetFilters()
    else local.value = { ...EMPTY_LOCAL }
  }
  /** 页面的游戏名、故事线与角色名；失败时保留旧值，由数据读取的错误提示说明。 */
  async function loadMeta() {
    try {
      const current = source
      const info = await current.meta()
      if (source === current) meta.value = info
    } catch {
      /* the snapshot load reports connection errors */
    }
  }
  /** 请求视图直接读写同一数据源，避免在页面里另建一条连接。 */
  async function inspectRequests(enabled?: boolean) {
    const ticket = revision
    const snapshot = await source.requests(enabled)
    if (ticket === revision && world.value && snapshot.enabled !== world.value.captureEnabled)
      world.value = { ...world.value, captureEnabled: snapshot.enabled }
    return snapshot
  }
  /** 立绘标记页读写包里的 stage.json，同样走这一条数据源。 */
  function readStage() {
    return source.stage()
  }
  function saveStage(...args: Parameters<CreatorSource['saveStage']>) {
    return source.saveStage(...args)
  }
  function attach(nextToken: string) {
    if (token.value === nextToken) return
    token.value = nextToken
    source = creatorSource(nextToken)
    resetWindow()
    world.value = null
    meta.value = { title: '', storyline: '', characters: [] }
    busy.value = false
    loading.value = false
    error.value = ''
    pollError.value = ''
    updatedAt.value = ''
    server.value = { ...EMPTY_SERVER }
    local.value = { ...EMPTY_LOCAL }
    timelineFilters.value = { ...EMPTY_TIMELINE_FILTERS }
  }

  return {
    token,
    meta,
    loadMeta,
    inspectRequests,
    readStage,
    saveStage,
    preview,
    world,
    history,
    records,
    details,
    loading,
    busy,
    error,
    pollError,
    updatedAt,
    added,
    follow,
    server,
    local,
    showProcess,
    selection,
    detailOpen,
    incomplete,
    navCollapsed,
    view,
    entityHistory,
    characterDetails,
    historyFloor,
    recordFloor,
    recordTotal,
    candidate,
    focusKey,
    captureEnabled,
    sourceBusy,
    paused,
    characters,
    entities,
    activities,
    truncated,
    names,
    label,
    trace,
    timelineTrace,
    timelineFilters,
    timelineCharacters,
    reveal,
    revealEntity,
    timelineForCharacter,
    visibleTrace,
    conversation,
    selectionDetail,
    selectionNode,
    limitations,
    failureCount,
    hiddenProcessCount,
    canGoBack,
    attach,
    load,
    poll,
    loadOlderHistory,
    loadOlderRecords,
    applyServer,
    resetFilters,
    setLocal,
    focusCharacter,
    setCapture,
    select,
    selectNode,
    selectEntity,
    selectCharacter,
    showFailures,
    selectedKey,
    closeDetail,
    back,
    loadEntityHistory,
    entityFlow,
    loadCharacterDetail,
    characterDetail,
    ensureDetail: loadRecordDetail,
    focus,
  }
})
