<script setup lang="ts">
import { computed, ref, watch } from 'vue'

// The caller supplies a single already projected string. A match changes
// neither the copyable text nor the evidence used by the assertion.
const props = defineProps<{ text: string; needle?: string | undefined; reading?: boolean }>()
const term = computed(() => props.needle?.trim() ?? '')
const start = computed(() => (term.value ? props.text.indexOf(term.value) : -1))
const panel = ref<HTMLElement>()
const hit = ref<HTMLElement>()
watch(
  [panel, hit, term, () => props.text],
  () => {
    const box = panel.value
    const point = hit.value
    if (!box) return
    if (!point) {
      box.scrollTop = 0
      return
    }
    if (box.scrollHeight <= box.clientHeight) return
    // Scroll inside the excerpt only. scrollIntoView would also move the
    // inbox and hide the input while the author is still typing.
    const target = point.getBoundingClientRect()
    box.scrollTop += target.top - box.getBoundingClientRect().top - Math.max(0, (box.clientHeight - target.height) / 2)
  },
  { flush: 'post' },
)
</script>

<template>
  <pre
    ref="panel"
    :class="{ reading, found: start >= 0 }"
  ><template v-if="start >= 0">{{ text.slice(0, start) }}<mark ref="hit">{{ term }}</mark>{{ text.slice(start + term.length) }}</template><template v-else>{{ text }}</template></pre>
</template>

<style scoped>
.found {
  box-shadow: inset 2px 0 #ffdc86;
}
mark {
  color: #17212c;
  background: #ffdc86;
  border-radius: 2px;
}
</style>
