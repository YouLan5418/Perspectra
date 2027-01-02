<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { editorRequest } from './editor-api.ts'
import type { worldSetup } from '../../../host/src/editor/world-setup.ts'
import type { ConfigObject, SetupKind } from '@perspectra/world-pack/editor-config'
import CognitionKeyEditor from './CognitionKeyEditor.vue'
import ModeConfigFields from './ModeConfigFields.vue'
import { formNames } from './config-form.ts'
import { setupActor } from './workbench-model.ts'
type Book = ReturnType<typeof worldSetup>
const props = defineProps<{
  initialCharacter?: string | undefined
  initialKind?: string | undefined
  initialGoals?: boolean
  scopedActor?: boolean
  scope?: 'world' | 'actor' | 'all' | 'compatibility'
}>()
const emit = defineEmits<{ opening: [] }>()
const actorKinds: SetupKind[] = ['portrayal', 'cognition', 'memory']
const scope = props.scope ?? (props.scopedActor ? 'actor' : 'all')
const worldKinds: SetupKind[] = ['world', 'presentation', 'manifestation']
const kinds: SetupKind[] =
  scope === 'actor'
    ? actorKinds
    : scope === 'world'
      ? worldKinds
      : scope === 'compatibility'
        ? ['reaction']
        : [...worldKinds, ...actorKinds, 'reaction']
function changeReaction(event: Event) {
  const profile = (event.target as HTMLSelectElement).value
  draft.value = profile === 'disabled' ? { mode: 'disabled' } : { mode: 'responsive', profile }
}
const book = ref<Book>(),
  draft = ref<ConfigObject>({}),
  character = ref(''),
  busy = ref(false),
  error = ref(''),
  notice = ref(''),
  conflict = ref(false)
