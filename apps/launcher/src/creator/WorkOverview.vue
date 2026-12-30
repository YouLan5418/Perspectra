<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  ImagePlus,
  Route,
  ArrowRight,
  ChevronRight,
  MapPin,
  Users,
  Box,
  Play,
  ListChecks,
  MessagesSquare,
  FlaskConical,
  Image,
} from '@lucide/vue'
import { openingCast } from './workbench-model.ts'
import { editorRequest } from './editor-api.ts'
import type { worldRecords } from '../../../host/src/editor/world-records.ts'
import type { stageArtPreview } from '../../../host/src/editor/stage-art.ts'
const props = defineProps<{ book: ReturnType<typeof worldRecords>; validation: string; testing: boolean }>()
const emit = defineEmits<{
  activity: [key?: string]
  script: [key: string]
  launch: []
  frames: []
  open: [
    section:
      | 'flow'
      | 'map'
      | 'character'
      | 'interactions'
      | 'stage'
      | 'tests'
      | 'setup'
      | 'knowledge'
      | 'autonomy'
      | 'reflection'
      | 'actor-tree',
    id?: string,
  ]
  check: []
  slot: [id: string]
  records: [kind: 'character' | 'location' | 'item']
}>()
const indexes = [
  { kind: 'location', name: '地点', icon: MapPin },
  { kind: 'character', name: '角色', icon: Users },
  { kind: 'item', name: '物品', icon: Box },
] as const
const data = ref<{
  version: string
  activities: { key: string; title: string; count: number }[]
  scripts: string[]
  cover: string | null
}>()
const image = ref<ReturnType<typeof stageArtPreview>>(),
  error = ref(''),
  pending = ref(true)
