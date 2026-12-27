<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { PluginConfigBook } from '../../../host/src/editor/plugin-config.ts'
import PluginEditorView from './PluginEditorView.vue'
import ModeConfigFields from './ModeConfigFields.vue'
import { usePackPlugins } from './pack-plugins.ts'

const props = defineProps<{ packId: string; initialPlugin?: string | undefined }>()
const emit = defineEmits<{ open: [section: PluginConfigBook['dedicated'][number]['section']] }>()
const {
  book,
  entry,
  text,
  source,
  value,
  dirty,
  canUseForm,
  busy,
  error,
  notice,
  conflict,
  reload,
  select,
  flush,
  save,
} = usePackPlugins(props.packId, props.initialPlugin)
const unconfigured = computed(() => Object.entries(book.value?.unavailable ?? {}))
const discard = ref(false)
const panel = ref(true)
watch(
  () => entry.value?.id,
  () => (panel.value = true),
)
function chooseForm(special: boolean) {
  panel.value = special
  source.value = false
}
watch(text, () => (discard.value = false))
defineExpose({ dirty, flush })
onMounted(reload)
</script>

<template>
  <section class="plugins" aria-label="插件配置">
    <header>
      <h2>插件配置</h2>
      <button type="button" :disabled="busy" @click="dirty ? (discard = true) : reload()">
        {{ dirty ? '放弃修改并重载' : '重新读取' }}
      </button>
    </header>
    <div v-if="discard && dirty" class="row" role="alert">
      当前草稿尚未保存，确定放弃修改并重新读取吗？
      <button :disabled="busy" @click="discard = false">继续编辑</button>
      <button :disabled="busy" @click="reload">确认放弃</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="conflict" role="alert">文件已更改。草稿仍在，可从完整 JSON 复制备份后重载。</p>
    <p v-if="busy || (notice && !dirty)" role="status">{{ busy ? (book ? '正在保存…' : '正在读取…') : notice }}</p>
    <fieldset v-if="book" :disabled="busy">
      <div v-if="book.dedicated.length" class="row">
        <span>专用编辑器</span>
        <button v-for="page in book.dedicated" :key="page.id" :title="page.id" @click="emit('open', page.section)">
          {{ page.title }}
        </button>
      </div>
      <details v-if="unconfigured.length">
        <summary>未提供通用配置的插件（{{ unconfigured.length }}）</summary>
        <p v-for="[id, reason] in unconfigured" :key="id">{{ id }} · {{ reason }}</p>
      </details>
      <p v-if="book.validation" role="alert">{{ book.validation }}</p>
      <p v-if="!entry">当前工程没有可在此编辑的插件配置。启用带配置声明的玩法后，重新读取即可。</p>
      <template v-else>
        <div class="row" v-if="book.entries.length > 1" role="group" aria-label="选择插件">
          <button
            v-for="item in book.entries"
            :key="item.id"
            :title="item.id"
            :aria-pressed="item.id === entry.id"
            :disabled="item.id === entry.id"
            @click="select(item.id)"
          >
            {{ item.title }}
          </button>
        </div>
        <div class="row">
          <h3>{{ entry.title }}</h3>
          <small>{{ entry.id }} · {{ entry.path }}</small>
        </div>
        <div class="row">
          <button
            v-if="entry.editorView"
            :disabled="source && !canUseForm"
            :aria-pressed="!source && panel"
            @click="chooseForm(true)"
          >
            专用面板
          </button>
          <button
            :disabled="source && !canUseForm"
            :aria-pressed="!source && (!entry.editorView || !panel)"
            @click="chooseForm(false)"
          >
            字段表单
          </button>
          <button :aria-pressed="source" @click="source = true">完整 JSON</button>
          <button class="primary" :disabled="!dirty || !value" @click="save">保存插件配置</button>
          <span v-if="dirty">有未保存修改</span>
        </div>
        <small>切换插件或离开本页时自动保存并校验。已有存档不会随配置改写。</small>
        <p v-for="message in entry.viewWarnings" :key="message" role="alert">{{ message }}</p>
        <template v-if="source">
          <p v-if="!value" role="alert">请填写有效的 JSON 对象。</p>
          <p v-else-if="!canUseForm">当前结构无法用表单完整表示，请直接编辑 JSON。</p>
          <textarea aria-label="插件配置 JSON" spellcheck="false" v-model="text" :aria-invalid="!value" rows="18" />
        </template>
        <PluginEditorView
          v-else-if="entry.editorView && panel"
          :key="entry.id"
          :view="entry.editorView"
          :records="{ ...book, hints: entry.hints }"
          :schema="entry.schema"
          :config="value"
          @change="v => (text = JSON.stringify(v, null, 2))"
        />
        <ModeConfigFields
          v-else
          :key="entry.id"
          mode="plugin"
          :records="{ ...book, hints: entry.hints }"
          :schema="entry.schema"
          :config="value"
          @change="v => (text = JSON.stringify(v, null, 2))"
        />
      </template>
    </fieldset>
  </section>
</template>

<style scoped>
.plugins {
  max-width: 64rem;
  padding: 1rem;
  overflow-wrap: anywhere;
}
header,
.row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
}
header {
  justify-content: space-between;
  border-bottom: 1px solid var(--work-line);
  padding-bottom: 0.75rem;
}
fieldset {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.75rem;
  min-width: 0;
  border: 0;
  padding: 0;
}
fieldset,
.plugins > p,
.plugins > .row {
  margin-top: 0.75rem;
}
h2,
h3 {
  font-weight: 600;
}
.plugins textarea {
  width: 100%;
  font-family: var(--work-mono);
  resize: vertical;
}
</style>
