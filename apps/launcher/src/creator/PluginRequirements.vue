<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { pluginRequirements } from '../../../host/src/editor/plugin-requirements.ts'
import { editorRequest } from './editor-api.ts'

type Book = Awaited<ReturnType<typeof pluginRequirements>>
const book = ref<Book>()
const rows = ref<{ id: string; version: string; optional?: boolean }[]>([])
const services = ref<Record<string, string>>({})
const servicePatch = computed(() =>
  Object.fromEntries(Object.entries(services.value).filter(([key, id]) => id !== (book.value?.services[key] ?? ''))),
)
const servicesChanged = computed(() => Object.keys(servicePatch.value).length > 0)
const busy = ref(false),
  conflict = ref(false),
  error = ref(''),
  notice = ref('')
const dirty = computed(
  () => !!book.value && (servicesChanged.value || JSON.stringify(rows.value) !== JSON.stringify(book.value.rows)),
)
function load(next: Book) {
  book.value = next
  services.value = { ...next.services }
  rows.value = next.rows.map(({ id, version, optional }) => ({
    id,
    version,
    ...(optional === undefined ? {} : { optional }),
  }))
  conflict.value = false
}
async function run(task: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await task()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function reload() {
  load(await editorRequest<Book>('plugin-requirements'))
}
async function save() {
  if (conflict.value) throw new Error('插件或服务声明有更新，请重新载入')
  if (!book.value || !dirty.value) return
  try {
    load(
      await editorRequest<Book>('plugin-requirements-save', {
        base: book.value.base,
        rows: rows.value,
        ...(servicesChanged.value ? { serviceBase: book.value.serviceBase, services: servicePatch.value } : {}),
      }),
    )
    notice.value = '已保存依赖声明。'
  } catch (e) {
    if ((e as { status?: number }).status === 409) conflict.value = true
    throw e
  }
}
defineExpose({
  dirty,
  async flush() {
    if (busy.value) throw new Error('插件依赖正在处理，请稍后再切换')
    await save()
  },
  reload: () => run(reload),
})
onMounted(() => run(reload))
</script>
<template>
  <section>
    <h2>插件依赖</h2>
    <p>
      仅修改源清单的 <code>requiresPlugins</code> 和
      <code>services</code
      >。声明不会安装、选用、授权或运行插件。启动时必需依赖缺失会阻止打开作品，可选依赖缺失只会提示。
    </p>
    <p role="alert" v-if="error">{{ error }}</p>
    <p role="status" v-if="notice || busy">{{ busy ? '正在核对依赖…' : notice }}</p>
    <aside v-if="book">
      <h3>包内选用的插件（只读）</h3>
      <p v-if="!Object.keys(book.plugins).length">源清单没有选用内容插件。</p>
      <ul v-else>
        <li v-for="(plugin, id) in book.plugins" :key="id">
          <code>{{ id }}</code> · 版本 {{ plugin.version ?? '未指定' }} · 配置路径 {{ plugin.config ?? '未指定' }}
        </li>
      </ul>
    </aside>
    <fieldset v-if="book" :disabled="busy">
      <legend>服务提供方要求</legend>
      <p>
        填写服务提供方 ID，例如状态提供方 <code>official-status</code>。请勿直接填入本机插件安装 ID。留空解除该项要求。
      </p>
      <p>保存只检查声明格式。启动时宿主才核对实际提供方，ID 不符会阻止加载。此处不会切换提供方。</p>
      <div class="providers">
        <label v-for="field in book.serviceFields" :key="field.key">
          <span
            >{{ field.title }} · <code>{{ field.key }}</code></span
          >
          <input :aria-label="field.title + '提供方 ID'" v-model="services[field.key]" placeholder="不限提供方" />
        </label>
      </div>
    </fieldset>
    <fieldset v-if="book" :disabled="busy">
      <legend>插件依赖声明</legend>
      <p>使用插件清单里的稳定 ID。版本支持精确版本 1.2.3、兼容范围 ^1.2.3 和最低版本 &gt;=1.2.3。</p>
      <p v-if="!rows.length">尚未声明插件依赖。</p>
      <div v-for="(row, i) in rows" :key="i" class="row">
        <label
          >插件 ID<input
            :aria-label="'插件 ID ' + (i + 1)"
            maxlength="64"
            v-model="row.id"
            placeholder="如 locked-room"
        /></label>
        <label
          >版本要求<input :aria-label="'版本要求 ' + (i + 1)" v-model="row.version" placeholder="如 ^1.2.3"
        /></label>
        <label class="check"
          ><input :aria-label="'可选依赖 ' + (i + 1)" type="checkbox" v-model="row.optional" />可选依赖</label
        >
        <button type="button" :aria-label="'移除依赖 ' + (i + 1)" @click="rows.splice(i, 1)">移除</button>
      </div>
      <div class="row">
        <button type="button" @click="rows.push({ id: '', version: '' })">添加依赖</button>
        <span v-if="servicesChanged">同时保存服务提供方要求</span>
        <button type="button" class="primary" :disabled="!dirty || conflict" @click="run(save)">保存依赖声明</button>
      </div>
      <aside v-if="!dirty">
        <h3>插件依赖静态核对</h3>
        <p>只核对当前环境提供的静态清单，实际加载结果以目标宿主启动时为准。</p>
        <ul v-if="book.notices.length">
          <li v-for="(text, i) in book.notices" :key="i">{{ text }}</li>
        </ul>
        <p v-else-if="rows.length">静态核对未发现冲突。</p>
      </aside>
    </fieldset>
    <button type="button" :disabled="busy" @click="run(reload)">
      {{ dirty ? '放弃本节修改并重新载入' : '重新核对依赖' }}
    </button>
  </section>
</template>
<style scoped>
section {
  padding: 1rem;
  max-width: 900px;
}
fieldset {
  min-width: 0;
  border: 1px solid var(--work-line, #cad3cc);
  margin: 1rem 0;
}
.row,
.check {
  display: flex;
  flex-wrap: wrap;
  gap: 0.7rem;
  align-items: center;
  margin: 0.7rem 0;
}
.providers {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: 0.7rem;
}
.providers label,
.row label:not(.check) {
  display: grid;
  flex: 1 1 12rem;
  min-width: 0;
  gap: 0.25rem;
}
input {
  min-width: 0;
}
li {
  overflow-wrap: anywhere;
}
[role='alert'] {
  color: #be614f;
}
</style>
