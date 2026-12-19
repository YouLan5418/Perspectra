<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useId } from 'vue'
import { Button } from './ui/button/index.ts'

// The desktop host can replace window.confirm with an asynchronous command.
// Never treat opening a dialog (or an unavailable dialog) as a positive answer.
const dialog = ref<HTMLDialogElement>()
const title = useId()
const message = ref('')
const label = ref('')
let respond: ((answer: boolean) => void) | undefined
function ask(text: string, action = '放弃修改'): Promise<boolean> {
  if (respond || !dialog.value) return Promise.resolve(false)
  message.value = text
  label.value = action
  return new Promise(resolve => {
    respond = resolve
    void nextTick(() => {
      if (respond === resolve && dialog.value) dialog.value.showModal()
    })
  })
}
function finish(answer: boolean) {
  const done = respond
  respond = undefined
  dialog.value?.close()
  done?.(answer)
}
onBeforeUnmount(() => finish(false))
defineExpose({ ask })
</script>
<template>
  <dialog
    ref="dialog"
    class="confirm-action"
    :aria-labelledby="title"
    :aria-describedby="title + '-message'"
    @cancel.prevent="finish(false)"
    @keydown.esc.stop
  >
    <h2 :id="title">{{ label }}？</h2>
    <p :id="title + '-message'">{{ message }}</p>
    <div class="dialog-actions">
      <Button autofocus variant="outline" @click="finish(false)">{{
        label === '放弃修改' ? '继续编辑' : '取消'
      }}</Button>
      <Button @click="finish(true)">{{ label }}</Button>
    </div>
  </dialog>
</template>
<style scoped>
.confirm-action {
  width: min(410px, 90vw);
  padding: 24px;
  margin: auto;
  border: 0;
  border-radius: 14px;
  background: var(--background);
  color: var(--foreground);
  box-shadow: var(--shadow);
  overflow-wrap: anywhere;
}
.confirm-action::backdrop {
  background: rgba(12, 10, 17, 0.58);
}
h2 {
  font-size: 18px;
  margin: 0;
  font-weight: 650;
}
p {
  margin: 12px 0 20px;
  line-height: 1.7;
  font-size: 14px;
}
</style>
