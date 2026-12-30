<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { knowledgeEquality, knowledgeWhen, type Scalar } from '@perspectra/world-pack/editor-fields'
import type { KnowledgeRow, knowledgeBook } from '../../../host/src/editor/knowledge.ts'
import type { playKnowledge } from '../../../host/src/editor/knowledge-play.ts'
import { frameClient, initialBudget, startSettings, unique, describe } from './frame-model.ts'
import type { CaseV1 } from '@perspectra/sdk/debug'
import { useExplicitSave } from './use-explicit-save.ts'
import { editorRequest } from './editor-api.ts'
import ScalarField from './ScalarField.vue'
import KnowledgeConditions from './KnowledgeConditions.vue'
import ConfigReferenceSet from './ConfigReferenceSet.vue'
import {
  knowledgeField,
  knowledgeTermError,
  knowledgeSchema,
  readKnowledgeCondition,
  type KnowledgeCondition,
} from '@perspectra/world-pack/editor-knowledge'
import type { knowledgeFields } from '../../../host/src/editor/knowledge-fields.ts'

import { inOutlineOrder } from './workbench-model.ts'
const props = defineProps<{ initialId: string | undefined; actorOrder?: string[] }>()
const emit = defineEmits<{ frames: [file?: string]; changed: []; reader: [id: string] }>()
type Book = ReturnType<typeof knowledgeBook>
type Saved = Pick<Book, 'rows' | 'maximumCharacters'>
const book = ref<Book>(),
  row = ref<KnowledgeRow>(),
  base = ref<KnowledgeRow | null>(null)
const conditionField = ref<HTMLSelectElement>(),
  trialLine = ref<HTMLInputElement>()
function jump(target?: HTMLElement) {
  target?.scrollIntoView({ block: 'center' })
  target?.focus({ preventScroll: true })
}
const search = ref(''),
  readerFilter = ref(''),
  budget = ref(8000),
  busy = ref(false),
  error = ref(''),
  notice = ref('')
const mode = ref(''),
  advanced = ref(''),
  value = ref<Scalar>(false),
  keywords = ref(''),
  baseline = ref('')
const catalog = ref<Awaited<ReturnType<typeof knowledgeFields>>>(),
  group = ref<KnowledgeCondition>({ match: 'all', terms: [] })
const line = ref(''),
  trialKey = ref(''),
  first = ref<Scalar>(true),
  second = ref<Scalar>(false)
