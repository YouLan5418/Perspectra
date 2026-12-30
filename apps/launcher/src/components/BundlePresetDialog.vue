<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useLauncherStore } from '../stores/launcher.ts'
import DialogFrame from './DialogFrame.vue'
import { Button } from './ui/button/index.ts'
const store = useLauncherStore(),
  library = ref(true)
const bundle = computed(() => store.bundledPreset)
const name = (id: string) => store.presetCharacters.find(c => c.id === id)?.name ?? id
const characters = computed(() => Object.keys(bundle.value?.characters ?? {}).map(name))
const affected = computed(
  () =>
    new Set([
      ...Object.keys(bundle.value?.characters ?? {}),
      ...(bundle.value?.groups.flatMap(group => group.members) ?? []),
    ]).size,
)
watch(
  () => store.bundlePrompt,
  open => {
    if (open) library.value = true
  },
)
</script>
<template>
  <DialogFrame
    :open="store.bundlePrompt && !!bundle"
    title="随包角色预设"
    :description="
      '该作品附带作者推荐的角色预设（涉及 ' +
      affected +
      ' 名角色）。可立即分配至当前档案，也可稍后在「角色预设」中调整。'
    "
    @close="!store.busy && (store.bundlePrompt = false)"
  >
    <p v-if="characters.length">
      角色专属 {{ characters.length }} 个：<strong>{{ characters.join('、') }}</strong>
    </p>
    <p v-if="bundle?.groups.length">
      角色组 {{ bundle.groups.length }} 个：
      <span v-for="(group, index) in bundle.groups" :key="group.name"
        >{{ index ? '；' : '' }}<strong>{{ group.name }}</strong
        >（{{ group.members.map(name).join('、') }}）</span
      >
    </p>
    <p>将分配给「{{ store.currentInstance?.name }}」，于下次启动游戏时生效；默认预设模式仍保持「采用作品推荐」不变。</p>
    <p v-if="store.bundleOverwrites.length" role="alert">
      将覆盖以下现有配置：{{ store.bundleOverwrites.join('、') }}。
    </p>
    <label
      ><input v-model="library" type="checkbox" :disabled="store.busy" /> 同时保存至预设库，以便后续用于其他档案</label
    >
    <div class="dialog-actions">
      <Button variant="outline" :disabled="store.busy" @click="store.bundlePrompt = false">暂不</Button>
      <Button :disabled="store.busy || !store.currentInstance" @click="store.applyBundledPreset(library)"
        >分配至「{{ store.currentInstance?.name }}」</Button
      >
    </div>
  </DialogFrame>
</template>