const cast = computed(() => openingCast(props.book.records))
const waitingPlaces = computed(() => {
  const places = new Set(cast.value.waiting.map(r => r.values.initialLocationId))
  return props.book.records.filter(r => r.kind === 'location' && places.has(r.id))
})
const slots = computed(() =>
  props.book.records
    .filter(r => r.kind === 'slot')
    .map(s => {
      const actor = props.book.records.find(r => r.kind === 'character' && r.id === s.values.characterId)
      const place = props.book.records.find(r => r.kind === 'location' && r.id === actor?.values.initialLocationId)
      const present = actor ? cast.value.companions(actor.id) : []
      return { ...s, actor, place, present }
    }),
)
async function reload() {
  data.value = await editorRequest('overview')
  image.value = data.value?.cover ? await editorRequest('stage-art-preview', { path: data.value.cover }) : undefined
}
onMounted(async () => {
  try {
    await reload()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    pending.value = false
  }
})
const uploading = ref(false)
defineExpose({
  flush() {
    if (uploading.value) throw Error('请等封面写入完成')
  },
})
async function cover(e: Event) {
  const input = e.target as HTMLInputElement,
    file = input.files?.[0]
  if (!file) return
  uploading.value = true
  pending.value = true
  error.value = ''
  try {
    if (file.size > 4 * 1024 * 1024) throw Error('封面最大 4 MiB')
    const reader = new FileReader()
    const encoded = await new Promise<string>((resolve, reject) => {
      reader.onload = () => resolve(String(reader.result).split(',')[1]!)
      reader.onerror = () => reject(Error('读取图片失败'))
      reader.readAsDataURL(file)
    })
    await editorRequest('stage-art-import', { kind: 'cover', base: image.value?.base ?? null, base64: encoded })
    await reload()
  } catch (e) {
    error.value = (e as Error).message
    await reload().catch(() => {})
  } finally {
    pending.value = false
    uploading.value = false
    input.value = ''
  }
}
</script>
<template>
  <section class="overview" aria-label="作品总览">
    <div class="overview-body">
      <header class="work-identity">
        <div class="work-title">
          <h1>{{ book.title }}</h1>
          <p class="metadata">
            <span>{{ book.packId }}</span
            ><span v-if="data">v{{ data.version }}</span>
          </p>
          <button @click="emit('open', 'flow')"><Route />查看全包流程地图</button>
        </div>
        <label class="cover" :class="{ empty: !image }">
          <img v-if="image" :src="image.data" :alt="book.title + '的封面'" />
          <span><ImagePlus :size="17" aria-hidden="true" />{{ image ? '更改封面' : '添加封面' }}</span>
          <input
            type="file"
            :aria-label="image ? '更改封面' : '添加封面'"
            :disabled="pending"
            accept="image/png,image/webp,image/jpeg"
            @change="cover"
          />
        </label>
      </header>
      <slot />
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="summary">
        <section class="opening">
          <h2>玩家开局</h2>
          <div v-for="s in slots" :key="s.id" class="opening-slot">
            <button class="slot-row" @click="emit('slot', s.id)">
              <Users /><span>玩家角色</span><strong>{{ s.actor?.name ?? s.name }}</strong
              ><ChevronRight />
            </button>
            <button class="slot-row" @click="emit('open', 'map', s.place?.id)">
              <MapPin /><span>初始地点</span><strong>{{ s.place?.name ?? '未指定' }}</strong
              ><ChevronRight />
            </button>
            <div class="companions" v-if="s.present.length">
              <span>同场角色</span>
              <button v-for="r in s.present.slice(0, 6)" :key="r.id" @click="emit('open', 'character', r.id)">
                {{ r.name }}
              </button>
              <button v-if="s.present.length > 6" @click="emit('open', 'map', s.place?.id)">
                查看全部 {{ s.present.length }} 人
              </button>
            </div>
          </div>
          <p v-if="!slots.length">没有找到玩家开局，运行校验可查看源包问题。</p>
          <div class="quick-actions">
            <button @click="emit('open', 'setup')">编辑开局设定</button>
            <button
              class="launch-game"
              :disabled="testing"
              title="通过启动器使用正式档案和游玩模型"
              @click="emit('launch')"
            >
              <Play />启动
            </button>
          </div>
        </section>
        <section class="content-index">
          <h2>作品内容</h2>
          <div class="indexes">
            <button v-for="entry in indexes" :key="entry.kind" @click="emit('records', entry.kind)">
              <component :is="entry.icon" /><span>{{ entry.name }}</span>
              <b>{{ book.records.filter(r => r.kind === entry.kind).length }}</b>
              <ChevronRight />
            </button>
          </div>
          <div class="quick-actions">
            <button @click="emit('open', 'interactions')"><MessagesSquare />日常交互</button>
            <button @click="emit('open', 'stage')"><Image />舞台与美术</button>
          </div>
        </section>
      </div>
      <div class="companions waiting" v-if="waitingPlaces.length">
        <span>{{ cast.waiting.length }} 名角色有初始地点，尚未加入开局场景</span>
        <button
          v-for="place in waitingPlaces"
          :key="place.id"
          :title="'查看' + place.name + '的开局角色'"
          @click="emit('open', 'map', place.id)"
        >
          <MapPin />{{ place.name }}
        </button>
      </div>
      <section class="review decisions" aria-label="角色与剧情">
        <h2>角色与剧情</h2>
        <button @click="emit('open', 'knowledge')">知识库 · 按条件投递</button>
        <button @click="emit('open', 'autonomy')">自主机会 · 何时行动</button>
        <button @click="emit('open', 'actor-tree')">行为树 · 如何选行动</button>
        <button @click="emit('open', 'reflection')">反思 · 学习习惯</button>
      </section>
      <section class="review">
        <h2>校验与测试</h2>
        <span>{{ validation }}</span>
        <button :disabled="testing" @click="emit('check')"><ListChecks />运行全部校验</button>
        <button @click="emit('open', 'tests')"><FlaskConical />编辑测试用例</button>
        <button @click="emit('frames')">逐帧调试与录制</button>
      </section>
      <section class="activities" aria-labelledby="overview-activities">
        <div class="heading">
          <h2 id="overview-activities">
            作品活动 <small v-if="data">{{ data.activities.length + data.scripts.length }}</small>
          </h2>
          <button class="text-action" @click="emit('activity')">
            活动目录 <ArrowRight :size="15" aria-hidden="true" />
          </button>
        </div>
        <template v-if="data?.activities.length">
          <h3>低代码活动</h3>
          <button v-for="a in data.activities" :key="a.key" class="activity-row" @click="emit('activity', a.key)">
            <span class="activity-name"
              ><strong>{{ a.title }}</strong
              ><small>{{ a.key }}</small></span
            >
            <span class="choices">{{ a.count }} 个玩家选项</span><ChevronRight :size="16" aria-hidden="true" />
          </button>
        </template>
        <template v-if="data?.scripts.length">
          <h3>手写活动脚本</h3>
          <button v-for="id in data.scripts" :key="id" class="activity-row script" @click="emit('script', id)">
            <span class="script-id">{{ id }}</span
            ><ChevronRight :size="16" aria-hidden="true" />
          </button>
        </template>
        <p v-if="data && !data.activities.length && !data.scripts.length">
          暂无活动。打开活动目录，可创建带选项和分支的剧情。
        </p>
      </section>
    </div>
  </section>
