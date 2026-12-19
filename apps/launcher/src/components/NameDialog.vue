<script setup lang="ts">
import { ref, nextTick, useId } from 'vue'
import { Button } from './ui/button/index.ts'

defineProps<{ title: string; label: string; action: string }>()
const emit = defineEmits<{ submit: [name: string] }>()
const dialog = ref<HTMLDialogElement>()
const field = ref<HTMLInputElement>()
const name = ref('')
const id = useId()
async function open(initial: string) {
  name.value = initial
  await nextTick()
  dialog.value?.showModal()
  field.value?.focus()
  field.value?.select()
}
function submit() {
  if (!name.value.trim()) return
  dialog.value?.close()
  emit('submit', name.value.trim())
}
defineExpose({ open })
</script>
<template>
  <dialog ref="dialog" :aria-labelledby="id" @keydown.esc.stop>
    <form @submit.prevent="submit">
      <h2 :id="id">{{ title }}</h2>
      <p class="muted"><slot /></p>
      <label class="form-field"
        >{{ label }}<input ref="field" v-model="name" autofocus required maxlength="80" autocomplete="off"
      /></label>
      <div class="dialog-actions">
        <Button type="button" variant="outline" @click="dialog?.close()">取消</Button>
        <Button type="submit" :disabled="!name.trim()">{{ action }}</Button>
      </div>
    </form>
  </dialog>
</template>
<style scoped>
dialog {
  width: min(420px, 92vw);
  margin: auto;
  border: none;
  border-radius: 16px;
  box-shadow: var(--shadow);
  background: var(--background);
  color: var(--foreground);
  padding: 24px;
}
dialog::backdrop {
  background: #090c15a1;
}
form {
  display: grid;
  gap: 16px;
  overflow-wrap: anywhere;
}
h2 {
  font-size: 19px;
  font-weight: 650;
}
</style>
