<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { currentEditorWorkspace, editorRequest } from './editor-api.ts'
import type { StateReferenceReport } from '../../../host/src/editor/state-references.ts'

const props = defineProps<{
  report?: StateReferenceReport | undefined
  query: { kind: 'world' | 'character' | 'local'; id: string; activity?: string; graph?: unknown }
  summaryOnly?: boolean
}>()
const workspace = currentEditorWorkspace()
const inspected = shallowRef<StateReferenceReport>()
const current = computed(() => inspected.value ?? props.report)
const newId = ref('')
const error = ref('')
const busy = ref(false)
let request: AbortController | undefined

function reset() {
  request?.abort()
  request = undefined
  busy.value = false
  inspected.value = undefined
  newId.value = ''
  error.value = ''
}
watch([() => props.report, () => props.query.kind, () => props.query.id, () => props.query.activity], reset)
onBeforeUnmount(reset)
async function check(action: 'delete' | 'rename') {
  if (busy.value || workspace !== currentEditorWorkspace()) return
  const controller = (request = new AbortController())
  busy.value = true
  error.value = ''
  const active = () => request === controller && workspace === currentEditorWorkspace()
  try {
    const result = await editorRequest<StateReferenceReport>(
      'state-references',
      {
        ...props.query,
        action,
        ...(action === 'rename' ? { newId: newId.value.trim() } : {}),
      },
      workspace,
      controller.signal,
    )
    if (active()) inspected.value = result
  } catch (e) {
    if (active()) error.value = (e as Error).message
  } finally {
    if (request === controller) busy.value = false
  }
}
const emit = defineEmits<{ follow: [row: StateReferenceReport['references'][number]] }>()
const labels = { read: '读取', propose: '提议变更', trigger: '状态触发' }
</script>

<template>
  <section class="state-uses" aria-label="状态引用">
    <button v-if="!current" type="button" :disabled="busy" @click="check('delete')">查看引用与变更影响</button>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="current">
      <code v-if="current.stateId">{{ current.stateId }}</code>
      <template
        v-for="row in current.references"
        :key="[row.section, row.id, row.source, row.path, row.access].join('/')"
      >
        <button
          v-if="!summaryOnly && row.section !== 'module'"
          type="button"
          :disabled="busy"
          @click="emit('follow', row)"
        >
          {{ row.label }}
        </button>
        <p v-else>{{ row.label }}</p>
        <small>{{ labels[row.access] }} · {{ row.source }} › {{ row.path }}</small>
      </template>
      <p v-if="!current.references.length && !current.unresolved.length">尚无表单引用</p>
      <details v-if="current.unresolved.length" :open="!current.references.length">
        <summary>
          {{ current.unresolved.some(row => row.documentId) ? '需人工核对的脚本或高级条件' : '需人工核对的脚本' }}（{{
            current.unresolved.length
          }}）
        </summary>
        <p v-for="row in current.unresolved" :key="[row.source, row.reason].join('/')">
          {{ row.source }} › {{ row.reason }}
        </p>
      </details>
      <details>
        <summary>删除或改名预检</summary>
        <p>预检不会修改工程。先迁移相关引用并重新检查，再到工程副本处理原定义。</p>
        <div class="inspect">
          <button type="button" :disabled="busy" @click="check('delete')">重检删除影响</button>
          <label>新标识<input v-model="newId" :disabled="busy" @keydown.enter.prevent /></label>
          <button type="button" :disabled="busy || !newId.trim()" @click="check('rename')">检查改名影响</button>
        </div>
        <div v-if="current.impact" role="status">
          {{ current.impact.newId ? '改为 ' + current.impact.newId : '删除' }} ·
          {{ current.impact.blocked ? '有阻塞项' : '未发现结构化阻塞' }}
          <strong v-if="current.impact.requiresReview"> · 仍需人工核对</strong>
          <p v-for="reason in current.impact.reasons" :key="reason">{{ reason }}</p>
        </div>
      </details>
    </template>
  </section>
</template>

<style scoped>
.state-uses {
  display: grid;
  gap: 0.4rem;
  overflow-wrap: anywhere;
  min-width: 0;
}
.inspect {
  display: flex;
  gap: 0.4rem;
  flex-wrap: wrap;
  align-items: center;
}
.inspect input {
  max-width: 100%;
}
</style>
