<script setup lang="ts">
import type { actorTreeBook } from '../../../host/src/editor/actor-tree.ts'
import type { autonomyBook } from '../../../host/src/editor/autonomy.ts'
import { sectionHelp } from './workbench-model.ts'
import { computed, onMounted, ref } from 'vue'
import { editorRequest } from './editor-api.ts'
import type { trpgBook } from '../../../host/src/editor/trpg.ts'
import {
  configObject,
  type ConfigField,
  type ConfigObject,
  type ConfigOption,
} from '@perspectra/world-pack/editor-config'
import type { WorldRecord } from '@perspectra/world-pack/editor-fields'
import { autonomyReview, linkedRole, roleTarget } from './role-config.ts'
import { newField } from './config-form.ts'
import ModeConfigFields from './ModeConfigFields.vue'
import CommunicationContacts from './CommunicationContacts.vue'
const props = defineProps<{
  mode: 'trpg' | 'communication' | 'autonomy' | 'actor-tree'
  initialCharacter?: string | undefined
  initialField?: string | undefined
  scopedActor?: boolean
  world?: readonly WorldRecord[]
}>()
const emit = defineEmits<{
  frames: []
  jump: [target: 'reflection' | 'interactions' | 'activity' | 'autonomy' | 'actor-tree', id?: string]
}>()
const name = { trpg: '跑团', communication: '通讯录', autonomy: '自主机会', 'actor-tree': '角色行为树' }[props.mode]
type Book =
  | Awaited<ReturnType<typeof actorTreeBook>>
  | ReturnType<typeof trpgBook>
  | Awaited<ReturnType<typeof autonomyBook>>
