<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { stageStyle } from '../../../host/src/editor/stage-style.ts'
import { editorRequest } from './editor-api.ts'

type Book = ReturnType<typeof stageStyle>
type Token = Extract<Book, { kind: 'theme' }>['colors'][number]
const fields: Record<Token, [string, string, string]> = {
  bg: ['舞台底色', '#f7f7f7', '#0d0d0d'],
  surface: ['面板底色', '#ffffff', '#171717'],
  text: ['正文', '#111111', '#f2f2f2'],
  muted: ['次要文字', '#555555', '#b3b3b3'],
  say: ['对白', '#111111', '#f5f5f5'],
  act: ['动作', '#5a5a5a', '#a6a6a6'],
  narr: ['旁白', '#333333', '#d0d0d0'],
  accent: ['强调色', '#111111', '#f2f2f2'],
  'accent-ink': ['强调文字', '#ffffff', '#111111'],
}
const capabilities = {
  view: '当前玩家视图',
  history: '历史记录',
  speak: '发送对白',
  perform: '提交行动',
  regenerate: '重新生成',
  subscribe: '订阅更新',
  resources: '包内资源',
  speech: '语音',
  bgm: '背景音乐',
}
const book = ref<Book>(),
  mode = ref<'light' | 'dark'>('light')
const baseline = ref(''),
  error = ref(''),
  notice = ref(''),
  busy = ref(false)
const dirty = computed(() => !!book.value && JSON.stringify(book.value) !== baseline.value)
function load(data: Book) {
  baseline.value = JSON.stringify(data)
  book.value = data
}
function color(token: Token) {
  const b = book.value
  if (b?.kind === 'theme') return b.palette[mode.value][token] ?? fields[token][mode.value === 'light' ? 1 : 2]
}
async function read() {
  load(await editorRequest<Book>('stage-style'))
}
async function save() {
  const b = book.value
  if (!b || (!dirty.value && (b.kind !== 'manifest' || b.exists))) return
  const body = b.kind === 'manifest' ? { capabilities: b.capabilities } : { palette: b.palette, source: b.source }
  load(await editorRequest<Book>('stage-style-save', { kind: b.kind, base: b.base, ...body }))
  notice.value = '已保存 ' + b.file
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = notice.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
defineExpose({
  dirty,
  async flush() {
    if (busy.value) throw new Error('请等待当前舞台操作完成')
    if (dirty.value) await save()
  },
})
onMounted(() => run(read))
</script>
<template>
  <section class="styles">
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <fieldset v-if="book" :disabled="busy">
      <template v-if="book.kind === 'theme'">
        <h3>默认舞台配色</h3>
        <p>仅覆盖你选过的颜色。下方示例使用官方默认值和当前配色，不执行自编样式。</p>
        <div class="switch">
          <button type="button" :aria-pressed="mode === 'light'" @click="mode = 'light'">浅色</button>
          <button type="button" :aria-pressed="mode === 'dark'" @click="mode = 'dark'">深色</button>
        </div>
        <div class="sample" :style="{ backgroundColor: color('bg'), color: color('text') }">
          <strong>桥边灯市</strong> <small :style="{ color: color('muted') }">初夏 · 傍晚</small>
          <div :style="{ backgroundColor: color('surface') }">
            <b :style="{ backgroundColor: color('accent'), color: color('accent-ink') }">阿林</b>
            <p :style="{ color: color('narr') }">雨停了，灯影落在水面。</p>
            <span :style="{ color: color('act') }">她收起伞。</span>
            <span :style="{ color: color('say') }">「一起去看花灯吗？」</span>
          </div>
        </div>
        <div class="tokens">
          <div v-for="key in book.colors" :key="key">
            <label
              ><input
                type="color"
                :value="color(key)"
                :aria-label="fields[key][0]"
                @input="book.palette[mode][key] = ($event.target as HTMLInputElement).value"
              />
              {{ fields[key][0] }}</label
            >
            <button
              v-if="book.palette[mode][key]"
              type="button"
              :aria-label="'恢复' + fields[key][0]"
              @click="delete book.palette[mode][key]"
            >
              恢复
            </button>
          </div>
        </div>
        <details>
          <summary>自编 CSS · {{ book.file }}</summary>
          <p>原有规则保留在这里。表单配色会追加在源码之后。点「启动」后可在游戏中核对实际效果。</p>
          <textarea v-model="book.source" rows="10" spellcheck="false" aria-label="舞台主题 CSS"></textarea>
        </details>
      </template>
      <template v-else>
        <h3>自定义首页申请的能力</h3>
        <p>
          当前包使用 frontend/index.html。这里编辑
          {{ book.file }} 的声明。实际授权由启动器管理，更改资源后须重新核对授权。
        </p>
        <p v-if="!book.exists" role="alert">首页缺少能力清单。选择需要的能力后保存，即可创建清单。</p>
        <div class="tokens">
          <label v-for="key in book.available" :key="key">
            <input v-model="book.capabilities" type="checkbox" :value="key" /> {{ capabilities[key] }} · {{ key }}
          </label>
        </div>
        <p v-if="book.ignored.length">当前版本会忽略以下声明，保存时将保留原文。{{ book.ignored.join('、') }}</p>
      </template>
      <div class="switch">
        <button :disabled="!dirty && (book.kind !== 'manifest' || book.exists)" @click="run(save)">
          {{ book.kind === 'theme' ? '保存舞台主题' : '保存能力清单' }}
        </button>
        <button v-if="dirty || error" @click="run(read)">放弃本节修改并重新载入</button>
      </div>
    </fieldset>
    <button v-else-if="error" @click="run(read)">重新读取</button>
  </section>
</template>
<style scoped>
.styles {
  width: min(100%, 44rem);
  overflow-wrap: anywhere;
}
fieldset {
  display: grid;
  gap: 0.9rem;
  padding: 0;
  min-width: 0;
  border: 0;
}
h3,
p {
  margin: 0;
}
.switch,
.tokens > div,
label {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.tokens {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 1fr));
  gap: 0.65rem;
}
.tokens > div {
  justify-content: space-between;
}
button {
  padding: 0.4rem 0.75rem;
}
button[aria-pressed='true'] {
  color: white;
  background: #333;
}
.sample {
  padding: 1rem;
  border: 1px solid #8885;
  border-radius: 0.7rem;
}
.sample > div {
  margin-top: 0.75rem;
  padding: 1rem;
  border-radius: 0.6rem;
  line-height: 1.8;
}
.sample b {
  padding: 0.2rem 0.5rem;
  border-radius: 0.35rem;
}
textarea {
  margin-top: 0.5rem;
  width: 100%;
  box-sizing: border-box;
  font-family: monospace;
}
</style>
