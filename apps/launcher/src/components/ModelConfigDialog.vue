<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useLauncherStore } from '../stores/launcher.ts'
import { draftModels, modelsDraft, type ModelsDraft } from '../model-choices.ts'
import { Button } from './ui/button/index.ts'
import DialogFrame from './DialogFrame.vue'
import ModelPicker from './ModelPicker.vue'
import ThinkingOptions from './ThinkingOptions.vue'
const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: []; connections: [] }>()
const store = useLauncherStore()
const connections = computed(() => store.chatConnections)
const draft = ref<ModelsDraft>(modelsDraft(undefined, []))
const baseline = ref('')
const dirty = computed(() => JSON.stringify(draft.value) !== baseline.value)
defineExpose({ dirty })
const models = computed(() =>
  draftModels(
    draft.value,
    connections.value.map(c => c.id),
  ),
)
watch(
  () => props.open,
  open => {
    if (!open) return
    draft.value = modelsDraft(
      store.currentModels,
      store.presetCharacters.map(c => c.id),
    )
    baseline.value = JSON.stringify(draft.value)
  },
  { immediate: true },
)
const overrides = computed(() => Object.values(draft.value.characters).filter(role => role.override).length)
async function save() {
  if (!models.value) return
  if (!(await store.configureModels(models.value))) return
  baseline.value = JSON.stringify(draft.value)
  emit('close')
}
</script>
<template>
  <DialogFrame
    :open="open"
    title="模型配置"
    description="此处的修改仅作用于当前档案。之后新建的档案将默认沿用最近一次保存且连接有效的默认模型与记忆整理模型，不包含各角色的单独配置。"
    @close="emit('close')"
  >
    <p v-if="store.currentRealInstance?.brokenConnection" class="inline-info">
      部分原模型连接已被删除，请为标注「连接已移除」的配置项重新选择连接；其余角色与记忆配置已保留。
    </p>
    <p v-if="!connections.length" class="inline-info">
      还没有对话模型连接。<Button @click="emit('connections')">添加模型连接</Button>
    </p>
    <template v-else>
      <div class="manage-connection">
        <Button variant="outline" size="sm" @click="emit('connections')">管理模型连接</Button>
      </div>
      <ModelPicker v-model="draft.decision" label="所有角色" id-prefix="instance-default" />
      <ThinkingOptions
        v-model="draft.thinkingLevel"
        :connection-id="draft.decision?.connectionId"
        :model="draft.decision?.model ?? ''"
        label="角色思考强度"
      />
      <p class="muted">
        仅影响角色决策。更强的思考可能增加等待与消耗；可选的强度由模型自身声明决定，不支持的档位会变灰。
      </p>
      <label class="check-row"
        ><input v-model="draft.memoryFollows" type="checkbox" /> 记忆整理跟随上面的决策模型</label
      >
      <ModelPicker v-if="!draft.memoryFollows" v-model="draft.memory" label="记忆整理" id-prefix="instance-memory" />
      <section v-if="store.presetCharacters.length" class="role-section">
        <h3>
          按角色单独设置<span v-if="overrides" class="muted"> · {{ overrides }} 个角色单独配置</span>
        </h3>
        <p class="muted">适合给重要角色换推理更强、文笔更好的模型，次要角色继续用默认模型。</p>
        <div v-for="character in store.presetCharacters" :key="character.id" class="role-row">
          <template v-if="draft.characters[character.id]">
            <label class="check-row"
              ><input
                :checked="!draft.characters[character.id]!.override"
                type="checkbox"
                @change="draft.characters[character.id]!.override = !($event.target as HTMLInputElement).checked"
              />
              <strong>{{ character.name }}</strong> 跟随默认</label
            >
            <div v-if="draft.characters[character.id]!.override" class="role-body">
              <ModelPicker
                v-model="draft.characters[character.id]!.decision"
                :label="character.name"
                :id-prefix="'role-' + character.id"
              />
              <ThinkingOptions
                v-model="draft.characters[character.id]!.thinkingLevel"
                :connection-id="draft.characters[character.id]!.decision?.connectionId"
                :model="draft.characters[character.id]!.decision?.model ?? ''"
                :label="character.name + ' · 思考强度'"
              />
              <label class="check-row"
                ><input v-model="draft.characters[character.id]!.memoryFollows" type="checkbox" />
                记忆整理跟随该角色的决策模型</label
              >
              <ModelPicker
                v-if="!draft.characters[character.id]!.memoryFollows"
                v-model="draft.characters[character.id]!.memory"
                :label="character.name + ' · 记忆整理'"
                :id-prefix="'role-memory-' + character.id"
              />
            </div>
          </template>
        </div>
      </section>
    </template>
    <p v-if="connections.length && !models" class="muted">为每个启用的位置选择可用连接，并填写模型标识。</p>
    <div class="dialog-actions">
      <Button variant="outline" @click="emit('close')">取消</Button
      ><Button :disabled="store.busy || !models" @click="save">保存配置</Button>
    </div>
  </DialogFrame>
</template>

<style scoped>
.check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}
.role-section {
  display: grid;
  gap: 10px;
  border-top: 1px solid var(--border);
  padding-top: 14px;
}
.role-section h3 {
  margin: 0;
  font-size: 15px;
}
.role-row {
  display: grid;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
}
.role-body {
  display: grid;
  gap: 12px;
}
</style>