const book = ref<Book>(),
  draft = ref<ConfigObject>(),
  busy = ref(false),
  error = ref(''),
  notice = ref(''),
  conflict = ref(false)
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(book.value?.config ?? undefined))
const initialPath = ref<string[]>()
const offerRole = ref<ConfigOption>()
const fields = ref<InstanceType<typeof ModeConfigFields>>()
const peer = computed(() =>
  book.value
    ? linkedRole(
        book.value,
        fields.value?.selection,
        offerRole.value?.id ?? (!book.value.enabled ? props.initialCharacter : undefined),
      )
    : undefined,
)
const review = computed(() => {
  if (props.mode !== 'autonomy' || !peer.value || !book.value || !draft.value || offerRole.value) return
  const start = props.world?.find(r => r.kind === 'character' && r.id === peer.value?.id)?.values.initialLocationId
  return autonomyReview(book.value, draft.value, fields.value?.selection.value, start)
})
const list = computed(() => (book.value?.schema as ConfigField | undefined)?.properties?.characters)
const canAddRole = computed(() => {
  const rows = draft.value?.characters
  return list.value?.items && Array.isArray(rows) && rows.length < (list.value.maxItems ?? Infinity)
})
const roleTools = computed(
  () =>
    (props.mode === 'actor-tree' || props.mode === 'autonomy') &&
    book.value?.enabled &&
    !!draft.value &&
    !offerRole.value,
)
function addRole() {
  const rows = draft.value?.characters
  if (!offerRole.value || !canAddRole.value || !list.value?.items || !Array.isArray(rows)) return
  initialPath.value = ['characters', String(rows.length)]
  rows.push({ ...configObject(newField(list.value.items)), characterId: offerRole.value.id })
  offerRole.value = undefined
}
function load(b: Book, focus = false) {
  if (focus && (props.mode === 'autonomy' || props.mode === 'actor-tree')) {
    const target = roleTarget(b, props.initialCharacter, props.initialField)
    initialPath.value = target.path
    offerRole.value = target.missing
  }
  book.value = b
  draft.value = b.config ? JSON.parse(JSON.stringify(b.config)) : undefined
  conflict.value = false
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
async function reload() {
  load(await editorRequest<Book>(props.mode), true)
}
async function save() {
  if (!dirty.value || !book.value?.enabled) return
  try {
    load(
      await editorRequest<Book>(props.mode + '-save', {
        file: book.value.file,
        base: book.value.config,
        config: draft.value,
      }),
    )
    notice.value = name + '配置已保存'
  } catch (e) {
    if ((e as { status?: number }).status === 409) conflict.value = true
    throw e
  }
}
defineExpose({
  dirty,
  async flush() {
    if (busy.value) throw new Error('请等' + name + '操作完成')
    await save()
  },
})
onMounted(() => run(reload))
</script>
<template>
  <section>
    <h2 v-if="!scopedActor">
      {{
        mode === 'actor-tree'
          ? name
          : mode === 'autonomy'
            ? '角色自主机会'
            : mode === 'trpg'
              ? '跑团玩法'
              : '角色通讯录'
      }}
    </h2>
    <div v-if="mode === 'actor-tree'" class="guide">
      <p>
        <strong>持续命中的分支会占用行动机会。</strong
        >例如开门后让「门还没开」不再成立，后续才有机会按后备选择转回模型。没有实际请求时，无法验证知识投递。
      </p>
      <p>
        角色醒来后，从上到下检查分支。地点和在场条件要同时满足，首个可用动作交给世界裁定。用「上移」提高分支优先级。
      </p>
      <p>「动作类型」可选移动或操作。移动须有可达目的地，操作来源留空或选「不限」。操作可按来源区分普通与活动绑定。</p>
      <p>
        找不到日常交互？点「核对日常交互」，勾选「允许
        NPC」并保存。已有引用会保留，标为「引用待核对」时请检查权限和版本。实际执行仍需角色当时获得唯一可用的候选。
      </p>
      <details>
        <summary data-help="先查这次行动机会和候选，再看哪条分支被跳过、提交或拒绝。">
          分支未执行？检查唤醒、授权和活动绑定
        </summary>
        <p>
          先让角色获得行动机会，例如在同一场景中彼此可见时发言。用调试器新建录制并推进回合，回看粒度选「只看角色行为树」，再看世界帧中的实际变化。
        </p>
        <p>
          没有候选、匹配多个目标或缺少参数时会继续尝试下一条。已提交的动作被拒绝时，本次停止。所有分支都跳过时，按后备选择处理。
        </p>
        <p>
          日常交互里核对角色授权，活动画布里绑定相同操作。活动控制阶段和结算，行为树只在角色自己的可见候选里选择。角色从经历中学习的习惯另在反思中测试。
        </p>
      </details>
      <div class="links">
        <strong v-if="peer && !roleTools">关联角色 · {{ peer.name }}</strong>
        <button :data-help="sectionHelp('interactions')" :disabled="busy" @click="emit('jump', 'interactions')">
          核对日常交互
        </button>
        <button :data-help="sectionHelp('activity')" :disabled="busy" @click="emit('jump', 'activity')">
          查看活动绑定
        </button>
        <button :data-help="sectionHelp('autonomy')" :disabled="busy" @click="emit('jump', 'autonomy', peer?.id)">
          设置自主机会
        </button>
        <button :data-help="sectionHelp('reflection')" :disabled="busy" @click="emit('jump', 'reflection', peer?.id)">
          了解反思与习惯
        </button>
      </div>
    </div>
    <div v-if="mode === 'autonomy'" class="guide">
      <p>
        触发条件决定何时唤醒角色。「指定交互」指玩家做了什么，「允许的交互」指醒来的角色可以尝试什么。实际能否执行还要经过世界裁定。
      </p>
      <div class="links">
        <strong v-if="peer && !roleTools">关联角色 · {{ peer.name }}</strong>
        <button :data-help="sectionHelp('interactions')" :disabled="busy" @click="emit('jump', 'interactions')">
          配置日常交互
        </button>
        <button :data-help="sectionHelp('actor-tree')" :disabled="busy" @click="emit('jump', 'actor-tree', peer?.id)">
          配置行为树
        </button>
        <button :data-help="sectionHelp('reflection')" :disabled="busy" @click="emit('jump', 'reflection', peer?.id)">
          了解反思与习惯
        </button>
      </div>
      <div v-if="roleTools" role="region" aria-label="自主机会核对" class="role-review" tabindex="0" aria-live="polite">
        <template v-if="review && peer">
          <strong>{{ peer.name }} · {{ peer.id }}</strong> 开局在{{ review.start }} · 可活动地点
          {{ review.locations || '尚未选择地点' }}
          <strong v-if="review.outside" class="outside">开局地点未勾选，请核对是否要等到角色移入范围后再行动。</strong>
          <div>
            触发 {{ review.triggers || '尚未选择条件' }} →
            {{ review.operations ? '可尝试 ' + review.operations : '不授予额外交互'
            }}{{ review.targets ? ' · 限定对象 ' + review.targets : '' }}
          </div>
        </template>
        <template v-else
          ><strong>先选自主角色，再设置唤醒条件</strong>
          <div>选中角色后，可在这里核对开局位置、可活动地点和交互范围。</div></template
        >
      </div>
    </div>
    <p v-if="error && !roleTools" role="alert">{{ error }}</p>
    <p v-if="notice && !dirty && !roleTools" role="status">{{ notice }}</p>
    <p v-if="book && 'warning' in book && book.warning">{{ book.warning }}</p>
    <fieldset v-if="book" :disabled="busy">
      <template v-if="book.enabled && draft">
        <div v-if="offerRole" class="guide">
          <p>{{ offerRole.name }} · {{ offerRole.id }} 还没有{{ name }}配置。</p>
          <div class="links">
            <button class="primary" :disabled="!canAddRole" @click="addRole">
              为{{ offerRole.name }}添加{{ name }}
            </button>
            <button @click="offerRole = undefined">查看全部角色配置</button>
          </div>
        </div>
        <template v-else>
          <div :class="{ 'role-tools': roleTools }">
            <button :disabled="!dirty" @click="run(save)">保存{{ name }}配置</button>
            <strong v-if="roleTools" :title="peer?.id" class="role-peer">{{
              peer ? '关联角色 · ' + peer.name : '尚未选择角色'
            }}</strong>
            <span v-if="dirty"> 有未保存修改</span>
            <span v-else-if="roleTools && notice" role="status">{{ notice }}</span>
            <button
              v-if="roleTools || conflict || dirty"
              :disabled="!dirty && !conflict"
              :data-help="dirty || conflict ? '重新读取已保存的配置，本节当前修改会丢失。' : '当前没有修改。'"
              @click="run(reload)"
            >
              {{ conflict ? '重新载入磁盘版本' : '放弃本节修改' }}
            </button>
            <button v-if="roleTools" @click="emit('frames')">
              {{ dirty ? '保存并打开世界帧调试器' : '打开世界帧调试器' }}
            </button>
            <p v-if="roleTools && error" role="alert">{{ error }}</p>
          </div>
          <CommunicationContacts
            v-if="mode === 'communication'"
            :initial="initialCharacter"
            :scoped-actor="!!scopedActor"
            :config="draft"
            :records="book"
            @change="v => (draft = v)"
          />
          <ModeConfigFields
            ref="fields"
            v-else
            :mode="mode === 'actor-tree' ? 'plugin' : mode"
            :initial-path="initialPath"
            :schema="book.schema"
            :records="book"
            :config="draft"
            @change="v => (draft = v)"
          /> </template></template
      ><template v-else
        ><p>
          {{
            book.configExists
              ? '接入已有的 ' + book.file
              : mode === 'trpg'
                ? '启用后可设置角色卡、主持人、题目和预写剧本。'
                : mode === 'actor-tree'
                  ? '给非玩家角色添加条件和动作，配置优先级与后备选择。'
                  : mode === 'autonomy'
                    ? '选择在什么条件下给角色主动行动的机会。角色会自行决定行动或放弃。'
                    : '选择哪些角色能彼此发信，也可以只开通一个方向。'
          }}
        </p>
        <button
          @click="
            run(async () => {
              load(await editorRequest<Book>(mode + '-enable', {}), true)
              notice = mode === 'trpg' ? '跑团玩法已启用' : name + '已启用'
            })
          "
        >
          启用{{ name }}
        </button></template
      >
    </fieldset>
  </section>
</template>
<style scoped>
section {
  padding: 1rem;
  color: #292929;
}
.guide {
  display: grid;
  gap: 0.35rem;
  margin: 0.4rem 0 0.7rem;
  max-width: 56rem;
}
.role-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem 0.65rem;
  position: sticky;
  top: 0;
  z-index: 2;
  padding-block: 0.45rem;
  background: var(--panel, white);
  border-bottom: 1px solid var(--work-line, #ccd0cf);
}
.role-tools button {
  margin: 0;
}
.role-tools strong {
  max-width: 18rem;
  overflow-wrap: anywhere;
}
.role-tools [role='alert'] {
  flex-basis: 100%;
  max-height: 5rem;
  overflow: auto;
  overflow-wrap: anywhere;
}
.role-tools ~ :deep(:is(input, select, textarea, button)) {
  scroll-margin-top: 5rem;
}
.role-review {
  box-sizing: border-box;
  height: 6.15em;
  padding: 0.6em 0.92em;
  border-left: 3px solid var(--accent);
  overflow-wrap: anywhere;
  overflow: auto;
  line-height: 1.55;
  scrollbar-gutter: stable;
}
.role-review .outside {
  display: block;
  color: #ffc991 !important;
}
section .guide .role-review[role='region'] {
  background: #202730 !important;
  border-left-color: #639ed5 !important;
}
.role-review:focus-visible {
  outline: 2px solid #8ecbff;
  outline-offset: 2px;
}
.role-tools .role-peer {
  max-width: 16rem;
  display: block;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
@media (max-width: 1050px) {
  .role-tools {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 0.32rem;
  }
  .role-tools .role-peer {
    max-width: none;
  }
  .role-tools :is([role='alert'], button:last-of-type) {
    grid-column: 1/-1;
  }
  .role-tools ~ :deep(:is(input, select, textarea, button)) {
    scroll-margin-top: 9rem;
  }
  .role-review {
    height: 7.7em;
  }
}
@media (max-height: 480px) {
  .role-tools {
    position: static;
  }
}
.links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
summary {
  cursor: pointer;
  color: var(--accent);
}
details p,
.links {
  margin-top: 0.4rem;
}
fieldset {
  border: 0;
  padding: 0;
}
button {
  padding: 0.45rem 0.8rem;
  margin-bottom: 0.5rem;
}
</style>
