<script setup lang="ts">
import type { actorTreeBook } from '../../../host/src/editor/actor-tree.ts'
import type { autonomyBook } from '../../../host/src/editor/autonomy.ts'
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
        角色醒来后，从上到下检查分支。地点和在场条件要同时满足，首个可用动作交给世界裁定。用「上移」提高分支优先级。
      </p>
      <p>「动作类型」可选移动或操作。移动须有可达目的地，操作来源留空或选「不限」。操作可按来源区分普通与活动绑定。</p>
      <p>
        找不到日常交互？点「核对日常交互」，勾选「允许
        NPC」并保存。已有引用会保留，标为「引用待核对」时请检查权限和版本。实际执行仍需角色当时获得唯一可用的候选。
      </p>
      <details>
        <summary>分支未执行？检查唤醒、授权和活动绑定</summary>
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
        <strong v-if="peer">关联角色 · {{ peer.name }}</strong>
        <button :disabled="busy" @click="emit('jump', 'interactions')">核对日常交互</button>
        <button :disabled="busy" @click="emit('jump', 'activity')">查看活动绑定</button>
        <button :disabled="busy" @click="emit('jump', 'autonomy', peer?.id)">设置自主机会</button>
        <button :disabled="busy" @click="emit('jump', 'reflection', peer?.id)">了解反思与习惯</button>
      </div>
    </div>
    <div v-if="mode === 'autonomy'" class="guide">
      <p>
        触发条件决定何时唤醒角色。「指定交互」指玩家做了什么，「允许的交互」指醒来的角色可以尝试什么。实际能否执行还要经过世界裁定。
      </p>
      <div class="links">
        <strong v-if="peer">关联角色 · {{ peer.name }}</strong>
        <button :disabled="busy" @click="emit('jump', 'interactions')">配置日常交互</button>
        <button :disabled="busy" @click="emit('jump', 'actor-tree', peer?.id)">配置行为树</button>
        <button :disabled="busy" @click="emit('jump', 'reflection', peer?.id)">了解反思与习惯</button>
      </div>
      <div v-if="review && peer" role="region" aria-label="自主机会核对" class="role-review">
        <strong>{{ peer.name }} · {{ peer.id }}</strong> 开局在{{ review.start }} · 可活动地点
        {{ review.locations || '尚未选择地点' }}
        <strong v-if="review.outside" class="outside">开局地点未勾选，请核对是否要等到角色移入范围后再行动。</strong>
        <div>
          触发 {{ review.triggers || '尚未选择条件' }} →
          {{ review.operations ? '可尝试 ' + review.operations : '不授予额外交互'
          }}{{ review.targets ? ' · 限定对象 ' + review.targets : '' }}
        </div>
      </div>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="notice && !dirty" role="status">{{ notice }}</p>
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
          <button :disabled="!dirty" @click="run(save)">保存{{ name }}配置</button
          ><span v-if="dirty"> 有未保存修改</span
          ><button v-if="conflict || dirty" @click="run(reload)">
            {{ conflict ? '重新载入磁盘版本' : '放弃本节修改' }}
          </button>
          <button v-if="mode === 'actor-tree' || mode === 'autonomy'" @click="emit('frames')">
            {{ dirty ? '保存并打开世界帧调试器' : '打开世界帧调试器' }}
          </button>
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
.role-review {
  padding: 0.55rem 0.75rem;
  border-left: 3px solid var(--accent);
  background: #f3f6f4;
  overflow-wrap: anywhere;
  line-height: 1.55;
}
.outside {
  display: block;
  color: #874019;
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
