<script setup lang="ts">
import { computed, onMounted, shallowRef, ref } from 'vue'
import type { OperationGrantBook } from '../../../host/src/editor/operation-grants.ts'
import { editorRequest } from './editor-api.ts'
import { useExplicitSave } from './use-explicit-save.ts'
import { grantRows, granteeRows, setGrant } from './operation-model.ts'

const props = defineProps<{ actor: string; operation?: never } | { operation: string; actor?: never }>()
const emit = defineEmits<{ back: []; saved: [] }>()
const conflict = ref(false),
  notice = ref('')
const byOperation = computed(() => props.operation !== undefined)
const operation = computed(() => book.value?.operations.find(o => o.id === props.operation))
const book = shallowRef<OperationGrantBook>()
const draft = shallowRef<OperationGrantBook['operationGrants']>({})
const busy = ref(false),
  error = ref(''),
  filter = ref('')
const dirty = computed(() => !!book.value && JSON.stringify(book.value.operationGrants) !== JSON.stringify(draft.value))
const rows = computed(() => {
  if (!book.value) return []
  const current = { ...book.value, operationGrants: draft.value }
  if (props.operation !== undefined)
    return granteeRows(current, props.operation).map(({ actor, row }) => ({
      id: actor.id,
      label: actor.name,
      actor: actor.id,
      row,
    }))
  const actor = props.actor
  return grantRows(current, actor).map(row => ({ id: row.id, label: row.op?.label ?? '未解析操作', actor, row }))
})
const visible = computed(() =>
  rows.value.filter(({ id, label }) => (id + ' ' + label).toLowerCase().includes(filter.value.trim().toLowerCase())),
)
function reset(data: OperationGrantBook) {
  book.value = data
  draft.value = data.operationGrants
  conflict.value = false
  notice.value = ''
  error.value = ''
}
async function load() {
  if (busy.value || (dirty.value && !confirm('放弃未保存的授权并重新载入？'))) return
  busy.value = true
  try {
    reset(await editorRequest<OperationGrantBook>('operation-grants'))
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
function change(actor: string, id: string, event: Event) {
  notice.value = ''
  const value = (event.target as HTMLSelectElement).value
  if (value === 'inherit' || value === 'allow' || value === 'deny')
    draft.value = setGrant(draft.value, actor, id, value)
}
async function save() {
  if (busy.value) throw new Error('请等待角色授权载入完成')
  if (!dirty.value || !book.value) return
  if (conflict.value) throw new Error(error.value)
  busy.value = true
  try {
    reset(
      await editorRequest<OperationGrantBook>('operation-grants-save', {
        base: book.value.base,
        operationGrants: draft.value,
      }),
    )
    notice.value = '授权已保存'
    emit('saved')
  } catch (e) {
    conflict.value = (e as { status?: number }).status === 409
    error.value = (e as Error).message + (conflict.value ? '。已保留当前修改，请先记录差异，再重新载入授权。' : '')
    throw e
  } finally {
    busy.value = false
  }
}
const { submit: flush } = useExplicitSave(save)
async function finish(back: boolean) {
  try {
    await flush()
  } catch {
    return
  } // Save failures remain visible next to the draft.
  if (back) emit('back')
}
onMounted(load)
defineExpose({ dirty, flush })
</script>

<template>
  <fieldset :disabled="busy" class="grants">
    <legend>角色操作授权</legend>
    <p v-if="operation">
      <strong>{{ operation.label }}</strong> · {{ operation.id }} · v{{ operation.version }}
    </p>
    <p v-else-if="byOperation && book" role="alert">找不到操作 {{ props.operation }}，请返回交互确认标识后再试。</p>
    <p>继承保留默认和所属组的设置。任一来源拒绝时，拒绝优先。实际可用性还取决于参与阶段、目标和交互条件。</p>
    <p v-if="error" role="alert" class="invalid">{{ error }}</p>
    <div class="grant-actions">
      <template v-if="byOperation">
        <button
          type="button"
          @click="finish(true)"
          :disabled="dirty && conflict"
          data-help="有修改时先保存授权。返回后保留刚才编辑的交互。"
        >
          返回日常交互
        </button>
        <button
          type="button"
          class="primary"
          :disabled="!dirty || conflict"
          :data-help="
            conflict
              ? '作品已在别处更新，请先重新载入授权。'
              : !dirty
                ? '当前没有待保存的授权。'
                : '仅保存角色授权，不改交互内容、组或默认规则。'
          "
          @click="finish(false)"
        >
          保存角色授权
        </button>
      </template>
      <button
        type="button"
        @click="load"
        :data-help="dirty ? '需要先确认放弃未保存的授权。交互内容不受影响。' : '读取当前作品的授权和最新组规则。'"
      >
        重新载入授权
      </button>
      <span role="status" :class="{ changed: dirty }">{{
        busy ? '正在处理授权…' : dirty ? '授权未保存' : notice
      }}</span>
    </div>
    <template v-if="book">
      <label class="grants-filter"
        >{{ byOperation ? '筛选角色' : '筛选操作'
        }}<input
          v-model="filter"
          type="search"
          :aria-label="byOperation ? '筛选角色' : '筛选操作'"
          :placeholder="byOperation ? '输入角色名或标识' : '输入名称或操作标识'"
        /><small>{{ visible.length }} / {{ rows.length }}</small></label
      >
      <p v-if="!visible.length">没有匹配的{{ byOperation ? '角色' : '操作' }}。</p>
      <label v-for="{ id, label, actor, row: r } in visible" :key="id" class="grant">
        <span>
          <strong :class="{ invalid: r.missing }">{{ label }}</strong>
          <small>{{ id }} {{ !byOperation && r.op ? '· v' + r.op.version : '' }}</small>
          <small v-if="r.sources.length">{{ r.sources.join(' · ') }}</small>
        </span>
        <span v-if="r.op" class="access" :class="{ invalid: r.denied, granted: r.granted }">
          <small>{{ r.op.availability.scope === 'world' ? '普通世界' : '活动内' }}</small>
          {{ r.granted ? '授权通过' : r.denied ? '已拒绝' : '未授权' }}
        </span>
        <span v-else class="invalid">引用失效</span>
        <select
          :aria-label="(byOperation ? '执行者 ' : '操作授权 ') + id"
          :value="r.value"
          data-help="继承保留组和默认规则。设为允许也无法覆盖任何来源的拒绝。"
          @change="change(actor, r.id, $event)"
        >
          <option value="inherit">继承</option>
          <option value="allow" :disabled="r.missing">允许</option>
          <option value="deny" :disabled="r.missing">拒绝</option>
        </select>
      </label>
    </template>
  </fieldset>
</template>

<style scoped>
fieldset.grants {
  display: block;
  min-width: 0;
  border: 0;
  padding: 0;
  margin: 0;
  container: grants / inline-size;
  overflow-wrap: anywhere;
}
.grants legend {
  padding: 0;
  font-size: 16px;
  font-weight: 600;
}
.grants p {
  margin: 8px 0;
  line-height: 1.6;
  color: var(--work-muted);
}
.grants strong {
  font-size: 14px;
  color: var(--work-ink);
}
.grant-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 12px 0;
}
.grants :is(input, button, select) {
  height: 32px;
  margin: 0;
}
.grants .grants-filter,
.grants .grant {
  display: grid;
  align-items: center;
  gap: 12px;
  margin: 0;
  padding: 10px 12px;
  border-bottom: 1px solid var(--work-line);
}
.grants .grants-filter {
  grid-template-columns: auto minmax(0, 1fr) auto;
  background: var(--bar);
}
.grants .grant {
  grid-template-columns: minmax(0, 1fr) 7rem 7rem;
}
.grants .grant:is(:hover, :focus-within) {
  background: var(--hover);
}
.grants small {
  display: block;
  line-height: 1.6;
}
.grants .access {
  color: var(--work-muted);
}
.grants .granted,
.grants .changed {
  color: var(--accent);
}
@container grants (max-width: 520px) {
  .grants .grant {
    grid-template-columns: minmax(0, 1fr) 6rem;
    gap: 5px 10px;
  }
  .grant > :first-child {
    grid-column: 1 / -1;
  }
  .grant .access small {
    display: inline;
    margin-right: 6px;
  }
}
</style>