const report = ref<Awaited<ReturnType<typeof playKnowledge>>>()
const expectations = ref<Array<Array<boolean | null>>>([])
const files = ref<string[]>([])
const savingTrial = ref<number>()
let settings: CaseV1['determinism'] | undefined
const trialLabel = (index: number) => (report.value?.variable ? (index === 0 ? 'A' : 'B') : '默认')
const conflict = ref<{ field: string; current: KnowledgeRow | number | null; proposed: KnowledgeRow | number }>()
const copy = <T,>(x: T): T => JSON.parse(JSON.stringify(x))
const title = (r: KnowledgeRow) =>
  r.text
    .split(/\r?\n/)
    .find(s => s.trim())
    ?.replace(/^#+\s*/, '')
    .slice(0, 50) || r.documentId
const variables = computed(
  () => book.value?.candidates.variables.filter(v => !v.editable || catalog.value?.managedKeys.includes(v.key)) ?? [],
)
const readers = computed(() => inOutlineOrder(book.value?.candidates.readers ?? [], props.actorOrder))
const focusedReader = computed(() => readers.value.find(r => r.id === readerFilter.value))
const condition = computed(() => variables.value.find(v => mode.value === 'var:' + v.key))
const trialVar = computed(() => variables.value.find(v => v.key === trialKey.value))
const rows = computed(
  () =>
    book.value?.rows.filter(
      r =>
        (r.documentId + ' ' + r.text).toLowerCase().includes(search.value.trim().toLowerCase()) &&
        (!readerFilter.value || r.audience === 'public' || r.characterIds.includes(readerFilter.value)),
    ) ?? [],
)
const display = (v: Scalar | null) => (v === true ? '是' : v === false ? '否' : String(v ?? '默认'))
const audience = computed(() =>
  row.value?.audience === 'public'
    ? '所有角色'
    : readers.value
        .filter(r => row.value?.characterIds.includes(r.id))
        .map(r => r.name)
        .join('、') || '待选读者',
)
function documentRole(r: KnowledgeRow) {
  if (r.usage === 'memory_seed') return '开局记忆'
  if (r.usage === 'author_note') return '作者备注'
  if (r.audience === 'director_visible') return '导演可见'
  if (r.audience === 'author_only') return '仅作者可见'
  return ''
}
const role = computed(() => (row.value ? documentRole(row.value) : ''))
function changeAudience(audience: KnowledgeRow['audience']) {
  const r = row.value!
  r.audience = audience
  if (audience !== 'character_private') r.characterIds = []
  if (documentRole(r)) r.delivery = null
}
function changeUsage(usage: KnowledgeRow['usage']) {
  const r = row.value!
  r.usage = usage
  if (usage === 'author_note') changeAudience('author_only')
  else if (usage !== 'world_context') changeAudience('character_private')
}
const signature = computed(() =>
  JSON.stringify([row.value, mode.value, value.value, advanced.value, keywords.value, group.value]),
)
const dirty = computed(() => !!row.value && signature.value !== baseline.value)
const unsaved = computed(() => dirty.value || (!!book.value && budget.value !== book.value.maximumCharacters))
const locked = computed(() => busy.value || !!conflict.value)
watch(
  [signature, line, trialKey, first, second, budget],
  () => {
    report.value = undefined
  },
  { flush: 'sync' },
)
function setTrial(key: string) {
  trialKey.value = key
  const v = trialVar.value
  if (!v) return
  first.value = v.initial
  second.value =
    v.options?.find(s => s !== v.initial) ??
    (typeof v.initial === 'boolean'
      ? !v.initial
      : typeof v.initial === 'number'
        ? v.initial === Number.MAX_SAFE_INTEGER
          ? v.initial - 1
          : v.initial + 1
        : '')
}
function pick(selected?: KnowledgeRow, fresh = false) {
  const item =
    selected ??
    (fresh
      ? ({
          documentId: 'document:entry-' + crypto.randomUUID().slice(0, 8),
          text: '',
          usage: 'world_context',
          audience: 'public',
          characterIds: [],
          delivery: { keywords: [], constant: true, priority: 0 },
        } as KnowledgeRow)
      : undefined)
  base.value = selected ? copy(selected) : null
  row.value = item ? copy(item) : undefined
  const schema = item?.delivery?.when,
    equality = knowledgeEquality(schema)
  const parsed = readKnowledgeCondition(schema)
  const editable = parsed && canEdit(parsed)
  group.value = editable ? parsed : { match: 'all', terms: [] }
  mode.value = schema
    ? editable && equality && variables.value.some(v => v.key === equality.key)
      ? 'var:' + equality.key
      : editable
        ? 'group'
        : 'advanced'
    : ''
  value.value = equality?.value ?? false
  advanced.value = schema ? JSON.stringify(schema, null, 2) : '{"type":"object"}'
  keywords.value = item?.delivery?.keywords.join('\n') ?? ''
  baseline.value = signature.value
  setTrial(condition.value?.key ?? '')
  line.value = item?.delivery?.keywords[0] ?? ''
  report.value = undefined
  conflict.value = undefined
}
async function refresh(id?: string) {
  const [b, fields] = await Promise.all([
    editorRequest<Book>('knowledge', { includeDocuments: true }),
    editorRequest<Awaited<ReturnType<typeof knowledgeFields>>>('knowledge-fields'),
  ])
  book.value = b
  catalog.value = fields
  budget.value = book.value.maximumCharacters
  if (id && readers.value.some(r => r.id === id)) {
    readerFilter.value = id
    pick(rows.value.find(r => r.characterIds.includes(id)) ?? rows.value[0])
  } else pick(id ? book.value.rows.find(r => r.documentId === id) : rows.value[0])
}
async function run(fn: () => Promise<void>, trial?: number) {
  if (busy.value) return
  savingTrial.value = trial
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function request(operation: string, body: Record<string, unknown>) {
  try {
    return await editorRequest<Saved>(operation, body)
  } catch (e) {
    const err = e as { status?: number; details?: typeof conflict.value }
    if (err.status === 409 && err.details) {
      conflict.value = err.details
    }
    throw e
  }
}
function proposed() {
  const r = copy(row.value!)
  if (r.delivery) {
    if (keywords.value !== r.delivery.keywords.join('\n'))
      r.delivery.keywords = keywords.value
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean)
    if (mode.value === 'group') r.delivery.when = knowledgeSchema(group.value)
    else if (mode.value === 'advanced') r.delivery.when = JSON.parse(advanced.value)
    else if (condition.value) r.delivery.when = knowledgeWhen(condition.value.key, value.value)
    else delete r.delivery.when
  }
  return r
}
async function save() {
  if (!book.value) return
  if (conflict.value) throw new Error('请先核对并发修改')
  if (budget.value !== book.value.maximumCharacters) {
    const out = await request('knowledge-budget', {
      base: book.value.maximumCharacters,
      maximumCharacters: budget.value,
    })
    book.value.maximumCharacters = out.maximumCharacters
    notice.value = '已保存每轮字符上限'
  }
  if (!dirty.value) return
  const next = proposed(),
    out = await request('knowledge-save', {
      includeDocuments: true,
      base: base.value,
      row: next,
      ...(next.delivery &&
      mode.value === 'group' &&
      JSON.stringify(next.delivery.when) !== JSON.stringify(base.value?.delivery?.when)
        ? { condition: group.value }
        : {}),
    })
  book.value.rows = out.rows
  const utterance = line.value,
    key = trialKey.value,
    a = first.value,
    b = second.value
  pick(out.rows.find(r => r.documentId === next.documentId))
  line.value = utterance
  trialKey.value = key
  first.value = a
  second.value = b
  notice.value = '知识条目已保存'
}
const { pending: saving, submit: saveNow } = useExplicitSave(save)
async function flush() {
  if (saving.value) return saving.value
  if (busy.value) throw new Error('知识库正在处理，请稍后再切换')
  await save()
}
defineExpose({ dirty: unsaved, flush, reload: () => run(() => refresh(row.value?.documentId)) })
function select(id?: string, recipient?: string) {
  void run(async () => {
    await save()
    await refresh(id)
    if (!id) {
      if (recipient && !readers.value.some(r => r.id === recipient)) throw new Error('这名角色已改变，请刷新读者列表。')
      search.value = ''
      readerFilter.value = recipient ?? ''
      pick(undefined, true)
      if (recipient && row.value) {
        changeAudience('character_private')
        row.value.characterIds = [recipient]
        baseline.value = signature.value
      }
    }
  })
}
function toggle(enabled: boolean) {
  if (!row.value) return
  row.value.delivery = enabled ? copy(base.value?.delivery ?? { constant: true, priority: 0, keywords: [] }) : null
}
async function play() {
  await save()
  if (!base.value) return
  report.value = undefined
  report.value = await editorRequest<Awaited<ReturnType<typeof playKnowledge>>>('knowledge-play', {
    documentId: base.value.documentId,
    expected: base.value,
    text: line.value,
    ...(trialKey.value ? { variable: trialKey.value, values: [first.value, second.value] } : {}),
  })
  settings = startSettings()
  files.value = []
  expectations.value = report.value.trials.map(t =>
    t.actors.map(r => (r.requests.length === 1 ? r.requests[0]!.received : null)),
  )
}
async function saveTrial(i: number) {
  const observed = report.value
  const t = observed?.trials[i]
  if (!observed || !t || !settings || files.value[i]) return
  const call = frameClient()
  const { project } = await call('describe', {})
  if (!project || project.pack.exportDigest !== observed.publication)
    throw new Error('工程自测试后已改变，请重新核对模型请求。')
  const evidence = t.actors.flatMap(({ id }, j) => {
    const present = expectations.value[i]?.[j]
    return typeof present === 'boolean'
      ? [
          {
            kind: 'knowledge' as const,
            at: { actorId: id, activation: 1, window: 1, attempt: 1 },
            documentId: observed.documentId,
            present,
          },
        ]
      : []
  })
  if (!evidence.length) throw new Error('没有可定位的角色请求。请在世界帧中逐个检查窗口。')
  const scenario: CaseV1 = {
    schemaVersion: 'perspectra/scenario/v1',
    title:
      '知识投递 ' +
      trialLabel(i) +
      ' · ' +
      (observed.variable ? observed.variable + ' = ' + display(t.value) : '默认开局') +
      ' · ' +
      title(base.value!),
    pack: project.pack,
    budget: initialBudget,
    determinism: settings,
    unmatched: 'abstain',
    start: observed.variable && t.value !== null ? { status: { public: { [observed.variable]: t.value } } } : {},
    steps: [{ id: 'listen', say: observed.text, expect: { evidence } }],
  }
  const ref = {
    projectId: project.projectId,
    caseId: unique(observed.variable ? 'knowledge-' + trialLabel(i).toLowerCase() : 'knowledge'),
  }
  const validation = await call('case.validate', { ref, scenario, mode: 'resolve' })
  if (!validation.valid) throw new Error(validation.diagnostics.map(describe).join(' · '))
  await call('case.put', { ref, scenario, base: null })
  files.value[i] = ref.caseId
  emit('changed')
  notice.value = '已新建 creator-tests/' + ref.caseId + '.json。打开世界帧即可回放。'
}
function resolveConflict(keep: boolean) {
  const c = conflict.value
  if (!c || !book.value) return
  if (c.current === null) {
    if (keep) {
      const draft = copy(c.proposed as KnowledgeRow)
      pick(undefined, true)
      const empty = baseline.value
      pick(draft)
      base.value = null
      baseline.value = empty
    } else pick()
  } else if (typeof c.current === 'number') {
    book.value.maximumCharacters = c.current
    if (!keep) budget.value = c.current
  } else {
    const current = c.current,
      proposed = c.proposed as KnowledgeRow
    if (!book.value.rows.some(r => r.documentId === current.documentId)) book.value.rows.push(current)
    else book.value.rows = book.value.rows.map(r => (r.documentId === current.documentId ? current : r))
    let resolved = copy(proposed)
    if (!keep) {
      if (c.field === current.documentId) resolved = copy(current)
      else
        for (const field of c.field.slice(current.documentId.length + 1).split(', ')) {
          const [group, key] = field.split('.')
          const from = group === 'delivery' && key ? current.delivery : current
          const to = group === 'delivery' && key ? resolved.delivery : resolved
          if (!from || !to) continue
          const property = key ?? group!
          if (Object.hasOwn(from, property)) Object.assign(to, { [property]: Reflect.get(from, property) })
          else Reflect.deleteProperty(to, property)
        }
    }
    pick(current)
    const saved = baseline.value
    pick(resolved)
    base.value = copy(current)
    baseline.value = saved
  }
  conflict.value = undefined
  error.value = ''
  notice.value = keep ? '请核对条目后保存' : '已采用已保存值'
}
function focusField(field: string) {
  document.getElementById('knowledge-' + field)?.focus()
}
function canEdit(condition: KnowledgeCondition) {
  const book = catalog.value
  return !!book && condition.terms.every(t => !knowledgeTermError(book.fields, book.actors, t))
}
function setMode(next: string) {
  if (next === 'advanced' && mode.value !== 'advanced') {
    try {
      advanced.value = JSON.stringify(proposed().delivery?.when ?? { type: 'object' }, null, 2)
    } catch {
      /* Keep the existing schema while the form is incomplete. */
    }
  }
  if (next === 'group') {
    let raw: unknown = condition.value ? knowledgeWhen(condition.value.key, value.value) : undefined
    if (mode.value === 'advanced') {
      try {
        raw = JSON.parse(advanced.value)
      } catch {
        /* Start from the last editable condition. */
      }
    }
    const read = readKnowledgeCondition(raw)
    if (read && canEdit(read)) group.value = { ...read, match: read.match === 'one' ? 'all' : read.match }
    else if (!group.value.terms.length)
      group.value = {
        match: 'all',
        terms: [{ path: ['characterId'], comparison: 'eq', value: catalog.value?.actors[0]?.value ?? '' }],
      }
  }
  mode.value = next
  if (condition.value) value.value = condition.value.initial
}
onMounted(() => void run(() => refresh(props.initialId)))
</script>
<template>
  <section class="knowledge">
    <header>
      <h2>知识库</h2>
      <div class="actions">
        <button v-if="focusedReader" :disabled="locked" @click="emit('reader', focusedReader.id)">
          返回{{ focusedReader.name }}
        </button>
        <button v-if="focusedReader" class="primary" :disabled="locked" @click="select(undefined, focusedReader.id)">
          为{{ focusedReader.name }}新建私有知识
        </button>
        <button :disabled="locked" @click="select()">新建条目</button>
      </div>
    </header>
    <p v-if="error" role="alert">{{ error }}</p>
    <div class="actions">
      <small>先选读者，再按每人已知的状态设置投放条件。常驻条目也要满足条件。可对比两个开局的实际收件。</small>
      <button
        v-if="row?.delivery"
        :disabled="locked"
        data-help="跳到本条知识的投放条件。只有指定读者满足条件时才有机会收到。"
        @click="jump(conditionField)"
      >
        投放条件
      </button>
      <button v-if="row && !role" :disabled="locked" @click="jump(trialLine)">对照测试</button>
    </div>
    <p role="status" class="status-line">{{ busy ? '正在处理…' : notice }}</p>
    <div v-if="conflict" class="conflict">
      <strong>并发修改 · {{ conflict.field }}</strong>
      <p>请选择要保留的版本，再继续编辑。选择后仍可核对并修改内容。</p>
      <details>
        <summary>对照已保存值与我的修改</summary>
        <pre>{{ JSON.stringify(conflict.current, null, 2) }}</pre>
        <pre>{{ JSON.stringify(conflict.proposed, null, 2) }}</pre>
      </details>
      <button @click="resolveConflict(false)">采用已保存值</button
      ><button @click="resolveConflict(true)">带入我的版本并核对</button>
    </div>
    <fieldset v-if="book" :disabled="locked">
      <aside>
        <input v-model="search" aria-label="查找知识" type="search" placeholder="查正文或 ID" />
        <select v-model="readerFilter" aria-label="按读者筛选">
          <option value="">全部读者</option>
          <option v-for="r in readers" :key="r.id" :value="r.id">{{ r.name }} · {{ r.id }}</option>
        </select>
        <button
          v-for="r in rows"
          :key="r.documentId"
          class="entry"
          :aria-pressed="row?.documentId === r.documentId"
          @click="select(r.documentId)"
        >
          <b>{{ title(r) }}</b
          ><small>{{ documentRole(r) ? documentRole(r) + ' · ' : '' }}{{ r.documentId }}</small>
        </button>
        <p v-if="!rows.length">没有匹配的条目。</p>
        <label>每轮字符上限<input type="number" min="100" max="65536" v-model.number="budget" /></label
        ><button v-if="budget !== book.maximumCharacters" @click="run(saveNow)">保存上限</button>
      </aside>
      <article v-if="row">
        <h3>{{ base ? title(base) : '新建知识条目' }}</h3>
        <label>条目 ID · 必填<input v-model="row.documentId" :readonly="!!base" /></label>
        <div class="pair">
          <label
            >用途 · 必填<select
              :value="row.usage"
              :disabled="!!base && !!role"
              @change="changeUsage(($event.target as HTMLSelectElement).value as KnowledgeRow['usage'])"
            >
              <option value="world_context">世界设定</option>
              <option value="portrayal">角色塑造</option>
              <option v-if="!base || role" value="memory_seed">开局记忆</option>
              <option v-if="!base || role" value="author_note">作者备注</option>
            </select></label
          >
          <label
            >读者范围 · 必填<select
              id="knowledge-readers"
              :value="row.audience"
              :disabled="row.usage !== 'world_context' || (!!base && !!role)"
              @change="changeAudience(($event.target as HTMLSelectElement).value as KnowledgeRow['audience'])"
            >
              <option value="public">所有角色</option>
              <option value="character_private">指定角色</option>
              <option v-if="!base || role" value="author_only">仅作者可见</option>
              <option v-if="!base || role" value="director_visible">导演可见</option>
            </select></label
          >
        </div>
        <template v-if="row.audience === 'character_private'">
          <p>指定读者 · 至少一人</p>
          <ConfigReferenceSet
            id="knowledge-selected"
            :key="row.documentId"
            tabindex="-1"
            label="指定读者"
            :choices="readers"
            :values="row.characterIds"
            :min="1"
            @change="ids => (row!.characterIds = ids)"
          />
        </template>
        <p v-if="row.usage === 'memory_seed'">新开局时，正文会成为指定角色的直接观察。它不参与世界书投放。</p>
        <p v-else-if="role">正文随世界包导出，不投放给角色。持有包文件的人仍可阅读，请勿写入机密。</p>
        <label
          >正文 · 必填<textarea v-model="row.text" rows="5" :placeholder="role || '写下角色有机会知道的设定'" />
        </label>
        <label v-if="!role" class="check"
          ><input
            type="checkbox"
            :checked="!!row.delivery"
            @change="toggle(($event.target as HTMLInputElement).checked)"
          />参与世界书投放</label
        >
        <template v-if="row.delivery">
          <div class="pair">
            <label
              >触发方式<select id="knowledge-trigger" v-model="row.delivery.constant">
                <option :value="true">常驻</option>
                <option :value="false">命中任一关键词</option>
              </select></label
            >
            <label
              >优先级 · 必填<input
                type="number"
                step="1"
                id="knowledge-priority"
                v-model.number="row.delivery.priority"
            /></label>
          </div>
          <label
            >关键词 · {{ row.delivery.constant ? '选填' : '至少一个，每行一个'
            }}<textarea rows="2" v-model="keywords" />
          </label>
          <label
            >投放条件 · 选填<select
              ref="conditionField"
              id="knowledge-condition"
              data-help="逐名读者检查条件。要核实线索是否投递，查看对应阶段该角色的实际请求。"
              data-help-label="投放条件"
              :value="mode"
              @change="setMode(($event.target as HTMLSelectElement).value)"
            >
              <option value="">无条件</option>
              <option v-for="v in variables" :key="v.key" :value="'var:' + v.key">
                {{ v.label }} · {{ v.key }}{{ v.readable ? '' : '（角色获知后）' }}
              </option>
              <option value="group">组合条件 · 按已有字段选择</option>
              <option value="advanced">高级 JSON Schema</option>
            </select></label
          >
          <label v-if="condition"
            >角色已知值等于<ScalarField toggle-label="角色已知值等于" :definition="condition" v-model="value"
          /></label>
          <KnowledgeConditions
            v-if="mode === 'group' && catalog"
            :group="group"
            :book="catalog"
            @change="v => (group = v)"
          />
          <label v-if="mode === 'advanced'"
            >条件 JSON Schema<textarea v-model="advanced" rows="6" spellcheck="false" />
          </label>
        </template>
        <section v-if="!role" class="flow" aria-label="投放流程">
          <h4>投放流程</h4>
          <ol v-if="row.delivery">
            <li>
              <button @click="focusField(row.audience === 'public' ? 'readers' : 'selected')">{{ audience }}</button>
            </li>
            <li>
              <button @click="focusField('condition')">
                {{
                  condition
                    ? condition.label + ' = ' + display(value)
                    : mode === 'group'
                      ? (group.match === 'any' ? '任一满足' : '全部满足') +
                        ' · ' +
                        group.terms
                          .map(t => knowledgeField(catalog?.fields ?? [], t.path, t.activity)?.label)
                          .join('、')
                      : mode === 'advanced'
                        ? '高级条件'
                        : '无条件'
                }}
              </button>
            </li>
            <li>
              <button @click="focusField('trigger')">{{ row.delivery.constant ? '常驻' : '命中关键词' }}</button>
            </li>
            <li>
              <button @click="focusField('priority')">
                优先级 {{ row.delivery.priority }} · 上限 {{ budget }} 字符
              </button>
            </li>
          </ol>
          <p v-else>这条文档尚未加入世界书。</p>
        </section>
        <div class="actions">
          <button class="primary" :disabled="!dirty" @click="run(saveNow)">保存条目</button
          ><button v-if="dirty" @click="run(() => refresh(base?.documentId))">放弃本次输入</button>
        </div>
        <section v-if="!role" class="trial">
          <h3>投放对照测试</h3>
          <p>
            同一句发言，两个独立的开局。要看同一存档在剧情变化前后的投递，请在<button @click="emit('frames')">
              世界帧调试器</button
            >逐步查看「知识投递」。
          </p>
          <label>玩家发言<input ref="trialLine" v-model="line" maxlength="2000" placeholder="备用灯在哪里？" /></label>
          <label
            >对照变量<select :value="trialKey" @change="setTrial(($event.target as HTMLSelectElement).value)">
              <option value="">只用默认开局</option>
              <option v-for="v in variables" :key="v.key" :value="v.key">{{ v.label }} · {{ v.key }}</option>
            </select></label
          >
          <div v-if="trialVar" class="pair">
            <label>开局 A<ScalarField toggle-label="开局 A" :definition="trialVar" v-model="first" /></label
            ><label>开局 B<ScalarField toggle-label="开局 B" :definition="trialVar" v-model="second" /></label>
          </div>
          <button @click="run(play)" :disabled="!line.trim() || (!base && !dirty) || (!!trialVar && first === second)">
            核对模型请求
          </button>
          <template v-if="report">
            <p>
              预期按实测预填，请核对后保存。只有一次普通请求且证据完整的角色会加入用例。多次请求请在世界帧按窗口分别检查。
            </p>
            <table>
              <caption>
                同一句发言 ·
                {{
                  report.text
                }}
              </caption>
              <thead>
                <tr>
                  <th>起点</th>
                  <th>角色</th>
                  <th>本轮请求中的条目</th>
                  <th>预期</th>
                </tr>
              </thead>
              <tbody v-for="(t, i) in report.trials" :key="i">
                <tr v-for="(r, j) in t.actors" :key="r.id">
                  <td>
                    {{
                      report.variable
                        ? '开局 ' + trialLabel(i) + ' · ' + report.variable + ' = ' + display(t.value)
                        : '默认开局'
                    }}
                  </td>
                  <td>
                    {{ r.name }}<small>{{ r.id }}</small>
                  </td>
                  <td>
                    {{
                      r.requests
                        .map(q => (q.received === null ? '证据不足' : q.received ? '收到正文' : '未收到正文'))
                        .join('、') || '未发起请求'
                    }}
                  </td>
                  <td>
                    <label v-if="typeof expectations[i]?.[j] === 'boolean'" class="check"
                      ><input
                        type="checkbox"
                        :disabled="!!files[i]"
                        v-model="expectations[i]![j]"
                        :aria-label="'开局 ' + trialLabel(i) + ' · ' + r.name + ' 应收到'"
                      />{{ expectations[i]![j] ? '应收到' : '应未收到' }}</label
                    ><span v-else>不计入</span>
                  </td>
                </tr>
                <tr v-if="!t.actors.length">
                  <td colspan="4">本轮没有角色模型请求</td>
                </tr>
                <tr>
                  <td colspan="4">
                    <div class="trial-save">
                      <button
                        v-if="files[i]"
                        data-help="查看刚保存的标准用例，用正式回放核对每个角色的投递。"
                        @click="emit('frames', files[i])"
                      >
                        在世界帧中打开 {{ trialLabel(i) }}
                      </button>
                      <button
                        v-else
                        class="primary"
                        :disabled="!row.delivery || !expectations[i]?.some(v => typeof v === 'boolean')"
                        :data-help="
                          busy
                            ? '请等待当前操作完成，不会自动排队。'
                            : '把起点和已核对的角色请求存为独立标准用例。保存后可在世界帧中回放。'
                        "
                        @click="run(() => saveTrial(i), i)"
                      >
                        保存开局 {{ trialLabel(i) }} 为标准用例
                      </button>
                      <small aria-live="polite">
                        <template v-if="files[i]">已新建 {{ files[i] }} · 请回放验证</template>
                        <template v-else-if="savingTrial === i && busy"
                          >正在保存开局 {{ trialLabel(i) }}，请稍候。</template
                        >
                        <template v-else-if="busy && savingTrial !== undefined"
                          >正在保存开局 {{ trialLabel(savingTrial) }}，完成后可保存 {{ trialLabel(i) }}。</template
                        >
                        <template v-else-if="savingTrial === i && error">{{ error }}</template>
                        <template v-else-if="!row.delivery">此文档未投放。</template>
                        <template v-else-if="!expectations[i]?.some(v => typeof v === 'boolean')"
                          >没有可核对的角色请求。</template
                        >
                      </small>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </template>
        </section>
      </article>
    </fieldset>
  </section>
</template>
<style scoped>
.knowledge {
  color: #243e35;
  padding: 22px 26px;
  min-width: 0;
}
.knowledge header,
.actions,
.pair {
  display: flex;
  align-items: center;
  gap: 12px;
}
.knowledge .actions {
  flex-wrap: wrap;
}
.knowledge header {
  flex-wrap: wrap;
  justify-content: space-between;
}
.knowledge h2,
.knowledge h3 {
  margin: 0 0 10px;
}
.knowledge h4 {
  margin: 0;
}
.knowledge fieldset {
  display: grid;
  grid-template-columns: minmax(160px, 30%) minmax(0, 1fr);
  border: 0;
  border-top: 1px solid #cad3cc;
  padding: 0;
  margin: 14px 0;
  min-width: 0;
}
.knowledge aside {
  padding: 16px 15px 0 0;
  border-right: 1px solid #cad3cc;
}
.knowledge article {
  padding: 16px;
  max-width: 760px;
  min-width: 0;
}
.knowledge .status-line {
  min-height: 1.5em;
  margin: 2px 0;
}
.knowledge small {
  display: block;
  overflow-wrap: anywhere;
}
.knowledge label {
  display: grid;
  gap: 4px;
  margin: 10px 0;
  font-size: 14px;
}
.pair > label {
  flex: 1;
  min-width: 0;
}
.knowledge :deep(input:not([type='checkbox'])),
.knowledge :deep(select),
.knowledge textarea {
  box-sizing: border-box;
  width: 100%;
  font: inherit;
  color: inherit;
  padding: 7px;
  border: 1px solid #a9b8af;
  border-radius: 4px;
  background: white;
}
.knowledge aside select {
  margin: 6px 0;
}
.knowledge button {
  cursor: pointer;
  font: inherit;
  color: inherit;
  background: white;
  border: 1px solid #acbcb0;
  border-radius: 4px;
  padding: 6px 10px;
}
.knowledge button:disabled {
  opacity: 0.55;
  cursor: default;
}
.knowledge .primary,
.entry[aria-pressed='true'] {
  background: #285344;
  color: #fff;
}
.entry {
  width: 100%;
  display: block;
  text-align: left;
  margin: 4px 0;
}
.knowledge .check {
  display: flex;
  align-items: center;
  gap: 8px;
}
.flow {
  background: #edf2eb;
  border-block: 1px solid var(--work-line, #c4d0c8);
  padding: 10px 14px;
  margin: 14px 0;
}
.flow ol {
  display: flex;
  flex-wrap: wrap;
  list-style: none;
  gap: 6px;
  padding: 0;
  margin: 6px 0;
}
.flow li + li:before {
  content: '→';
  margin-right: 6px;
}
.knowledge details,
.trial {
  margin-top: 18px;
  border-top: 1px solid #cad3cc;
  padding-top: 12px;
}
.knowledge summary {
  cursor: pointer;
}
.knowledge table {
  border-collapse: collapse;
  text-align: left;
  width: 100%;
  font-size: 14px;
  margin-top: 10px;
}
.knowledge td,
.knowledge th {
  border-bottom: 1px solid #cad3cc;
  padding: 6px;
}
.trial-save {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
}
.trial-save small {
  flex: 1 1 14rem;
  min-height: 1.5em;
}
.knowledge caption {
  text-align: left;
}
.knowledge [role='alert'] {
  color: #93372b;
}
.conflict pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
@media (max-width: 760px) {
  .knowledge {
    padding: 14px;
  }
  .knowledge fieldset {
    grid-template-columns: 1fr;
  }
  .knowledge aside {
    border: 0;
  }
  .knowledge article {
    padding: 14px 0;
  }
}
</style>
