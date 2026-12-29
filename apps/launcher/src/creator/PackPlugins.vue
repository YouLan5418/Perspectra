<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { PluginConfigBook } from '../../../host/src/editor/plugin-config.ts'
import PluginEditorView from './PluginEditorView.vue'
import ModeConfigFields from './ModeConfigFields.vue'
import { rulePluginField } from './capability-directory.ts'
import { usePackPlugins } from './pack-plugins.ts'
import { issuePath } from './config-form.ts'

const props = defineProps<{ packId: string; initialPlugin?: string | undefined }>()
const emit = defineEmits<{
  open: [section: PluginConfigBook['dedicated'][number]['section'], id?: undefined, field?: string | undefined]
}>()
const {
  cards,
  seats,
  cancelCards,
  prepareCards,
  enableCards,
  book,
  entry,
  text,
  source,
  value,
  dirty,
  canUseForm,
  formProblem,
  busy,
  error,
  issues,
  notice,
  conflict,
  reload,
  select,
  flush,
  save,
} = usePackPlugins(props.packId, props.initialPlugin)
const unconfigured = computed(() => Object.entries(book.value?.unavailable ?? {}))
const opponents = computed(() => cards.value?.characters.filter(c => c.id !== cards.value?.player) ?? [])
const discard = ref(false)
const panel = ref(true)
watch(
  () => entry.value?.id,
  () => {
    panel.value = true
    focusPath.value = []
  },
)
const focusPath = ref<string[]>([])
function locate(path: string) {
  const keys = issuePath(path)
  const properties = entry.value?.schema.properties
  if (
    !keys.length ||
    !canUseForm.value ||
    !properties ||
    typeof properties !== 'object' ||
    !Object.hasOwn(properties, keys[0]!)
  ) {
    source.value = true
    return
  }
  focusPath.value = keys
  chooseForm(false)
}
watch(issues, list => {
  if (list[0]?.path && !source.value) locate(list[0].path)
})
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
    <fieldset v-if="cards" :disabled="busy" aria-label="开设牌桌">
      <h3>卡牌与竞价</h3>
      <p v-if="cards.configExists">将沿用现有 {{ cards.file }} 里的名单和设置。</p>
      <template v-else>
        <p v-if="cards.enabled">缺少 {{ cards.file }}。选择对手后可补建这份配置。</p>
        <p>选择两名非玩家角色作为首批对手。开局时对手需要与玩家同场。密封竞价仅支持两名对手。</p>
        <p v-if="opponents.length < 2">请先在「角色与认知」中创建至少两名非玩家角色。</p>
        <div class="row">
          <label v-for="actor in opponents" :key="actor.id">
            <input
              type="checkbox"
              v-model="seats"
              :value="actor.id"
              :disabled="seats.length === 2 && !seats.includes(actor.id)"
            />
            {{ actor.name }}
          </label>
        </div>
      </template>
      <div class="row">
        <button
          type="button"
          class="primary"
          :disabled="!cards.configExists && seats.length !== 2"
          @click="enableCards"
        >
          启用牌桌
        </button>
        <button type="button" @click="cancelCards">取消</button>
      </div>
    </fieldset>
    <div v-else-if="!busy && (book ? !book.selectedPlugins.includes('official-cards') : error)" class="row">
      <button type="button" @click="prepareCards">{{ book ? '开设牌桌' : '检查牌桌配置' }}</button>
    </div>
    <fieldset v-if="book" :disabled="busy || !!cards">
      <div v-if="book.dedicated.length" class="row">
        <span>专用编辑器</span>
        <button
          v-for="page in book.dedicated"
          :key="page.id"
          :title="page.id"
          @click="emit('open', page.section, undefined, rulePluginField(page.id))"
        >
          {{ page.title }}
        </button>
      </div>
      <details v-if="unconfigured.length">
        <summary>未提供通用配置的插件（{{ unconfigured.length }}）</summary>
        <p v-for="[id, reason] in unconfigured" :key="id">{{ id }} · {{ reason }}</p>
      </details>
      <p v-for="notice in book.notices" :key="notice" role="status">{{ notice }}</p>
      <p v-if="book.validation" role="alert">已保存版本 · {{ book.validation }}</p>
      <p v-if="'referenceWarning' in book && book.referenceWarning" role="alert">{{ book.referenceWarning }}</p>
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
          <small v-if="entry.dependencies?.length">依赖 {{ entry.dependencies.join('、') }}</small>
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
        <div v-for="issue in issues" :key="issue.path + issue.message" class="row">
          <button type="button" v-if="issue.path" @click="locate(issue.path)">定位 {{ issue.path }}</button>
          <span>{{ issue.message }}</span>
        </div>
        <p v-for="message in entry.viewWarnings" :key="message" role="alert">{{ message }}</p>
        <template v-if="source">
          <p v-if="!value" role="alert">请填写有效的 JSON 对象。</p>
          <p v-else-if="!canUseForm">{{ formProblem }}。当前结构无法用表单完整表示，请直接编辑 JSON。</p>
          <textarea aria-label="插件配置 JSON" spellcheck="false" v-model="text" :aria-invalid="!value" rows="18" />
        </template>
        <PluginEditorView
          v-else-if="entry.editorView && panel"
          :key="entry.id"
          :view="entry.editorView"
          :records="{
            ...book,
            hints: entry.hints,
            issues,
            stateInputs: 'stateInputs' in entry ? entry.stateInputs : undefined,
          }"
          :schema="entry.schema"
          :config="value"
          @change="v => (text = JSON.stringify(v, null, 2))"
        />
        <ModeConfigFields
          v-else
          :key="entry.id + JSON.stringify(focusPath)"
          :initial-path="focusPath"
          mode="plugin"
          :records="{
            ...book,
            hints: entry.hints,
            issues,
            stateInputs: 'stateInputs' in entry ? entry.stateInputs : undefined,
          }"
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