</template>
<style scoped>
.overview {
  color: var(--work-ink);
  padding: clamp(16px, 2.4vw, 38px);
}
.overview-body {
  max-width: 68rem;
  margin: 0 auto;
}
.work-identity,
.heading,
.slot-row,
.activity-row,
.indexes button {
  display: grid;
  align-items: center;
  gap: 12px;
}
.work-identity {
  grid-template-columns: minmax(0, 1fr) clamp(150px, 15vw, 216px);
  padding-bottom: 20px;
}
h1,
h2,
h3,
p {
  margin: 0;
}
h1 {
  font-size: clamp(24px, 2.15vw, 34px);
  font-weight: 600;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
h2 {
  font-size: 16px;
  font-weight: 600;
}
.metadata,
.quick-actions,
.companions,
.review,
.cover span {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.metadata,
.activity-name small,
.script-id {
  font: 12px/1.6 var(--work-mono);
  overflow-wrap: anywhere;
}
.metadata {
  color: var(--work-muted);
  column-gap: 16px;
  margin-top: 8px;
}
.cover {
  position: relative;
  display: grid;
  justify-items: end;
  cursor: pointer;
}
.cover img {
  width: 100%;
  aspect-ratio: 16/9;
  object-fit: contain;
  background: var(--bar);
}
.cover span,
.companions > span,
.review > span,
.activities p,
.opening p,
.slot-row span,
.activities h3 {
  font-size: 13px;
  color: var(--work-muted);
}
.cover:not(.empty) span {
  margin-top: 4px;
}
.cover.empty {
  min-height: 84px;
  justify-items: center;
  align-content: center;
  border: 1px dashed #616974;
  background: var(--bar);
}
.cover.empty span {
  flex-direction: column;
}
.cover:focus-within,
.cover:hover {
  outline: 1px solid var(--accent);
}
.cover input {
  opacity: 0;
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  cursor: pointer;
}
.summary {
  display: grid;
  grid-template-columns: 1fr 1fr;
  align-items: start;
}
.summary,
.review,
.activities {
  border-top: 1px solid var(--work-line);
  padding-block: 20px;
}
.summary h2 {
  margin-bottom: 10px;
}
.opening,
.content-index {
  min-width: 0;
}
.opening {
  padding-right: clamp(16px, 2.6vw, 44px);
}
.content-index {
  padding-left: clamp(16px, 2.6vw, 44px);
  border-left: 1px solid var(--work-line);
}
.workbook .overview :is(.slot-row, .activity-row, .indexes button):not(.port) {
  background: transparent !important;
  border: 0 !important;
  border-bottom: 1px solid var(--work-line) !important;
  border-radius: 0 !important;
  width: 100%;
  text-align: left;
  padding: 8px 4px !important;
  overflow-wrap: anywhere;
}
.workbook .overview :is(.slot-row, .activity-row, .indexes button):enabled:hover {
  background: var(--hover) !important;
}
.slot-row {
  grid-template-columns: 16px auto minmax(0, 1fr) 16px;
}
.slot-row strong {
  text-align: right;
}
.indexes button {
  grid-template-columns: 16px 1fr auto 16px;
}
.indexes b {
  font-variant-numeric: tabular-nums;
}
.quick-actions {
  margin-top: 16px;
}
.companions {
  margin-top: 9px;
}
.companions button {
  overflow-wrap: anywhere;
}
.waiting {
  margin: 0 0 16px;
}
.review {
  gap: 10px;
}
.decisions h2 {
  margin-right: auto;
}
.review > span {
  margin-right: auto;
}
.heading {
  grid-template-columns: 1fr auto;
  margin-bottom: 10px;
}
.activities h3 {
  font-weight: 500;
  padding-block: 6px;
}
.activities h2 small {
  padding-inline-start: 6px;
}
.activity-row {
  grid-template-columns: 1fr auto 16px;
}
.activity-row.script {
  grid-template-columns: 1fr 16px;
}
.activity-name small {
  display: block;
}
@media (max-width: 700px) {
  .summary,
  .work-identity {
    grid-template-columns: 1fr;
    gap: 16px;
  }
  .opening,
  .content-index {
    padding: 0;
    border: none;
  }
  .cover {
    width: 155px;
  }
  .cover.empty {
    min-height: 32px;
  }
  .cover.empty span {
    flex-direction: row;
  }
  .review h2 {
    flex-basis: 100%;
  }
}
</style>
