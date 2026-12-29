<script setup lang="ts">
import { computed } from 'vue'
import type { WorldRecord } from '@perspectra/world-pack/editor-fields'

const props = defineProps<{ scenes: WorldRecord[]; pending?: boolean }>()
const emit = defineEmits<{ create: []; open: [id: string] }>()
const room = computed(() => (props.scenes.length === 1 ? props.scenes[0] : undefined))
</script>
<template>
  <section class="arrival" aria-label="到达后的互动">
    <p v-if="scenes.length > 1" class="warning">此地有多个未关闭场景，请先处理场景绑定冲突。</p>
    <template v-else-if="room">
      <p v-if="room.values.lifecycle === 'active'"><strong>开局启用</strong> · 后续移动到这里的角色也会加入场景。</p>
      <p v-else><strong>等待到达</strong> · 首位角色移动到这里时启用场景，后续到达者也会加入。</p>
      <button type="button" @click="emit('open', room.id)">查看场景配置</button>
    </template>
    <template v-else>
      <p>
        <strong>尚无互动场景</strong> · 角色即使同地，也可能听不到彼此的公开发言。希望他们到达后交谈，可先建空场景。
      </p>
      <button type="button" v-if="!pending" @click="emit('create')">启用到达场景</button>
    </template>
  </section>
</template>
<style scoped>
.arrival {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin-block: 8px;
}
.arrival p {
  flex: 1 1 200px;
  margin: 0;
  line-height: 1.55;
  color: var(--work-muted);
  font-size: 13px;
}
.arrival strong {
  color: var(--work-ink);
}
.arrival button {
  white-space: nowrap;
}
</style>
