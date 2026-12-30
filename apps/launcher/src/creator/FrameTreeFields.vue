<script setup lang="ts">
import type { CaseEvidence } from '@perspectra/sdk/debug'
import type { TestBook } from './scenario-model.ts'
import { treeOutcomes, textValue } from './frame-model.ts'
type Tree = Extract<CaseEvidence, { kind: 'tree' }>
defineProps<{ c: TestBook['candidates']; value: Tree }>()
const emit = defineEmits<{ change: [next: Tree] }>()
function outcome(value: Tree, event: Event) {
  const key = textValue(event)
  if (!Object.hasOwn(treeOutcomes, key)) return
  const offset = (name: string) => (name === 'model' || name === 'abstain' ? 0 : 1)
  // Keep the visible ordinal when switching between a branch and the fallback count.
  const branch = value.branch + offset(value.outcome) - offset(key)
  emit('change', { ...value, branch, outcome: key as Tree['outcome'] })
}
</script>
<template>
  <label
    >行为树角色<select :value="value.actorId" @change="emit('change', { ...value, actorId: textValue($event) })">
      <option
        v-if="!c.characters.some(a => a.id === value.actorId && a.id !== c.playerId)"
        :value="value.actorId"
        disabled
      >
        {{ value.actorId || '选择角色' }}
      </option>
      <option v-for="a in c.characters.filter(row => row.id !== c.playerId)" :key="a.id" :value="a.id">
        {{ a.name }} · {{ a.id }}
      </option>
    </select></label
  >
  <label
    >分支结果<select :value="value.outcome" @change="outcome(value, $event)">
      <option v-for="(label, id) in treeOutcomes" :key="id" :value="id">
        {{ id === 'abstain' || id === 'model' ? '后备策略 · ' : '' }}{{ label }}
      </option>
    </select></label
  >
  <label v-if="value.outcome === 'model' || value.outcome === 'abstain'"
    >后备前的分支数<input
      type="number"
      min="1"
      :value="value.branch"
      @change="emit('change', { ...value, branch: Number(textValue($event)) })"
  /></label>
  <label v-else
    >分支序号<input
      type="number"
      min="1"
      :value="value.branch + 1"
      @change="emit('change', { ...value, branch: Number(textValue($event)) - 1 })"
  /></label>
  <label
    >期望次数<input
      type="number"
      min="1"
      :value="value.count"
      @change="emit('change', { ...value, count: Number(textValue($event)) })"
  /></label>
  <small
    ><template v-if="value.outcome === 'model' || value.outcome === 'abstain'"
      >后备策略记录前面有几个分支，原文 branch 也用这个数量。</template
    >
    <template v-else>从上往下数，第一个分支填 1。原文 branch 从 0 开始，当前对应 {{ value.branch }}。</template>
    也可在「本步角色行为树」点选记录，按真实结果添加。核对实际变化请另加状态或事件断言。</small
  >
</template>