const dirty = computed(() => book.value && JSON.stringify(draft.value) !== JSON.stringify(book.value.config))
function load(b: Book) {
  book.value = b
  draft.value = JSON.parse(JSON.stringify(b.config))
  conflict.value = false
}
async function read(kind: SetupKind, actor: string) {
  const next = await editorRequest<Book>('world-setup', { kind, character: actor })
  character.value = setupActor(next.records.characters, next.records.player, actor)
  load(next)
}
async function save() {
  if (!dirty.value || !book.value) return
  const { kind, file, config } = book.value
  try {
    load(
      await editorRequest<Book>('world-setup-save', {
        kind,
        character: character.value,
        file,
        base: config,
        config: draft.value,
      }),
    )
    notice.value = formNames[kind] + '已保存'
  } catch (e) {
    if ((e as { status?: number }).status === 409) conflict.value = true
    throw e
  }
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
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
async function switchTo(kind: SetupKind, actor: string, event?: Event) {
  if (event) (event.target as HTMLSelectElement).value = character.value
  await run(async () => {
    await save()
    await read(kind, actor)
  })
}
defineExpose({
  setupKind: computed(() => book.value?.kind),
  currentCharacter: character,
  dirty,
  async flush() {
    if (busy.value) throw new Error('请等开局设置操作完成')
    await save()
  },
})
onMounted(() => run(() => read(kinds.find(k => k === props.initialKind) ?? kinds[0]!, props.initialCharacter ?? '')))
</script>
<template>
  <section class="setup">
    <h2 v-if="scope !== 'actor'">
      {{
        scope === 'world' ? '世界基调与设定' : scope === 'compatibility' ? '旧版反应配置 · 仅兼容' : '世界与角色开局'
      }}
    </h2>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <fieldset v-if="book" :disabled="busy">
      <legend v-if="scope === 'actor'">
        {{ book.records.characters.find(c => c.id === character)?.name ?? character }} · {{ formNames[book.kind] }}
      </legend>
      <div v-if="kinds.length > 1" class="choices">
        <button v-for="k in kinds" :key="k" :aria-pressed="book.kind === k" @click="switchTo(k, character)">
          {{ k === 'reaction' ? '旧版反应配置 · 仅兼容' : formNames[k] }}
        </button>
      </div>
      <p v-if="book.kind === 'world'">
        世界描述和开局事实用于设定。默认舞台的「序幕」提示固定。要在开场播放剧情，请使用活动和舞台设置。
        <button @click="emit('opening')">查看开场自动推进</button>
      </p>
      <label v-if="scope === 'all' && actorKinds.includes(book.kind)"
        >角色
        <select
          aria-label="开局设置角色"
          :value="character"
          @change="switchTo(book.kind, ($event.target as HTMLSelectElement).value, $event)"
        >
          <option v-for="r in book.records.characters" :key="r.id" :value="r.id">{{ r.name }} · {{ r.id }}</option>
        </select>
      </label>
      <div class="choices">
        <button :disabled="!dirty" @click="run(save)">保存{{ formNames[book.kind] }}</button>
        <span v-if="dirty">有未保存修改</span>
        <button v-if="dirty || conflict" @click="run(() => read(book!.kind, character))">
          {{ conflict ? '重新载入磁盘版本' : '放弃本节修改' }}
        </button>
      </div>
      <CognitionKeyEditor
        v-if="book.kind === 'cognition'"
        :key="character"
        :config="draft"
        :records="book.records"
        @change="v => (draft = v)"
      />
      <template v-if="book.kind === 'presentation'">
        <label
          >作品语言
          <select
            aria-label="作品语言"
            :value="draft.locale ?? ''"
            @change="
              ($event.target as HTMLSelectElement).value
                ? (draft.locale = ($event.target as HTMLSelectElement).value)
                : delete draft.locale
            "
          >
            <option value="">沿用引擎默认值（英文）</option>
            <option value="zh-CN">简体中文</option>
            <option value="en">英文</option>
          </select>
        </label>
        <small>写入 {{ book.file }}。当前编译器只支持 plain 样式。作品语言不会自动翻译对白。</small>
      </template>
      <template v-else-if="book.kind === 'manifestation'">
        <p v-if="draft.mode === 'enabled'">{{ book.file }} 已启用角色外显表现，符合当前运行时的开局要求。</p>
        <template v-else>
          <p role="alert">{{ book.file }} 未启用外显表现。源包能通过静态编译，但当前运行时无法开局。</p>
          <button @click="draft.mode = 'enabled'">启用外显表现</button>
        </template>
      </template>
      <template v-else-if="book.kind === 'reaction'">
        <label
          >旧版反应配置
          <select
            aria-label="旧版反应配置"
            :value="draft.mode === 'disabled' ? 'disabled' : draft.profile"
            @change="changeReaction"
          >
            <option value="disabled">停用</option>
            <option value="responsive/v1">响应式 v1</option>
            <option value="responsive/v2">响应式 v2</option>
          </select>
        </label>
        <small
          >此项仅用于保留和编辑
          {{ book.file }} 的编译声明。当前调度器不读取这项策略。要给角色行动机会，请使用「角色自主机会」。</small
        >
      </template>
      <ModeConfigFields
        v-else
        :key="book.kind + '|' + character"
        :initial-path="
          initialGoals && book.kind === 'cognition'
            ? ['goals']
            : initialKind === 'initialFacts' && book.kind === 'world'
              ? ['initialFacts']
              : undefined
        "
        :mode="book.kind"
        :schema="book.schema"
        :config="draft"
        :records="book.records"
        @change="v => (draft = v)"
      />
    </fieldset>
  </section>
</template>
<style scoped>
.setup {
  padding: 1rem;
  color: #292929;
}
fieldset {
  display: grid;
  gap: 0.9rem;
  border: 0;
  padding: 0;
}
.choices {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  flex-wrap: wrap;
}
button,
select {
  padding: 0.4rem 0.65rem;
}
button[aria-pressed='true'] {
  background: #333;
  color: white;
}
</style>
