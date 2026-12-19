<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { PLAY_SETTING_FIELDS, DEFAULT_PLAY_SETTINGS, playSettings } from '@perspectra/host/play-settings'
import { useLauncherStore } from '../stores/launcher.ts'
import DialogFrame from './DialogFrame.vue'
import { Button } from './ui/button/index.ts'
const props = defineProps<{ open: boolean }>(),
  emit = defineEmits<{ close: [] }>()
const store = useLauncherStore(),
  draft = reactive({ ...DEFAULT_PLAY_SETTINGS }),
  error = ref('')
const groups = [...new Set(PLAY_SETTING_FIELDS.map(field => field.group))]
const notes: Record<string, string> = {
  表达与等待:
    '字符上限分别限制玩家输入、角色发布。模型输出 Token 沿用角色预设。激活包含多次请求；外层更短的时限会先触发。',
  普通反应周期:
    '每角色次数统计激活机会，一次激活可能多次调用模型。调用预算包含执行后的续写；全部角色串行处理共用总时限，默认 120 秒，包含上下文准备、模型等待和结果提交。此时限独立于 Activity。',
  Activity: '限制活动连续处理机会与总等待时间，活动本身的规则和轮次仍由创作者定义。',
  自主行动:
    '仅作用于作者声明的自主角色。机会取作者请求与此上限的较小值；0 关闭自主唤醒。自主行动和后续反应分别计费，共用总时限；召回补问、格式修正与结果续写均消耗调用预算。触发频率、交互和范围由作者定义。',
  'Core 记忆':
    'Token 为本地估算。整理目标和近期保留量必须小于触发阈值；保留量是近期原文目标，召回预算只限制长期记忆交付。',
}
const baseline = ref('')
defineExpose({ dirty: computed(() => JSON.stringify(draft) !== baseline.value) })
watch(
  () => props.open,
  open => {
    if (open) {
      Object.assign(draft, store.currentPlaySettings)
      baseline.value = JSON.stringify(draft)
      error.value = ''
    }
  },
  { immediate: true },
)
async function save() {
  try {
    error.value = ''
    if (await store.savePlaySettings(playSettings(draft))) {
      baseline.value = JSON.stringify(draft)
      emit('close')
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '游玩参数无效。'
  }
}
</script>
<template>
  <DialogFrame
    :open="open"
    :title="'运行参数 · ' + (store.selectedPackage?.title ?? '当前包')"
    description="按游戏包保存，作用于该包所有实例的下一次启动。分叉沿用这些参数，游戏包文件与存档事实保持原样。"
    wide
    @close="emit('close')"
  >
    <details v-for="(group, index) in groups" :key="group" class="play-settings-group" :open="index < 2">
      <summary>
        {{ group }}<span>{{ index >= 2 ? '高级' : '' }}</span>
      </summary>
      <p class="muted">{{ notes[group] }}</p>
      <div class="play-settings-grid">
        <div
          v-for="field in PLAY_SETTING_FIELDS.filter(field => field.group === group)"
          :key="field.key"
          class="form-field"
        >
          <label :for="'play-' + field.key">{{ field.label }}</label
          ><input
            :id="'play-' + field.key"
            v-model.number="draft[field.key]"
            type="number"
            :min="field.min"
            :max="field.max"
            step="1"
            :disabled="store.busy"
          /><small class="muted">{{ field.min }}–{{ field.max }} · 默认 {{ field.default }}</small>
        </div>
      </div>
    </details>
    <p v-if="error" role="alert">{{ error }}</p>
    <div class="dialog-actions">
      <Button variant="outline" :disabled="store.busy" @click="Object.assign(draft, DEFAULT_PLAY_SETTINGS)"
        >恢复默认值</Button
      ><Button variant="outline" @click="emit('close')">取消</Button
      ><Button :disabled="store.busy" @click="save">保存游玩参数</Button>
    </div>
  </DialogFrame>
</template>
