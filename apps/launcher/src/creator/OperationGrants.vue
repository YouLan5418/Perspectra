<script setup lang="ts">
import { computed, onMounted, shallowRef, ref } from 'vue'
import type { OperationGrantBook } from '../../../host/src/editor/operation-grants.ts'
import { editorRequest } from './editor-api.ts'
import { grantRows, setGrant } from './operation-model.ts'

const props = defineProps<{ actor: string }>()
const book = shallowRef<OperationGrantBook>()
const draft = shallowRef<OperationGrantBook['operationGrants']>({})
const busy = ref(false),
  error = ref(''),
  filter = ref('')
const dirty = computed(() => !!book.value && JSON.stringify(book.value.operationGrants) !== JSON.stringify(draft.value))
const rows = computed(() => (book.value ? grantRows({ ...book.value, operationGrants: draft.value }, props.actor) : []))
const visible = computed(() =>
  rows.value.filter(r => (r.id + ' ' + (r.op?.label ?? '')).toLowerCase().includes(filter.value.trim().toLowerCase())),
)
function reset(data: OperationGrantBook) {
  book.value = data
  draft.value = data.operationGrants
  error.value = ''
}
async function load() {
  if (busy.value || (dirty.value && !confirm('放弃当前角色未保存的授权并重新载入？'))) return
  busy.value = true
  try {
    reset(await editorRequest<OperationGrantBook>('operation-grants'))
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
function change(id: string, event: Event) {
  const value = (event.target as HTMLSelectElement).value
  if (value === 'inherit' || value === 'allow' || value === 'deny')
    draft.value = setGrant(draft.value, props.actor, id, value)
}
async function flush() {
  if (!dirty.value || !book.value) return
  if (busy.value) throw new Error('请等待角色授权载入完成')
  busy.value = true
  try {
    reset(
      await editorRequest<OperationGrantBook>('operation-grants-save', {
        base: book.value.base,
        operationGrants: draft.value,
      }),
    )
  } catch (e) {
    error.value =
      (e as Error).message +
      ((e as { status?: number }).status === 409 ? '。已保留当前修改，重新载入后可按最新设置调整。' : '')
    throw e
  } finally {
    busy.value = false
  }
}
onMounted(load)
defineExpose({ dirty, flush })
</script>

<template>
  <fieldset :disabled="busy" class="grants">
    <legend>角色操作授权</legend>
    <p>继承保留默认和所属组的设置。任一来源拒绝时，拒绝优先。实际可用性还取决于参与阶段、目标和交互条件。</p>
    <p v-if="error" role="alert" class="invalid">{{ error }}</p>
    <button type="button" @click="load">重新载入授权</button>
    <template v-if="book">
      <label>筛选操作<input v-model="filter" type="search" placeholder="输入名称或操作标识" /></label>
      <p v-if="!visible.length">没有匹配的操作。</p>
      <label v-for="r in visible" :key="r.id" class="grant">
        <span>
          <strong :class="{ invalid: r.missing }">{{ r.op?.label ?? '未解析操作' }}</strong>
          <small>{{ r.id }} {{ r.op ? '· v' + r.op.version : '' }}</small>
          <small v-if="r.sources.length">{{ r.sources.join(' · ') }}</small>
          <small v-if="r.op"
            >{{ r.op.availability.scope === 'world' ? '普通世界' : '活动内' }} ·
            {{ r.granted ? '授权通过' : r.denied ? '已拒绝' : '未授权' }}</small
          >
        </span>
        <select :aria-label="'操作授权 ' + r.id" :value="r.value" @change="change(r.id, $event)">
          <option value="inherit">继承</option>
          <option value="allow" :disabled="r.missing">允许</option>
          <option value="deny" :disabled="r.missing">拒绝</option>
        </select>
      </label>
    </template>
  </fieldset>
</template>

<style scoped>
.grants {
  min-width: 0;
}
.grants .grant {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 6rem;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--work-line);
  overflow-wrap: anywhere;
}
.grant small {
  display: block;
  line-height: 1.6;
}
</style>
